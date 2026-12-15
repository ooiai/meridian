use serde::{Deserialize, Serialize};
use serde_json::Value;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    pub project: String,
    pub environment: String,
    pub application: String,
    pub cluster: String,
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct Contract {
    pub version: String,
    pub digest: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub scope: Scope,
    pub deployment: String,
    pub contract: Contract,
    pub release_id: String,
    pub version: String,
    pub mode: String,
    pub sets: Value,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Request {
    pub scope: Scope,
    pub deployment: String,
    pub supported: Vec<Contract>,
    pub instance: String,
    pub run_id: String,
    pub build: String,
    pub observed: Option<String>,
    pub applied: Option<String>,
    pub status: String,
}
pub const STATES: &[&str] = &[
    "starting",
    "active",
    "pending_restart",
    "validation_failed",
    "apply_failed",
    "incompatible",
    "stale",
    "unauthorized",
    "stopping",
];
