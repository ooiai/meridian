use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub fn identifier(key: &str) -> bool {
    !key.is_empty()
        && !key.starts_with('-')
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
pub fn sensitive(text: &str) -> bool {
    let upper = text.to_ascii_uppercase();
    [
        "PASSWORD",
        "PASSWD",
        "PASS=",
        "PASS:",
        "KEY=",
        "KEY:",
        "SECRET",
        "TOKEN",
        "PRIVATE_KEY",
        "API_KEY",
        "CREDENTIAL",
        "PRIVATE KEY",
        "DATABASE_URL",
        "ACCESS_KEY",
        "AUTHORIZATION",
        "BEARER ",
        "JWT_KEY",
        "REQUIREPASS",
        "MASTERAUTH",
        "PASS_PHRASE",
        "PASSPHRASE",
        "_KEY",
        "_PASS",
        "_AUTH",
        "APIKEY",
        "ACCESSKEY",
        "_PWD",
        "COOKIE",
        "SESSION_ID",
        "_DSN",
        "SIGNATURE",
        "ENCRYPTION",
        "AUTH:",
        "AUTH=",
        "PWD:",
        "PWD=",
        "-----BEGIN",
        "PRIVATEKEY",
    ]
    .iter()
    .any(|key| upper.contains(key))
}

// Only simple public assignments are exported. Retain all private lines on host.
pub fn private_value(value: &str) -> bool {
    let v = value.trim_matches(['\'', '"']);
    v.contains("://") && v.contains('@')
        || v.contains('$')
        || v.len() >= 32
            && !v.contains(char::is_whitespace)
            && v.bytes().any(|b| b.is_ascii_digit())
}
pub fn env_lines(text: &str) -> Result<BTreeMap<&str, &str>> {
    let mut lines = BTreeMap::new();
    for line in text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        let (key, raw) = line.split_once('=').context("invalid")?;
        let val = if raw.starts_with(['\'', '"']) {
            let quote = raw.as_bytes()[0];
            let end = raw
                .as_bytes()
                .iter()
                .enumerate()
                .skip(1)
                .find(|(i, b)| **b == quote && raw.as_bytes()[i - 1] != b'\\')
                .context("unsupported")?
                .0
                + 1;
            ensure!(
                raw.len() == end || raw[end..].starts_with(" #"),
                "unsupported"
            );
            &raw[..end]
        } else {
            raw.split_once(" #").map_or(raw, |(v, _)| v)
        };
        ensure!(
            identifier(key)
                && !key.starts_with("COMPOSE_")
                && !key.starts_with("DOCKER_")
                && !val.contains(['\0', '\r', '`'])
                && !val.ends_with('\\')
                && lines.insert(key, val).is_none(),
            "invalid"
        );
    }
    Ok(lines)
}

// Only the encrypted job payload and the bound agent carry this snapshot.
// Keep the original bytes (including comments and missing files) for rollback.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Environment {
    pub source: Option<String>,
}

const MARKER: &str = "meridian:secret";

impl Environment {
    pub fn split(&self) -> Result<(String, BTreeMap<&str, &str>)> {
        let raw = self.source.as_deref().unwrap_or_default();
        let marked = raw
            .lines()
            .filter(|l| l.contains(MARKER))
            .filter_map(|l| l.trim().split_once('=').map(|(k, _)| k))
            .collect::<BTreeSet<_>>();
        let mut public = String::new();
        let mut secrets = BTreeMap::new();
        for (k, v) in env_lines(raw)? {
            if sensitive(&format!("{k}=")) || private_value(v) || marked.contains(k) {
                secrets.insert(k, v);
            } else {
                public.push_str(&format!("{k}={v}\n"));
            }
        }
        Ok((public, secrets))
    }

