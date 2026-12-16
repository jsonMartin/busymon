use std::collections::HashSet;
use std::error::Error;
use std::io::{self, Read, Write};
use std::net::{IpAddr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::os::fd::AsRawFd;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use nix::sys::socket::{MsgFlags, recv};

use crate::history::{History, Step, sample_time};
use crate::metrics::valid_id;
use crate::usb::{self, BAR, HOST};

pub(crate) const PORT: u16 = 47210;
const USB_RECHECK: Duration = Duration::from_secs(5);
const LOCAL_RECHECK: Duration = Duration::from_millis(100);
const POLL_INTERVAL: Duration = Duration::from_millis(25);
const REQUEST_TIMEOUT: Duration = Duration::from_millis(500);
const REJECT_TIMEOUT: Duration = Duration::from_millis(50);
const MAX_HEAD_SIZE: usize = 4096;
const BAD_REQUEST: &str = "400 Bad Request";
const METHOD_NOT_ALLOWED: &str = "405 Method Not Allowed";

#[derive(Debug, PartialEq)]
enum Request<'a> {
    Metrics,
    Samples {
        step: Step,
        after: u64,
        ids: Vec<&'a str>,
    },
}

pub fn listen(history: &Mutex<History>) -> ! {
    loop {
        if let Err(error) = listen_once(history) {
            eprintln!("BusyMon USB listener unavailable: {error}. Retrying in 5 s.");
        }
        thread::sleep(USB_RECHECK);
    }
}

fn listen_once(history: &Mutex<History>) -> Result<(), Box<dyn Error>> {
    let link = usb::local_link()?;
    link.verify_bar()?;
    let listener = TcpListener::bind((HOST, PORT))?;
    listener.set_nonblocking(true)?;
    eprintln!("BusyMon listening on {HOST}:{PORT} for {BAR}");

    accept_loop(
        history,
        || listener.accept(),
        || link.verify_bar(),
        || link.confirm_local(),
        Instant::now,
    )
}

fn accept_loop(
    history: &Mutex<History>,
    mut accept: impl FnMut() -> io::Result<(TcpStream, SocketAddr)>,
    verify_bar: impl Fn() -> Result<(), usb::LinkError>,
    confirm_local: impl Fn() -> Result<(), Box<dyn Error>>,
    now: impl Fn() -> Instant,
) -> Result<(), Box<dyn Error>> {
    let mut recheck_at = now() + USB_RECHECK;
    let mut local_check_at = now() + LOCAL_RECHECK;
    loop {
        if now() >= recheck_at {
            verify_bar()?;
            recheck_at = now() + USB_RECHECK;
        }
        if now() >= local_check_at {
            confirm_local()?;
            local_check_at = now() + LOCAL_RECHECK;
        }

        match accept() {
            Ok((mut stream, peer)) => {
                let _ = serve_one(&mut stream, peer.ip(), history, &confirm_local);
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => thread::sleep(POLL_INTERVAL),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::Interrupted | io::ErrorKind::ConnectionAborted
                ) =>
            {
                continue;
            }
            Err(error) => return Err(error.into()),
        }
    }
}

