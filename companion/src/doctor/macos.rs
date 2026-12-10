use std::io::{self, Read};
use std::os::unix::ffi::OsStringExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use nix::libc;

pub(super) struct Capture {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

pub(super) trait Host {
    fn command(
        &mut self,
        path: &str,
        args: &[&str],
        timeout: Option<Duration>,
    ) -> io::Result<Capture>;
    fn canonical(&mut self, path: &str) -> io::Result<String>;
    fn executable(&mut self, pid: u32) -> io::Result<String>;
    fn arguments(&mut self, pid: u32) -> io::Result<Vec<String>>;
    fn time(&self) -> Duration;
    fn pause(&mut self, duration: Duration);
}

pub(super) struct SystemHost(pub Instant);

const QUERY_TIMEOUT: Duration = Duration::from_secs(1);

fn decode_path(path: PathBuf) -> io::Result<String> {
    path.into_os_string()
        .into_string()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Path is not valid UTF-8"))
}

fn read_pipe(mut pipe: impl Read) -> io::Result<String> {
    let mut text = String::new();
    pipe.read_to_string(&mut text)?;
    Ok(text)
}

impl Host for SystemHost {
    fn command(
        &mut self,
        path: &str,
        args: &[&str],
        timeout: Option<Duration>,
    ) -> io::Result<Capture> {
        let start = Instant::now();
        let timeout = timeout.unwrap_or(QUERY_TIMEOUT);
        let mut child = Command::new(path)
            .args(args)
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let stdout = child.stdout.take().expect("stdout is piped");
        let stderr = child.stderr.take().expect("stderr is piped");
        thread::scope(|scope| {
            // A query can fill either pipe before it exits.
            let stdout = scope.spawn(move || read_pipe(stdout));
            let stderr = scope.spawn(move || read_pipe(stderr));
            let status = loop {
                match child.try_wait() {
                    Ok(Some(status)) => break Ok(status),
                    Err(error) => break Err(error),
                    Ok(None) => {}
                }
                let remaining = timeout.saturating_sub(start.elapsed());
                if remaining.is_zero() {
                    break Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        format!("{path} query timed out"),
                    ));
                }
                thread::sleep(remaining.min(Duration::from_millis(5)));
            };
            if status.is_err() {
                let _ = child.kill();
                child.wait()?;
            }
            Ok(Capture {
                code: status?.code(),
                stdout: stdout.join().expect("stdout reader panicked")?,
                stderr: stderr.join().expect("stderr reader panicked")?,
            })
        })
    }

    fn canonical(&mut self, path: &str) -> io::Result<String> {
        decode_path(PathBuf::from(path).canonicalize()?)
    }

    fn executable(&mut self, pid: u32) -> io::Result<String> {
        let mut buffer = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // The kernel writes the path of the running image, independently of argv[0].
        let size = unsafe {
            libc::proc_pidpath(pid as i32, buffer.as_mut_ptr().cast(), buffer.len() as u32)
        };
        if size <= 0 {
            return Err(io::Error::last_os_error());
        }
        let end = buffer
            .iter()
            .position(|&byte| byte == 0)
            .unwrap_or(size as usize);
        let path = PathBuf::from(std::ffi::OsString::from_vec(buffer[..end].to_vec()));
        decode_path(path.canonicalize()?)
    }

    fn arguments(&mut self, pid: u32) -> io::Result<Vec<String>> {
        let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as i32];
        let mut size = 0;
        let mut read = |data, size: &mut usize| {
            // A null output asks for the size before the second call fills the buffer.
            let status =
                unsafe { libc::sysctl(mib.as_mut_ptr(), 3, data, size, std::ptr::null_mut(), 0) };
            if status == 0 {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        };
        read(std::ptr::null_mut(), &mut size)?;
        let mut data = vec![0u8; size];
        read(data.as_mut_ptr().cast(), &mut size)?;
        parse_arguments(&data[..size]).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "Process arguments could not be read",
            )
        })
    }

    fn time(&self) -> Duration {
        self.0.elapsed()
    }

    fn pause(&mut self, duration: Duration) {
        thread::sleep(duration);
    }
}

fn parse_arguments(data: &[u8]) -> Option<Vec<String>> {
    let (argc, rest): (&[u8; 4], &[u8]) = data.split_first_chunk()?;
    let argc = usize::try_from(i32::from_ne_bytes(*argc)).ok()?;
    let end = rest.iter().position(|&byte| byte == 0)?;
    // XNU aligns the end of the executable path to eight bytes before argv.
    let mut args = rest
        .get((end + 1).next_multiple_of(8)..)?
        .split(|&byte| byte == 0);
    (0..argc)
        .map(|_| String::from_utf8(args.next()?.to_vec()).ok())
        .collect()
}
