/// Obsidian Bases renderer.
///
/// Parses a `.base` YAML file (or an inline `base` code block). The server
/// applies the filters and the reader's visibility, then emits
/// - the data as JSON (`script.base-data`) for the interactive view in
///   `static/js/bases.js` (view switcher, sort, filter, search, columns,
///   table / cards / list, grouping, summaries), and
/// - a static table/list fallback for exports and clients without JavaScript.
///
/// Supported filters: global + per-view; `and` / `or` / `not` trees;
/// comparisons (==, !=, <, <=, >, >=); `file.hasTag()`, `file.inFolder()`,
/// `file.hasLink()`; `.toString().contains()` / `.includes()`.
///
/// Not supported: formulas (columns stay empty), `this.*`, map / kanban views
/// (shown as table).

use crate::vault::{NoteEntry, Vault};
use serde_json::json;
use serde_yaml::Value;
use std::collections::HashMap;

// ── Public API ────────────────────────────────────────────────────────────────

/// Render a `.base` file's YAML content. `visible` is the reader's visibility
/// check; `source_slug` is the note or base file being rendered.
pub fn render_base(
    yaml: &str,
    vault: &Vault,
    visible: &dyn Fn(&NoteEntry) -> bool,
    source_slug: &str,
) -> String {
    match serde_yaml::from_str::<Value>(yaml) {
        Ok(doc) => render_doc(&doc, vault, visible, source_slug),
        Err(e) => format!(
            "<div class=\"bases-error\">⚠ Bases-Fehler: {}</div>",
            html_escape(&e.to_string())
        ),
    }
}

/// Replace all ` ```base ` code blocks in `content`; `hold` receives the rendered
/// HTML and returns what to put in its place (a placeholder kept from later steps).
pub fn render_base_blocks(
    content: &str,
    vault: &Vault,
    visible: &dyn Fn(&NoteEntry) -> bool,
    source_slug: &str,
    hold: &mut dyn FnMut(String) -> String,
) -> String {
    let mut result = String::with_capacity(content.len());
    let mut rest = content;

    while let Some(start) = rest.find("```base") {
        result.push_str(&rest[..start]);
        let after = &rest[start + 3..]; // skip ```
        let lang_end = after.find('\n').unwrap_or(after.len());
        let body_start = &after[lang_end..];

        if let Some(end) = body_start.find("\n```") {
            let yaml = body_start[..end].trim();
            result.push_str(&hold(render_base(yaml, vault, visible, source_slug)));
            rest = &body_start[end + 4..];
        } else {
            result.push_str(&rest[start..]);
            return result;
        }
    }
    result.push_str(rest);
    result
}

// ── Document rendering ────────────────────────────────────────────────────────

fn render_doc(
    doc: &Value,
    vault: &Vault,
    visible: &dyn Fn(&NoteEntry) -> bool,
    source_slug: &str,
) -> String {
    let global_filter = doc.get("filters");
    let properties = parse_properties(doc.get("properties"));

    let views: Vec<Value> = match doc.get("views").and_then(|v| v.as_sequence()) {
        Some(seq) if !seq.is_empty() => seq.to_vec(),
        _ => vec![Value::Mapping(Default::default())],
    };

    // Notes passing the reader's visibility and the base-wide filter, by title.
    let mut base_notes: Vec<&NoteEntry> = vault
        .notes
        .values()
        .filter(|n| n.kind == crate::vault::NoteKind::Markdown && visible(n))
        .filter(|n| global_filter.map(|f| eval_filter(f, n)).unwrap_or(true))
        .collect();
    base_notes.sort_by(|a, b| {
        crate::sorting::text_key(&a.title)
            .cmp(&crate::sorting::text_key(&b.title))
            .then_with(|| a.slug.cmp(&b.slug))
    });

    let mut static_html = String::new();
    let mut views_json = Vec::new();
    for view in &views {
        let view_filter = view.get("filters");
        let rows: Vec<usize> = base_notes
            .iter()
            .enumerate()
            .filter(|(_, n)| view_filter.map(|f| eval_filter(f, n)).unwrap_or(true))
            .map(|(i, _)| i)
            .collect();
        let view_notes: Vec<&NoteEntry> = rows.iter().map(|&i| base_notes[i]).collect();
        static_html.push_str(&render_static_view(view, view_notes, &properties));
        views_json.push(view_json(view, rows, &base_notes, vault));
    }

    let data = json!({
        "views": views_json,
        "properties": properties,
        "notes": base_notes.iter().map(|n| note_json(n, vault, visible)).collect::<Vec<_>>(),
        "source": source_slug,
    });
    // `</` would end the script element early.
    let data = data.to_string().replace("</", "<\\/");
    format!(
        "<div class=\"base-root\"><script type=\"application/json\" class=\"base-data\">{data}</script><div class=\"base-static\">{}</div></div>",
        static_html.trim_end()
    )
}

