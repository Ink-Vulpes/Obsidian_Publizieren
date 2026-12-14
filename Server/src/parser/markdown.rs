use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::collections::HashMap;

use crate::vault::{NoteKind, Vault};

// Target may be empty for same-note heading links: [[#Heading]]
static WIKILINK_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\[\[([^\]|#\n]*?)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]").unwrap()
});
static EMBED_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"!\[\[([^\]]+)\]\]").unwrap());
static HEADING_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?m)<h([1-6])>(.*?)</h[1-6]>").unwrap());
static TAG_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"<[^>]+>").unwrap());
static CALLOUT_RE: Lazy<Regex> = Lazy::new(|| {
    // Group 1: type  2: fold(+/-)  3: title (rest of first line)  4: body-in-first-p  5: remaining blockquote
    Regex::new(r"(?s)<blockquote>\s*<p>\[!(\w+)\]([+-])?[ \t]*([^\n]*)\n?(.*?)</p>(.*?)</blockquote>")
        .unwrap()
});
// Math: $$ block first, then $ inline (order matters)
static MATH_BLOCK_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?s)\$\$(.+?)\$\$").unwrap());
static MATH_INLINE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\$([^\$\n]+?)\$").unwrap());
static HIGHLIGHT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"==([^=\n][^\n]*?)==").unwrap());
static CODE_PROTECT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?s)```[^`]*?```|`[^`\n]+`").unwrap());
// Matches standard markdown images whose src is a YouTube or youtu.be URL
static YOUTUBE_MD_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"!\[([^\]]*)\]\((https?://(?:www\.)?(?:youtube\.com/watch\?[^\s)]*v=|youtu\.be/|youtube\.com/embed/)([A-Za-z0-9_\-]{11})[^\s)]*)\)").unwrap()
});

#[derive(Debug, Clone, Serialize)]
pub struct TocEntry {
    pub level: u8,
    pub title: String,
    pub anchor: String,
}

pub struct ParsedNote {
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub html: String,
    pub toc: Vec<TocEntry>,
}

/// `source_slug` is the note being rendered; links are resolved relative to it.
/// `visible` decides which notes embedded bases may list (the reader's rights).
pub fn parse_markdown(
    content: &str,
    vault: &Vault,
    visible: &dyn Fn(&crate::vault::NoteEntry) -> bool,
    source_slug: &str,
) -> ParsedNote {
    let (fm, body) = split_frontmatter(content);
    let frontmatter = parse_frontmatter_map(fm);

    let title = frontmatter
        .get("title")
        .cloned()
        .unwrap_or_default();
    let description = frontmatter
        .get("description")
        .or_else(|| frontmatter.get("summary"))
        .cloned()
        .unwrap_or_default();
    let tags = crate::vault::extract_tags(content);

    // Render dataview and base blocks before other processing
    let mut slots = HtmlSlots::default();
    let body = &crate::parser::dataview::render_dataview_blocks(body, vault, visible, source_slug, &mut |html| slots.hold(html));
    let body = &crate::parser::bases::render_base_blocks(body, vault, visible, source_slug, &mut |html| slots.hold(html));
    // Protect math expressions BEFORE comrak so _ * < > are not mangled
    let (body_no_math, math_slots) = protect_math(body);
    let processed = preprocess_highlights(&body_no_math);
    let processed = preprocess_youtube(&processed);
    let processed = preprocess_embeds(&processed, vault, visible, source_slug, &mut slots);
    let processed = preprocess_wikilinks(&processed, vault, source_slug);

    let mut opts = comrak::Options::default();
    opts.extension.strikethrough = true;
    opts.extension.table = true;
    opts.extension.autolink = true;
    opts.extension.tasklist = true;
    opts.extension.footnotes = true;
    opts.render.unsafe_ = true;

    let raw_html = comrak::markdown_to_html(&processed, &opts);
    // Restore math AFTER comrak, before further post-processing
    let raw_html = restore_math(raw_html, &math_slots);
    let html = postprocess_callouts(&raw_html);
    let (html, toc) = inject_heading_ids(html);
    let html = slots.restore(html);

    ParsedNote {
        title,
        description,
        tags,
        html,
        toc,
    }
}