    pub fn update(&self, public: &str, changes: &BTreeMap<String, Option<String>>) -> Result<Self> {
        let (prior, secrets) = self.split()?;
        if changes.is_empty() && public == prior {
            return Ok(self.clone());
        }
        ensure!(
            public
                .lines()
                .all(|l| !l.trim().starts_with('#') && !l.contains(" #")),
            "invalid"
        );
        let values = env_lines(public)?;
        ensure!(
            values.iter().all(|(k, v)| !secrets.contains_key(k)
                && !changes.contains_key(*k)
                && !sensitive(&format!("{k}="))
                && !private_value(v)
                && !v.contains(MARKER)),
            "secret"
        );
        let mut remaining: BTreeMap<&str, String> =
            values.iter().map(|(&k, v)| (k, (*v).to_owned())).collect();
        for (&key, &value) in &secrets {
            if !changes.contains_key(key) {
                remaining.insert(key, value.to_owned());
            }
        }
        for (key, change) in changes {
            ensure!(
                identifier(key)
                    && key.len() <= 128
                    && !key.starts_with("COMPOSE_")
                    && !key.starts_with("DOCKER_"),
                "invalid"
            );
            if let Some(value) = change {
                ensure!(
                    !value.is_empty()
                        && value.len() <= 8192
                        && !value.contains(['\n', '\r', '\0', '`'])
                        && !value.ends_with('\\'),
                    "secret"
                );
                remaining.insert(key, format!("'{}'", value.replace('\'', "\\'")));
            } else {
                ensure!(secrets.contains_key(key.as_str()), "invalid");
            }
        }
        let raw = self.source.as_deref().unwrap_or_default();
        let original = env_lines(raw)?;
        let mut out = String::new();
        for line in raw.split_inclusive('\n') {
            let Some((k, _)) = line
                .trim()
                .split_once('=')
                .filter(|(k, _)| original.contains_key(*k))
            else {
                out.push_str(line);
                continue;
            };
            let Some(value) = remaining.remove(k) else {
                continue;
            };
            if value == original[k] && !changes.contains_key(k) {
                out.push_str(line);
                continue;
            }
            let (_, tail) = line.split_once('=').context("invalid")?;
            let tail = &tail[original[k].len()..];
            out.push_str(&format!("{k}={value}"));
            if changes.contains_key(k) && !tail.contains(MARKER) && !sensitive(&format!("{k}=")) {
                out.push_str(" # meridian:secret");
            }
            out.push_str(tail);
        }
        for (k, v) in remaining {
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
            let marker = if changes.contains_key(k) && !sensitive(&format!("{k}=")) {
                " # meridian:secret"
            } else {
                ""
            };
            out.push_str(&format!("{k}={v}{marker}\n"));
        }
        let next = Self { source: Some(out) };
        let (visible, hidden) = next.split()?;
        ensure!(
            env_lines(&visible)? == values
                && changes
                    .iter()
                    .all(|(k, v)| hidden.contains_key(k.as_str()) == v.is_some()),
            "secret"
        );
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn secret_patch_preserves_unrelated_assignments_and_rejects_injection() {
        let original = Environment {
            source: Some("# preserve\r\nMODE=one # note\r\nAPI_KEY=old\r\n".into()),
        };
        let patch = BTreeMap::from([
            ("API_KEY".into(), None),
            ("OTHER".into(), Some("a $literal # punctuation".into())),
        ]);
        let next = original.update("MODE=next\n", &patch).unwrap();
        assert!(
            next.source
                .as_ref()
                .unwrap()
                .starts_with("# preserve\r\nMODE=next # note\r\n")
        );
        let (visible, hidden) = next.split().unwrap();
        assert_eq!(visible, "MODE=next\n");
        assert_eq!(hidden.keys().copied().collect::<Vec<_>>(), ["OTHER"]);
        assert!(next.update("OTHER=plain", &BTreeMap::new()).is_err());
        for (key, value) in [
            ("COMPOSE_FILE", "other"),
            ("NAME", "one\nTWO=two"),
            ("NAME=bad", "two"),
        ] {
            assert!(
                original
                    .update("", &BTreeMap::from([(key.into(), Some(value.into()))]))
                    .is_err()
            );
        }
    }
}