/// View configuration as the interactive view needs it; `rows` index into `notes`.
fn view_json(view: &Value, rows: Vec<usize>, notes: &[&NoteEntry], vault: &Vault) -> serde_json::Value {
    let yaml_json = |key: &str| {
        view.get(key)
            .and_then(|v| serde_json::to_value(v).ok())
            .unwrap_or(serde_json::Value::Null)
    };
    // Cards: resolve the cover image of each row once on the server.
    let image_prop = view.get("image").and_then(|v| v.as_str()).map(str::to_string);
    let images: HashMap<String, String> = image_prop
        .as_deref()
        .map(|prop| {
            rows.iter()
                .filter_map(|&i| image_url(notes[i], prop, vault).map(|u| (i.to_string(), u)))
                .collect()
        })
        .unwrap_or_default();
    json!({
        "name": view.get("name").and_then(|v| v.as_str()),
        "type": view.get("type").and_then(|v| v.as_str()).unwrap_or("table"),
        "rows": rows,
        "order": yaml_json("order"),
        "sort": yaml_json("sort"),
        "groupBy": yaml_json("groupBy"),
        "limit": yaml_json("limit"),
        "columnSize": yaml_json("columnSize"),
        "summaries": yaml_json("summaries"),
        "image": image_prop,
        "imageFit": yaml_json("imageFit"),
        "imageAspectRatio": yaml_json("imageAspectRatio"),
        "cardSize": yaml_json("cardSize"),
        "rowHeight": yaml_json("rowHeight"),
        "images": images,
    })
}

/// One row: file properties plus every frontmatter value as raw text (`v`) and
/// HTML with links resolved like in the note itself (`h`).
fn note_json(note: &NoteEntry, vault: &Vault, visible: &dyn Fn(&NoteEntry) -> bool) -> serde_json::Value {
    let props: serde_json::Map<String, serde_json::Value> = note
        .frontmatter
        .iter()
        .map(|(k, v)| {
            let html = crate::parser::markdown::render_meta_value(v, vault, &note.slug);
            (k.clone(), json!({ "v": v, "h": html }))
        })
        .collect();
    let links: Vec<&str> = note
        .link_slugs
        .iter()
        .filter_map(|s| vault.notes.get(s))
        .filter(|n| visible(n))
        .map(|n| n.title.as_str())
        .collect();
    let path = note.path.replace('\\', "/");
    let folder = path.rsplit_once('/').map_or("", |(dir, _)| dir).to_string();
    let ext = std::path::Path::new(&path).extension().and_then(|e| e.to_str()).unwrap_or("").to_string();
    json!({
        "slug": note.slug,
        "href": format!("/note/{}", note.slug.split('/').map(urlencoding::encode).collect::<Vec<_>>().join("/")),
        "title": note.title,
        "path": path,
        "folder": folder,
        "ext": ext,
        "tags": note.tags,
        "ctime": note.file_created.map(|s| s * 1000),
        "mtime": note.file_modified.map(|s| s * 1000),
        "links": links,
        "props": props,
    })
}

