use std::io;
use std::path::Path;
use std::time::Duration;

use nix::libc;

use super::macos::{Capture, Host};
use super::{Report, Verdict};
use crate::http::PORT;
use crate::usb::{BAR, HOST};

const LABEL: &str = "io.github.jsonmartin.busymon-companion";
const LSOF: &str = "/usr/sbin/lsof";
const REPAIR: &str = "Rerun the companion installer with the original prefix.";
const SESSION: &str =
    "Retry in the user's logged-in session and check the LaunchAgent in System Settings.";
const MANUAL: &str = "Start the installed busymon-companion from Terminal.";
const BIND: &str = "Check the USB connection and the companion's bind or USB verification error.";
const INTERVAL: Duration = Duration::from_millis(100);
const WINDOW: Duration = Duration::from_secs(5);

pub(super) struct Local<'a> {
    pub home: Option<&'a str>,
    pub invoked: Option<&'a str>,
    pub pid: u32,
    pub uid: u32,
}

#[derive(Debug, PartialEq)]
enum Job {
    Absent,
    Stopped,
    Running(u32),
    Unknown,
}

fn field<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    text.lines()
        .map(str::trim)
        .find_map(|line| line.strip_prefix(name))
}

fn job(host: &mut impl Host, domain: &str) -> Job {
    let Ok(result) = host.command(
        "/bin/launchctl",
        &["print", &format!("{domain}/{LABEL}")],
        None,
    ) else {
        return Job::Unknown;
    };
    if result.code != Some(0) {
        return if result
            .stderr
            .contains(&format!("Could not find service \"{LABEL}\" in domain"))
        {
            Job::Absent
        } else {
            Job::Unknown
        };
    }
    match field(&result.stdout, "state = ") {
        Some("running") => field(&result.stdout, "pid = ")
            .and_then(|pid| pid.parse().ok())
            .filter(|&pid| pid > 0)
            .map_or(Job::Unknown, Job::Running),
        Some("not running" | "waiting" | "spawn scheduled" | "exited") => Job::Stopped,
        _ => Job::Unknown,
    }
}

fn disabled(host: &mut impl Host, domain: &str) -> Option<bool> {
    let result = host
        .command("/bin/launchctl", &["print-disabled", domain], None)
        .ok()?;
    if result.code != Some(0) || !result.stdout.contains("disabled services = {") {
        return None;
    }
    match field(&result.stdout, &format!("\"{LABEL}\" => ")) {
        Some("disabled" | "true") => Some(true),
        None | Some("enabled" | "false") => Some(false),
        _ => None,
    }
}

fn agent(
    report: &mut Report,
    host: &mut impl Host,
    local: &Local<'_>,
    job: &Job,
    domain: &str,
    processes: &[Process],
) {
    let name = "Automatic start";
    let Some(home) = local.home else {
        report.add(
            name,
            Verdict::Unknown,
            "Home directory unavailable",
            SESSION,
        );
        return;
    };
    let path = format!("{home}/Library/LaunchAgents/{LABEL}.plist");
    let configured = match host.canonical(&path) {
        Ok(_) => true,
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(_) => {
            report.add(
                name,
                Verdict::Unknown,
                "LaunchAgent plist is unreadable",
                SESSION,
            );
            return;
        }
    };
    if !configured {
        match job {
            Job::Absent => report.add(name, Verdict::Info, "LaunchAgent is not configured", ""),
            _ => report.add(
                name,
                Verdict::Unknown,
                "LaunchAgent plist is absent but job state is unresolved",
                SESSION,
            ),
        }
        return;
    }
    let command = host.command(
        "/usr/bin/plutil",
        &["-extract", "ProgramArguments.0", "raw", "-o", "-", &path],
        None,
    );
    let program = match command {
        Ok(result) if result.code == Some(0) && result.stdout.trim_end().starts_with('/') => {
            match host.canonical(result.stdout.trim_end()) {
                Ok(program) => program,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    report.add(
                        name,
                        Verdict::Fail,
                        "Configured LaunchAgent executable is missing",
                        REPAIR,
                    );
                    return;
                }
                Err(_) => {
                    report.add(
                        name,
                        Verdict::Unknown,
                        "Configured LaunchAgent executable is unreadable",
                        SESSION,
                    );
                    return;
                }
            }
        }
        _ => {
            report.add(
                name,
                Verdict::Unknown,
                "LaunchAgent plist has no readable executable path",
                REPAIR,
            );
            return;
        }
    };
    match (job, disabled(host, domain)) {
        (_, Some(true)) => report.add(name, Verdict::Fail, "LaunchAgent is disabled",
            "Enable the login item in System Settings, then rerun the installer with the original prefix."),
        (Job::Absent | Job::Stopped, _) =>
            report.add(name, Verdict::Fail, "Configured LaunchAgent is unloaded or stopped", REPAIR),
        (Job::Running(pid), Some(false)) => {
            let executable = host.executable(*pid);
            let companion_path = |path: &str| {
                local.invoked == Some(path)
                    || Path::new(path).file_name().is_some_and(|name| name == "busymon-companion")
            };
            if !companion_path(&program) || executable.as_deref().is_ok_and(|path| !companion_path(path)) {
                report.add(name, Verdict::Fail, format!("GUI job PID {pid} does not run the configured companion"), REPAIR);
            } else if executable.as_deref().is_ok_and(|path| path == program.as_str())
                && processes.iter().any(|process| process.pid == *pid && process.path == program)
            {
                report.add(name, Verdict::Pass, format!("GUI job PID {pid} is running the configured companion"), "");
            } else {
                report.add(name, Verdict::Unknown, format!("Could not identify the companion service for GUI job PID {pid}"), SESSION);
            }
        }
        _ => report.add(name, Verdict::Unknown, "GUI job or login-item state is inconclusive", SESSION),
    }
}

