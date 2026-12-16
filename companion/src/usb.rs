use std::error::Error;
use std::fmt;
use std::net::Ipv4Addr;
use std::process::{Command, Output};
use std::time::Duration;

use curl::easy::Easy;
use nix::ifaddrs::getifaddrs;
use nix::net::if_::{InterfaceFlags, if_nametoindex};
use serde::Deserialize;
use serde::de::DeserializeOwned;

pub const HOST: Ipv4Addr = Ipv4Addr::new(10, 0, 4, 21);
pub const BAR: Ipv4Addr = Ipv4Addr::new(10, 0, 4, 20);
const MASK: Ipv4Addr = Ipv4Addr::new(255, 255, 255, 0);
const PROBE_TIMEOUT: Duration = Duration::from_millis(750);
const MAX_RESPONSE_SIZE: usize = 4096;

#[derive(Debug, PartialEq)]
pub struct Link {
    name: String,
    index: u32,
}

#[derive(Debug)]
pub enum LinkError {
    Absent(&'static str),
    Ambiguous,
    Mismatch(&'static str),
    Unknown(Box<dyn Error>),
}

impl fmt::Display for LinkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Absent(message) | Self::Mismatch(message) => f.write_str(message),
            Self::Ambiguous => f.write_str("USB host address is ambiguous"),
            Self::Unknown(error) => error.fmt(f),
        }
    }
}

impl Error for LinkError {}

pub fn local_link() -> Result<Link, LinkError> {
    let mut matches = getifaddrs()
        .map_err(|error| LinkError::Unknown(error.into()))?
        .filter(|entry| {
            entry
                .address
                .and_then(|addr| addr.as_sockaddr_in().map(|ip| ip.ip()))
                == Some(HOST)
        });
    let entry = matches
        .next()
        .ok_or(LinkError::Absent("USB host address is unavailable"))?;
    if matches.next().is_some() {
        return Err(LinkError::Ambiguous);
    }
    if !entry
        .flags
        .contains(InterfaceFlags::IFF_UP | InterfaceFlags::IFF_RUNNING)
        || entry
            .netmask
            .and_then(|addr| addr.as_sockaddr_in().map(|ip| ip.ip()))
            != Some(MASK)
    {
        return Err(LinkError::Absent(
            "USB host interface is unavailable or has the wrong netmask",
        ));
    }
    Ok(Link {
        index: if_nametoindex(entry.interface_name.as_str())
            .map_err(|error| LinkError::Unknown(error.into()))?,
        name: entry.interface_name,
    })
}

#[derive(Deserialize)]
struct Transport {
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
struct Device {
    usb_mac: String,
}

impl Link {
    pub fn confirm_local(&self) -> Result<(), Box<dyn Error>> {
        if local_link()? != *self {
            return Err("USB host interface changed".into());
        }
        Ok(())
    }

    pub fn verify_bar(&self) -> Result<(), LinkError> {
        self.verify_bar_with(&mut SystemUsb)
    }

