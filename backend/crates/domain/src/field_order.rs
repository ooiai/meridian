use super::*;
use std::collections::BTreeSet;

// Group and field paths have independent ranks. Names cannot contain dots.
pub fn field_order(schema: &Schema, preferred: &[String]) -> Vec<String> {
    let mut remaining = BTreeSet::new();
    for (group, definition) in schema {
        for (key, rule) in &definition.fields {
            if rule.editable || rule.access.is_some() {
                remaining.insert(group.clone());
                remaining.insert(format!("{group}.{key}"));
            }
        }
    }
    let mut paths: Vec<_> = preferred.iter().filter_map(|p| remaining.take(p)).collect();
    paths.extend(remaining);
    paths
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keep_existing_ranks_append_imports_and_drop_removed_or_hidden_paths() {
        let field = json!({"kind":"string","mode":"hot","editable":true});
        let schema = serde_json::from_value(json!({
            "z":{"required":true,"fields":{"title":field,"beta":field,"alpha":field,
                "hidden":{"kind":"string","mode":"hot"}}},
            "a":{"required":true,"fields":{"x":field}}
        }))
        .unwrap();
        let preferred = [
            "z", "z.title", "gone", "z.hidden", "z.beta", "z.title", "z.alpha",
        ]
        .map(String::from);
        assert_eq!(
            field_order(&schema, &preferred),
            ["z", "z.title", "z.beta", "z.alpha", "a", "a.x"]
        );
    }
}
