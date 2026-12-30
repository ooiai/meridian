use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, KeyInit, Mac};
use lettre::{
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    transport::smtp::{
        authentication::Credentials,
        client::{Tls, TlsParameters},
    },
};
use meridian_domain::notifications::valid_name;
use reqwest::{Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};

#[derive(Serialize, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Channel {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub enabled: bool,
    url: String,
    secret: String,
    host: String,
    port: u16,
    starttls: bool,
    username: String,
    sender: String,
    recipient: String,
}

fn allowed(host: &str, ip: IpAddr) -> bool {
    if std::env::var("MERIDIAN_NOTIFICATION_PRIVATE_HOSTS")
        .unwrap_or_default()
        .split(',')
        .any(|s| !s.trim().is_empty() && s.trim().eq_ignore_ascii_case(host))
    {
        return true;
    }
    match ip.to_canonical() {
        IpAddr::V4(v) => !matches!(
            v.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 168, ..]
                | [192, 88, 99, _]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
                | [168, 63, 129, 16]
        ),
        IpAddr::V6(v) => {
            matches!(v.segments()[0], 0x2000..=0x3fff)
                && !matches!(
                    v.segments(),
                    [0x2001, 0..=0x1ff | 0xdb8, ..] | [0x2002 | 0x3fff, ..]
                )
        }
    }
}

// Pin the checked address. Neither the HTTP client nor SMTP should repeat DNS resolution.
async fn resolve(host: &str, port: u16) -> Result<SocketAddr> {
    let addr = tokio::net::lookup_host((host, port))
        .await?
        .min_by_key(|addr| addr.is_ipv6())
        .context("dns")?;
    ensure!(allowed(host, addr.ip()), "blocked");
    Ok(addr)
}

impl Channel {
    pub fn public(&self) -> V {
        json!({"id":self.id,"kind":self.kind,"name":self.name,"enabled":self.enabled,
            "host":self.host,"port":self.port,"starttls":self.starttls,"username":self.username,
            "sender":self.sender,"recipient":self.recipient,"has_secret":!self.secret.is_empty()})
    }

    pub fn validate(&mut self, old: Option<&Self>) -> Result<()> {
        ensure!(
            valid_name(&self.name) && old.is_none_or(|o| o.kind == self.kind),
            "invalid"
        );
        if let Some(o) = old {
            if self.url.is_empty() {
                self.url.clone_from(&o.url);
            }
            if self.secret.is_empty() && (self.kind == "dingtalk" || !self.username.is_empty()) {
                if self.kind == "email" && !o.secret.is_empty() {
                    ensure!(
                        (
                            self.host.as_str(),
                            self.port,
                            self.starttls,
                            self.username.as_str()
                        ) == (o.host.as_str(), o.port, o.starttls, o.username.as_str()),
                        "invalid"
                    );
                }
                self.secret.clone_from(&o.secret);
            }
        }
        ensure!(
            self.secret.len() <= 1024 && !self.secret.contains(char::is_control),
            "invalid"
        );
        if self.kind == "email" {
            ensure!(
                self.url.is_empty()
                    && self.port > 0
                    && self.host.len() <= 253
                    && self.host.contains('.')
                    && self
                        .host
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
                    && self.username.len() <= 256
                    && !self.username.contains(char::is_control)
                    && self.username.is_empty() == self.secret.is_empty(),
                "invalid"
            );
            self.sender.parse::<lettre::Address>()?;
            self.recipient.parse::<lettre::Address>()?;
            if let Ok(ip) = self.host.parse() {
                ensure!(allowed(&self.host, ip), "invalid");
            }
        } else {
            ensure!(
                self.url.len() <= 4096 && (self.secret.is_empty() || self.kind == "dingtalk"),
                "invalid"
            );
            let url = Url::parse(&self.url)?;
            let host = url.domain().context("domain")?;
            ensure!(
                host.contains('.')
                    && url.scheme() == "https"
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.fragment().is_none(),
                "invalid"
            );
            let param = |name: &str| url.query_pairs().any(|(k, v)| k == name && !v.is_empty());
            ensure!(
                match self.kind.as_str() {
                    "dingtalk" =>
                        host == "oapi.dingtalk.com"
                            && url.path() == "/robot/send"
                            && param("access_token")
                            && !param("sign")
                            && !param("timestamp"),
                    "wecom" =>
                        host == "qyapi.weixin.qq.com"
                            && url.path() == "/cgi-bin/webhook/send"
                            && param("key"),
                    "webhook" => true,
                    _ => false,
                },
                "invalid"
            );
        }
        Ok(())
    }