pub fn split_frontmatter(content: &str) -> (Option<&str>, &str) {
    let c = content.trim_start_matches('\u{feff}');
    if !c.starts_with("---") {
        return (None, c);
    }
    let after = &c[3..];
    if let Some(pos) = after.find("\n---") {
        (Some(&after[..pos]), after[pos + 4..].trim_start_matches('\n'))
    } else {
        (None, c)
    }
}

fn parse_frontmatter_map(fm: Option<&str>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let fm = match fm {
        Some(s) => s,
        None => return map,
    };
    for line in fm.lines() {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_string();
            let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
            if !key.is_empty() && !key.starts_with('#') {
                map.insert(key, val);
            }
        }
    }
    map
}

fn preprocess_youtube(content: &str) -> String {
    YOUTUBE_MD_RE
        .replace_all(content, |caps: &regex::Captures| {
            let video_id = caps.get(3).map(|m| m.as_str()).unwrap_or("");
            format!(
                "\n\n<figure class=\"embed-youtube\">\
                 <iframe src=\"https://www.youtube-nocookie.com/embed/{}\" \
                 title=\"YouTube video\" frameborder=\"0\" allowfullscreen \
                 allow=\"accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture\" \
                 loading=\"lazy\"></iframe></figure>\n\n",
                video_id
            )
        })
        .into_owned()
}

fn highlight_color_class(text: &str) -> (&str, &str) {
    let t = text.trim_start();
    if t.starts_with("🔴") { return ("highlight-red",    t.trim_start_matches("🔴").trim_start()); }
    if t.starts_with("🟠") { return ("highlight-orange", t.trim_start_matches("🟠").trim_start()); }
    if t.starts_with("🟡") { return ("highlight-yellow", t.trim_start_matches("🟡").trim_start()); }
    if t.starts_with("🟢") { return ("highlight-green",  t.trim_start_matches("🟢").trim_start()); }
    if t.starts_with("🔵") { return ("highlight-blue",   t.trim_start_matches("🔵").trim_start()); }
    if t.starts_with("🟣") { return ("highlight-purple", t.trim_start_matches("🟣").trim_start()); }
    ("", text)
}

fn preprocess_highlights(content: &str) -> String {
    let mut slots: Vec<String> = Vec::new();
    let protected = CODE_PROTECT_RE.replace_all(content, |caps: &regex::Captures| {
        let idx = slots.len();
        slots.push(caps[0].to_string());
        format!("\x00HLCODE{}\x00", idx)
    });

    let replaced = HIGHLIGHT_RE
        .replace_all(&protected, |caps: &regex::Captures| {
            let inner = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let (class, text) = highlight_color_class(inner);
            if class.is_empty() {
                format!(r#"<mark>{}</mark>"#, inner)
            } else {
                format!(r#"<mark class="{}">{}</mark>"#, class, text)
            }
        })
        .into_owned();

    let mut result = replaced;
    for (i, slot) in slots.iter().enumerate() {
        result = result.replace(&format!("\x00HLCODE{}\x00", i), slot);
    }
    result
}

fn note_href(slug: &str) -> String {
    let path: Vec<_> = slug.split('/').map(urlencoding::encode).collect();
    format!("/note/{}", path.join("/"))
}

/// Where a wikilink points: a note (with its URL, heading included) or a vault file.
pub enum LinkTarget<'a> {
    Note(&'a crate::vault::NoteEntry, String),
    Asset(String),
}

fn is_asset_link(target: &str) -> bool {
    let ext = std::path::Path::new(target)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    matches!(
        ext.to_lowercase().as_str(),
        "pdf" | "png" | "jpg" | "jpeg" | "gif" | "svg" | "webp" | "avif"
        | "mp4" | "webm" | "mp3" | "ogg" | "wav"
        | "zip" | "docx" | "xlsx" | "pptx"
    )
}

/// Resolves `[[target#heading]]` as links in notes are resolved; `None` if nothing
/// matches. Visibility is the caller's business: notes link to whatever exists.
pub fn resolve_wikilink<'a>(
    target: &str,
    heading: Option<&str>,
    vault: &'a Vault,
    source_slug: &str,
) -> Option<LinkTarget<'a>> {
    if is_asset_link(target) {
        // `[[file.pdf#page=3]]` opens the PDF on that page.
        let page = heading.filter(|h| h.starts_with("page=")).map(|h| format!("#{h}")).unwrap_or_default();
        return vault.resolve_asset(target).map(|url| LinkTarget::Asset(url + &page));
    }
    let anchor = heading.map(|h| format!("#{}", slugify(h))).unwrap_or_default();
    vault
        .resolve_note(target, Some(source_slug))
        .map(|note| LinkTarget::Note(note, format!("{}{}", note_href(&note.slug), anchor)))
}

