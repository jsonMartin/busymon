mod macos;
mod service;

use std::env;
use std::fmt::{Debug, Display, Write};
use std::time::Instant;

use nix::libc;
use serde::Deserialize;

use crate::usb::{Link, LinkError, SystemUsb, UsbProbe, get_json};
use macos::{Host, SystemHost};
use service::{Listener, Local};

const APP: &str = "io.github.jsonmartin.busymon";
const CATALOG_API: &str = "27.12.0";
const INVENTORY_LIMIT: usize = 128 * 1024;
const VERSION_LIMIT: usize = 4096;
const LIVE: &str = "Open BusyMon and confirm fresh live readings.";
const APPS: &str = "Check Apps mode or the Apps tab at http://10.0.4.20 once USB is reachable.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Verdict {
    Info,
    Pass,
    Unknown,
    Fail,
}

#[derive(Default)]
struct Report {
    lines: String,
    worst: Option<Verdict>,
}

impl Report {
    fn add(&mut self, name: &str, verdict: Verdict, evidence: impl Display, next: &str) {
        let label = match verdict {
            Verdict::Info => "INFO",
            Verdict::Pass => "PASS",
            Verdict::Unknown => "UNKNOWN",
            Verdict::Fail => "FAIL",
        };
        writeln!(self.lines, "{label} {name}: {evidence}").unwrap();
        if !next.is_empty() {
            writeln!(self.lines, "  Next: {next}").unwrap();
        }
        self.worst = self.worst.max(Some(verdict));
    }

    fn status(&self) -> i32 {
        match self.worst {
            Some(Verdict::Fail) => 1,
            Some(Verdict::Unknown) => 2,
            _ => 0,
        }
    }
}

#[derive(Deserialize)]
struct AppInfo {
    id: String,
    version: Option<String>,
    api_version: Option<String>,
}

#[derive(Deserialize)]
struct Inventory {
    apps: Vec<AppInfo>,
}

#[derive(Deserialize)]
struct VersionInfo {
    api_semver: String,
}

fn version(value: &str) -> Option<[u64; 3]> {
    let mut parts = value.split('.');
    let mut result = [0; 3];
    for number in &mut result {
        let part = parts.next()?;
        if part.is_empty()
            || !part.bytes().all(|byte| byte.is_ascii_digit())
            || part.len() > 1 && part.starts_with('0')
        {
            return None;
        }
        *number = part.parse().ok()?;
    }
    parts.next().is_none().then_some(result)
}

fn bar(report: &mut Report, probe: &mut impl UsbProbe) -> Option<Link> {
    match probe.local_link().and_then(|link| {
        link.verify_bar_with(probe)?;
        Ok(link)
    }) {
        Ok(link) => {
            report.add(
                "USB identity",
                Verdict::Pass,
                "Verified USB transport and matching interface MAC",
                "",
            );
            Some(link)
        }
        Err(error) => {
            let (verdict, next) = match error {
                LinkError::Absent(_) => (
                    Verdict::Fail,
                    "Connect the Bar with a USB data cable and rerun.",
                ),
                LinkError::Mismatch(_) => (
                    Verdict::Fail,
                    "Check which device is using the USB link, disconnect competing adapters, and rerun.",
                ),
                LinkError::Ambiguous => {
                    (Verdict::Unknown, "Disconnect competing adapters and rerun.")
                }
                LinkError::Unknown(_) => (Verdict::Unknown, "Reseat the USB data cable and rerun."),
            };
            report.add("USB identity", verdict, error, next);
            None
        }
    }
}

fn read_inventory(probe: &mut impl UsbProbe, link: &Link) -> Option<Option<AppInfo>> {
    let inventory: Inventory = get_json(probe, link, "/api/apps/list", INVENTORY_LIMIT).ok()?;
    if inventory
        .apps
        .iter()
        .any(|app| app.id.is_empty() || app.id.chars().any(char::is_whitespace))
    {
        return None;
    }
    let mut matches = inventory.apps.into_iter().filter(|app| app.id == APP);
    let app = matches.next();
    matches.next().is_none().then_some(app)
}