/// Cover image of a card: `[[bild.png]]`, a vault path or a web address.
fn image_url(note: &NoteEntry, prop: &str, vault: &Vault) -> Option<String> {
    let raw = note_field(note, prop);
    let raw = raw.trim().trim_matches('"');
    if raw.is_empty() {
        return None;
    }
    if raw.starts_with("http://") || raw.starts_with("https://") {
        return Some(raw.to_string());
    }
    let target = raw.trim_start_matches("![[").trim_start_matches("[[").trim_end_matches("]]");
    let target = target.split('|').next().unwrap_or(target).trim();
    vault.resolve_asset(target)
}

/// Static rendering of one view (fallback for exports / no JavaScript).
fn render_static_view(view: &Value, mut notes: Vec<&NoteEntry>, properties: &HashMap<String, String>) -> String {
    {
        let view_type = view
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("table");
        let view_name = view.get("name").and_then(|v| v.as_str());
        let limit = view.get("limit").and_then(|v| v.as_u64()).map(|n| n as usize);

        // `order` = column list (which properties to display as columns)
        let order_cols: Option<Vec<String>> = view
            .get("order")
            .and_then(|v| v.as_sequence())
            .map(|seq| {
                seq.iter()
                    .filter_map(|v| v.as_str())
                    .map(|s| s.to_string())
                    .collect()
            });

        // `sort` = sort specification [{property, direction}, ...]
        let sort_spec: Vec<(String, bool)> = view
            .get("sort")
            .and_then(|v| v.as_sequence())
            .map(|seq| {
                seq.iter()
                    .filter_map(|entry| {
                        let prop = entry.get("property").and_then(|p| p.as_str())?;
                        let desc = entry
                            .get("direction")
                            .and_then(|d| d.as_str())
                            .map(|d| d.to_uppercase() == "DESC")
                            .unwrap_or(false);
                        Some((prop.to_string(), desc))
                    })
                    .collect()
            })
            .unwrap_or_default();

        let group_by: Option<(String, bool)> = view.get("groupBy").and_then(|gb| {
            let prop = gb.get("property").and_then(|p| p.as_str())?;
            let desc = gb
                .get("direction")
                .and_then(|d| d.as_str())
                .map(|d| d.to_uppercase() == "DESC")
                .unwrap_or(false);
            Some((prop.to_string(), desc))
        });

        // Typed comparison (numbers, dates, yes/no, text); empty values last.
        // `notes` arrive sorted by title, so stable sorts keep that as tie-breaker.
        for (field, desc) in sort_spec.iter().rev() {
            sort_typed(&mut notes, field, *desc);
        }
        // Groups last, stable relative to the sort above.
        if let Some((ref gb_prop, desc)) = group_by {
            sort_typed(&mut notes, gb_prop, desc);
        }

        // Limit
        if let Some(n) = limit {
            notes.truncate(n);
        }

        // Determine display columns from `order`, filtering out file.* special names
        // that aren't real property columns (file.name is always shown as the link).
        let cols: Vec<String> = if let Some(ref ord) = order_cols {
            ord.iter()
                .filter(|f| {
                    let lower = f.to_lowercase();
                    lower != "file.name"
                        && lower != "file.link"
                        && lower != "file.title"
                        && lower != "file.path"
                        && lower != "file.slug"
                        && lower != "file.folder"
                        && lower != "file.ext"
                        && lower != "file.mtime"
                        && lower != "file.ctime"
                })
                .cloned()
                .collect()
        } else {
            properties.keys().cloned().collect()
        };

        match view_type {
            "list" => render_list_view(&notes, view_name),
            _ => render_table_view(
                &notes,
                &cols,
                properties,
                view_name,
                group_by.as_ref().map(|(p, _)| p.as_str()),
            ),
        }
    }
}

