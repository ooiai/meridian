use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub name: String,
    pub events: Vec<String>,
    pub channels: Vec<String>,
    pub enabled: bool,
    pub recovery: bool,
    pub minutes: u64,
}

pub fn valid_name(s: &str) -> bool {
    !s.trim().is_empty() && s.chars().count() <= 60 && !s.contains(char::is_control)
}

pub fn event_title(event: &str) -> Option<&'static str> {
    Some(match event {
        "soon" => "凭据将在 7 天内到期",
        "urgent" => "凭据将在 24 小时内到期",
        "expired" => "凭据已过期",
        "renewal_failed" => "凭据自动续期受阻",
        "missing" => "暂无心跳",
        "offline" => "实例离线",
        "identity_conflict" => "实例标识冲突",
        "apply_failed" => "配置应用失败",
        "validation_failed" => "配置校验失败",
        "incompatible" => "配置不兼容",
        "stale" => "配置已过时",
        "unauthorized" => "实例未授权",
        "pending_restart" => "等待重启",
        "out_of_sync" => "版本未同步",
        _ => return None,
    })
}

impl Rule {
    // Expiry selections are thresholds. Escalation is still an active incident.
    pub fn matches(&self, event: &str) -> bool {
        self.events.iter().any(|selected| {
            selected == event
                || matches!(
                    (selected.as_str(), event),
                    ("soon", "urgent" | "expired") | ("urgent", "expired") | ("offline", "missing")
                )
        })
    }

    pub fn validate(&self, channels: &[&str]) -> Result<()> {
        let unique = |items: &[String]| {
            !items.is_empty() && items.iter().collect::<BTreeSet<_>>().len() == items.len()
        };
        ensure!(valid_name(&self.name) && self.minutes <= 10080, "invalid");
        ensure!(
            unique(&self.channels) && self.channels.iter().all(|c| channels.contains(&c.as_str())),
            "invalid"
        );
        ensure!(
            unique(&self.events) && self.events.iter().all(|e| event_title(e).is_some()),
            "invalid"
        );
        Ok(())
    }
}

// Only successful deliveries open or resolve an incident. Keep failures retryable.
#[derive(Serialize, Deserialize, Default)]
pub struct DeliveryState {
    pub active: String,
    pub sent: u64,
    pub retry: u64,
}

impl DeliveryState {
    pub fn due(&mut self, rule: &Rule, incident: &str, now: u64) -> Option<&'static str> {
        if incident.is_empty() && (!rule.recovery || self.active.is_empty()) {
            *self = Self::default();
            return None;
        }
        if now < self.retry {
            return None;
        }
        if incident.is_empty() {
            return Some("recovery");
        }
        // Acknowledging an escalation must not send the original alert again.
        if self.active.strip_prefix("escalated:") == Some(incident) {
            self.active = incident.to_owned();
        }
        if self.active != incident {
            return Some("alert");
        }
        (rule.minutes > 0 && now >= self.sent + rule.minutes * 60).then_some("reminder")
    }

    pub fn record(&mut self, incident: String, now: u64, ok: bool) {
        if ok {
            self.active = incident;
            self.sent = now;
            self.retry = 0;
        } else {
            self.retry = now + 60;
        }
    }
}

#[test]
fn delivery_retries_suppresses_duplicates_and_recovers_once() {
    let mut rule = Rule {
        id: "r".into(),
        name: "Ops".into(),
        events: vec!["expired".into()],
        channels: vec!["c".into()],
        enabled: true,
        recovery: true,
        minutes: 5,
    };
    assert!(rule.validate(&["c"]).is_ok());
    assert!(rule.validate(&["other"]).is_err());
    assert!(!rule.matches("urgent"));
    rule.events = vec!["soon".into()];
    assert!(rule.matches("soon") && rule.matches("urgent") && rule.matches("expired"));
    assert!(!rule.matches("offline"));
    rule.events = vec!["urgent".into()];
    assert!(rule.matches("expired") && !rule.matches("soon"));
    let mut s = DeliveryState::default();
    assert_eq!(s.due(&rule, "a", 10), Some("alert"));
    s.record("a".into(), 10, false);
    assert_eq!(s.due(&rule, "a", 69), None);
    assert_eq!(s.due(&rule, "a", 70), Some("alert"));
    s.record("a".into(), 70, true);
    assert_eq!(s.due(&rule, "a", 369), None);
    assert_eq!(s.due(&rule, "a", 370), Some("reminder"));
    assert_eq!(s.due(&rule, "b", 370), Some("alert"));
    rule.minutes = 0;
    assert_eq!(s.due(&rule, "a", 10000), None);
    assert_eq!(s.due(&rule, "escalated:a", 10000), Some("alert"));
    s.record("escalated:a".into(), 10000, true);
    assert_eq!(s.due(&rule, "a", 10001), None);
    assert_eq!(s.due(&rule, "", 10001), Some("recovery"));
    s.record(String::new(), 10001, true);
    assert_eq!(s.due(&rule, "", 10002), None);
}
