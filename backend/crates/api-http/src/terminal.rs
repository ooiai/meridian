use super::*;
use axum::extract::{
    OriginalUri,
    ws::{Message, WebSocket, WebSocketUpgrade},
};
use meridian_infra::{Terminal, TerminalTarget, crypto::digest};
use meridian_terminal_noise as noise;
use std::{collections::HashMap, time::Duration};
use tokio::{
    sync::Semaphore,
    time::{Instant, interval, sleep_until, timeout},
};

const TICKET_TTL: Duration = Duration::from_secs(30);
const IDLE: Duration = Duration::from_secs(30 * 60);
const WINDOW: usize = 256 * 1024;
const WARNING: Duration = Duration::from_secs(120);
const IO: Duration = Duration::from_secs(8);

struct Ticket {
    channel: noise::TransportState,
    session: String,
    expires: Instant,
    target: TerminalTarget,
}

pub(super) struct Hub {
    pub(super) identity: noise::Keypair,
    pending: Mutex<HashMap<String, Ticket>>,
    slots: Arc<Semaphore>,
    pub changed: watch::Sender<()>,
}
impl Default for Hub {
    fn default() -> Self {
        Self {
            identity: noise::identity().expect("terminal identity"),
            pending: Default::default(),
            slots: Arc::new(Semaphore::new(32)),
            changed: watch::channel(()).0,
        }
    }
}
impl Hub {
    pub async fn issue(
        self: &Arc<Self>,
        s: &Service,
        uid: i64,
        cookie: &str,
        v: &Value,
    ) -> Result<Value> {
        let target = s.terminal_target(uid, v).await?;
        let session = digest(cookie);
        let request = v["handshake"]
            .as_str()
            .filter(|v| v.len() == 96)
            .context("invalid")?;
        ensure!(
            v["terminal_key"] == hex::encode(&self.identity.public),
            "terminal_key_changed"
        );
        let grant = token();
        let (reply, channel) = noise::accept(
            &self.identity,
            v["host"].as_str().context("invalid")?.as_bytes(),
            &hex::decode(request).map_err(|_| anyhow::anyhow!("invalid"))?,
            grant.as_bytes(),
        )
        .map_err(|_| anyhow::anyhow!("invalid"))?;
        // The public lookup id is insufficient to open a shell. The actual
        // grant travels only inside the second NK handshake message.
        let ticket = digest(&grant);
        {
            let mut pending = self.pending.lock().unwrap();
            ensure!(
                pending.len() < 64 && pending.values().filter(|t| t.session == session).count() < 8,
                "busy"
            );
            pending.insert(
                ticket.clone(),
                Ticket {
                    channel,
                    session,
                    expires: Instant::now() + TICKET_TTL,
                    target,
                },
            );
        }
        let hub = self.clone();
        let key = ticket.clone();
        tokio::spawn(async move {
            tokio::time::sleep(TICKET_TTL).await;
            hub.pending.lock().unwrap().remove(&key);
        });
        Ok(json!({"id":ticket,"handshake":hex::encode(reply),"flow":true,"metrics":true}))
    }
    fn redeem(&self, key: &str, cookie: &str) -> Option<Ticket> {
        let mut pending = self.pending.lock().unwrap();
        let ticket = pending.get(key)?;
        if ticket.session != digest(cookie) || ticket.expires <= Instant::now() {
            return None;
        }
        pending.remove(key)
    }
}

pub(super) async fn upgrade(
    State(a): State<Admin>,
    OriginalUri(uri): OriginalUri,
    h: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if uri.query().is_some() || value(&h, "origin") != a.origin {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(cookie) = session_cookie(&h) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if a.service.session(cookie).await.is_err() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    // Only a recent administrator POST can create a grant for this login.
    // Refuse unsolicited upgrades before they can consume a PTY slot.
    let session = digest(cookie);
    if !a
        .terminals
        .pending
        .lock()
        .unwrap()
        .values()
        .any(|ticket| ticket.session == session && ticket.expires > Instant::now())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(permit) = a.terminals.slots.clone().try_acquire_owned() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let cookie = cookie.to_owned();
    ws.max_message_size(65536)
        .max_frame_size(65536)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            serve_socket(a, cookie, socket).await;
        })
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Size {
    cols: u32,
    rows: u32,
}
impl Size {
    fn valid(&self) -> bool {
        (2..=500).contains(&self.cols) && (1..=250).contains(&self.rows)
    }
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Hello {
    ticket: String,
    size: Size,
    #[serde(default)]
    flow: bool,
    #[serde(default)]
    metrics: bool,
}

#[derive(serde::Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Control {
    Resize(Size),
    Ack { ack: usize },
}