/// Stable sort by `field`, compared by the type all its values share.
fn sort_typed(notes: &mut [&NoteEntry], field: &str, desc: bool) {
    let raw: Vec<String> = notes.iter().map(|n| note_field(n, field)).collect();
    let kind = crate::sorting::detect_kind(raw.iter().map(String::as_str));
    let mut keyed: Vec<(Option<crate::sorting::SortValue>, &NoteEntry)> = notes
        .iter()
        .zip(&raw)
        .map(|(n, v)| (crate::sorting::sort_value_of(v, kind), *n))
        .collect();
    keyed.sort_by(|a, b| crate::sorting::compare(&a.0, &b.0, desc));
    for (slot, (_, note)) in notes.iter_mut().zip(keyed) {
        *slot = note;
    }
}

// ── Filtering ─────────────────────────────────────────────────────────────────

fn eval_filter(filter: &Value, note: &NoteEntry) -> bool {
    match filter {
        Value::String(s) => eval_expr(s.trim(), note),
        Value::Mapping(map) => {
            if let Some(and_list) = map.get("and").and_then(|v| v.as_sequence()) {
                return and_list.iter().all(|f| eval_filter(f, note));
            }
            if let Some(or_list) = map.get("or").and_then(|v| v.as_sequence()) {
                return or_list.iter().any(|f| eval_filter(f, note));
            }
            if let Some(not_list) = map.get("not").and_then(|v| v.as_sequence()) {
                return !not_list.iter().any(|f| eval_filter(f, note));
            }
            true
        }
        Value::Sequence(seq) => seq.iter().all(|f| eval_filter(f, note)),
        _ => true,
    }
}

fn eval_expr(expr: &str, note: &NoteEntry) -> bool {
    // file.hasTag("x")
    if let Some(inner) = expr.strip_prefix("file.hasTag(").and_then(|s| s.strip_suffix(')')) {
        let tag = inner.trim().trim_matches('"').trim_matches('\'').to_lowercase();
        return note.tags.iter().any(|t| t.to_lowercase() == tag)
            || note
                .frontmatter
                .get("tags")
                .map(|t| t.to_lowercase().contains(&tag))
                .unwrap_or(false);
    }
    // file.inFolder("x") — matches note in the folder or any sub-folder
    if let Some(inner) = expr.strip_prefix("file.inFolder(").and_then(|s| s.strip_suffix(')')) {
        let folder = inner.trim().trim_matches('"').trim_matches('\'');
        let folder = folder.trim_end_matches('/');
        return note.slug.starts_with(&format!("{}/", folder)) || note.slug == folder;
    }
    // file.hasLink("x")
    if let Some(inner) = expr.strip_prefix("file.hasLink(").and_then(|s| s.strip_suffix(')')) {
        let target = inner.trim().trim_matches('"').trim_matches('\'').to_lowercase();
        // Match the link as written, or the note it resolves to (by path or name).
        return note.links_to.iter().any(|l| l.to_lowercase() == target)
            || note.link_slugs.iter().any(|s| {
                let s = s.to_lowercase();
                s == target || s.rsplit('/').next() == Some(target.as_str())
            });
    }

    // property.toString().contains("value") — case-insensitive substring match
    if let Some(pos) = expr.find(".toString().contains(") {
        let field = &expr[..pos];
        let rest = &expr[pos + ".toString().contains(".len()..];
        if let Some(rest2) = rest.strip_suffix(')') {
            let needle = rest2.trim().trim_matches('"').trim_matches('\'').to_lowercase();
            let val = note_field(note, field).to_lowercase();
            return val.contains(&needle);
        }
    }
    // property.includes("value") — same as contains
    if let Some(pos) = expr.find(".includes(") {
        let field = &expr[..pos];
        let rest = &expr[pos + ".includes(".len()..];
        if let Some(rest2) = rest.strip_suffix(')') {
            let needle = rest2.trim().trim_matches('"').trim_matches('\'').to_lowercase();
            let val = note_field(note, field).to_lowercase();
            return val.contains(&needle);
        }
    }

    // Comparison operators — longest first to avoid ">=" being split as ">"
    for op in &["!=", ">=", "<=", ">", "<", "==", "="] {
        if let Some(pos) = find_op(expr, op) {
            let lhs = expr[..pos].trim();
            let rhs = expr[pos + op.len()..].trim().trim_matches('"').trim_matches('\'');
            let lv = note_field(note, lhs).to_lowercase();
            let rv = rhs.to_lowercase();
            return match *op {
                "=" | "==" => lv == rv,
                "!=" => lv != rv,
                ">" => lv > rv,
                "<" => lv < rv,
                ">=" => lv >= rv,
                "<=" => lv <= rv,
                _ => false,
            };
        }
    }
    true
}

