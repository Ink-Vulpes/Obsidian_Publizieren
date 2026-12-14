use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::{Html, IntoResponse, Redirect, Response},
};
use serde_json::json;

use crate::{auth::CurrentUser, vault::NoteKind, AppState};

pub async fn index(
    State(state): State<AppState>,
    Extension(current_user): Extension<CurrentUser>,
) -> Response {
    let vault = state.vault.read().await;

    let visible = |n: &&crate::vault::NoteEntry| {
        crate::routes::api::note_visible(n, &current_user, &state)
    };
    // Vault-root start note wins over a same-named note in a subfolder.
    let first = ["index", "home", "readme"]
        .iter()
        .find_map(|t| {
            vault
                .notes
                .get(*t)
                .filter(|n| visible(n))
                .or_else(|| vault.find_by_title(t).filter(|n| visible(n)))
        })
        .or_else(|| vault.notes.values().find(|n| visible(n)))
        .map(|n| n.slug.clone());
    drop(vault);

    if let Some(slug) = first {
        return Redirect::to(&format!("/note/{}", slug)).into_response();
    }

    let mut ctx = tera::Context::new();
    ctx.insert("site_title", &state.config.server.site_title);
    ctx.insert("site_description", &state.config.server.site_description);
    ctx.insert("current_user", &current_user);

    let html = state
        .tera
        .render("index.html", &ctx)
        .unwrap_or_else(|_| "<h1>Welcome</h1><p>Upload notes via FTP.</p>".to_string());
    Html(html).into_response()
}

/// Advanced search; the page queries `search_notes` / `search_facets` via GraphQL.
pub async fn search_page(
    State(state): State<AppState>,
    Extension(current_user): Extension<CurrentUser>,
) -> Response {
    let mut ctx = tera::Context::new();
    ctx.insert("site_title", &state.config.server.site_title);
    ctx.insert("page_title", &crate::i18n::t("search.title"));
    ctx.insert("current_user", &current_user);
    Html(state.tera.render("search.html", &ctx).unwrap_or_else(|e| format!("<pre>Template error: {e}</pre>")))
        .into_response()
}

#[derive(serde::Deserialize, Default)]
pub struct NoteQuery {
    /// `?original=1` shows the note untranslated.
    pub original: Option<String>,
}

