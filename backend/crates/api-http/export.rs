// Compile with rustc alone so the console build needs no server dependencies.
#[path = "src/browser.rs"]
mod browser;

use browser::{CALLBACK, Operation};
use std::collections::BTreeSet;

fn main() {
    let mut paths = BTreeSet::new();
    for op in Operation::ALL {
        let path = op.path();
        let name = path
            .strip_prefix("/config/")
            .or_else(|| path.strip_prefix("/auth/"))
            .expect("only auth and config routes may reach the console");
        assert!(
            !name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase()),
            "invalid route: {path}"
        );
        assert!(
            !matches!(
                name,
                "credential" | "issue" | "import" | "secret" | "callback"
            ),
            "reserved route: {path}"
        );
        assert!(paths.insert(path), "duplicate route: {path}");
    }
    assert_eq!(CALLBACK, "/auth/callback");
    println!(
        r#"{{"GET":["{CALLBACK}"],"WS":["{}"],"POST":["{}"]}}"#,
        Operation::Terminal.path(),
        paths.into_iter().collect::<Vec<_>>().join(r#"",""#)
    );
}
