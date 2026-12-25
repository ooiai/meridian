use super::env::identifier;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Changes {
    pub added: Vec<String>,
    pub updated: Vec<String>,
    pub removed: Vec<String>,
}

impl Changes {
    pub fn between(old: &BTreeMap<String, String>, new: &BTreeMap<String, String>) -> Result<Self> {
        ensure!(
            (1..=256).contains(&new.len()) && old.len() <= 256,
            "invalid"
        );
        let mut delta = Self::default();
        for (name, hash) in new {
            match old.get(name) {
                None => delta.added.push(name.clone()),
                Some(v) if v != hash => delta.updated.push(name.clone()),
                _ => {}
            }
        }
        delta
            .removed
            .extend(old.keys().filter(|s| !new.contains_key(*s)).cloned());
        delta.names()?;
        Ok(delta)
    }

    pub fn names(&self) -> Result<Vec<&str>> {
        let mut names = BTreeSet::new();
        for s in self.added.iter().chain(&self.updated).chain(&self.removed) {
            ensure!(
                identifier(s) && s.len() <= 128 && names.insert(s.as_str()),
                "invalid"
            );
        }
        ensure!(names.len() <= 256, "invalid");
        Ok(names.into_iter().collect())
    }
}

#[test]
fn plans_are_disjoint_reversible_and_never_drop_the_last_service() {
    let old = BTreeMap::from([
        ("db".into(), "1".into()),
        ("web".into(), "2".into()),
        ("old".into(), "3".into()),
    ]);
    let new = BTreeMap::from([
        ("db".into(), "1".into()),
        ("web".into(), "4".into()),
        ("new".into(), "5".into()),
    ]);
    let c = Changes::between(&old, &new).unwrap();
    assert_eq!(c.names().unwrap(), ["new", "old", "web"]);
    assert_eq!(c.updated, ["web"]);
    let r = Changes::between(&new, &old).unwrap();
    assert_eq!(r.removed, c.added);
    assert_eq!(r.added, c.removed);
    assert!(Changes::between(&old, &BTreeMap::new()).is_err());
    assert!(
        Changes {
            removed: vec!["--all".into()],
            ..Default::default()
        }
        .names()
        .is_err()
    );
}
