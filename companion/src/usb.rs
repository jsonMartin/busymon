use std::error::Error;
use std::net::Ipv4Addr;
use std::process::Command;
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

pub fn local_link() -> Result<Link, Box<dyn Error>> {
    let mut matches = getifaddrs()?.filter(|entry| {
        entry
            .address
            .and_then(|addr| addr.as_sockaddr_in().map(|ip| ip.ip()))
            == Some(HOST)
    });
    let entry = matches.next().ok_or("USB host address is unavailable")?;
    if matches.next().is_some() {
        return Err("USB host address is ambiguous".into());
    }
    if !entry
        .flags
        .contains(InterfaceFlags::IFF_UP | InterfaceFlags::IFF_RUNNING)
        || entry
            .netmask
            .and_then(|addr| addr.as_sockaddr_in().map(|ip| ip.ip()))
            != Some(MASK)
    {
        return Err("USB host interface is unavailable or has the wrong netmask".into());
    }
    Ok(Link {
        index: if_nametoindex(entry.interface_name.as_str())?,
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

    pub fn verify_bar(&self) -> Result<(), Box<dyn Error>> {
        let transport: Transport = self.get("/api/transport")?;
        if transport.kind != "usb" {
            return Err("Bar did not report USB transport".into());
        }
        let device: Device = self.get("/api/status/device")?;
        if !self.interface_mac()?.eq_ignore_ascii_case(&device.usb_mac) {
            return Err("Bar USB MAC differs from the host interface MAC".into());
        }
        self.confirm_local()
    }

    fn interface_mac(&self) -> Result<String, Box<dyn Error>> {
        // macOS can redact the hardware address returned by getifaddrs to this process.
        let output = Command::new("/usr/sbin/networksetup")
            .args(["-getmacaddress", &self.name])
            .output()?;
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

    fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, Box<dyn Error>> {
        let url = format!("http://{BAR}{path}");
        let mut request = Easy::new();
        request.url(&url)?;
        request.interface(&format!("if!{}", self.name))?;
        request.noproxy("*")?;
        request.follow_location(false)?;
        request.timeout(PROBE_TIMEOUT)?;
        request.max_filesize(MAX_RESPONSE_SIZE as u64)?;
        let mut body = Vec::new();
        {
            let mut transfer = request.transfer();
            transfer.write_function(|chunk| {
                if body.len() + chunk.len() > MAX_RESPONSE_SIZE {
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
        serde_json::from_slice(&body)
            .map_err(|_| format!("Bar probe had an invalid response for {path}").into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires the BUSY Bar connected via USB"]
    fn verifies_physical_bar_without_binding() {
        let link = local_link().expect("find 10.0.4.21/24");
        link.verify_bar()
            .expect("verify USB transport and matching MAC");
        println!("Verified the BUSY Bar on {}", link.name);
    }
}