pub async fn render_note(
    Path(path): Path<String>,
    Query(query): Query<NoteQuery>,
    State(state): State<AppState>,
    Extension(current_user): Extension<CurrentUser>,
) -> Response {
    let vault = state.vault.read().await;

    let entry = match vault.notes.get(&path) {
        Some(e) => e.clone(),
        None => {
            // Same resolution as rendered wikilinks (e.g. old links, other casing).
            match vault.resolve_note(&path, None) {
                Some(e) => {
                    let href = e.slug.split('/').map(urlencoding::encode).collect::<Vec<_>>().join("/");
                    drop(vault);
                    return Redirect::to(&format!("/note/{href}")).into_response();
                }
                None => {
                    drop(vault);
                    return not_found(&state);
                }
            }
        }
    };

    // Folder-access check
    if !current_user.can_see_note(&entry.slug) {
        drop(vault);
        return not_found(&state);
    }

    let sees_all = current_user.is_admin || current_user.sees_all;
    let sees_published = current_user.sees_published;

    if !sees_all && !entry.is_published {
        drop(vault);
        return access_denied(&state);
    }
    if !sees_all && !sees_published && !current_user.can_see_group_note(&entry.required_groups) {
        drop(vault);
        return access_denied(&state);
    }

    let kind = entry.kind.clone();
    let source_lang = crate::routes::translate::note_language(&state, &entry);
    let note_path = vault.root.join(&entry.path);
    let slug = entry.slug.clone();
    let note_title = entry.title.clone();

    let backlinks: Vec<serde_json::Value> = vault
        .get_backlinks(&slug)
        .iter()
        .filter(|n| current_user.can_see_note(&n.slug))
        .map(|n| json!({ "title": n.title, "slug": n.slug }))
        .collect();

    let file_tree = build_file_tree_json_filtered(&vault, &current_user, &state);
    drop(vault);

    match kind {
        NoteKind::Markdown => {
            let show_original = query.original.is_some_and(|v| v != "0");
            render_markdown(note_path, slug, note_title, backlinks, file_tree, current_user, state, source_lang, show_original)
                .await
                .into_response()
        }
        NoteKind::Canvas => {
            render_canvas(note_path, slug, note_title, backlinks, file_tree, current_user, state)
                .await
                .into_response()
        }
        NoteKind::Excalidraw => {
            render_excalidraw(note_path, slug, note_title, backlinks, file_tree, current_user, state)
                .await
                .into_response()
        }
        NoteKind::Base => {
            render_base(note_path, slug, note_title, backlinks, file_tree, current_user, state)
                .await
                .into_response()
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn render_markdown(
    path: std::path::PathBuf,
    slug: String,
    fallback_title: String,
    backlinks: Vec<serde_json::Value>,
    file_tree: serde_json::Value,
    current_user: CurrentUser,
    state: AppState,
    source_lang: String,
    show_original: bool,
) -> Html<String> {
    let content = tokio::fs::read_to_string(&path).await.unwrap_or_default();
    let vault = state.vault.read().await;
    let visible = |n: &crate::vault::NoteEntry| crate::routes::api::note_visible(n, &current_user, &state);
    let parsed = crate::parser::markdown::parse_markdown(&content, &vault, &visible, &slug);
    drop(vault);

    let page_title = if parsed.title.is_empty() { fallback_title } else { parsed.title.clone() };
    let mut text = crate::translate::NoteText {
        title: page_title,
        html: parsed.html.clone(),
        toc: parsed.toc.iter().map(|e| e.title.clone()).collect(),
    };
    let translation = translate_for_page(&state, &slug, &source_lang, show_original, &mut text).await;
    let mut toc = parsed.toc;
    if text.toc.len() == toc.len() {
        for (entry, title) in toc.iter_mut().zip(&text.toc) {
            entry.title = title.clone();
        }
    }
    let page_title = text.title.clone();

    let vault = state.vault.read().await;
    // Same order as in the file (the stored map is unordered).
    let key_pos = |key: &str| content.find(&format!("\n{key}:")).unwrap_or(usize::MAX);
    let frontmatter: Vec<serde_json::Value> = vault.notes.get(&slug)
        .map(|n| {
            let mut fields: Vec<_> = n.frontmatter.iter()
                .filter(|(k, _)| {
                    let lk = k.to_lowercase();
                    lk != "banner" && !lk.starts_with("banner_")
                })
                .collect();
            fields.sort_by_key(|(k, _)| key_pos(k));
            fields.into_iter()
                .map(|(k, v)| serde_json::json!({
                    "key": k,
                    "html": crate::parser::markdown::render_meta_value(v, &vault, &slug),
                }))
                .collect()
        })
        .unwrap_or_default();

    // Extract banner image URL and vertical position from frontmatter
    let banner_raw: Option<String> = vault.notes.get(&slug)
        .and_then(|n| n.frontmatter.iter()
            .find(|(k, _)| k.to_lowercase() == "banner")
            .map(|(_, v)| v.clone()));
    let banner_y: Option<String> = vault.notes.get(&slug)
        .and_then(|n| n.frontmatter.iter()
            .find(|(k, _)| k.to_lowercase() == "banner_y")
            .map(|(_, v)| v.clone()));
    let banner_url: Option<String> = banner_raw.and_then(|val| {
        let raw = if val.starts_with("[[") && val.ends_with("]]") {
            val[2..val.len() - 2].to_string()
        } else {
            val
        };
        let name = raw.split('|').next().unwrap_or(&raw).trim().to_string();
        vault.resolve_asset(&name)
    });
    drop(vault);

    let ext_meta = crate::external_meta::read(&state.config.server.vault_path);
    let ext_groups: Vec<String> = ext_meta.get(&slug)
        .and_then(|m| m.groups.clone())
        .unwrap_or_default();
    let can_edit_meta = current_user.is_admin;

    let mut ctx = tera::Context::new();
    ctx.insert("site_title", &state.config.server.site_title);
    ctx.insert("page_title", &page_title);
    ctx.insert("description", &parsed.description);
    ctx.insert("content", &text.html);
    ctx.insert("toc", &toc);
    ctx.insert("translation", &translation);
    ctx.insert("tags", &parsed.tags);
    ctx.insert("backlinks", &backlinks);
    ctx.insert("file_tree", &file_tree);
    ctx.insert("slug", &slug);
    ctx.insert("current_user", &current_user);
    ctx.insert("frontmatter", &frontmatter);
    ctx.insert("ext_groups", &ext_groups);
    ctx.insert("can_edit_meta", &can_edit_meta);
    ctx.insert("banner_url", &banner_url);
    ctx.insert("banner_y", &banner_y);
    ctx.insert("export_available", &true);

    Html(state.tera.render("note.html", &ctx).unwrap_or_else(|e| format!("<pre>Template error: {e}</pre>")))
}

/// Swaps `text` for its machine translation when the reader's language differs
/// from the note's. Returns what the translation banner needs, or `None` when
/// the note is shown as written without a translation on offer.
///
/// `GET /api/preview/*path` — a note's title and rendered body for the hover previews
/// of links (`static/js/preview.js`). Same rights as the note page; a note the reader
/// may not see gets the same 404 as a missing one. A translation is used only when it
/// is already cached, so hovering over links never starts translation runs.
pub async fn preview_note(
    Path(path): Path<String>,
    State(state): State<AppState>,
    Extension(current_user): Extension<CurrentUser>,
) -> Response {
    let vault = state.vault.read().await;
    let entry = match vault.notes.get(&path).or_else(|| vault.resolve_note(&path, None)) {
        Some(e) if crate::routes::api::note_visible(e, &current_user, &state) => e.clone(),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let note_path = vault.root.join(&entry.path);
    drop(vault);

    let kind = match entry.kind {
        NoteKind::Markdown => "markdown",
        NoteKind::Canvas => "canvas",
        NoteKind::Excalidraw => "excalidraw",
        NoteKind::Base => "base",
    };
    let (title, html) = if entry.kind == NoteKind::Markdown {
        let content = tokio::fs::read_to_string(&note_path).await.unwrap_or_default();
        let vault = state.vault.read().await;
        let visible = |n: &crate::vault::NoteEntry| crate::routes::api::note_visible(n, &current_user, &state);
        let parsed = crate::parser::markdown::parse_markdown(&content, &vault, &visible, &entry.slug);
        drop(vault);
        let mut text = crate::translate::NoteText {
            title: if parsed.title.is_empty() { entry.title.clone() } else { parsed.title },
            html: parsed.html,
            toc: parsed.toc.into_iter().map(|e| e.title).collect(),
        };
        let source = crate::routes::translate::note_language(&state, &entry);
        let target = crate::i18n::current();
        if state.translator.wanted(&source, &target) {
            let key = crate::translate::Translator::cache_key(&source, &target, &text);
            if let Some(hit) = state.translator.cached(&key).await {
                text = hit;
            }
        }
        (text.title, text.html)
    } else {
        (entry.title.clone(), String::new())
    };

    axum::Json(json!({ "slug": entry.slug, "title": title, "kind": kind, "html": html })).into_response()
}

#[derive(serde::Deserialize)]
pub struct ResolveLinksBody {
    /// Slug of the file the links are in; relative links resolve from there.
    #[serde(default)]
    from: String,
    links: Vec<String>,
}

/// Most links one request resolves; a drawing with more keeps the rest unresolved.
const MAX_RESOLVE_LINKS: usize = 500;

/// `POST /api/resolve-links` — turns the raw links of an Excalidraw drawing
/// (`[[Note#Heading|Alias]]`, `obsidian://open?…&file=…`, URLs) into addresses on this
/// site (`static/js/excalidraw-embed.js`). Only notes the reader may see resolve, so the
/// endpoint cannot be used to probe for hidden notes; anything else maps to `null`.
pub async fn resolve_links(
    State(state): State<AppState>,
    Extension(current_user): Extension<CurrentUser>,
    axum::Json(body): axum::Json<ResolveLinksBody>,
) -> Response {
    use crate::parser::markdown::{resolve_wikilink, LinkTarget};

    let vault = state.vault.read().await;
    let mut out = serde_json::Map::new();
    for raw in body.links.iter().take(MAX_RESOLVE_LINKS) {
        let resolved = match parse_link(raw) {
            Some(ParsedLink::External(url)) => Some(json!({ "href": url, "kind": "external" })),
            Some(ParsedLink::Wiki { target, heading }) => {
                match resolve_wikilink(&target, heading.as_deref(), &vault, &body.from) {
                    Some(LinkTarget::Note(note, href))
                        if crate::routes::api::note_visible(note, &current_user, &state) =>
                    {
                        Some(json!({ "href": href, "kind": "note" }))
                    }
                    Some(LinkTarget::Asset(href)) => Some(json!({ "href": href, "kind": "asset" })),
                    _ => None,
                }
            }
            None => None,
        };
        out.insert(raw.clone(), resolved.unwrap_or(serde_json::Value::Null));
    }
    axum::Json(json!({ "links": out })).into_response()
}

#[derive(Debug, PartialEq)]
enum ParsedLink {
    External(String),
    Wiki { target: String, heading: Option<String> },
}

/// Reads one link as Excalidraw stores it on an element.
fn parse_link(raw: &str) -> Option<ParsedLink> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") {
        return Some(ParsedLink::External(raw.to_string()));
    }
    let inner = if let Some(rest) = lower.strip_prefix("obsidian://") {
        // obsidian://open?vault=…&file=Folder%2FNote — the vault name does not matter here.
        let query = rest.split_once('?')?.1;
        let start = raw.len() - query.len();
        let file = raw[start..].split('&').find_map(|p| p.strip_prefix("file="))?;
        urlencoding::decode(&file.replace('+', " ")).ok()?.into_owned()
    } else {
        let s = raw.strip_prefix('!').unwrap_or(raw);
        s.strip_prefix("[[").and_then(|s| s.strip_suffix("]]")).unwrap_or(s).to_string()
    };
    // Other schemes (file:, javascript:, …) are never followed.
    if inner.contains("://") || inner.to_ascii_lowercase().starts_with("javascript:") {
        return None;
    }
    let path = inner.split('|').next().unwrap_or("").trim();
    let (target, heading) = match path.split_once('#') {
        Some((t, h)) => (t.trim(), Some(h.trim().to_string()).filter(|h| !h.is_empty())),
        None => (path, None),
    };
    if target.is_empty() {
        return None; // `[[#Heading]]` points into the drawing itself
    }
    Some(ParsedLink::Wiki { target: target.to_string(), heading })
}

#[cfg(test)]
mod link_tests {
    use super::*;

    fn wiki(t: &str, h: Option<&str>) -> Option<ParsedLink> {
        Some(ParsedLink::Wiki { target: t.into(), heading: h.map(Into::into) })
    }

    #[test]
    fn reads_the_link_forms_excalidraw_stores() {
        assert_eq!(parse_link("[[03 Notizen/Religion]]"), wiki("03 Notizen/Religion", None));
        assert_eq!(parse_link("[[Note#Teil 2|Anzeige]]"), wiki("Note", Some("Teil 2")));
        assert_eq!(parse_link("![[Bild.png]]"), wiki("Bild.png", None));
        assert_eq!(parse_link("[[Doc.pdf#page=62|S. 62]]"), wiki("Doc.pdf", Some("page=62")));
        assert_eq!(parse_link("Plain Note"), wiki("Plain Note", None));
        assert_eq!(
            parse_link("obsidian://open?vault=My%20Vault&file=03%20Notizen%2FReligion"),
            wiki("03 Notizen/Religion", None)
        );
        assert_eq!(parse_link("https://example.org/a?b"), Some(ParsedLink::External("https://example.org/a?b".into())));
        assert_eq!(parse_link("[[#Nur Überschrift]]"), None);
        assert_eq!(parse_link("javascript:alert(1)"), None);
        assert_eq!(parse_link("file:///etc/passwd"), None);
        assert_eq!(parse_link("  "), None);
    }
}

/// With the cache on, a missing translation is not awaited here: the page shows
/// the original and asks `/api/translate` for it, then reloads. With the cache
/// off there is nothing to reload from, so the page waits for LibreTranslate.
async fn translate_for_page(
    state: &AppState,
    slug: &str,
    source: &str,
    show_original: bool,
    text: &mut crate::translate::NoteText,
) -> Option<serde_json::Value> {
    use crate::i18n::language_name;
    let target = crate::i18n::current();
    let tr = &state.translator;
    if !tr.wanted(source, &target) {
        return None;
    }
    let banner = |status: &str| {
        Some(json!({
            "state": status,
            "source": source,
            "source_name": language_name(source),
            "target": target,
            "target_name": language_name(&target),
            "slug": slug,
        }))
    };
    if show_original {
        return banner("original");
    }
    let key = crate::translate::Translator::cache_key(source, &target, text);
    if let Some(hit) = tr.cached(&key).await {
        *text = hit;
        return banner("done");
    }
    if tr.cache_enabled() {
        return banner("pending");
    }
    match tr.translate(source, &target, text).await {
        Ok(t) => {
            *text = t;
            banner("done")
        }
        Err(e) => {
            tracing::warn!("translate {slug} → {target}: {e:#}");
            banner("failed")
        }
    }
}

async fn render_canvas(
    path: std::path::PathBuf,
    slug: String,
    note_title: String,
    backlinks: Vec<serde_json::Value>,
    file_tree: serde_json::Value,
    current_user: CurrentUser,
    state: AppState,
) -> Html<String> {
    let content = tokio::fs::read_to_string(&path).await.unwrap_or_default();
    let (canvas, parse_failed) = match crate::parser::canvas::parse_canvas(&content) {
        Ok(c) => (c, false),
        Err(e) => {
            tracing::warn!("Canvas parse error for {}: {}", slug, e);
            (Default::default(), true)
        }
    };
    let vault = state.vault.read().await;
    let visible = |n: &crate::vault::NoteEntry| crate::routes::api::note_visible(n, &current_user, &state);
    let nodes: Vec<serde_json::Value> = canvas.nodes.iter().map(|node| {
        let mut v = serde_json::to_value(node).unwrap_or_default();
        match node.node_type.as_str() {
            "text" => {
                let md = node.text.as_deref().unwrap_or("");
                v["html"] = crate::parser::markdown::parse_markdown(md, &vault, &visible, &slug).html.into();
            }
            "file" => {
                v["target"] = canvas_file_target(node.file.as_deref().unwrap_or(""), &vault, &visible, &slug);
            }
            "group" => {
                if let Some(src) = node.background.as_deref().and_then(|b| vault.resolve_asset(b)) {
                    v["backgroundUrl"] = src.into();
                }
            }
            _ => {}
        }
        v
    }).collect();
    drop(vault);
    // `</` would end the script element early.
    let canvas_json = serde_json::json!({ "nodes": nodes, "edges": canvas.edges, "error": parse_failed })
        .to_string()
        .replace("</", "<\\/");

    let mut ctx = tera::Context::new();
    ctx.insert("site_title", &state.config.server.site_title);
    ctx.insert("page_title", &note_title);
    ctx.insert("canvas_json", &canvas_json);
    ctx.insert("backlinks", &backlinks);
    ctx.insert("file_tree", &file_tree);
    ctx.insert("slug", &slug);
    ctx.insert("current_user", &current_user);

    Html(state.tera.render("canvas.html", &ctx).unwrap_or_else(|e| format!("<pre>Template error: {e}</pre>")))
}

/// What a canvas file card shows: a note's rendered content, an image, another
/// file as link, or `missing` (also for notes the reader may not see, so the
/// card reveals nothing beyond the path already written in the canvas).
fn canvas_file_target(
    file: &str,
    vault: &crate::vault::Vault,
    visible: &dyn Fn(&crate::vault::NoteEntry) -> bool,
    source_slug: &str,
) -> serde_json::Value {
    let name = file.rsplit('/').next().unwrap_or(file);
    let ext = std::path::Path::new(file)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let href = |slug: &str| format!("/note/{}", slug.split('/').map(urlencoding::encode).collect::<Vec<_>>().join("/"));

    if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "svg" | "webp" | "avif" | "bmp") {
        return match vault.resolve_asset(file) {
            Some(src) => json!({ "kind": "image", "src": src, "name": name }),
            None => json!({ "kind": "missing", "name": name }),
        };
    }
    if !ext.is_empty() && !matches!(ext.as_str(), "md" | "canvas" | "base" | "excalidraw") {
        return match vault.resolve_asset(file) {
            Some(url) => json!({ "kind": "asset", "href": url, "name": name }),
            None => json!({ "kind": "missing", "name": name }),
        };
    }

    let slug = file.strip_suffix(".md").unwrap_or(file);
    let note = vault.notes.get(slug).or_else(|| vault.resolve_note(file, Some(source_slug)));
    match note {
        Some(n) if visible(n) => {
            if matches!(n.kind, NoteKind::Base | NoteKind::Excalidraw) {
                // Same HTML as `![[file]]` in a note; bases.js / excalidraw-embed.js enhance it.
                let embed = format!("![[{}]]", n.path);
                let html = crate::parser::markdown::parse_markdown(&embed, vault, visible, &n.slug).html;
                return json!({ "kind": "embed", "href": href(&n.slug), "title": n.title, "noteKind": n.kind.as_str(), "html": html });
            }
            if n.kind != NoteKind::Markdown {
                return json!({ "kind": "link", "href": href(&n.slug), "title": n.title, "noteKind": n.kind.as_str() });
            }
            let content = std::fs::read_to_string(vault.root.join(&n.path)).unwrap_or_default();
            let html = crate::parser::markdown::parse_markdown(&content, vault, visible, &n.slug).html;
            json!({ "kind": "note", "href": href(&n.slug), "title": n.title, "html": html })
        }
        _ => json!({ "kind": "missing", "name": name }),
    }
}

async fn render_excalidraw(
    path: std::path::PathBuf,
    slug: String,
    note_title: String,
    backlinks: Vec<serde_json::Value>,
    file_tree: serde_json::Value,
    current_user: CurrentUser,
    state: AppState,
) -> Html<String> {
    let content = tokio::fs::read_to_string(&path).await.unwrap_or_default();
    let vault = state.vault.read().await;
    let excalidraw_json = {
        let mut data = crate::parser::excalidraw::parse_excalidraw(&content).unwrap_or_default();
        crate::parser::excalidraw::resolve_embedded_files(&mut data, &vault.root, &vault.asset_paths);
        serde_json::to_string(&data).unwrap_or_else(|_| r#"{"elements":[]}"#.to_string())
    };
    drop(vault);

    let mut ctx = tera::Context::new();
    ctx.insert("site_title", &state.config.server.site_title);
    ctx.insert("page_title", &note_title);
    ctx.insert("excalidraw_json", &excalidraw_json);
    ctx.insert("backlinks", &backlinks);
    ctx.insert("file_tree", &file_tree);
    ctx.insert("slug", &slug);
    ctx.insert("current_user", &current_user);

    Html(state.tera.render("excalidraw.html", &ctx).unwrap_or_else(|e| format!("<pre>Template error: {e}</pre>")))
}

async fn render_base(
    path: std::path::PathBuf,
    slug: String,
    note_title: String,
    backlinks: Vec<serde_json::Value>,
    file_tree: serde_json::Value,
    current_user: CurrentUser,
    state: AppState,
) -> Html<String> {
    let yaml = tokio::fs::read_to_string(&path).await.unwrap_or_default();
    let vault = state.vault.read().await;
    let visible = |n: &crate::vault::NoteEntry| crate::routes::api::note_visible(n, &current_user, &state);
    let bases_html = crate::parser::bases::render_base(&yaml, &vault, &visible, &slug);
    drop(vault);

    let ext_meta = crate::external_meta::read(&state.config.server.vault_path);
    let ext_groups: Vec<String> = ext_meta.get(&slug)
        .and_then(|m| m.groups.clone())
        .unwrap_or_default();
    let can_edit_meta = current_user.is_admin;

    let mut ctx = tera::Context::new();
    ctx.insert("site_title", &state.config.server.site_title);
    ctx.insert("page_title", &note_title);
    ctx.insert("bases_html", &bases_html);
    ctx.insert("backlinks", &backlinks);
    ctx.insert("file_tree", &file_tree);
    ctx.insert("slug", &slug);
    ctx.insert("current_user", &current_user);
    ctx.insert("ext_groups", &ext_groups);
    ctx.insert("can_edit_meta", &can_edit_meta);

    Html(state.tera.render("bases.html", &ctx).unwrap_or_else(|e| format!("<pre>Template error: {e}</pre>")))
}

/// Filtered file tree respecting user folder and group permissions.
pub fn build_file_tree_json_filtered(
    vault: &crate::vault::Vault,
    user: &CurrentUser,
    _state: &AppState,
) -> serde_json::Value {
    fn insert(node: &mut serde_json::Value, parts: &[&str], slug: &str, title: &str, kind: &str) {
        if parts.is_empty() { return; }
        let arr = node.as_array_mut().unwrap();
        if parts.len() == 1 {
            arr.push(serde_json::json!({ "name": title, "slug": slug, "type": "file", "kind": kind }));
            return;
        }
        let folder_name = parts[0];
        let pos = arr.iter().position(|n| n["type"] == "folder" && n["name"] == folder_name);
        let idx = match pos {
            Some(i) => i,
            None => {
                arr.push(serde_json::json!({ "name": folder_name, "type": "folder", "children": [] }));
                arr.len() - 1
            }
        };
        let mut children = arr[idx]["children"].take();
        insert(&mut children, &parts[1..], slug, title, kind);
        arr[idx]["children"] = children;
    }

    let mut root = serde_json::Value::Array(vec![]);
    let mut sorted: Vec<_> = vault.notes.values().collect();
    sorted.sort_by(|a, b| a.path.cmp(&b.path));

    let sees_all = user.is_admin || user.sees_all;
    let sees_published = user.sees_published;

    for note in sorted {
        // Apply user folder filter
        if !user.can_see_note(&note.slug) { continue; }
        // Publish check (all_group bypasses, others need is_published)
        if !sees_all && !note.is_published { continue; }
        // Group check (all_group and published_group bypass per-note restrictions)
        if !sees_all && !sees_published && !user.can_see_group_note(&note.required_groups) { continue; }

        let parts: Vec<&str> = note.path.split('/').collect();
        let kind = match note.kind {
            crate::vault::NoteKind::Canvas => "canvas",
            crate::vault::NoteKind::Excalidraw => "excalidraw",
            crate::vault::NoteKind::Markdown => "markdown",
            crate::vault::NoteKind::Base => "base",
        };
        insert(&mut root, &parts, &note.slug, &note.title, kind);
    }
    root
}

fn not_found(state: &AppState) -> Response {
    message_page(state, StatusCode::NOT_FOUND, "🔍", "note.not_found_title", "note.not_found_text")
}

fn access_denied(state: &AppState) -> Response {
    message_page(state, StatusCode::FORBIDDEN, "🔒", "note.access_denied_title", "note.access_denied_text")
}

/// Small stand-alone page for 404 / 403, in the reader's language.
fn message_page(state: &AppState, status: StatusCode, icon: &str, title_key: &str, text_key: &str) -> Response {
    use crate::i18n::t;
    let esc = |s: String| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let title = esc(t(title_key));
    let html = format!(
        r#"<!DOCTYPE html><html lang="{lang}"><head><title>{title} — {site}</title>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/static/css/style.css">
</head><body><div style="padding:4rem;text-align:center;font-family:var(--font-interface,sans-serif)">
<div style="font-size:4rem;margin-bottom:1rem">{icon}</div>
<h1 style="margin:0 0 .5rem">{code} – {title}</h1>
<p style="color:var(--text-muted,#888);margin-bottom:2rem">{text}</p>
<a href="/" style="padding:.5rem 1.2rem;background:var(--interactive-accent,#7c5cbf);color:#fff;border-radius:6px;text-decoration:none">{back}</a>
</div></body></html>"#,
        lang = crate::i18n::current(),
        site = esc(state.config.server.site_title.clone()),
        code = status.as_u16(),
        text = esc(t(text_key)),
        back = esc(t("note.back_home")),
    );
    (status, Html(html)).into_response()
}