fn app_and_versions(
    report: &mut Report,
    probe: &mut impl UsbProbe,
    link: Option<&Link>,
    listener: Option<&Listener>,
) {
    let (app, firmware) = if let Some(link) = link {
        (
            read_inventory(probe, link),
            get_json::<VersionInfo>(probe, link, "/api/version", VERSION_LIMIT).ok(),
        )
    } else {
        (None, None)
    };
    let found = app.as_ref().and_then(Option::as_ref);
    let installed_minimum = found.and_then(|app| app.api_version.as_deref());
    let minimum = if matches!(app, Some(None)) {
        Some(CATALOG_API)
    } else {
        installed_minimum
    };
    let api = firmware.as_ref().map(|reply| reply.api_semver.as_str());
    let compatible = api
        .and_then(version)
        .zip(minimum.and_then(version))
        .map(|(api, min)| api >= min);
    match compatible {
        Some(false) => report.add(
            "Firmware API",
            Verdict::Fail,
            format!(
                "Reported API {} is below minimum {}",
                api.unwrap(),
                minimum.unwrap()
            ),
            "Update Bar firmware before installing or running the Bar app.",
        ),
        Some(true) => report.add(
            "Firmware API",
            Verdict::Pass,
            format!(
                "Reported API {} meets minimum {}",
                api.unwrap(),
                minimum.unwrap()
            ),
            "",
        ),
        None => report.add(
            "Firmware API",
            Verdict::Unknown,
            "API version or required minimum is inconclusive",
            "Check the Bar firmware and app requirements, then rerun.",
        ),
    }
    match &app {
        Some(Some(app)) => report.add(
            "Bar app",
            Verdict::Pass,
            format!(
                "BusyMon installed, version {}, minimum API {}",
                app.version
                    .as_deref()
                    .filter(|value| version(value).is_some())
                    .unwrap_or("unknown"),
                app.api_version
                    .as_deref()
                    .filter(|value| version(value).is_some())
                    .unwrap_or("unknown")
            ),
            "",
        ),
        Some(None) => report.add(
            "Bar app",
            Verdict::Fail,
            "BusyMon is absent from the verified app inventory",
            if compatible == Some(false) {
                "After updating firmware, install BusyMon from the BUSY Bar Apps Catalog."
            } else {
                "Install BusyMon from the BUSY Bar Apps Catalog."
            },
        ),
        None => report.add(
            "Bar app",
            Verdict::Unknown,
            "App inventory could not be verified",
            APPS,
        ),
    }
    let app_version = found
        .and_then(|app| app.version.as_deref())
        .and_then(version);
    match (app_version, listener) {
        (Some(_), Some(listener)) => report.add(
            "Feed pairing",
            Verdict::Info,
            format!(
                "Serving PID {} and installed app are identified. No tested pairing is recorded.",
                listener.pid
            ),
            LIVE,
        ),
        _ => report.add(
            "Feed pairing",
            Verdict::Unknown,
            "App version or serving executable could not be identified",
            LIVE,
        ),
    }
}

fn diagnose(host: &mut impl Host, probe: &mut impl UsbProbe, local: Local<'_>) -> Report {
    let mut report = Report::default();
    match local.invoked {
        Some(path) => report.add(
            "Invoked companion",
            Verdict::Info,
            format!("Build {} at {path}", env!("CARGO_PKG_VERSION")),
            "",
        ),
        None => report.add(
            "Invoked companion",
            Verdict::Unknown,
            "Executable path could not be resolved",
            "Run doctor from the installed companion by its full path.",
        ),
    }
    let listener = service::inspect(&mut report, host, &local);
    let link = bar(&mut report, probe);
    app_and_versions(&mut report, probe, link.as_ref(), listener.as_ref());
    service::firewall(&mut report, host, listener.as_ref());
    service::inbound(
        &mut report,
        host,
        &local,
        if link.is_some() {
            listener.as_ref()
        } else {
            None
        },
    );
    report
}

pub(crate) fn run() -> i32 {
    let home = env::var("HOME").ok();
    let invoked = env::current_exe().and_then(|path| path.canonicalize()).ok();
    let report = diagnose(
        &mut SystemHost(Instant::now()),
        &mut SystemUsb,
        Local {
            home: home.as_deref(),
            invoked: invoked.as_deref().and_then(|path| path.to_str()),
            pid: std::process::id(),
            // Reading the current UID requires no privileges and takes no pointers.
            uid: unsafe { libc::geteuid() },
        },
    );
    print!("{}", report.lines);
    report.status()
}

#[cfg(test)]
mod tests;