/// Find operator position, ignoring occurrences inside parentheses or quotes.
fn find_op(expr: &str, op: &str) -> Option<usize> {
    let bytes = expr.as_bytes();
    let op_bytes = op.as_bytes();
    let mut depth = 0usize;
    let mut in_quote = false;
    let mut quote_char = b'"';
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if in_quote {
            if b == quote_char {
                in_quote = false;
            }
            i += 1;
            continue;
        }
        if b == b'"' || b == b'\'' {
            in_quote = true;
            quote_char = b;
            i += 1;
            continue;
        }
        if b == b'(' {
            depth += 1;
            i += 1;
            continue;
        }
        if b == b')' {
            depth = depth.saturating_sub(1);
            i += 1;
            continue;
        }
        if depth == 0 && bytes[i..].starts_with(op_bytes) {
            // For ">" make sure it's not part of ">="
            if op == ">" && bytes.get(i + 1) == Some(&b'=') {
                i += 1;
                continue;
            }
            if op == "<" && bytes.get(i + 1) == Some(&b'=') {
                i += 1;
                continue;
            }
            // For "=" make sure it's not part of "==" or "!=" or ">=" or "<="
            if op == "=" {
                if i > 0 && (bytes[i - 1] == b'!' || bytes[i - 1] == b'>' || bytes[i - 1] == b'<') {
                    i += 1;
                    continue;
                }
                if bytes.get(i + 1) == Some(&b'=') {
                    i += 1;
                    continue;
                }
            }
            return Some(i);
        }
        i += 1;
    }
    None
}

// ── Field access ──────────────────────────────────────────────────────────────