struct Process {
    pid: u32,
    path: String,
}

fn pids(host: &mut impl Host, uid: u32) -> Option<Vec<u32>> {
    let result = host
        .command(
            "/bin/ps",
            &["-x", "-U", &uid.to_string(), "-o", "pid="],
            None,
        )
        .ok()?;
    if result.code != Some(0) || !result.stderr.is_empty() || result.stdout.trim().is_empty() {
        return None;
    }
    result
        .stdout
        .split_whitespace()
        .map(|pid| pid.parse().ok())
        .collect()
}

fn processes(host: &mut impl Host, local: &Local<'_>) -> (Vec<Process>, Option<String>) {
    let mut processes = Vec::new();
    let Some(pids) = pids(host, local.uid) else {
        return (processes, Some("Could not list same-user processes".into()));
    };
    let mut incomplete = local
        .invoked
        .is_none()
        .then(|| "Could not identify the running doctor executable".into());
    for pid in pids.into_iter().filter(|&pid| pid != local.pid) {
        let path = match host.executable(pid) {
            Ok(path) => path,
            Err(error) if error.raw_os_error() == Some(libc::ESRCH) => continue,
            Err(_) => {
                incomplete.get_or_insert_with(|| {
                    format!("Could not read the executable path for same-user PID {pid}")
                });
                continue;
            }
        };
        let invoked = local.invoked == Some(path.as_str());
        if !invoked
            && Path::new(&path).file_name().and_then(|name| name.to_str())
                != Some("busymon-companion")
        {
            continue;
        }
        match host.arguments(pid) {
            Ok(args) => match args.as_slice() {
                [_] if invoked => processes.push(Process { pid, path }),
                [_, flag, _] if invoked && flag == "--synthetic" => {
                    processes.push(Process { pid, path })
                }
                [_, command] if command == "doctor" => {}
                _ => {
                    incomplete.get_or_insert_with(|| {
                        format!("Could not verify the companion invocation for PID {pid}")
                    });
                }
            },
            Err(error) if error.raw_os_error() == Some(libc::ESRCH) => {}
            Err(_) => {
                incomplete.get_or_insert_with(|| {
                    format!("Could not read the companion arguments for PID {pid}")
                });
            }
        }
    }
    (processes, incomplete)
}

struct Socket<'a> {
    pid: u32,
    uid: u32,
    name: &'a str,
}

fn sockets(output: &Capture) -> Option<Vec<Socket<'_>>> {
    if !output.stderr.is_empty() {
        return None;
    }
    if output.code == Some(1) && output.stdout.is_empty() {
        return Some(Vec::new());
    }
    if output.code != Some(0) || output.stdout.trim().is_empty() {
        return None;
    }
    let (mut pid, mut uid) = (None, None);
    let mut sockets = Vec::new();
    for line in output.stdout.lines() {
        if let Some(value) = line.strip_prefix('p') {
            pid = value.parse::<u32>().ok();
            uid = None;
        } else if let Some(value) = line.strip_prefix('u') {
            uid = value.parse::<u32>().ok();
        } else if let Some(name) = line.strip_prefix('n') {
            sockets.push(Socket {
                pid: pid?,
                uid: uid?,
                name,
            });
        }
    }
    (!sockets.is_empty()).then_some(sockets)
}