// The first 64 bytes of the first WS message select a pending Noise session.
// Application frame type is authenticated inside the encrypted record.
struct Socket {
    ws: WebSocket,
    channel: noise::TransportState,
}

impl Socket {
    async fn send(&mut self, msg: Message) -> Result<()> {
        let (kind, bytes): (u8, &[u8]) = match &msg {
            Message::Text(t) => (0, t.as_bytes()),
            Message::Binary(b) => (1, b),
            _ => return Ok(self.ws.send(msg).await?),
        };
        for chunk in bytes.chunks(65518) {
            let mut plain = Vec::with_capacity(chunk.len() + 1);
            plain.push(kind);
            plain.extend_from_slice(chunk);
            let mut out = vec![0; plain.len() + 16];
            self.channel.write_message(&plain, &mut out)?;
            self.ws.send(Message::Binary(out.into())).await?;
        }
        Ok(())
    }

    fn decode(&mut self, bytes: &[u8]) -> Result<Message> {
        let mut buf = vec![0; bytes.len()];
        let n = self.channel.read_message(bytes, &mut buf)?;
        ensure!(n > 1, "empty terminal record");
        buf.truncate(n);
        match buf[0] {
            0 => Ok(Message::Text(
                std::str::from_utf8(&buf[1..])?.to_owned().into(),
            )),
            1 => Ok(Message::Binary(axum::body::Bytes::from(buf).slice(1..))),
            _ => anyhow::bail!("terminal record type"),
        }
    }

    async fn recv(&mut self) -> Option<Result<Message>> {
        match self.ws.recv().await? {
            Ok(Message::Binary(b)) => Some(self.decode(&b)),
            Ok(m @ (Message::Pong(_) | Message::Ping(_) | Message::Close(_))) => Some(Ok(m)),
            _ => None,
        }
    }
}

async fn serve_socket(a: Admin, cookie: String, mut socket: WebSocket) {
    let Ok(Some(Ok(Message::Binary(first)))) = timeout(IO, socket.recv()).await else {
        return;
    };
    if first.len() <= 64 || first.len() > 2048 {
        return;
    }
    let Ok(id) = std::str::from_utf8(&first[..64]) else {
        return;
    };
    let Some(Ticket {
        mut target,
        channel,
        ..
    }) = a.terminals.redeem(id, &cookie)
    else {
        return;
    };
    let mut ws = Socket {
        ws: socket,
        channel,
    };
    let Ok(Message::Text(text)) = ws.decode(&first[64..]) else {
        return;
    };
    let Ok(hello) = serde_json::from_str::<Hello>(&text) else {
        return;
    };
    if !hello.size.valid() || digest(&hello.ticket) != id {
        return;
    }
    let changes = a.terminals.changed.subscribe();
    let start = Instant::now();
    let s = &a.service;
    let result = timeout(
        Duration::from_secs(15),
        target.connect(s, &cookie, hello.size.cols, hello.size.rows),
    )
    .await;
    let reason = match result {
        Ok(Ok(mut terminal)) => {
            let reason = if !target.allowed(s, &cookie).await
                || target
                    .record(s, "terminal.open", "connected", 0)
                    .await
                    .is_err()
            {
                "forbidden"
            } else {
                relay(
                    &mut ws,
                    &mut terminal,
                    &a,
                    changes,
                    &target,
                    &cookie,
                    &hello,
                )
                .await
                .unwrap_or("disconnected")
            };
            let _ = timeout(Duration::from_secs(2), terminal.close()).await;
            reason
        }
        Ok(Err(e)) => match e.to_string().as_str() {
            "ssh_changed" => "ssh_changed",
            "ssh_auth" => "ssh_auth",
            "ssh_key" => "ssh_key",
            "forbidden" | "conflict" => "forbidden",
            "ssh_pty" => "pty",
            "ssh_shell" => "shell",
            _ => "ssh_unreachable",
        },
        Err(_) => "timeout",
    };
    let _ = timeout(IO, async {
        ws.send(Message::Text(reason.into())).await?;
        ws.send(Message::Close(None)).await
    })
    .await;
    if target
        .record(s, "terminal.close", reason, start.elapsed().as_secs())
        .await
        .is_err()
    {
        eprintln!("Terminal close audit unavailable");
    }
}

// One outstanding WebSocket heartbeat. Ignore stale, duplicate and unsolicited replies.
#[derive(Default)]
struct Probe {
    seq: u64,
    sent: Option<Instant>,
}

impl Probe {
    fn ping(&mut self) -> Message {
        self.seq += 1;
        self.sent = Some(Instant::now());
        Message::Ping(self.seq.to_be_bytes().to_vec().into())
    }

    fn receive(&mut self, payload: &[u8]) -> Option<Duration> {
        if payload != self.seq.to_be_bytes() {
            return None;
        }
        self.sent.take().map(|sent| sent.elapsed())
    }
}