fn serve_one(
    stream: &mut TcpStream,
    peer: IpAddr,
    history: &Mutex<History>,
    confirm_local: impl FnOnce() -> Result<(), Box<dyn Error>>,
) -> Result<(), Box<dyn Error>> {
    stream.set_nonblocking(false)?;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    let mut head = [0_u8; MAX_HEAD_SIZE];
    if peer != BAR {
        // Closing with unread request headers can reset the socket before the peer sees the 403.
        let _ = read_head(stream, &mut head, REJECT_TIMEOUT);
        return Ok(respond(stream, "403 Forbidden", &[])?);
    }

    let request = read_head(stream, &mut head, REQUEST_TIMEOUT)
        .map_err(|_| BAD_REQUEST)
        .and_then(parse_head);
    if matches!(request, Err(BAD_REQUEST | METHOD_NOT_ALLOWED)) {
        // Unread bytes can reset the connection on close. Bound the work even if
        // the peer keeps writing, and never wait for a declared body to arrive.
        let mut discard = [0; 4096];
        for _ in 0..16 {
            if !matches!(
                recv(stream.as_raw_fd(), &mut discard, MsgFlags::MSG_DONTWAIT),
                Ok(1..)
            ) {
                break;
            }
        }
    }
    confirm_local()?;
    let request = match request {
        Ok(request) => request,
        Err(status) => return Ok(respond(stream, status, &[])?),
    };

    match request {
        Request::Metrics => {
            let body = serde_json::to_vec(&history.lock().unwrap().catalogue())?;
            respond(stream, "200 OK", &body)?;
        }
        Request::Samples { step, after, ids } => {
            let snapshot = history
                .lock()
                .unwrap()
                .snapshot(step, after, &ids, sample_time()?);
            let body = serde_json::to_vec(&snapshot)?;
            respond(stream, "200 OK", &body)?;
            eprintln!(
                "{peer} 200 step={} last={} age_ms={:?} gpu={:?} ssd_write_Bps={:?} disk_write_Bps={:?}",
                step as u64,
                snapshot.last,
                snapshot.age,
                snapshot.current("gpu"),
                snapshot.current("disk.0.w"),
                snapshot.current("disk.w")
            );
        }
    }
    Ok(())
}

fn read_head<'a>(
    mut stream: &TcpStream,
    head: &'a mut [u8],
    timeout: Duration,
) -> io::Result<&'a [u8]> {
    let deadline = Instant::now() + timeout;
    let mut used: usize = 0;
    while used < head.len() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        stream.set_read_timeout(Some(remaining))?;
        // Peek to leave any bytes beyond the headers queued in the socket.
        let available = stream.peek(&mut head[used..])?;
        if available == 0 {
            break;
        }
        let end = used + available;
        if let Some(last) = (used..end).find(|&index| {
            head[index] == b'\n'
                && (head[..index].ends_with(b"\n\r") || head[..index].ends_with(b"\n"))
        }) {
            let head_end = last + 1;
            stream.read_exact(&mut head[used..head_end])?;
            return Ok(&head[..head_end]);
        }
        stream.read_exact(&mut head[used..end])?;
        used = end;
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "incomplete request headers",
    ))
}

fn parse_head(head: &[u8]) -> Result<Request<'_>, &'static str> {
    let mut headers = [httparse::EMPTY_HEADER; 32];
    let mut request = httparse::Request::new(&mut headers);
    if request.parse(head) != Ok(httparse::Status::Complete(head.len())) {
        return Err(BAD_REQUEST);
    }
    let target = request.path.ok_or(BAD_REQUEST)?;
    let (path, query) = target
        .split_once('?')
        .map_or((target, None), |(path, query)| (path, Some(query)));
    if !matches!(path, "/v2/metrics" | "/v2/samples") {
        return Err("404 Not Found");
    }
    if request.method != Some("GET") {
        return Err(METHOD_NOT_ALLOWED);
    }

    let mut content_length = request
        .headers
        .iter()
        .filter(|header| header.name.eq_ignore_ascii_case("content-length"));
    if content_length
        .next()
        .is_some_and(|header| header.value != b"0")
        || content_length.next().is_some()
        || request
            .headers
            .iter()
            .any(|header| header.name.eq_ignore_ascii_case("transfer-encoding"))
    {
        return Err(BAD_REQUEST);
    }

    if path == "/v2/metrics" {
        return if query.is_none() {
            Ok(Request::Metrics)
        } else {
            Err(BAD_REQUEST)
        };
    }

    let mut step = None;
    let mut after = None;
    let mut ids = None;
    for field in query.ok_or(BAD_REQUEST)?.split('&') {
        match field.split_once('=') {
            Some(("step", "1")) if step.is_none() => step = Some(Step::Second),
            Some(("step", "5")) if step.is_none() => step = Some(Step::FiveSeconds),
            Some(("after", raw))
                if after.is_none() && raw.bytes().all(|byte| byte.is_ascii_digit()) =>
            {
                after = Some(raw.parse().map_err(|_| BAD_REQUEST)?);
            }
            Some(("m", raw)) if ids.is_none() => {
                let mut seen = HashSet::new();
                let requested: Vec<_> = raw.split(',').collect();
                if !requested.iter().all(|&id| valid_id(id) && seen.insert(id)) {
                    return Err(BAD_REQUEST);
                }
                ids = Some(requested);
            }
            _ => return Err(BAD_REQUEST),
        }
    }
    Ok(Request::Samples {
        step: step.ok_or(BAD_REQUEST)?,
        after: after.unwrap_or(0),
        ids: ids.ok_or(BAD_REQUEST)?,
    })
}