/// One wikilink as `<a>`. `display` must already be safe for its HTML context.
fn wikilink_anchor(
    target: &str,
    heading: Option<&str>,
    display: &str,
    vault: &Vault,
    source_slug: &str,
) -> String {
    let is_asset = is_asset_link(target);
    // The href and the "broken" flag come from the same lookup, and /note/
    // routing uses that lookup too, so grey links never open a note.
    let (href, broken) = match resolve_wikilink(target, heading, vault, source_slug) {
        Some(LinkTarget::Asset(url)) | Some(LinkTarget::Note(_, url)) => (url, ""),
        None if is_asset => (format!("/vault-assets/{}", urlencoding::encode(target)), " broken"),
        None => (
            format!("/note/{}", urlencoding::encode(target.trim_end_matches('\\'))),
            " broken",
        ),
    };
    let extra = if is_asset { r#" target="_blank" rel="noopener""# } else { "" };
    format!(r#"<a href="{href}" class="internal{broken}"{extra} >{display}</a>"#)
}

// ── Frontmatter values (metadata panel) ──────────────────────────────────────

static MD_LINK_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\[([^\]]*)\]\(([^)\s]+)\)$").unwrap());

/// Renders a frontmatter value as HTML with links resolved like links in the note body.
/// Lists (`[a, b]`, also block lists flattened by the vault loader) become one span per item.
pub fn render_meta_value(value: &str, vault: &Vault, source_slug: &str) -> String {
    let value = value.trim();
    match meta_list_items(value) {
        Some(items) => items
            .iter()
            .map(|item| {
                format!(r#"<span class="meta-list-item">{}</span>"#, meta_item_html(item, vault, source_slug))
            })
            .collect(),
        None => meta_item_html(value, vault, source_slug),
    }
}

fn whole_wikilink(s: &str) -> Option<regex::Captures<'_>> {
    WIKILINK_RE.captures(s).filter(|c| c.get(0).is_some_and(|m| m.start() == 0 && m.end() == s.len()))
}

/// `[a, "b, c", [[X|Y]]]` → ["a", "b, c", "[[X|Y]]"]; `None` if the value is not a list.
fn meta_list_items(value: &str) -> Option<Vec<String>> {
    if !(value.starts_with('[') && value.ends_with(']')) || whole_wikilink(value).is_some() {
        return None;
    }
    let inner = &value[1..value.len() - 1];
    let mut items = Vec::new();
    let (mut depth, mut quote, mut current) = (0i32, None::<char>, String::new());
    for ch in inner.chars() {
        match (quote, ch) {
            (Some(q), c) if c == q => quote = None,
            (None, '"' | '\'') if current.trim().is_empty() => quote = Some(ch),
            (None, '[') => { depth += 1; current.push(ch); }
            (None, ']') => { depth -= 1; current.push(ch); }
            (None, ',') if depth == 0 => items.push(std::mem::take(&mut current)),
            _ => current.push(ch),
        }
    }
    items.push(current);
    Some(items.into_iter().map(|i| i.trim().to_string()).filter(|i| !i.is_empty()).collect())
}