fn note_field(note: &NoteEntry, field: &str) -> String {
    let f = field.trim();
    match f.to_lowercase().as_str() {
        "file.name" | "file.title" | "file.link" => note.title.clone(),
        "file.path" => note.path.clone(),
        "file.slug" => note.slug.clone(),
        "file.ext" => std::path::Path::new(&note.path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_string(),
        "file.folder" => {
            // Return the direct parent folder path (not just the last segment)
            let p = note.path.replace('\\', "/");
            let normalized = p.trim_end_matches('/');
            if let Some(slash) = normalized.rfind('/') {
                normalized[..slash].to_string()
            } else {
                String::new()
            }
        }
        "file.tags" | "tags" => note.tags.join(", "),
        "file.mtime" | "file.ctime" => String::new(), // not available server-side
        _ => {
            // Strip note. prefix so "note.Kategorien" → "Kategorien"
            // Use ORIGINAL case (f, not lowercased) for frontmatter lookups
            let key = f.strip_prefix("note.").unwrap_or(f);
            // Try original case first, then lowercase fallback
            note.frontmatter
                .get(key)
                .or_else(|| note.frontmatter.get(&key.to_lowercase()))
                .cloned()
                .unwrap_or_default()
        }
    }
}

// ── Properties parsing ────────────────────────────────────────────────────────

fn parse_properties(val: Option<&Value>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(Value::Mapping(m)) = val else {
        return map;
    };
    for (k, v) in m {
        let key = k.as_str().unwrap_or("").to_string();
        let display = v
            .get("displayName")
            .and_then(|d| d.as_str())
            .unwrap_or(&key)
            .to_string();
        if !key.is_empty() {
            map.insert(key, display);
        }
    }
    map
}

// ── Rendering ─────────────────────────────────────────────────────────────────

fn render_table_view(
    notes: &[&NoteEntry],
    cols: &[String],
    properties: &HashMap<String, String>,
    name: Option<&str>,
    group_by: Option<&str>,
) -> String {
    let mut s = String::new();
    if let Some(n) = name {
        s.push_str(&format!(
            "<h3 class=\"bases-view-name\">{}</h3>\n",
            html_escape(n)
        ));
    }

    if notes.is_empty() {
        s.push_str("<p class=\"bases-empty\"><em>(Keine Ergebnisse)</em></p>\n");
        return s;
    }

    // Effective columns: use `cols` if provided, else fall back to properties map
    let effective_cols: Vec<(String, String)> = if cols.is_empty() {
        let mut v: Vec<(String, String)> = properties
            .iter()
            .map(|(k, display)| (k.clone(), display.clone()))
            .collect();
        v.sort_by(|a, b| a.0.cmp(&b.0));
        v
    } else {
        cols.iter()
            .map(|c| {
                let display = properties.get(c).cloned().unwrap_or_else(|| {
                    // Strip note. prefix for display
                    let raw = c.strip_prefix("note.").unwrap_or(c);
                    raw.split('.').last().unwrap_or(raw).to_string()
                });
                (c.clone(), display)
            })
            .collect()
    };

    s.push_str("<div class=\"bases-table-wrap\"><table class=\"bases-table\">\n");
    s.push_str("<thead><tr>\n  <th>Datei</th>\n");
    for (_, display) in &effective_cols {
        s.push_str(&format!("  <th>{}</th>\n", html_escape(display)));
    }
    s.push_str("</tr></thead>\n<tbody>\n");

    let mut current_group: Option<String> = None;

    for note in notes {
        // GroupBy separator row
        if let Some(gb) = group_by {
            let group_val = note_field(note, gb);
            if current_group.as_deref() != Some(&group_val) {
                current_group = Some(group_val.clone());
                let col_count = effective_cols.len() + 1;
                s.push_str(&format!(
                    "<tr class=\"bases-group-row\"><td colspan=\"{}\">{}</td></tr>\n",
                    col_count,
                    html_escape(if group_val.is_empty() { "—" } else { &group_val })
                ));
            }
        }

        s.push_str("<tr>\n");
        s.push_str(&format!(
            "  <td><a href=\"/note/{}\" class=\"internal\">{}</a></td>\n",
            html_escape(&note.slug),
            html_escape(&note.title),
        ));
        for (field, _) in &effective_cols {
            let val = note_field(note, field);
            let trimmed = val.trim();
            // Only `[a, b]` values are lists ("1,5" is a number).
            let cell = if let Some(inner) = trimmed.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
                let items: String = inner
                    .split(',')
                    .map(|t| t.trim().trim_matches('"').trim_matches('\''))
                    .filter(|t| !t.is_empty())
                    .map(|t| format!("<span class=\"bases-tag\">{}</span>", html_escape(t)))
                    .collect::<Vec<_>>()
                    .join(" ");
                format!("<div class=\"bases-tags\">{}</div>", items)
            } else {
                match crate::sorting::parse_bool(trimmed) {
                    Some(true) => "☑".to_string(),
                    Some(false) => "☐".to_string(),
                    None => html_escape(&val),
                }
            };
            s.push_str(&format!("  <td>{}</td>\n", cell));
        }
        s.push_str("</tr>\n");
    }

    s.push_str("</tbody></table></div>\n");
    s
}

fn render_list_view(notes: &[&NoteEntry], name: Option<&str>) -> String {
    let mut s = String::new();
    if let Some(n) = name {
        s.push_str(&format!(
            "<h3 class=\"bases-view-name\">{}</h3>\n",
            html_escape(n)
        ));
    }
    if notes.is_empty() {
        s.push_str("<p class=\"bases-empty\"><em>(Keine Ergebnisse)</em></p>\n");
        return s;
    }
    s.push_str("<ul class=\"bases-list\">\n");
    for note in notes {
        s.push_str(&format!(
            "  <li><a href=\"/note/{}\" class=\"internal\">{}</a></li>\n",
            html_escape(&note.slug),
            html_escape(&note.title),
        ));
    }
    s.push_str("</ul>\n");
    s
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