async fn relay(
    ws: &mut Socket,
    terminal: &mut Terminal,
    a: &Admin,
    mut changes: watch::Receiver<()>,
    target: &TerminalTarget,
    cookie: &str,
    hello: &Hello,
) -> Result<&'static str> {
    let mut stop = a.stop.clone();
    let mut pulse = interval(Duration::from_secs(15));
    pulse.tick().await;
    let flow = hello.flow;
    let started = Instant::now();
    let mut last_pong = started;
    let mut probe = Probe::default();
    let mut deadline = Instant::now() + IDLE;
    let mut warned = false;
    // Stop pulling from SSH until xterm has parsed outstanding output.
    // Resize, input, revocation and heartbeat remain available while paused.
    let mut pending = 0usize;
    timeout(IO, ws.send(Message::Text("connected".into()))).await??;
    if hello.metrics {
        timeout(IO, ws.send(probe.ping())).await??;
    }
    loop {
        tokio::select! {
            _=stop.changed()=>return Ok("shutdown"),
            _=sleep_until(deadline)=>return Ok("idle"),
            _=sleep_until(deadline - WARNING), if !warned && flow => {
                warned = true;
                timeout(IO,ws.send(Message::Text("idle_warning".into()))).await??;
            }
            _=changes.changed()=>{
                if !timeout(IO,target.allowed(&a.service,cookie)).await?{return Ok("forbidden")}
            }
            _=pulse.tick()=>{
                if last_pong.elapsed()>Duration::from_secs(45){return Ok("disconnected")}
                // Also cover expiry and revocations originating in other processes.
                if !timeout(IO,target.allowed(&a.service,cookie)).await?{return Ok("forbidden")}
                timeout(IO,ws.send(probe.ping())).await??;
            }
            output=terminal.read(), if pending < WINDOW =>{
                let Some(bytes)=output else{return Ok("ended")};
                if flow { pending += bytes.len(); }
                timeout(IO,ws.send(Message::Binary(bytes.into()))).await??;
            }
            frame=ws.recv()=>match frame{
                Some(Ok(Message::Binary(bytes))) if !bytes.is_empty()=>{
                    timeout(IO,terminal.write(&bytes)).await??;
                    deadline=Instant::now()+IDLE;
                    if warned {
                        warned = false;
                        timeout(IO,ws.send(Message::Text("connected".into()))).await??;
                    }
                }
                Some(Ok(Message::Text(raw)))=>{
                    match serde_json::from_str::<Control>(&raw)? {
                        Control::Resize(size) if size.valid() => {
                            timeout(IO,terminal.resize(size.cols,size.rows)).await??;
                        }
                        Control::Ack{ack} if flow && ack > 0 && ack <= pending => pending -= ack,
                        _ => return Ok("invalid"),
                    }
                }
                Some(Ok(Message::Pong(payload)))=>{
                    if let Some(rtt)=probe.receive(&payload) {
                        last_pong=Instant::now();
                        if hello.metrics {
                            let sample=json!({"rtt_ms":rtt.as_millis(),"seconds":started.elapsed().as_secs()});
                            timeout(IO,ws.send(Message::Text(sample.to_string().into()))).await??;
                        }
                    }
                }
                Some(Ok(Message::Ping(_)))=>{},
                _=>return Ok("disconnected"),
            }
        }
    }
}

#[test]
fn bounds_terminal_frames() {
    assert!(matches!(
        serde_json::from_str::<Control>(r#"{"ack":65536}"#),
        Ok(Control::Ack { ack: 65536 })
    ));
    assert!(serde_json::from_str::<Control>(r#"{"ack":1,"rows":3}"#).is_err());
    assert!(Size { cols: 80, rows: 24 }.valid());
    assert!(
        !Size {
            cols: 501,
            rows: 24
        }
        .valid()
    );
    assert!(!Size { cols: 80, rows: 0 }.valid());
    assert!(
        serde_json::from_str::<Hello>(r#"{"ticket":"x","size":{"rows":1,"cols":20},"ip":"host"}"#)
            .is_err()
    );
}

#[test]
fn heartbeat_only_measures_the_latest_reply_once() {
    let mut probe = Probe::default();
    assert!(probe.receive(&[0; 8]).is_none());
    let Message::Ping(old) = probe.ping() else {
        unreachable!()
    };
    let Message::Ping(new) = probe.ping() else {
        unreachable!()
    };
    assert!(probe.receive(&old).is_none());
    assert!(probe.receive(&new).is_some());
    assert!(probe.receive(&new).is_none());
    let hello: Hello =
        serde_json::from_str(r#"{"ticket":"x","size":{"cols":80,"rows":24},"flow":true}"#).unwrap();
    assert!(!hello.metrics);
}
