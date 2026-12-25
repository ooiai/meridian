use super::*;
use axum::extract::{
    OriginalUri,
    ws::{Message, WebSocket, WebSocketUpgrade},
};
use meridian_infra::{Terminal, TerminalTarget, crypto::digest};
use std::{collections::HashMap, time::Duration};
use tokio::{
    sync::Semaphore,
    time::{Instant, interval, sleep_until, timeout},
};

const TICKET_TTL: Duration = Duration::from_secs(30);
const IDLE: Duration = Duration::from_secs(30 * 60);
const IO: Duration = Duration::from_secs(8);

struct Ticket {
    session: String,
    expires: Instant,
    target: TerminalTarget,
}

pub(super) struct Hub {
    pending: Mutex<HashMap<String, Ticket>>,
    slots: Arc<Semaphore>,
    pub changed: watch::Sender<()>,
}
impl Default for Hub {
    fn default() -> Self {
        Self {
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
        let ticket = token();
        {
            let mut pending = self.pending.lock().unwrap();
            ensure!(
                pending.len() < 64 && pending.values().filter(|t| t.session == session).count() < 8,
                "busy"
            );
            pending.insert(
                ticket.clone(),
                Ticket {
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
        Ok(json!({"ticket":ticket}))
    }
    fn redeem(&self, key: &str, cookie: &str) -> Option<TerminalTarget> {
        let mut pending = self.pending.lock().unwrap();
        let ticket = pending.get(key)?;
        if ticket.session != digest(cookie) || ticket.expires <= Instant::now() {
            return None;
        }
        Some(pending.remove(key)?.target)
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
}

async fn serve_socket(a: Admin, cookie: String, mut ws: WebSocket) {
    // First frame only: no bearer in the URL, access logs or subprotocol.
    let Ok(Some(Ok(Message::Text(text)))) = timeout(IO, ws.recv()).await else {
        return;
    };
    let Ok(hello) = serde_json::from_str::<Hello>(&text) else {
        return;
    };
    if !hello.size.valid() {
        return;
    }
    let Some(mut target) = a.terminals.redeem(&hello.ticket, &cookie) else {
        return;
    };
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
                relay(&mut ws, &mut terminal, &a, changes, &target, &cookie)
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
            "pty" | "shell" => "pty",
            _ => "ssh_unreachable",
        },
        Err(_) => "ssh_unreachable",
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

async fn relay(
    ws: &mut WebSocket,
    terminal: &mut Terminal,
    a: &Admin,
    mut changes: watch::Receiver<()>,
    target: &TerminalTarget,
    cookie: &str,
) -> Result<&'static str> {
    let mut stop = a.stop.clone();
    let mut pulse = interval(Duration::from_secs(15));
    pulse.tick().await;
    let mut last_pong = Instant::now();
    let mut deadline = Instant::now() + IDLE;
    timeout(IO, ws.send(Message::Text("connected".into()))).await??;
    loop {
        tokio::select! {
            _=stop.changed()=>return Ok("shutdown"),
            _=sleep_until(deadline)=>return Ok("idle"),
            _=changes.changed()=>{
                if !timeout(IO,target.allowed(&a.service,cookie)).await?{return Ok("forbidden")}
            }
            _=pulse.tick()=>{
                if last_pong.elapsed()>Duration::from_secs(45){return Ok("disconnected")}
                // Also cover expiry and revocations originating in other processes.
                if !timeout(IO,target.allowed(&a.service,cookie)).await?{return Ok("forbidden")}
                timeout(IO,ws.send(Message::Ping(Default::default()))).await??;
            }
            output=terminal.read()=>{
                let Some(bytes)=output else{return Ok("ended")};
                timeout(IO,ws.send(Message::Binary(bytes.into()))).await??;
            }
            frame=ws.recv()=>match frame{
                Some(Ok(Message::Binary(bytes))) if !bytes.is_empty()=>{
                    timeout(IO,terminal.write(&bytes)).await??;
                    deadline=Instant::now()+IDLE;
                }
                Some(Ok(Message::Text(raw)))=>{
                    let size:Size=serde_json::from_str(&raw)?;
                    ensure!(size.valid(),"invalid");
                    timeout(IO,terminal.resize(size.cols,size.rows)).await??;
                }
                Some(Ok(Message::Pong(_)))=> last_pong=Instant::now(),
                Some(Ok(Message::Ping(_)))=>{},
                _=>return Ok("disconnected"),
            }
        }
    }
}

#[test]
fn bounds_terminal_frames() {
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
