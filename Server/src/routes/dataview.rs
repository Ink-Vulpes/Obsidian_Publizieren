//! `GET /api/dataview/pages` — the page index behind `dv.pages()` in DataviewJS blocks
//! (`static/js/dataviewjs.js`). Only notes the reader may see are listed; values keep
//! their YAML types, and the browser turns dates and `[[links]]` into Dataview objects.

use std::collections::HashMap;

use axum::{
    extract::{Extension, State},
    response::{IntoResponse, Json, Response},
};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::{
    auth::CurrentUser,
    vault::{NoteEntry, NoteKind},
    AppState,
};

pub async fn pages(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> Response {
    let vault = state.vault.read().await;
    let notes: Vec<NoteEntry> = vault
        .notes
        .values()
        .filter(|n| n.kind == NoteKind::Markdown && crate::routes::api::note_visible(n, &user, &state))
        .cloned()
        .collect();
    let path_of: HashMap<String, String> = notes.iter().map(|n| (n.slug.clone(), n.path.clone())).collect();
    let backlinks: HashMap<String, Vec<String>> = notes
        .iter()
        .map(|n| (n.slug.clone(), vault.backlinks.get(&n.slug).cloned().unwrap_or_default()))
        .collect();
    let root = vault.root.clone();
    drop(vault);

    // Reading every note is file I/O: keep it off the async workers.
    let pages = tokio::task::spawn_blocking(move || {
        notes
            .iter()
            .map(|n| {
                let content = std::fs::read_to_string(root.join(&n.path)).unwrap_or_default();
                // Links only to notes this reader can see.
                let links = |slugs: &[String]| -> Vec<String> {
                    let mut v: Vec<String> = slugs.iter().filter_map(|s| path_of.get(s).cloned()).collect();
                    v.sort();
                    v.dedup();
                    v
                };
                page_json(n, &content, links(&n.link_slugs), links(backlinks.get(&n.slug).map_or(&[], |v| v)))
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();

    Json(json!({ "pages": pages })).into_response()
}

fn page_json(n: &NoteEntry, content: &str, outlinks: Vec<String>, inlinks: Vec<String>) -> Value {
    let (fm, body) = crate::parser::markdown::split_frontmatter(content);
    let frontmatter = fm
        .and_then(|f| serde_yaml::from_str::<serde_yaml::Value>(f).ok())
        .map(yaml_to_json)
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    let aliases = match frontmatter.get("aliases").or_else(|| frontmatter.get("alias")) {
        Some(Value::Array(a)) => a.clone(),
        Some(Value::String(s)) => vec![Value::String(s.clone())],
        _ => vec![],
    };

    let (folder, name) = match n.path.rsplit_once('/') {
        Some((dir, file)) => (dir.to_string(), file.to_string()),
        None => (String::new(), n.path.clone()),
    };
    let name = name.strip_suffix(".md").unwrap_or(&name).to_string();
    let etags: Vec<String> = n.tags.iter().map(|t| format!("#{}", t.trim_start_matches('#'))).collect();
    // `#a/b` also counts as `#a`, as in Dataview.
    let mut tags: Vec<String> = Vec::new();
    for t in &etags {
        let mut prefix = String::new();
        for part in t.split('/') {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            if !tags.contains(&prefix) {
                tags.push(prefix.clone());
            }
        }
    }

    let (fields, tasks) = scan_body(body);
    json!({
        "path": n.path,
        "slug": n.slug,
        "name": name,
        "title": n.title,
        "folder": folder,
        "ext": "md",
        "size": content.len(),
        "ctime": n.file_created.and_then(iso),
        "mtime": n.file_modified.and_then(iso),
        "tags": tags,
        "etags": etags,
        "aliases": aliases,
        "outlinks": outlinks,
        "inlinks": inlinks,
        "frontmatter": frontmatter,
        "fields": fields,
        "tasks": tasks,
    })
}

fn iso(secs: i64) -> Option<String> {
    chrono::DateTime::from_timestamp(secs, 0).map(|d| d.to_rfc3339())
}

/// YAML → JSON; non-string keys become strings, tagged values keep their inner value.
fn yaml_to_json(v: serde_yaml::Value) -> Value {
    use serde_yaml::Value as Y;
    match v {
        Y::Null => Value::Null,
        Y::Bool(b) => Value::Bool(b),
        Y::Number(n) => n
            .as_i64()
            .map(Value::from)
            .or_else(|| n.as_f64().and_then(serde_json::Number::from_f64).map(Value::Number))
            .unwrap_or(Value::Null),
        Y::String(s) => Value::String(s),
        Y::Sequence(seq) => Value::Array(seq.into_iter().map(yaml_to_json).collect()),
        Y::Mapping(m) => {
            let mut obj = Map::new();
            for (k, v) in m {
                let key = match k {
                    Y::String(s) => s,
                    other => serde_yaml::to_string(&other).unwrap_or_default().trim().to_string(),
                };
                obj.insert(key, yaml_to_json(v));
            }
            Value::Object(obj)
        }
        Y::Tagged(t) => yaml_to_json(t.value),
    }
}

static TASK_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]\s?(.*)$").unwrap());
/// `Key:: value` on its own line (optionally as a list item).
static LINE_FIELD_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^\s*(?:[-*+]\s+)?(?:\[.\]\s+)?([^\s\[\]()*:#`>][^\[\]()*:`]*?)::\s*(.*?)\s*$").unwrap());
/// `[key:: value]` or `(key:: value)` inside a line.
static INLINE_FIELD_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[\[(]([^\[\]():]+?)::\s*([^\[\]()]*?)\s*[\])]").unwrap());
static TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?:^|\s)(#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)").unwrap());

/// Inline fields (repeated keys become lists) and tasks of a note body, skipping code blocks.
fn scan_body(body: &str) -> (Value, Value) {
    let mut fields: Map<String, Value> = Map::new();
    let mut tasks: Vec<Value> = Vec::new();
    let mut add = |key: &str, value: &str| {
        let key = key.trim();
        if key.is_empty() {
            return;
        }
        let value = Value::String(value.trim().to_string());
        match fields.get_mut(key) {
            Some(Value::Array(list)) => list.push(value),
            Some(existing) => {
                let first = existing.take();
                *existing = Value::Array(vec![first, value]);
            }
            None => {
                fields.insert(key.to_string(), value);
            }
        }
    };

    let mut fence: Option<&str> = None;
    for (i, line) in body.lines().enumerate() {
        let trimmed = line.trim_start();
        if let Some(f) = fence {
            if trimmed.starts_with(f) {
                fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            fence = Some(&trimmed[..3]);
            continue;
        }

        let mut bracketed = false;
        for c in INLINE_FIELD_RE.captures_iter(line) {
            add(&c[1], &c[2]);
            bracketed = true;
        }
        if !bracketed {
            if let Some(c) = LINE_FIELD_RE.captures(line) {
                add(&c[1], &c[2]);
            }
        }

        if let Some(c) = TASK_RE.captures(line) {
            let status = c[1].to_string();
            let text = c[2].trim().to_string();
            let tags: Vec<String> = TAG_RE.captures_iter(&text).map(|t| t[1].to_string()).collect();
            tasks.push(json!({
                "text": text,
                "status": status,
                "completed": status == "x" || status == "X",
                "checked": status != " ",
                "line": i,
                "tags": tags,
            }));
        }
    }
    (Value::Object(fields), Value::Array(tasks))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_and_tasks() {
        let body = "Rating:: 5\n- [ ] Buy milk #home [due:: 2026-01-02]\n- [x] Done\n```\nfake:: no\n- [ ] not a task\n```\nTags:: a\nTags:: b\nhttps://example.com\n";
        let (fields, tasks) = scan_body(body);
        assert_eq!(fields["Rating"], "5");
        assert_eq!(fields["due"], "2026-01-02");
        assert_eq!(fields["Tags"], json!(["a", "b"]));
        assert!(fields.get("fake").is_none() && fields.get("https").is_none());
        let tasks = tasks.as_array().unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0]["completed"], false);
        assert_eq!(tasks[0]["tags"], json!(["#home"]));
        assert_eq!(tasks[1]["completed"], true);
    }

    #[test]
    fn yaml_keeps_types() {
        let y: serde_yaml::Value = serde_yaml::from_str("n: 3\nf: 1.5\nb: true\nlist: [a, b]\nd: 2024-05-01\n1: x").unwrap();
        let j = yaml_to_json(y);
        assert_eq!(j["n"], 3);
        assert_eq!(j["f"], 1.5);
        assert_eq!(j["b"], true);
        assert_eq!(j["list"], json!(["a", "b"]));
        assert_eq!(j["d"], "2024-05-01");
        assert_eq!(j["1"], "x");
    }
}
