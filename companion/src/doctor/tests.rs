use super::*;
use crate::dispatch;
use crate::usb::{BAR, HOST};
use macos::Capture;
use std::error::Error;
use std::io;
use std::time::{Duration, Instant};

const HOME: &str = "/fixture/home";
const BIN: &str = "/fixture/install & test/bin/busymon-companion";
const OTHER: &str = "/fixture/other/bin/busymon-companion";
const LABEL: &str = "io.github.jsonmartin.busymon-companion";
const FW: &str = "/usr/libexec/ApplicationFirewall/socketfilterfw";

struct Os {
    plist: bool,
    gui: &'static str,
    target: &'static str,
    target_missing: bool,
    disabled: bool,
    processes: Vec<(u32, &'static str, Vec<&'static str>)>,
    unreadable_executable: Option<u32>,
    listener: Option<(u32, u32)>,
    listener_host: &'static str,
    ipv6_wildcard: bool,
    inbound: Option<(u32, u32)>,
    first_empty: bool,
    policy: &'static str,
    queried: Vec<(String, Vec<String>)>,
    observation_times: Vec<Duration>,
    elapsed: Duration,
}

impl Default for Os {
    fn default() -> Self {
        Self {
            plist: true,
            gui: "state = running\npid = 77",
            target: BIN,
            target_missing: false,
            disabled: false,
            processes: vec![(15, BIN, vec![BIN, "doctor"]), (77, BIN, vec![BIN])],
            unreadable_executable: None,
            listener: Some((77, 501)),
            listener_host: "10.0.4.21",
            ipv6_wildcard: false,
            inbound: Some((77, 501)),
            first_empty: false,
            policy: "allow",
            queried: Vec::new(),
            observation_times: Vec::new(),
            elapsed: Duration::ZERO,
        }
    }
}

fn capture(stdout: impl Into<String>) -> Capture {
    Capture {
        code: Some(0),
        stdout: stdout.into(),
        stderr: String::new(),
    }
}

fn no_socket() -> Capture {
    Capture {
        code: Some(1),
        ..capture("")
    }
}

fn socket(pid: u32, uid: u32, name: &str) -> Capture {
    capture(format!("p{pid}\nu{uid}\nf11\nn{name}\n"))
}