fn meta_item_html(item: &str, vault: &Vault, source_slug: &str) -> String {
    if let Some(c) = whole_wikilink(item) {
        let target = c.get(1).map_or("", |m| m.as_str().trim());
        if !target.is_empty() {
            let heading = c.get(2).map(|m| m.as_str().trim()).filter(|h| !h.is_empty());
            let alias = c.get(3).map(|m| m.as_str().trim()).filter(|a| !a.is_empty());
            let display = html_escape(alias.unwrap_or(target.trim_end_matches('\\')));
            return wikilink_anchor(target, heading, &display, vault, source_slug);
        }
    }
    if let Some(c) = MD_LINK_RE.captures(item) {
        let url = &c[2];
        let label = if c[1].trim().is_empty() { url } else { c[1].trim() };
        if url.starts_with("http://") || url.starts_with("https://") {
            return format!(
                r#"<a href="{}" target="_blank" rel="noopener">{}</a>"#,
                html_escape(url),
                html_escape(label)
            );
        }
        let target = urlencoding::decode(url).map(|s| s.into_owned()).unwrap_or_else(|_| url.to_string());
        return wikilink_anchor(&target, None, &html_escape(label), vault, source_slug);
    }
    if (item.starts_with("http://") || item.starts_with("https://")) && !item.contains(char::is_whitespace) {
        let url = html_escape(item);
        return format!(r#"<a href="{url}" target="_blank" rel="noopener">{url}</a>"#);
    }
    // Allow line breaks after path separators like "Abitur/Mathematik/Analysis".
    html_escape(item).replace('/', "/<wbr>")
}

fn preprocess_wikilinks(content: &str, vault: &Vault, source_slug: &str) -> String {
    // Protect code blocks and inline code from wikilink substitution
    static CODE_BLOCK_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?s)```[^`]*?```|`[^`\n]+`").unwrap());

    let mut slots: Vec<String> = Vec::new();
    let protected = CODE_BLOCK_RE.replace_all(content, |caps: &regex::Captures| {
        let idx = slots.len();
        slots.push(caps[0].to_string());
        format!("\x00CODEBLOCK{}\x00", idx)
    });

    let replaced = WIKILINK_RE
        .replace_all(&protected, |caps: &regex::Captures| {
            let target = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
            let heading = caps.get(2).map(|m| m.as_str().trim()).filter(|h| !h.is_empty());
            let alias = caps.get(3).map(|m| m.as_str().trim()).filter(|a| !a.is_empty());
            // Same rule as inject_heading_ids, so the jump target exists.
            let anchor = heading.map(|h| format!("#{}", slugify(h))).unwrap_or_default();

            if target.is_empty() {
                return match heading {
                    Some(h) => format!(r#"<a href="{}" class="internal">{}</a>"#, anchor, alias.unwrap_or(h)),
                    None => caps[0].to_string(),
                };
            }

            // `\` before the pipe escapes it inside tables: [[Note\|Alias]]
            let display = alias.unwrap_or_else(|| target.trim_end_matches('\\'));
            wikilink_anchor(target, heading, display, vault, source_slug)
        })
        .into_owned();

    // Restore protected code sections
    let mut result = replaced;
    for (i, slot) in slots.iter().enumerate() {
        result = result.replace(&format!("\x00CODEBLOCK{}\x00", i), slot);
    }
    result
}

fn preprocess_embeds(
    content: &str,
    vault: &Vault,
    visible: &dyn Fn(&crate::vault::NoteEntry) -> bool,
    source_slug: &str,
    slots: &mut HtmlSlots,
) -> String {
    EMBED_RE
        .replace_all(content, |caps: &regex::Captures| {
            let raw = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
            // Strip optional |size or |alias suffix: ![[image.png|200]] → "image.png"
            let target = raw.splitn(2, '|').next().unwrap_or(raw).trim();
            let lower = target.to_lowercase();

            if lower.ends_with(".png")
                || lower.ends_with(".jpg")
                || lower.ends_with(".jpeg")
                || lower.ends_with(".gif")
                || lower.ends_with(".svg")
                || lower.ends_with(".webp")
                || lower.ends_with(".avif")
            {
                // Resolve full vault path via asset index
                let src = vault
                    .resolve_asset(target)
                    .unwrap_or_else(|| format!("/vault-assets/{}", urlencoding::encode(target)));
                return format!(
                    "\n\n<figure class=\"embed-image\"><img src=\"{}\" alt=\"{}\" loading=\"lazy\"></figure>\n\n",
                    src,
                    html_escape(target)
                );
            }

            if lower.ends_with(".pdf") {
                let href = vault
                    .resolve_asset(target)
                    .unwrap_or_else(|| format!("/vault-assets/{}", urlencoding::encode(target)));
                return format!(
                    "\n\n<div class=\"embed-pdf\"><a href=\"{}\" target=\"_blank\" rel=\"noopener\">📄 {}</a></div>\n\n",
                    href,
                    html_escape(target)
                );
            }

            // Excalidraw embed: render inline as SVG
            if lower.ends_with(".excalidraw") {
                if let Some(entry) = vault.resolve_note(target, Some(source_slug)) {
                    if entry.kind == NoteKind::Excalidraw {
                        let file_path = vault.root.join(&entry.path);
                        if let Ok(file_content) = std::fs::read_to_string(&file_path) {
                            if let Some(mut data) = super::excalidraw::parse_excalidraw(&file_content) {
                                super::excalidraw::resolve_embedded_files(
                                    &mut data,
                                    &vault.root,
                                    &vault.asset_paths,
                                );
                                if let Ok(json) = serde_json::to_string(&data) {
                                    return slots.hold(format!(
                                        "<div class=\"excalidraw-embed\" data-excalidraw='{}' data-source=\"{}\" title=\"{}\">\
                                         <span class=\"excalidraw-loading\">Loading diagram…</span></div>",
                                        json.replace('\'', "&#39;"),
                                        html_escape(&entry.slug),
                                        html_escape(target)
                                    ));
                                }
                            }
                        }
                    }
                }
            }

            // Bases embed: render the .base file inline as a table/list
            if lower.ends_with(".base") {
                if let Some(entry) = vault.resolve_note(target, Some(source_slug)) {
                    let file_path = vault.root.join(&entry.path);
                    if let Ok(yaml) = std::fs::read_to_string(&file_path) {
                        let inner = super::bases::render_base(&yaml, vault, visible, source_slug);
                        return slots.hold(format!(
                            "<div class=\"bases-embed\" data-source=\"{}\">{}</div>",
                            html_escape(target),
                            inner
                        ));
                    }
                }
            }

            let (href, broken) = match vault.resolve_note(target, Some(source_slug)) {
                Some(note) => (note_href(&note.slug), ""),
                None => (format!("/note/{}", urlencoding::encode(target)), " broken"),
            };
            format!(
                "\n\n<div class=\"embed-note\"><a href=\"{}\" class=\"internal{}\">📎 {}</a></div>\n\n",
                href,
                broken,
                html_escape(target)
            )
        })
        .into_owned()
}

fn postprocess_callouts(html: &str) -> String {
    CALLOUT_RE
        .replace_all(html, |caps: &regex::Captures| {
            let kind = caps
                .get(1)
                .map(|m| m.as_str().to_lowercase())
                .unwrap_or_default();
            let fold = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            let title_text = caps.get(3).map(|m| m.as_str()).unwrap_or("");
            // Body = remainder of first <p> after title line + any extra blockquote content
            let body_in_p = caps.get(4).map(|m| m.as_str()).unwrap_or("").trim();
            let body_extra = caps.get(5).map(|m| m.as_str()).unwrap_or("").trim();
            let body = if body_in_p.is_empty() {
                body_extra.to_string()
            } else if body_extra.is_empty() {
                format!("<p>{}</p>", body_in_p)
            } else {
                format!("<p>{}</p>{}", body_in_p, body_extra)
            };

            let display_title = if title_text.trim().is_empty() {
                capitalize_first(&kind)
            } else {
                title_text.trim().to_string()
            };

            let icon = callout_icon(&kind);
            let foldable = if !fold.is_empty() { " foldable" } else { "" };
            let collapsed = if fold == "-" { " collapsed" } else { "" };
            let fold_btn = if !fold.is_empty() {
                r#"<span class="callout-fold-icon">▾</span>"#
            } else {
                ""
            };

            format!(
                r#"<div class="callout {kind}{foldable}{collapsed}" data-callout="{kind}">
  <div class="callout-title">
    <span class="callout-icon">{icon}</span>
    <span class="callout-title-inner">{title}</span>
    {fold_btn}
  </div>
  <div class="callout-content">{body}</div>
</div>"#,
                kind = kind,
                foldable = foldable,
                collapsed = collapsed,
                icon = icon,
                title = display_title,
                fold_btn = fold_btn,
                body = body,
            )
        })
        .into_owned()
}

fn callout_icon(kind: &str) -> &'static str {
    match kind {
        "note" => "📝",
        "info" | "information" => "ℹ️",
        "tip" | "hint" => "💡",
        "warning" | "caution" | "attention" => "⚠️",
        "danger" | "error" => "🚫",
        "bug" => "🐛",
        "success" | "check" | "done" => "✅",
        "question" | "help" | "faq" => "❓",
        "quote" | "cite" => "💬",
        "abstract" | "summary" | "tldr" => "📋",
        "example" => "📌",
        "todo" => "☐",
        "important" => "❗",
        _ => "📝",
    }
}