    pub async fn send(&self, body: &V) -> &'static str {
        match tokio::time::timeout(Duration::from_secs(8), self.deliver(body)).await {
            Ok(Ok(())) => "sent",
            Err(_) => "timeout",
            Ok(Err(err)) => match err.to_string().as_str() {
                "blocked" => "blocked",
                "rejected" => "rejected",
                _ => "failed",
            },
        }
    }

    async fn deliver(&self, body: &V) -> Result<()> {
        let text = string(body, "message")?;
        if self.kind == "email" {
            let address = resolve(&self.host, self.port).await?;
            let params = TlsParameters::new(self.host.clone())?;
            let mut smtp =
                AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(address.ip().to_string())
                    .port(self.port)
                    .tls(if self.starttls {
                        Tls::Required(params)
                    } else {
                        Tls::Wrapper(params)
                    });
            if !self.username.is_empty() {
                smtp =
                    smtp.credentials(Credentials::new(self.username.clone(), self.secret.clone()));
            }
            let mail = Message::builder()
                .from(self.sender.parse()?)
                .to(self.recipient.parse()?)
                .subject(text.lines().next().context("subject")?)
                .body(text.to_string())?;
            smtp.build().send(mail).await?;
            return Ok(());
        }
        let mut url = Url::parse(&self.url)?;
        let host = url.domain().context("domain")?;
        let addr = resolve(host, url.port_or_known_default().context("port")?).await?;
        let client = reqwest::Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(Policy::none())
            .resolve(host, addr)
            .build()?;
        if self.kind == "dingtalk" && !self.secret.is_empty() {
            let ts = SystemTime::now()
                .duration_since(UNIX_EPOCH)?
                .as_millis()
                .to_string();
            let mut h = Hmac::<sha2::Sha256>::new_from_slice(self.secret.as_bytes())?;
            h.update(format!("{ts}\n{}", self.secret).as_bytes());
            url.query_pairs_mut()
                .append_pair("timestamp", &ts)
                .append_pair("sign", &STANDARD.encode(h.finalize().into_bytes()));
        }
        let mut response = client
            .post(url)
            .json(&if self.kind == "webhook" {
                body.clone()
            } else {
                json!({"msgtype":"text","text":{"content":text}})
            })
            .send()
            .await?;
        ensure!(response.status().is_success(), "rejected");
        if self.kind != "webhook" {
            let mut data = Vec::new();
            while let Some(chunk) = response.chunk().await? {
                ensure!(data.len() + chunk.len() <= 16384, "rejected");
                data.extend_from_slice(&chunk);
            }
            ensure!(
                serde_json::from_slice::<V>(&data)?["errcode"] == 0,
                "rejected"
            );
        }
        Ok(())
    }
}

#[test]
fn private_networks_and_redirecting_smtp_passwords_are_denied() {
    for ip in [
        "127.0.0.1",
        "169.254.169.254",
        "10.1.2.3",
        "::ffff:192.168.1.1",
        "::1",
        "fe80::1",
    ] {
        assert!(!allowed("unit.invalid", ip.parse().unwrap()));
    }
    let mut mail = Channel {
        kind: "email".into(),
        name: "Ops".into(),
        host: "mail.example.org".into(),
        port: 465,
        username: "ops".into(),
        secret: token(),
        sender: "a@example.org".into(),
        recipient: "b@example.org".into(),
        ..Default::default()
    };
    mail.validate(None).unwrap();
    let mut edited = Channel {
        kind: "email".into(),
        name: "Ops".into(),
        host: "other.example.org".into(),
        port: 465,
        username: "ops".into(),
        sender: mail.sender.clone(),
        recipient: mail.recipient.clone(),
        ..Default::default()
    };
    assert!(edited.validate(Some(&mail)).is_err());
}
