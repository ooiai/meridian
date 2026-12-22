use super::*;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Delivery {
    Schedule { at: i64 },
    Canary { instances: Vec<String> },
}

impl Delivery {
    pub fn validate(&self, now: i64, mode: Mode, live: &Value) -> Result<()> {
        ensure!(mode == Mode::Hot, "plan_invalid");
        match self {
            Self::Schedule { at } => {
                ensure!(*at > now && *at <= now + 365 * 86400, "schedule_time")
            }
            Self::Canary { instances } => {
                let rows = live
                    .as_array()
                    .ok_or_else(|| anyhow::anyhow!("unavailable"))?;
                let active = rows
                    .iter()
                    .filter(|i| i["status"] == "active" && i["observed"] == i["applied"])
                    .filter_map(|i| i["instance"].as_str())
                    .collect::<std::collections::HashSet<_>>();
                let selected = instances.iter().collect::<std::collections::HashSet<_>>();
                ensure!(
                    !instances.is_empty()
                        && selected.len() == instances.len()
                        && selected.len() < active.len()
                        && instances.iter().all(|n| active.contains(n.as_str())),
                    "canary_targets"
                );
            }
        }
        Ok(())
    }
}

#[test]
fn rollout_requires_a_control_and_hot_configuration() {
    let live = json!([{"instance":"a","status":"active"},{"instance":"b","status":"active"}]);
    for (ids, ok) in [
        (vec!["a"], true),
        (vec![], false),
        (vec!["a", "a"], false),
        (vec!["a", "b"], false),
        (vec!["c"], false),
    ] {
        let plan = Delivery::Canary {
            instances: ids.into_iter().map(String::from).collect(),
        };
        assert_eq!(plan.validate(1, Mode::Hot, &live).is_ok(), ok);
        assert!(plan.validate(1, Mode::Restart, &live).is_err());
    }
    assert!(
        Delivery::Schedule { at: 1 }
            .validate(1, Mode::Hot, &live)
            .is_err()
    );
    assert!(
        Delivery::Schedule { at: 2 }
            .validate(1, Mode::Hot, &live)
            .is_ok()
    );
}