fn inject_heading_ids(html: String) -> (String, Vec<TocEntry>) {
    let mut toc = vec![];
    let result = HEADING_RE.replace_all(&html, |caps: &regex::Captures| {
        let level: u8 = caps[1].parse().unwrap_or(1);
        let inner = &caps[2];
        let plain = TAG_RE.replace_all(inner, "").to_string();
        let anchor = slugify(&plain);

        toc.push(TocEntry {
            level,
            title: plain.clone(),
            anchor: anchor.clone(),
        });

        format!(
            "<h{level} id=\"{anchor}\">{inner}<a class=\"anchor-link\" href=\"#{anchor}\" aria-label=\"Link to heading\">#</a></h{level}>",
            level = level,
            anchor = anchor,
            inner = inner,
        )
    });
    (result.into_owned(), toc)
}

fn slugify(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Finished HTML (bases and drawings carry JSON) kept away from the later Markdown
/// steps, which would otherwise turn `[[…]]`, `==…==` or `$…$` inside it into markup.
#[derive(Default)]
struct HtmlSlots(Vec<String>);

impl HtmlSlots {
    /// Placeholder on its own paragraph; comrak leaves the ASCII token untouched.
    fn hold(&mut self, html: String) -> String {
        let i = self.0.len();
        self.0.push(html);
        format!("\n\nOBSHTMLSLOT{i}END\n\n")
    }

    fn restore(&self, mut html: String) -> String {
        for (i, slot) in self.0.iter().enumerate() {
            let placeholder = format!("OBSHTMLSLOT{i}END");
            html = html.replace(&format!("<p>{placeholder}</p>"), slot).replace(&placeholder, slot);
        }
        html
    }
}

/// Extract `$$...$$` and `$...$` expressions, replace with plain ASCII placeholders
/// so comrak cannot mangle their content (underscores, asterisks, angle brackets…).
/// Null bytes are stripped by comrak; we use a unique alphanumeric token instead.
fn protect_math(content: &str) -> (String, Vec<(bool, String)>) {
    let mut slots: Vec<(bool, String)> = Vec::new();

    // Block math first (must come before inline to avoid $$ → two inline $)
    let s = MATH_BLOCK_RE.replace_all(content, |caps: &regex::Captures| {
        let idx = slots.len();
        slots.push((true, caps[1].to_string()));
        format!("OBSMATBLK{}END", idx)
    });

    // Inline math
    let s = MATH_INLINE_RE.replace_all(&s, |caps: &regex::Captures| {
        let idx = slots.len();
        slots.push((false, caps[1].to_string()));
        format!("OBSMATINL{}END", idx)
    });

    (s.into_owned(), slots)
}

/// Restore math placeholders as MathJax-ready `\[...\]` / `\(...\)` markup.
/// Block placeholders may be wrapped in `<p>…</p>` by comrak; those wrappers are removed.
fn restore_math(html: String, slots: &[(bool, String)]) -> String {
    let mut result = html;
    for (i, (is_block, latex)) in slots.iter().enumerate() {
        let (placeholder, replacement) = if *is_block {
            let ph = format!("OBSMATBLK{}END", i);
            let rep = format!(
                "<div class=\"math-block\">\\[{}\\]</div>",
                latex
            );
            (ph, rep)
        } else {
            let ph = format!("OBSMATINL{}END", i);
            let rep = format!(
                "<span class=\"math-inline\">\\({}\\)</span>",
                latex
            );
            (ph, rep)
        };
        // comrak wraps standalone block placeholders in <p>…</p> — strip that wrapper
        let p_wrapped = format!("<p>{}</p>", placeholder);
        result = result.replace(&p_wrapped, &replacement);
        // Also replace any remaining unwrapped occurrences
        result = result.replace(&placeholder, &replacement);
    }
    result
}