pub(super) struct Listener {
    pub pid: u32,
    pub path: String,
}

pub(super) fn inspect(
    report: &mut Report,
    host: &mut impl Host,
    local: &Local<'_>,
) -> Option<Listener> {
    let domain = format!("gui/{}", local.uid);
    let job = job(host, &domain);
    let (processes, incomplete) = processes(host, local);
    agent(report, host, local, &job, &domain, &processes);
    let selector = format!("-i4TCP:{PORT}");
    let output = host.command(
        LSOF,
        &["-nP", "-a", &selector, "-sTCP:LISTEN", "-Fpun"],
        Some(Duration::from_secs(1)),
    );
    let endpoint = format!("{HOST}:{PORT}");
    // Only an IPv4 wildcard can compete with the exact USB listener.
    let wildcard = format!("*:{PORT}");
    let candidates = output.as_ref().ok().and_then(sockets).map(|sockets| {
        sockets
            .into_iter()
            .filter(|socket| socket.name == endpoint || socket.name == wildcard)
            .collect::<Vec<_>>()
    });
    let name = "Companion process";
    match (processes.as_slice(), incomplete) {
        ([_, _, ..], _) => {
            let pids: Vec<_> = processes
                .iter()
                .map(|process| process.pid.to_string())
                .collect();
            report.add(
                name,
                Verdict::Fail,
                format!("Multiple matching service PIDs: {}", pids.join(", ")),
                "Stop the extra companion services and rerun doctor.",
            );
        }
        ([process], None) => report.add(
            name,
            Verdict::Pass,
            format!("Matching service PID(s): {}", process.pid),
            "",
        ),
        ([], None) if matches!(candidates.as_deref(), Some([])) => report.add(
            name,
            Verdict::Fail,
            "No same-user companion service is running",
            MANUAL,
        ),
        (_, incomplete) => report.add(
            name,
            Verdict::Unknown,
            incomplete.unwrap_or_else(|| {
                "Could not identify the companion from the USB listener query".into()
            }),
            "Check whether the installed companion is running in Activity Monitor.",
        ),
    }

    let name = "USB listener";
    let socket = match candidates.as_deref() {
        Some([]) => {
            report.add(
                name,
                Verdict::Fail,
                format!("No listener on {endpoint}"),
                BIND,
            );
            return None;
        }
        Some([socket]) => socket,
        _ => {
            report.add(
                name,
                Verdict::Unknown,
                "Socket query could not verify a single USB listener",
                BIND,
            );
            return None;
        }
    };
    let executable = host.executable(socket.pid).ok();
    let process = processes.iter().find(|process| process.pid == socket.pid);
    if socket.name == endpoint
        && socket.uid == local.uid
        && let Some(process) = process
        && executable.as_deref() == Some(process.path.as_str())
    {
        let launch = match job {
            Job::Running(pid) if pid == socket.pid => "GUI",
            Job::Running(_) | Job::Absent | Job::Stopped => "Manual",
            Job::Unknown => "Verified",
        };
        report.add(
            name,
            Verdict::Pass,
            format!(
                "{launch} listener on {endpoint}, PID {}, UID {}, executable {}",
                socket.pid, socket.uid, process.path
            ),
            "",
        );
        return Some(Listener {
            pid: socket.pid,
            path: process.path.clone(),
        });
    }
    report.add(
        name,
        Verdict::Unknown,
        format!(
            "Listener {} has PID {}, UID {}, executable {}",
            socket.name,
            socket.pid,
            socket.uid,
            executable.as_deref().unwrap_or("unknown")
        ),
        "Inspect the process using the port before starting another companion.",
    );
    None
}

fn policy(host: &mut impl Host, flag: &str, app: Option<&str>) -> Option<String> {
    let args: Vec<_> = std::iter::once(flag).chain(app).collect();
    let result = host
        .command(
            "/usr/libexec/ApplicationFirewall/socketfilterfw",
            &args,
            None,
        )
        .ok()?;
    (result.code == Some(0) && result.stderr.is_empty()).then_some(result.stdout)
}

fn listed_allow(list: &str, path: &str) -> bool {
    let mut lines = list.lines().map(str::trim);
    while let Some(line) = lines.next() {
        if let Some((number, target)) = line.split_once(" : ")
            && number.parse::<usize>().is_ok()
            && target.trim() == path
        {
            return lines.next().is_some_and(|line| {
                line.trim_matches(|c: char| c == '(' || c == ')' || c.is_whitespace())
                    == "Allow incoming connections"
            });
        }
    }
    false
}