fn respond(stream: &mut TcpStream, status: &str, body: &[u8]) -> io::Result<()> {
    let allow = if status == METHOD_NOT_ALLOWED {
        "Allow: GET\r\n"
    } else {
        ""
    };
    let content_type = if body.is_empty() {
        ""
    } else {
        "Content-Type: application/json\r\n"
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\nCache-Control: no-store\r\n{allow}{content_type}\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.shutdown(Shutdown::Write)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(method: &str, path: &str, headers: &str) -> String {
        format!("{method} {path} HTTP/1.1\r\n{headers}\r\n")
    }

    #[test]
    fn parses_v2_routes_and_keeps_the_requested_order() {
        assert_eq!(
            parse_head(request("GET", "/v2/samples?step=1&m=cpu", "").as_bytes()),
            Ok(Request::Samples {
                step: Step::Second,
                after: 0,
                ids: vec!["cpu"]
            })
        );
        assert_eq!(
            parse_head(
                request(
                    "GET",
                    "/v2/samples?m=cpu.10,disk.0.w,unknown_id-2&after=9&step=5",
                    ""
                )
                .as_bytes()
            ),
            Ok(Request::Samples {
                step: Step::FiveSeconds,
                after: 9,
                ids: vec!["cpu.10", "disk.0.w", "unknown_id-2"]
            })
        );
        assert_eq!(
            parse_head(request("GET", "/v2/metrics", "Content-Length: 0\r\n").as_bytes()),
            Ok(Request::Metrics)
        );
        let ids = (0..100)
            .map(|core| format!("cpu.{core}"))
            .collect::<Vec<_>>();
        let target = format!("/v2/samples?step=5&m={}", ids.join(","));
        let head = request("GET", &target, "");
        assert!(head.len() < MAX_HEAD_SIZE);
        let Request::Samples { ids: parsed, .. } = parse_head(head.as_bytes()).unwrap() else {
            panic!("expected a samples request");
        };
        assert_eq!(parsed, ids);

        let target = format!("/v2/samples?step=1&m={}", "a".repeat(32));
        assert!(parse_head(request("GET", &target, "").as_bytes()).is_ok());
    }

    #[test]
    fn rejects_invalid_v2_queries_and_malformed_heads() {
        for target in [
            "/v2/metrics?",
            "/v2/metrics?m=cpu",
            "/v2/metrics?step=1",
            "/v2/samples",
        ] {
            assert_eq!(
                parse_head(request("GET", target, "").as_bytes()),
                Err(BAD_REQUEST),
                "{target}"
            );
        }
        for query in [
            "",
            "step=1",
            "m=cpu",
            "step=2&m=cpu",
            "step=1&m=cpu&after=-1",
            "step=1&m=cpu&after=+1",
            "step=1&m=cpu&after=",
            "step=1&m=cpu&after=18446744073709551616",
            "step=1&m=cpu&step=5",
            "step=1&m=cpu&after=0&after=1",
            "step=1&m=cpu&unknown=1",
            "step=1&m=cpu&c=fan.1",
            "step=1&m=cpu&m=gpu",
            "step=1&m=cpu,cpu",
            "step=1&m=",
            "step=1&m=cpu,",
            "step=1&m=cpu,,gpu",
            "step=1&m=CPU",
            "step=1&m=.cpu",
            "step=1&m=cpu..0",
            "step=1&m=cpu.0.0.0",
            "step=1&m=cpu%2Cgpu",
            "step=1&m=cpu+gpu",
            "step=1&m=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ] {
            let target = format!("/v2/samples?{query}");
            assert_eq!(
                parse_head(request("GET", &target, "").as_bytes()),
                Err(BAD_REQUEST),
                "{query}"
            );
        }
        for target in ["/v2/metrics", "/v2/samples?step=1&m=cpu"] {
            for headers in [
                "Content-Length: 5\r\n",
                "Transfer-Encoding: chunked\r\n",
                "Content-Length: 0\r\nContent-Length: 0\r\n",
                "Malformed header\r\n",
            ] {
                assert_eq!(
                    parse_head(request("GET", target, headers).as_bytes()),
                    Err(BAD_REQUEST)
                );
            }
            assert_eq!(
                parse_head(request("POST", target, "Content-Length: 5\r\n").as_bytes()),
                Err("405 Method Not Allowed")
            );
        }
        for target in ["/v1/samples?step=1", "/other"] {
            assert_eq!(
                parse_head(request("GET", target, "").as_bytes()),
                Err("404 Not Found")
            );
        }
    }

    #[test]
    fn accept_loop_retries_transient_errors_serves_a_request_and_returns_fatal_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        client
            .write_all(request("GET", "/v2/metrics", "").as_bytes())
            .unwrap();
        let (stream, _) = listener.accept().unwrap();
        let mut events = [
            Err(io::ErrorKind::Interrupted.into()),
            Err(io::ErrorKind::ConnectionAborted.into()),
            Err(io::ErrorKind::WouldBlock.into()),
            Ok((stream, (BAR, 1).into())),
            Err(io::ErrorKind::PermissionDenied.into()),
        ]
        .into_iter();
        let start = Instant::now();
        let confirmations = std::cell::Cell::new(0);
        let error = accept_loop(
            &Mutex::new(History::new(100)),
            || events.next().unwrap(),
            || panic!("USB recheck was not due"),
            || {
                confirmations.set(confirmations.get() + 1);
                Ok(())
            },
            || start,
        )
        .unwrap_err();
        assert_eq!(
            error.downcast_ref::<io::Error>().unwrap().kind(),
            io::ErrorKind::PermissionDenied
        );
        assert_eq!(confirmations.get(), 1);
        let mut reply = String::new();
        client.read_to_string(&mut reply).unwrap();
        assert!(reply.starts_with("HTTP/1.1 200 OK\r\n"));
    }

    #[test]
    fn accept_loop_stops_before_accepting_again_when_a_link_check_fails() {
        for delay in [LOCAL_RECHECK, USB_RECHECK] {
            let start = Instant::now();
            let now = std::cell::Cell::new(start);
            let error = accept_loop(
                &Mutex::new(History::new(100)),
                || {
                    assert_eq!(now.get(), start, "accepted after link loss");
                    now.set(start + delay);
                    Err(io::ErrorKind::Interrupted.into())
                },
                || Err(usb::LinkError::Mismatch("USB changed")),
                || Err("local link changed".into()),
                || now.get(),
            )
            .unwrap_err();
            assert_eq!(
                error.to_string(),
                if delay == LOCAL_RECHECK {
                    "local link changed"
                } else {
                    "USB changed"
                }
            );
        }
    }

    #[test]
    fn reads_only_headers_even_when_body_has_arrived() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut stream, _) = listener.accept().unwrap();
        let request = b"GET /v2/samples?step=5&m=cpu HTTP/1.1\r\nContent-Length: 4\r\n\r\n";
        client
            .write_all(&[request.as_slice(), b"body"].concat())
            .unwrap();
        let mut header = [0_u8; MAX_HEAD_SIZE];
        assert_eq!(
            read_head(&stream, &mut header, REQUEST_TIMEOUT).unwrap(),
            request
        );
        let mut body = [0; 4];
        stream.read_exact(&mut body).unwrap();
        assert_eq!(&body, b"body");
    }

    #[test]
    fn drains_queued_bytes_before_bad_request_and_method_replies() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let history = Mutex::new(History::new(100));
        for (method, status) in [("GET", BAD_REQUEST), ("POST", "405 Method Not Allowed")] {
            let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            // Leave the write side open and advertise more than was sent.
            let mut bytes =
                request(method, "/v2/metrics", "Content-Length: 999999\r\n").into_bytes();
            bytes.extend([b'x'; 8192]);
            client.write_all(&bytes).unwrap();
            serve_one(&mut stream, BAR.into(), &history, || Ok(())).unwrap();
            stream.set_nonblocking(true).unwrap();
            assert_eq!(
                stream.peek(&mut [0]).unwrap_err().kind(),
                io::ErrorKind::WouldBlock
            );
            drop(stream);

            let mut reply = String::new();
            client.read_to_string(&mut reply).unwrap();
            assert!(reply.starts_with(&format!("HTTP/1.1 {status}\r\n")));
            assert_eq!(reply.contains("Allow: GET\r\n"), method == "POST");
            assert!(reply.ends_with("\r\n\r\n"));
        }
    }

    #[test]
    fn forbids_requests_from_other_peers() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut stream, peer) = listener.accept().unwrap();
        client
            .write_all(b"GET /v2/samples?step=1&m=cpu HTTP/1.1\r\n\r\n")
            .unwrap();
        let history = Mutex::new(History::new(100));
        serve_one(&mut stream, peer.ip(), &history, || {
            panic!("rejected peer must not reach the USB check")
        })
        .unwrap();
        drop(stream);
        let mut reply = String::new();
        client.read_to_string(&mut reply).unwrap();
        assert!(reply.starts_with("HTTP/1.1 403 Forbidden\r\n"));
        assert!(reply.ends_with("\r\n\r\n"));
    }

    #[test]
    fn replies_to_bar_only_while_the_local_link_is_current() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let history = Mutex::new(History::new(100));
        for (link_current, target) in [
            (true, "/v2/metrics"),
            (true, "/v2/samples?step=5&m=cpu"),
            (false, "/v2/metrics"),
            (false, "/v2/samples?step=5&m=cpu"),
        ] {
            let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            client
                .write_all(request("GET", target, "").as_bytes())
                .unwrap();
            let outcome = serve_one(&mut stream, BAR.into(), &history, || {
                link_current.then_some(()).ok_or("USB link changed".into())
            });
            drop(stream);
            let mut reply = String::new();
            client.read_to_string(&mut reply).unwrap();
            if link_current {
                assert!(outcome.is_ok());
                assert!(reply.starts_with("HTTP/1.1 200 OK\r\n"));
                let (_, body) = reply.split_once("\r\n\r\n").unwrap();
                let response: serde_json::Value = serde_json::from_str(body).unwrap();
                assert_eq!(response["epoch"], 100);
                if target == "/v2/metrics" {
                    assert_eq!(response["metrics"], serde_json::json!([]));
                } else {
                    assert_eq!(response["step"], 5);
                }
            } else {
                assert!(outcome.is_err());
                assert!(reply.is_empty());
            }
        }
    }

    #[test]
    fn checks_the_link_before_rejecting_invalid_queries_from_the_bar() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let history = Mutex::new(History::new(100));
        for target in ["/v2/metrics?extra=1", "/v2/samples?step=1"] {
            let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            client
                .write_all(request("GET", target, "").as_bytes())
                .unwrap();
            let mut confirmed = false;
            serve_one(&mut stream, BAR.into(), &history, || {
                confirmed = true;
                Ok(())
            })
            .unwrap();
            drop(stream);
            let mut reply = String::new();
            client.read_to_string(&mut reply).unwrap();
            assert!(confirmed);
            assert!(reply.starts_with("HTTP/1.1 400 Bad Request\r\n"));
            assert!(reply.ends_with("\r\n\r\n"));
        }
    }
}