    pub(crate) fn verify_bar_with(&self, probe: &mut impl UsbProbe) -> Result<(), LinkError> {
        let transport: Transport = get_json(probe, self, "/api/transport", MAX_RESPONSE_SIZE)?;
        match transport.kind.as_str() {
            "usb" => {}
            "wifi" => return Err(LinkError::Mismatch("Bar did not report USB transport")),
            _ => {
                return Err(LinkError::Unknown(
                    "Bar returned an unrecognized transport".into(),
                ));
            }
        }
        let device: Device = get_json(probe, self, "/api/status/device", MAX_RESPONSE_SIZE)?;
        let bar_mac = verified_mac(&device.usb_mac)?;
        let host_mac = verified_mac(&probe.interface_mac(self).map_err(LinkError::Unknown)?)?;
        if host_mac != bar_mac {
            return Err(LinkError::Mismatch(
                "Bar USB MAC differs from the host interface MAC",
            ));
        }
        if probe.local_link()? != *self {
            return Err(LinkError::Unknown("USB host interface changed".into()));
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn fixture() -> Self {
        Self {
            name: "en0".into(),
            index: 1,
        }
    }

    fn interface_mac_with(
        &self,
        run: impl FnOnce(&mut Command) -> std::io::Result<Output>,
    ) -> Result<String, Box<dyn Error>> {
        // macOS can redact the hardware address returned by getifaddrs to this process.
        let output =
            run(Command::new("/usr/sbin/networksetup").args(["-getmacaddress", &self.name]))?;
        if !output.status.success() {
            return Err("Cannot inspect the USB interface MAC".into());
        }
        let status = std::str::from_utf8(&output.stdout)?;
        let device = format!(" (Device: {})", self.name);
        let mac = status.lines().find_map(|line| {
            line.trim()
                .strip_prefix("Ethernet Address: ")?
                .strip_suffix(&device)
        });
        match mac {
            Some(mac) if mac != "02:00:00:00:00:00" => Ok(mac.to_owned()),
            _ => Err("USB interface MAC is unavailable".into()),
        }
    }

    fn get(&self, path: &str, limit: usize, mut request: Easy) -> Result<Vec<u8>, Box<dyn Error>> {
        let url = format!("http://{BAR}{path}");
        request.url(&url)?;
        request.interface(&format!("if!{}", self.name))?;
        request.noproxy("*")?;
        request.follow_location(false)?;
        request.timeout(PROBE_TIMEOUT)?;
        request.max_filesize(limit as u64)?;
        let mut body = Vec::new();
        {
            let mut transfer = request.transfer();
            transfer.write_function(|chunk| {
                if body.len() + chunk.len() > limit {
                    return Ok(0);
                }
                body.extend_from_slice(chunk);
                Ok(chunk.len())
            })?;
            transfer
                .perform()
                .map_err(|_| format!("Bar probe failed for {path}"))?;
        }
        if request.response_code()? != 200 {
            return Err(format!("Bar probe did not return 200 for {path}").into());
        }
        Ok(body)
    }
}

fn verified_mac(value: &str) -> Result<[u8; 6], LinkError> {
    let invalid = || LinkError::Unknown("USB identity contained an invalid MAC address".into());
    let mut fields = value.split(':');
    let mut address = [0; 6];
    for octet in &mut address {
        let field = fields
            .next()
            .filter(|part| part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .ok_or_else(invalid)?;
        *octet = u8::from_str_radix(field, 16).map_err(|_| invalid())?;
    }
    if fields.next().is_some() {
        return Err(invalid());
    }
    Ok(address)
}

pub(crate) trait UsbProbe {
    fn local_link(&mut self) -> Result<Link, LinkError>;
    fn interface_mac(&mut self, link: &Link) -> Result<String, Box<dyn Error>>;
    fn get(&mut self, link: &Link, path: &str, limit: usize) -> Result<Vec<u8>, Box<dyn Error>>;
}

pub(crate) struct SystemUsb;

impl UsbProbe for SystemUsb {
    fn local_link(&mut self) -> Result<Link, LinkError> {
        local_link()
    }

    fn interface_mac(&mut self, link: &Link) -> Result<String, Box<dyn Error>> {
        link.interface_mac_with(Command::output)
    }

    fn get(&mut self, link: &Link, path: &str, limit: usize) -> Result<Vec<u8>, Box<dyn Error>> {
        link.get(path, limit, Easy::new())
    }
}

pub(crate) fn get_json<T: DeserializeOwned>(
    probe: &mut impl UsbProbe,
    link: &Link,
    path: &str,
    limit: usize,
) -> Result<T, LinkError> {
    let body = probe.get(link, path, limit).map_err(LinkError::Unknown)?;
    if body.len() > limit {
        return Err(LinkError::Unknown(
            format!("Bar response is too large for {path}").into(),
        ));
    }
    serde_json::from_slice(&body).map_err(|_| {
        LinkError::Unknown(format!("Bar probe had an invalid response for {path}").into())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_get_checks_status_and_bounds_declared_and_streamed_responses() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        use std::thread;

        let probe = |response: &'static [u8]| {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let mut targets = curl::easy::List::new();
            targets.append(&format!("::{addr}")).unwrap();
            let mut request = Easy::new();
            request.connect_to(targets).unwrap();
            let link = Link {
                name: "lo0".into(),
                index: 1,
            };
            let server = thread::spawn(move || {
                listener.set_nonblocking(true).unwrap();
                let deadline = std::time::Instant::now() + PROBE_TIMEOUT;
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            assert!(std::time::Instant::now() < deadline, "no loopback probe");
                            thread::sleep(Duration::from_millis(1));
                        }
                        Err(e) => panic!("{e}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(PROBE_TIMEOUT)).unwrap();
                let mut lines = BufReader::new(&stream).lines().map(Result::unwrap);
                assert_eq!(lines.next().unwrap(), "GET /api/transport HTTP/1.1");
                let headers: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
                assert!(headers.contains(&format!("Host: {BAR}")));
                stream.write_all(response).unwrap();
            });
            let result = link.get("/api/transport", 4, request);
            server.join().unwrap();
            result
        };
        assert_eq!(
            probe(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nbody").unwrap(),
            b"body"
        );
        assert!(
            probe(b"HTTP/1.1 302 Found\r\nLocation: /other\r\nContent-Length: 0\r\n\r\n").is_err()
        );
        assert!(probe(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nlarge").is_err());
        assert!(probe(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n").is_err());
    }

    #[test]
    fn networksetup_requires_success_and_an_unredacted_address_for_this_device() {
        use std::os::unix::process::ExitStatusExt;

        let link = Link::fixture();
        let read = |code, stdout: &[u8]| {
            link.interface_mac_with(|cmd| {
                assert_eq!(cmd.get_program(), "/usr/sbin/networksetup");
                assert!(cmd.get_args().eq(["-getmacaddress", "en0"]));
                Ok(Output {
                    status: std::process::ExitStatus::from_raw(code << 8),
                    stdout: stdout.to_vec(),
                    stderr: Vec::new(),
                })
            })
        };
        let valid = b"Ethernet Address: 02:00:00:00:00:01 (Device: en0)\n";
        assert_eq!(read(0, valid).unwrap(), "02:00:00:00:00:01");
        assert!(read(1, valid).is_err());
        assert!(read(0, b"Ethernet Address: 02:00:00:00:00:00 (Device: en0)").is_err());
        assert!(read(0, b"Ethernet Address: 02:00:00:00:00:01 (Device: en1)").is_err());
        assert!(read(0, b"\xff").is_err());
        assert!(
            link.interface_mac_with(|_| Err(std::io::ErrorKind::NotFound.into()))
                .is_err()
        );
    }

    #[test]
    #[ignore = "requires the BUSY Bar connected via USB"]
    fn verifies_physical_bar_without_binding() {
        let link = local_link().expect("find 10.0.4.21/24");
        link.verify_bar()
            .expect("verify USB transport and matching MAC");
        println!("Verified the BUSY Bar on {}", link.name);
    }
}