impl Host for Os {
    fn command(
        &mut self,
        path: &str,
        args: &[&str],
        timeout: Option<Duration>,
    ) -> io::Result<Capture> {
        self.queried
            .push((path.into(), args.iter().map(|arg| (*arg).into()).collect()));
        let result = match (path, args) {
            ("/bin/launchctl", ["print", service]) if *service == format!("gui/501/{LABEL}") => {
                match self.gui {
                    "timed out" => return Err(io::ErrorKind::TimedOut.into()),
                    "absent" => Capture {
                        code: Some(113),
                        stderr: format!(
                            "Could not find service \"{LABEL}\" in domain for user gui: 501"
                        ),
                        ..capture("")
                    },
                    "unavailable" => Capture {
                        code: Some(1),
                        stderr: "Could not find domain".into(),
                        ..capture("")
                    },
                    state => capture(state),
                }
            }
            ("/bin/launchctl", ["print-disabled", "gui/501"]) => capture(format!(
                "disabled services = {{\n \"{LABEL}\" => {}\n}}",
                if self.disabled { "disabled" } else { "enabled" }
            )),
            ("/usr/bin/plutil", ["-extract", "ProgramArguments.0", "raw", "-o", "-", plist])
                if *plist == format!("{HOME}/Library/LaunchAgents/{LABEL}.plist") =>
            {
                capture(format!("{}\n", self.target))
            }
            ("/bin/ps", ["-x", "-U", "501", "-o", "pid="]) => capture(
                self.processes
                    .iter()
                    .map(|(pid, ..)| pid.to_string())
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            (
                "/usr/sbin/lsof",
                [
                    "-nP",
                    "-a",
                    selector @ ("-iTCP:47210" | "-i4TCP:47210"),
                    "-sTCP:LISTEN",
                    "-Fpun",
                ],
            ) => {
                assert_eq!(timeout, Some(Duration::from_secs(1)));
                let mut result = self.listener.map_or_else(no_socket, |(pid, uid)| {
                    socket(pid, uid, &format!("{}:47210", self.listener_host))
                });
                if self.ipv6_wildcard && *selector == "-iTCP:47210" {
                    result.code = Some(0);
                    result.stdout.push_str("p81\nu501\nf12\nn*:47210\n");
                }
                result
            }
            (
                "/usr/sbin/lsof",
                [
                    "-nP",
                    "-a",
                    "-iTCP@10.0.4.21:47210",
                    "-p",
                    pid,
                    "-sTCP:ESTABLISHED",
                    "-Fpun",
                ],
            ) => {
                assert_eq!(pid.parse::<u32>().ok(), self.listener.map(|(pid, _)| pid));
                assert_eq!(timeout, Some(Duration::from_millis(100)));
                self.observation_times.push(self.time());
                if self.first_empty && self.observation_times.len() == 1 {
                    no_socket()
                } else {
                    self.inbound.map_or_else(no_socket, |(pid, uid)| {
                        socket(pid, uid, &format!("{HOST}:47210->{BAR}:50123"))
                    })
                }
            }
            (FW, ["--getglobalstate"]) if self.policy == "off" => {
                capture("Firewall is disabled. (State = 0)")
            }
            (FW, ["--getglobalstate"]) => capture("Firewall is enabled. (State = 1)"),
            (FW, ["--getblockall"]) if self.policy == "all" => {
                capture("Firewall is set to block all non-essential incoming connections")
            }
            (FW, ["--getblockall"]) => capture("Block all DISABLED!"),
            (FW, ["--getappblocked", path]) => {
                assert_eq!(*path, self.target);
                capture(format!(
                    "Incoming connection to {path} is {}.",
                    if self.policy == "block" {
                        "blocked"
                    } else {
                        "permitted"
                    }
                ))
            }
            (FW, ["--listapps"]) => capture(if self.policy == "allow" {
                format!(
                    "Total number of apps = 1\n1 : {}\n ( Allow incoming connections )\n",
                    self.target
                )
            } else {
                "Total number of apps = 0".into()
            }),
            _ => panic!("Unexpected OS command: {path} {args:?}"),
        };
        Ok(result)
    }

    fn canonical(&mut self, path: &str) -> io::Result<String> {
        if !self.plist && path.ends_with(".plist") || self.target_missing && path == self.target {
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok(path.into())
    }

    fn executable(&mut self, pid: u32) -> io::Result<String> {
        if self.unreadable_executable == Some(pid) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.processes
            .iter()
            .find(|(n, ..)| *n == pid)
            .map(|(_, path, _)| (*path).into())
            .ok_or_else(|| io::Error::from_raw_os_error(libc::ESRCH))
    }

    fn arguments(&mut self, pid: u32) -> io::Result<Vec<String>> {
        self.processes
            .iter()
            .find(|(n, ..)| *n == pid)
            .map(|(_, _, args)| args.iter().map(|value| (*value).into()).collect())
            .ok_or_else(|| io::Error::from_raw_os_error(libc::ESRCH))
    }

    fn time(&self) -> Duration {
        self.elapsed
    }

    fn pause(&mut self, duration: Duration) {
        self.elapsed += duration;
    }
}

struct Wire {
    link: &'static str,
    transport: &'static [u8],
    mac: &'static str,
    inventory: Option<Vec<u8>>,
    version: &'static str,
    requests: Vec<String>,
}

impl Default for Wire {
    fn default() -> Self {
        let app =
            format!(r#"{{"apps":[{{"id":"{APP}","version":"1.0.0","api_version":"27.12.0"}}]}}"#);
        Self {
            link: "present",
            transport: br#"{"type":"usb"}"#,
            mac: "AA:BB:CC:DD:EE:FF",
            inventory: Some(app.into_bytes()),
            version: "27.16.0",
            requests: Vec::new(),
        }
    }
}

impl UsbProbe for Wire {
    fn local_link(&mut self) -> Result<Link, LinkError> {
        match self.link {
            "missing" => Err(LinkError::Absent("No USB host interface")),
            "error" => Err(LinkError::Unknown("OS query unavailable".into())),
            "ambiguous" => Err(LinkError::Ambiguous),
            "recheck failed" if !self.requests.is_empty() => Err(LinkError::Unknown(
                "USB interface could not be rechecked".into(),
            )),
            _ => Ok(Link::fixture()),
        }
    }

    fn interface_mac(&mut self, _link: &Link) -> Result<String, Box<dyn Error>> {
        match self.link {
            "host MAC unavailable" => Err("Host MAC unavailable".into()),
            "host MAC malformed" => Ok("aa:bb:cc:dd:ee".into()),
            _ => Ok("aa:bb:cc:dd:ee:ff".into()),
        }
    }

    fn get(&mut self, link: &Link, path: &str, limit: usize) -> Result<Vec<u8>, Box<dyn Error>> {
        assert_eq!(*link, Link::fixture());
        self.requests.push(path.into());
        match path {
            "/api/transport" => {
                assert_eq!(limit, 4096);
                if self.link == "Bar unreachable" {
                    Err("Bar request timed out".into())
                } else {
                    Ok(self.transport.to_vec())
                }
            }
            "/api/status/device" => {
                assert_eq!(limit, 4096);
                if self.link == "device reply malformed" {
                    Ok(br#"{"usb_mac":"#.to_vec())
                } else {
                    Ok(format!(r#"{{"usb_mac":"{}"}}"#, self.mac).into_bytes())
                }
            }
            "/api/apps/list" => {
                assert_eq!(limit, INVENTORY_LIMIT);
                self.inventory
                    .clone()
                    .ok_or_else(|| "Unsupported endpoint".into())
            }
            "/api/version" => {
                assert_eq!(limit, VERSION_LIMIT);
                Ok(format!(r#"{{"api_semver":"{}"}}"#, self.version).into_bytes())
            }
            _ => panic!("Unexpected HTTP request: {path}"),
        }
    }
}

fn verify(host: &mut Os, usb: &mut Wire, expected: i32, findings: &[&str]) -> String {
    let mut lines = String::new();
    let result = dispatch(
        &["doctor".into()],
        || {
            let report = diagnose(
                host,
                usb,
                Local {
                    home: Some(HOME),
                    invoked: Some(BIN),
                    pid: 15,
                    uid: 501,
                },
            );
            let status = report.status();
            lines = report.lines;
            status
        },
        |_| panic!("Doctor started the normal companion"),
    )
    .unwrap();
    assert_eq!(result, expected, "{lines}");
    for finding in findings {
        assert!(lines.contains(finding), "Missing {finding:?} in {lines}");
    }
    assert!(
        lines.lines().enumerate().all(|(index, line)| {
            (!line.starts_with("FAIL ") && !line.starts_with("UNKNOWN "))
                || lines
                    .lines()
                    .nth(index + 1)
                    .is_some_and(|next| next.starts_with("  Next: "))
        }),
        "{lines}"
    );
    lines
}

#[test]
fn doctor_verified_source_setup_with_late_inbound_observation() {
    let mut host = Os {
        first_empty: true,
        ..Os::default()
    };
    let mut usb = Wire::default();
    verify(
        &mut host,
        &mut usb,
        0,
        &[
            &format!(
                "INFO Invoked companion: Build {} at {BIN}",
                env!("CARGO_PKG_VERSION")
            ),
            "PASS Automatic start: GUI job PID 77",
            "PASS Companion process: Matching service PID(s): 77",
            "PASS USB listener: GUI listener",
            "PASS USB identity:",
            "PASS Bar app: BusyMon installed, version 1.0.0, minimum API 27.12.0",
            "PASS Firmware API: Reported API 27.16.0 meets minimum 27.12.0",
            "INFO Feed pairing:",
            "No tested pairing is recorded.",
            "PASS Firewall policy:",
            "PASS Inbound TCP: Observed established USB connection from 10.0.4.20 to PID 77",
        ],
    );
    assert_eq!(
        host.observation_times,
        [Duration::ZERO, Duration::from_millis(100)]
    );
    assert_eq!(
        usb.requests,
        [
            "/api/transport",
            "/api/status/device",
            "/api/apps/list",
            "/api/version"
        ]
    );
}

#[test]
fn doctor_reports_configured_stopped_disabled_missing_and_unknown_jobs() {
    for (host, status, evidence) in [
        (
            Os {
                gui: "state = not running",
                ..Os::default()
            },
            1,
            "FAIL Automatic start: Configured LaunchAgent is unloaded or stopped",
        ),
        (
            Os {
                disabled: true,
                ..Os::default()
            },
            1,
            "Enable the login item in System Settings, then rerun",
        ),
        (
            Os {
                target_missing: true,
                ..Os::default()
            },
            1,
            "Configured LaunchAgent executable is missing",
        ),
        (
            Os {
                gui: "unavailable",
                ..Os::default()
            },
            2,
            "Retry in the user's logged-in session",
        ),
        (
            Os {
                gui: "timed out",
                ..Os::default()
            },
            2,
            "UNKNOWN Automatic start:",
        ),
    ] {
        let mut host = host;
        let lines = verify(
            &mut host,
            &mut Wire::default(),
            status,
            &[evidence, "PASS USB listener:"],
        );
        assert!(!lines.contains("Start the installed busymon-companion from Terminal."));
        if host.gui == "state = not running" {
            assert!(lines.contains("PASS USB listener: Manual listener"));
        }
    }
}

#[test]
fn doctor_checks_manual_and_gui_processes_independently_of_the_socket() {
    for (gui, plist, verdict) in [
        ("state = running\npid = 77", true, "PASS Automatic start:"),
        ("absent", false, "INFO Automatic start:"),
    ] {
        let mut host = Os {
            gui,
            plist,
            listener: None,
            policy: "off",
            ..Os::default()
        };
        let lines = verify(
            &mut host,
            &mut Wire::default(),
            1,
            &[
                verdict,
                "PASS Companion process:",
                "FAIL USB listener:",
                "Check the USB connection and the companion's bind",
            ],
        );
        assert!(!lines.contains("Start the installed busymon-companion from Terminal."));
    }
    let mut host = Os {
        gui: "absent",
        plist: false,
        ..Os::default()
    };
    verify(
        &mut host,
        &mut Wire::default(),
        0,
        &[
            "INFO Automatic start:",
            "PASS USB listener: Manual listener",
        ],
    );
}

#[test]
fn doctor_ignores_its_own_pid_and_other_doctor_invocations() {
    let mut host = Os {
        plist: false,
        gui: "absent",
        listener: None,
        policy: "off",
        processes: vec![(15, BIN, vec![BIN, "doctor"])],
        ..Os::default()
    };
    for include_other in [false, true] {
        if include_other {
            host.processes.push((81, BIN, vec![BIN, "doctor"]));
        }
        verify(
            &mut host,
            &mut Wire::default(),
            1,
            &[
                "FAIL Companion process:",
                "Start the installed busymon-companion from Terminal.",
            ],
        );
    }
}

#[test]
fn doctor_reports_inconclusive_process_and_listener_ownership() {
    let mut host = Os {
        processes: vec![(15, BIN, vec![BIN, "doctor"]), (77, BIN, Vec::new())],
        ..Os::default()
    };
    let output = verify(
        &mut host,
        &mut Wire::default(),
        2,
        &[
            "UNKNOWN Companion process:",
            "UNKNOWN USB listener:",
            "UNKNOWN Feed pairing:",
        ],
    );
    assert!(!output.contains("Start the installed busymon-companion from Terminal."));
    let mut host = Os {
        processes: vec![
            (15, BIN, vec![BIN, "doctor"]),
            (77, OTHER, vec![OTHER]),
            (78, BIN, vec![BIN]),
        ],
        ..Os::default()
    };
    verify(
        &mut host,
        &mut Wire::default(),
        2,
        &[
            "UNKNOWN Companion process: Could not verify the companion invocation for PID 77",
            "UNKNOWN USB listener:",
            "UNKNOWN Feed pairing:",
        ],
    );
    assert!(host.observation_times.is_empty());
}

#[test]
fn doctor_fails_confirmed_duplicates_with_or_without_a_complete_inventory() {
    for unreadable_executable in [None, Some(81)] {
        let mut host = Os {
            processes: vec![
                (15, BIN, vec![BIN, "doctor"]),
                (77, BIN, vec![BIN]),
                (78, BIN, vec![BIN]),
                (81, "/bin/sleep", vec!["/bin/sleep"]),
            ],
            unreadable_executable,
            ..Os::default()
        };
        verify(
            &mut host,
            &mut Wire::default(),
            1,
            &[
                "FAIL Companion process: Multiple matching service PIDs: 77, 78",
                "Stop the extra companion services and rerun doctor.",
                "PASS USB listener: GUI listener",
            ],
        );
    }
}

#[test]
fn doctor_cannot_confirm_a_single_service_with_an_unreadable_process() {
    let mut host = Os {
        unreadable_executable: Some(81),
        ..Os::default()
    };
    host.processes.push((81, "/bin/sleep", vec!["/bin/sleep"]));
    verify(
        &mut host,
        &mut Wire::default(),
        2,
        &[
            "UNKNOWN Companion process: Could not read the executable path for same-user PID 81",
            "PASS USB listener: GUI listener",
        ],
    );
}

#[test]
fn doctor_names_the_unreadable_process_that_makes_inventory_inconclusive() {
    let mut host = Os {
        gui: "absent",
        plist: false,
        processes: vec![
            (15, BIN, vec![BIN, "doctor"]),
            (81, "/bin/sleep", vec!["/bin/sleep"]),
        ],
        unreadable_executable: Some(81),
        listener: None,
        ..Os::default()
    };
    let report = verify(
        &mut host,
        &mut Wire::default(),
        1,
        &["UNKNOWN Companion process: Could not read the executable path for same-user PID 81"],
    );
    assert!(!report.contains("Start the installed busymon-companion from Terminal."));
}

#[test]
fn doctor_blocks_dependent_gets_after_usb_failure_or_uncertainty() {
    let usb_transport = Wire::default().transport;
    for (link, transport, mac, status, verdict, requests) in [
        ("missing", usb_transport, "", 1, "FAIL", 0),
        ("error", usb_transport, "", 2, "UNKNOWN", 0),
        ("ambiguous", usb_transport, "", 2, "UNKNOWN", 0),
        ("present", br#"{"type":"wifi"}"#, "", 1, "FAIL", 1),
        ("present", br#"{"type":"other"}"#, "", 2, "UNKNOWN", 1),
        ("present", br#"{"type":"#, "", 2, "UNKNOWN", 1),
        ("present", usb_transport, "", 2, "UNKNOWN", 2),
        (
            "present",
            usb_transport,
            "aa:bb:cc:dd:ee:zz",
            2,
            "UNKNOWN",
            2,
        ),
        ("present", usb_transport, "12:34:56:78:9a:bc", 1, "FAIL", 2),
    ] {
        let mut usb = Wire {
            link,
            transport,
            mac,
            ..Wire::default()
        };
        let mut host = Os::default();
        verify(
            &mut host,
            &mut usb,
            status,
            &[
                &format!("{verdict} USB identity:"),
                "UNKNOWN Bar app:",
                "UNKNOWN Firmware API:",
                "UNKNOWN Inbound TCP:",
            ],
        );
        assert_eq!(usb.requests.len(), requests);
        assert!(
            !usb.requests
                .iter()
                .any(|path| matches!(path.as_str(), "/api/apps/list" | "/api/version"))
        );
        assert!(host.observation_times.is_empty());
    }
}

#[test]
fn doctor_skips_dependent_requests_after_identity_query_or_recheck_errors() {
    for (link, request_count, evidence) in [
        ("Bar unreachable", 1, "Bar request timed out"),
        (
            "device reply malformed",
            2,
            "invalid response for /api/status/device",
        ),
        ("host MAC unavailable", 2, "Host MAC unavailable"),
        ("host MAC malformed", 2, "invalid MAC address"),
        ("recheck failed", 2, "USB interface could not be rechecked"),
    ] {
        let mut host = Os::default();
        let mut usb = Wire {
            link,
            ..Wire::default()
        };
        verify(
            &mut host,
            &mut usb,
            2,
            &[
                "UNKNOWN USB identity:",
                evidence,
                "Reseat the USB data cable and rerun.",
                "UNKNOWN Bar app:",
                "UNKNOWN Firmware API:",
                "UNKNOWN Inbound TCP:",
            ],
        );
        assert_eq!(
            usb.requests,
            ["/api/transport", "/api/status/device"][..request_count]
        );
        assert!(host.observation_times.is_empty());
    }
}

#[test]
fn doctor_distinguishes_app_absence_from_bad_or_oversized_inventory() {
    for (inventory, status, evidence) in [
        (
            Some(br#"{"apps":[]}"#.to_vec()),
            1,
            "Install BusyMon from the BUSY Bar Apps Catalog.",
        ),
        (None, 2, "UNKNOWN Bar app:"),
        (Some(br#"{"apps":[{}]}"#.to_vec()), 2, "UNKNOWN Bar app:"),
        (
            Some(format!(r#"{{"apps":[{{"id":"{APP}"}},{{"id":"{APP}"}}]}}"#).into_bytes()),
            2,
            "UNKNOWN Bar app:",
        ),
        (Some(br#"{"apps":["#.to_vec()), 2, "UNKNOWN Bar app:"),
        (Some(vec![b' '; INVENTORY_LIMIT + 1]), 2, "UNKNOWN Bar app:"),
    ] {
        let mut usb = Wire {
            inventory,
            ..Wire::default()
        };
        verify(&mut Os::default(), &mut usb, status, &[evidence]);
        assert!(usb.requests.contains(&"/api/version".into()));
    }
}

#[test]
fn doctor_catalog_api_matches_the_app_manifest() {
    let manifest = serde_json::from_str::<serde_json::Value>(include_str!(
        "../../../bar/src/appmeta/manifest.json"
    ))
    .unwrap();
    assert_eq!(manifest["api_version"].as_str(), Some(CATALOG_API));
}

#[test]
fn doctor_checks_api_versions_numerically_and_prioritizes_firmware() {
    for present in [false, true] {
        let mut usb = Wire {
            version: "27.9.0",
            ..Wire::default()
        };
        if !present {
            usb.inventory = Some(br#"{"apps":[]}"#.to_vec());
        }
        verify(
            &mut Os::default(),
            &mut usb,
            1,
            &[
                "FAIL Firmware API: Reported API 27.9.0 is below minimum 27.12.0",
                "Update Bar firmware before installing or running the Bar app.",
                if present {
                    "PASS Bar app:"
                } else {
                    "After updating firmware, install BusyMon"
                },
            ],
        );
    }
    let mut usb = Wire {
        version: "unavailable",
        ..Wire::default()
    };
    verify(&mut Os::default(), &mut usb, 2, &["UNKNOWN Firmware API:"]);
    let mut usb = Wire {
        inventory: Some(
            format!(r#"{{"apps":[{{"id":"{APP}","api_version":"27.12.0"}}]}}"#).into_bytes(),
        ),
        ..Wire::default()
    };
    verify(&mut Os::default(), &mut usb, 2, &["UNKNOWN Feed pairing:"]);
}

#[test]
fn doctor_hides_malformed_installed_app_versions() {
    let mut usb = Wire {
        inventory: Some(
            format!(
                r#"{{"apps":[{{"id":"{APP}","version":"1.0.0\ninjected-version","api_version":"27.12.0\u001b[2Jinjected-api"}}]}}"#
            )
            .into_bytes(),
        ),
        ..Wire::default()
    };
    let lines = verify(
        &mut Os::default(),
        &mut usb,
        2,
        &["UNKNOWN Firmware API:", "UNKNOWN Feed pairing:"],
    );
    assert!(!lines.contains("injected-version"));
    assert!(!lines.contains("injected-api"));
    assert!(!lines.contains('\x1b'));
    assert!(lines.lines().any(|line| {
        line == "PASS Bar app: BusyMon installed, version unknown, minimum API unknown"
    }));
}

#[test]
fn doctor_reports_firewall_policy_and_inbound_socket_separately() {
    for (policy, incoming, status, verdict) in [
        (
            "off",
            Some((77, 501)),
            0,
            "PASS Firewall policy: Application firewall is disabled",
        ),
        (
            "block",
            Some((77, 501)),
            1,
            "FAIL Firewall policy: Firewall blocks the serving executable",
        ),
        (
            "all",
            Some((77, 501)),
            1,
            "FAIL Firewall policy: Firewall blocks all incoming connections",
        ),
        ("missing", Some((77, 501)), 2, "UNKNOWN Firewall policy:"),
        ("allow", None, 2, "PASS Firewall policy:"),
        ("allow", Some((91, 501)), 2, "PASS Firewall policy:"),
        ("allow", Some((77, 502)), 2, "PASS Firewall policy:"),
    ] {
        let mut host = Os {
            policy,
            inbound: incoming,
            ..Os::default()
        };
        let reachable = incoming == Some((77, 501));
        verify(
            &mut host,
            &mut Wire::default(),
            status,
            &[
                verdict,
                if reachable {
                    "PASS Inbound TCP:"
                } else {
                    "UNKNOWN Inbound TCP:"
                },
            ],
        );
        if policy == "all" {
            assert!(
                !host
                    .queried
                    .iter()
                    .any(|(_, args)| args[0] == "--getappblocked")
            );
        }
        if !reachable {
            assert_eq!(host.elapsed, Duration::from_secs(5));
            assert_eq!(
                host.observation_times,
                (0..50)
                    .map(|index| Duration::from_millis(index * 100))
                    .collect::<Vec<_>>()
            );
        }
    }
}

#[test]
fn doctor_dispatch_preserves_companion_arguments() {
    for (args, synthetic) in [
        (vec![], false),
        (vec!["--synthetic".into(), "steady".into()], true),
    ] {
        assert_eq!(
            dispatch(
                &args,
                || panic!("Incorrect doctor dispatch"),
                |source| {
                    assert_eq!(source.is_some(), synthetic);
                    Ok(())
                }
            )
            .unwrap(),
            0
        );
    }
    assert!(
        dispatch(
            &["doctor".into(), "--check".into()],
            || panic!("Unexpected probe"),
            |_| panic!("Unexpected service startup")
        )
        .is_err()
    );
}

#[test]
fn doctor_reports_an_unattributed_listener_without_suggesting_another_start() {
    for (path, address) in [(OTHER, "10.0.4.21"), ("/bin/sh", "*")] {
        let mut host = Os {
            gui: "absent",
            plist: false,
            processes: vec![(15, BIN, vec![BIN, "doctor"]), (77, path, vec![path])],
            listener_host: address,
            ..Os::default()
        };
        let output = verify(
            &mut host,
            &mut Wire::default(),
            2,
            &[
                "UNKNOWN Companion process:",
                "UNKNOWN USB listener:",
                "PID 77",
                path,
            ],
        );
        assert!(!output.contains("Start the installed busymon-companion from Terminal."));
    }
}

#[test]
fn doctor_does_not_treat_a_configured_wrapper_as_the_companion() {
    let mut host = Os {
        target: "/bin/sh",
        processes: vec![
            (15, BIN, vec![BIN, "doctor"]),
            (77, "/bin/sh", vec!["/bin/sh"]),
        ],
        listener: None,
        policy: "off",
        ..Os::default()
    };
    let report = verify(&mut host, &mut Wire::default(), 1, &["FAIL USB listener:"]);
    assert!(!report.contains("PASS Companion process:"), "{report}");
}

#[test]
fn doctor_rejects_a_mismatched_gui_job_without_hiding_the_manual_listener() {
    let mut host = Os {
        gui: "state = running\npid = 81",
        target: "/bin/sleep",
        policy: "off",
        ..Os::default()
    };
    host.processes
        .push((81, "/bin/sleep", vec!["/bin/sleep", "1"]));
    verify(
        &mut host,
        &mut Wire::default(),
        1,
        &[
            "FAIL Automatic start: GUI job PID 81 does not run the configured companion",
            "PASS USB listener: Manual listener",
        ],
    );
}

#[test]
fn doctor_ignores_ipv6_wildcards_when_attributing_the_ipv4_listener() {
    let mut host = Os {
        ipv6_wildcard: true,
        ..Os::default()
    };
    verify(
        &mut host,
        &mut Wire::default(),
        0,
        &["PASS USB listener: GUI listener"],
    );
}

#[test]
fn doctor_reads_macos_arguments_for_a_live_process() {
    let mut host = SystemHost(Instant::now());
    let args = host.arguments(std::process::id()).unwrap();
    let expected: Vec<_> = std::env::args().collect();

    assert_eq!(args.len(), expected.len());
    assert!(
        args == expected,
        "macOS argument parsing did not reproduce argv"
    );
}

#[test]
fn doctor_drains_os_query_pipes_and_applies_a_default_deadline() {
    let mut host = SystemHost(Instant::now());
    let output = host
        .command(
            "/bin/sh",
            &[
                "-c",
                "/usr/bin/head -c 131072 /dev/zero; /usr/bin/head -c 131072 /dev/zero >&2",
            ],
            Some(Duration::from_secs(1)),
        )
        .unwrap();
    assert_eq!(output.code, Some(0));
    assert_eq!(output.stdout.len(), 131_072);
    assert_eq!(output.stderr.len(), 131_072);
    let error = host.command("/bin/sleep", &["3"], None).err().unwrap();
    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
}

#[test]
fn doctor_deadline_covers_output_pipes_held_open_after_command_exit() {
    let mut host = SystemHost(Instant::now());
    let error = host
        .command(
            "/bin/sh",
            &["-c", "/bin/sleep 1 & exit 0"],
            Some(Duration::from_millis(50)),
        )
        .err()
        .unwrap();
    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
}

#[test]
fn doctor_treats_a_blank_inventory_id_as_malformed() {
    let mut wire = Wire {
        inventory: Some(br#"{"apps":[{"id":" "}]}"#.to_vec()),
        ..Wire::default()
    };
    verify(
        &mut Os::default(),
        &mut wire,
        2,
        &["UNKNOWN Bar app:", APPS],
    );
}