pub(super) fn firewall(report: &mut Report, host: &mut impl Host, listener: Option<&Listener>) {
    let name = "Firewall policy";
    let options = "System Settings → Network → Firewall → Options.";
    let (verdict, evidence, next) = match policy(host, "--getglobalstate", None)
        .as_deref()
        .map(str::trim)
    {
        Some(state) if state.starts_with("Firewall is disabled.") => {
            (Verdict::Pass, "Application firewall is disabled", "")
        }
        Some(state) if state.starts_with("Firewall is enabled.") => {
            match policy(host, "--getblockall", None)
                .as_deref()
                .map(|reply| reply.trim().trim_end_matches('.'))
            {
                Some(
                    "Firewall is set to block all non-essential incoming connections"
                    | "Firewall is blocking all non-essential incoming connections",
                ) => (
                    Verdict::Fail,
                    "Firewall blocks all incoming connections",
                    "Disable Block all incoming connections in System Settings → Network → Firewall → Options.",
                ),
                Some("Block all DISABLED!" | "Firewall has block all state set to disabled") => {
                    let rule = listener.and_then(|listener| {
                        let reply = policy(host, "--getappblocked", Some(&listener.path))?;
                        let reply = reply.trim().trim_end_matches('.');
                        if reply == format!("Incoming connection to {} is blocked", listener.path) {
                            return Some(false);
                        }
                        // The app query can report a default permission without an explicit rule.
                        let list = policy(host, "--listapps", None)?;
                        (reply == format!("Incoming connection to {} is permitted", listener.path)
                            && listed_allow(&list, &listener.path))
                        .then_some(true)
                    });
                    match rule {
                        Some(false) => (
                            Verdict::Fail,
                            "Firewall blocks the serving executable",
                            "Allow incoming connections for the serving companion in System Settings → Network → Firewall → Options.",
                        ),
                        Some(true) => (
                            Verdict::Pass,
                            "Firewall explicitly allows the serving executable",
                            "",
                        ),
                        None => (
                            Verdict::Unknown,
                            "No readable rule for the serving executable",
                            options,
                        ),
                    }
                }
                _ => (
                    Verdict::Unknown,
                    "Block-all policy could not be read",
                    options,
                ),
            }
        }
        _ => (
            Verdict::Unknown,
            "Firewall state could not be read",
            options,
        ),
    };
    report.add(name, verdict, evidence, next);
}

pub(super) fn inbound(
    report: &mut Report,
    host: &mut impl Host,
    local: &Local<'_>,
    listener: Option<&Listener>,
) {
    let name = "Inbound TCP";
    if let Some(listener) = listener {
        let selector = format!("-iTCP@{HOST}:{PORT}");
        let prefix = format!("{HOST}:{PORT}->{BAR}:");
        let pid = listener.pid.to_string();
        let deadline = host.time() + WINDOW;
        while host.time() < deadline {
            let next = (host.time() + INTERVAL).min(deadline);
            let output = host.command(
                LSOF,
                &[
                    "-nP",
                    "-a",
                    &selector,
                    "-p",
                    &pid,
                    "-sTCP:ESTABLISHED",
                    "-Fpun",
                ],
                Some(next.saturating_sub(host.time())),
            );
            if host.time() <= deadline
                && output
                    .as_ref()
                    .ok()
                    .and_then(sockets)
                    .is_some_and(|sockets| {
                        sockets.iter().any(|socket| {
                            socket.pid == listener.pid
                                && socket.uid == local.uid
                                && socket
                                    .name
                                    .strip_prefix(&prefix)
                                    .is_some_and(|port| port.parse::<u16>().is_ok())
                        })
                    })
                && host
                    .executable(listener.pid)
                    .as_deref()
                    .is_ok_and(|path| path == listener.path)
            {
                report.add(
                    name,
                    Verdict::Pass,
                    format!("Observed established USB connection from {BAR} to PID {pid}"),
                    "",
                );
                return;
            }
            let remaining = next.saturating_sub(host.time());
            if !remaining.is_zero() {
                host.pause(remaining);
            }
        }
    }
    report.add(name, Verdict::Unknown, "No established Bar socket was attributed to the serving companion",
        "Open BusyMon with the companion running and confirm fresh readings replace DEMO or NO MAC.");
}
