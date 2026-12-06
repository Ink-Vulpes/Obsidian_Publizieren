use std::{
    collections::{BTreeMap, HashMap},
    io::Write,
    path::{Component, Path as FsPath, PathBuf},
    process::Stdio,
    time::Duration,
};

use axum::{
    extract::{Extension, Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use base64::Engine;
use once_cell::sync::Lazy;
use regex::{Captures, Regex};

use crate::{
    auth::CurrentUser,
    routes::api::note_visible,
    vault::{NoteEntry, NoteKind, Vault},
    AppState,
};

const EXPORT_CSS: &str = include_str!("../../templates/export.css");
const MATH_FILTER: &str = include_str!("../../templates/export-math.lua");
const PRINT_CSS: &str = include_str!("../../templates/print.css");
/// Hosts the PDF renderer may reach: web fonts, MathJax and the Excalidraw library.
const PRINT_HOSTS: &[&str] = &[
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "cdn.jsdelivr.net",
    "esm.sh",
    "cdnjs.cloudflare.com",
];
const CONVERT_TIMEOUT: Duration = Duration::from_secs(90);
/// Larger files (videos etc.) are linked to the site instead of being embedded.
const MAX_INLINE_ASSET_BYTES: u64 = 15 * 1024 * 1024;
const MAX_ZIP_LINKED_NOTES: usize = 200;

static NOTE_LINK_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r##"(?s)<a href="/note/([^"#]*)(#[^"]*)?"([^>]*)>(.*?)</a>"##).unwrap()
});
static ASSET_URL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r##"(src|href)="/vault-assets/([^"#?]+)""##).unwrap());
static ANCHOR_LINK_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"<a class="anchor-link"[^>]*>#</a>"#).unwrap());
static MATH_BLOCK_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?s)<div class="math-block">(.*?)</div>"#).unwrap());
static IMAGE_FIGURE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?s)<figure class="embed-image">\s*(<img[^>]*>)\s*</figure>"#).unwrap());
static LEADING_H1_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?s)^\s*<h1[^>]*>(.*?)</h1>"#).unwrap());
static TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"<[^>]+>").unwrap());
static YOUTUBE_IFRAME_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?s)<iframe src="https://www\.youtube-nocookie\.com/embed/([A-Za-z0-9_-]{11})"[^>]*>\s*</iframe>"#).unwrap()
});
/// Base data (non-executable JSON) must survive the script filter below.
static BASE_DATA_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?s)<script type="application/json" class="base-data">(.*?)</script>"#).unwrap()
});
/// Active or page-level markup a note may contain; dropped before printing (the CSP blocks it too).
static UNSAFE_MARKUP_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?is)<script\b.*?</script\s*>|<iframe\b.*?</iframe\s*>|<object\b.*?</object\s*>|<(?:embed|meta|base|link)\b[^>]*>").unwrap()
});

#[derive(Clone, Copy, PartialEq)]
enum Format {
    Md,
    Html,
    Zip,
    Pdf,
    Docx,
    Odt,
}

impl Format {
    fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "md" => Self::Md,
            "html" => Self::Html,
            "zip" => Self::Zip,
            "pdf" => Self::Pdf,
            "docx" => Self::Docx,
            "odt" => Self::Odt,
            _ => return None,
        })
    }

    fn ext(self) -> &'static str {
        match self {
            Self::Md => "md",
            Self::Html => "html",
            Self::Zip => "zip",
            Self::Pdf => "pdf",
            Self::Docx => "docx",
            Self::Odt => "odt",
        }
    }

    fn mime(self) -> &'static str {
        match self {
            Self::Md => "text/markdown; charset=utf-8",
            Self::Html => "text/html; charset=utf-8",
            Self::Zip => "application/zip",
            Self::Pdf => "application/pdf",
            Self::Docx => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            Self::Odt => "application/vnd.oasis.opendocument.text",
        }
    }
}

struct Page {
    slug: String,
    title: String,
    tags: Vec<String>,
    html: String,
}

/// How links and assets are rewritten for a given export target.
enum Target<'a> {
    /// Self-contained single file: images embedded, note links point to the site.
    Standalone,
    /// ZIP: note links to bundled pages stay local, assets go to `assets/`.
    Bundle {
        pages: &'a HashMap<String, String>,
        assets: &'a mut BTreeMap<PathBuf, String>,
    },
}

// ── Handler ───────────────────────────────────────────────────────────────────

pub async fn export_note(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((format, slug)): Path<(String, String)>,
) -> Response {
    if !user.can_download {
        return (StatusCode::FORBIDDEN, "Keine Berechtigung zum Herunterladen").into_response();
    }
    let Some(format) = Format::parse(&format) else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let entry = {
        let vault = state.vault.read().await;
        match vault.notes.get(&slug) {
            Some(e) if note_visible(e, &user, &state) => e.clone(),
            _ => return StatusCode::NOT_FOUND.into_response(),
        }
    };
    if entry.kind != NoteKind::Markdown {
        return (StatusCode::BAD_REQUEST, "Nur Markdown-Notizen können exportiert werden")
            .into_response();
    }

    match build_export(&state, &user, &entry, format).await {
        Ok((title, bytes)) => file_response(bytes, format, &title),
        Err(e) => {
            tracing::error!("export {} as {}: {:#}", entry.slug, format.ext(), e);
            (StatusCode::INTERNAL_SERVER_ERROR, "Export fehlgeschlagen").into_response()
        }
    }
}

async fn build_export(
    state: &AppState,
    user: &CurrentUser,
    entry: &NoteEntry,
    format: Format,
) -> anyhow::Result<(String, Vec<u8>)> {
    if format == Format::Md {
        let path = state.vault.read().await.root.join(&entry.path);
        return Ok((entry.title.clone(), tokio::fs::read(path).await?));
    }

    let page = render_page(state, user, entry).await?;
    let title = page.title.clone();
    let bytes = match format {
        Format::Html => {
            let body = rewrite(&page.html, state, user, &mut Target::Standalone).await;
            html_document(state, &page, &body, None).into_bytes()
        }
        Format::Zip => build_zip(state, user, page).await?,
        Format::Pdf => {
            let body = rewrite(&page.html, state, user, &mut Target::Standalone).await;
            print_pdf(&print_document(&page, &body).await?).await?
        }
        Format::Docx | Format::Odt => {
            let body = rewrite(&page.html, state, user, &mut Target::Standalone).await;
            convert(&pandoc_input(&page, &body), &page.title, format).await?
        }
        Format::Md => unreachable!(),
    };
    Ok((title, bytes))
}

async fn render_page(
    state: &AppState,
    user: &CurrentUser,
    entry: &NoteEntry,
) -> anyhow::Result<Page> {
    let path = state.vault.read().await.root.join(&entry.path);
    let content = tokio::fs::read_to_string(&path).await?;
    let vault = state.vault.read().await;
    let visible = |n: &NoteEntry| note_visible(n, user, state);
    let parsed = crate::parser::markdown::parse_markdown(&content, &vault, &visible, &entry.slug);
    let title = if parsed.title.is_empty() { entry.title.clone() } else { parsed.title };
    let html = ANCHOR_LINK_RE.replace_all(&parsed.html, "").into_owned();
    Ok(Page {
        slug: entry.slug.clone(),
        html: strip_title_heading(html, &title),
        title,
        tags: parsed.tags,
    })
}

/// Exports print the title themselves; drop a leading `# Title` that repeats it.
fn strip_title_heading(html: String, title: &str) -> String {
    let Some(m) = LEADING_H1_RE.captures(&html) else {
        return html;
    };
    let heading = TAG_RE.replace_all(&m[1], "");
    if heading.trim().eq_ignore_ascii_case(title.trim()) {
        html[m.get(0).unwrap().end()..].to_string()
    } else {
        html
    }
}

// ── Link & asset rewriting ───────────────────────────────────────────────────

/// Resolves a rendered `/note/...` href to a note the user is allowed to see.
fn linked_note<'v>(
    vault: &'v Vault,
    raw_href: &str,
    user: &CurrentUser,
    state: &AppState,
) -> Option<&'v NoteEntry> {
    let decoded = urlencoding::decode(raw_href).ok()?;
    let entry = vault
        .notes
        .get(decoded.as_ref())
        .or_else(|| vault.resolve_note(&decoded, None))?;
    note_visible(entry, user, state).then_some(entry)
}

async fn rewrite(html: &str, state: &AppState, user: &CurrentUser, target: &mut Target<'_>) -> String {
    let vault = state.vault.read().await;
    let base = site_base(state);

    let html = NOTE_LINK_RE.replace_all(html, |c: &Captures| {
        let anchor = c.get(2).map_or("", |m| m.as_str());
        let attrs = &c[3];
        let inner = &c[4];
        match linked_note(&vault, &c[1], user, state) {
            Some(n) => {
                let href = match target {
                    Target::Bundle { pages, .. } if pages.contains_key(&n.slug) => {
                        format!("{}{}", urlencoding::encode(&pages[&n.slug]), anchor)
                    }
                    _ => format!("{}/note/{}{}", base, encode_path(&n.slug), anchor),
                };
                format!(r#"<a href="{href}"{attrs}>{inner}</a>"#)
            }
            // Never leak links (or titles beyond the visible text) to notes the user can't open.
            None => format!(r#"<span class="link-unavailable">{inner}</span>"#),
        }
    });

    let root = vault.root.clone();
    drop(vault);
    ASSET_URL_RE
        .replace_all(&html, |c: &Captures| {
            let attr = &c[1];
            let online = format!(r#"{attr}="{base}/vault-assets/{}""#, &c[2]);
            let Some(path) = vault_file(&root, &c[2]) else {
                return online;
            };
            match target {
                Target::Bundle { assets, .. } => {
                    let name = assets.entry(path.clone()).or_insert_with(|| {
                        let rel = path.strip_prefix(&root).unwrap_or(&path);
                        rel.to_string_lossy().replace(['/', '\\'], "_")
                    });
                    format!(r#"{attr}="assets/{}""#, urlencoding::encode(name))
                }
                Target::Standalone if attr == "src" => match data_uri(&path) {
                    Some(uri) => format!(r#"src="{uri}""#),
                    None => online,
                },
                Target::Standalone => online,
            }
        })
        .into_owned()
}

/// Maps an encoded `/vault-assets/` path to a file inside the vault, rejecting traversal.
fn vault_file(root: &FsPath, encoded: &str) -> Option<PathBuf> {
    let rel = urlencoding::decode(encoded).ok()?;
    let rel = FsPath::new(rel.as_ref());
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let path = root.join(rel);
    path.is_file().then_some(path)
}

fn data_uri(path: &FsPath) -> Option<String> {
    if std::fs::metadata(path).ok()?.len() > MAX_INLINE_ASSET_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    Some(format!(
        "data:{};base64,{}",
        asset_mime(&ext),
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

fn asset_mime(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn site_base(state: &AppState) -> String {
    state.config.server.base_url.trim_end_matches('/').to_string()
}

fn encode_path(slug: &str) -> String {
    slug.split('/').map(urlencoding::encode).collect::<Vec<_>>().join("/")
}

// ── HTML output ───────────────────────────────────────────────────────────────

fn html_document(state: &AppState, page: &Page, body: &str, back: Option<(&str, &str)>) -> String {
    let source = format!("{}/note/{}", site_base(state), encode_path(&page.slug));
    let back_link = back
        .map(|(href, title)| {
            format!(
                r#" · Teil des Exports von <a href="{}">{}</a>"#,
                urlencoding::encode(href),
                escape_html(title)
            )
        })
        .unwrap_or_default();
    format!(
        r#"<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>{css}</style>
<script>MathJax = {{ tex: {{ inlineMath: [['\\(', '\\)']], displayMath: [['\\[', '\\]']] }} }};</script>
<script defer src="https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-chtml.js"></script>
</head>
<body>
<main class="export-page">
<h1 class="export-title">{title}</h1>
{tags}
<div class="export-meta">Exportiert aus <a href="{source}">{site}</a> am {date}{back_link}</div>
<article class="markdown-body">
{body}
</article>
</main>
</body>
</html>
"#,
        title = escape_html(&page.title),
        css = EXPORT_CSS,
        tags = tags_html(&page.tags),
        source = source,
        site = escape_html(&state.config.server.site_title),
        date = chrono::Local::now().format("%d.%m.%Y"),
        back_link = back_link,
        body = body,
    )
}

fn tags_html(tags: &[String]) -> String {
    if tags.is_empty() {
        return String::new();
    }
    let spans: String = tags
        .iter()
        .map(|t| format!(r#"<span class="tag">#{}</span> "#, escape_html(t)))
        .collect();
    format!(r#"<p class="tags">{spans}</p>"#)
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

// ── ZIP ───────────────────────────────────────────────────────────────────────

async fn build_zip(state: &AppState, user: &CurrentUser, main: Page) -> anyhow::Result<Vec<u8>> {
    // Directly linked notes the user may see; deeper links point to the site.
    let linked: Vec<NoteEntry> = {
        let vault = state.vault.read().await;
        let mut seen = vec![main.slug.clone()];
        let mut out = Vec::new();
        for c in NOTE_LINK_RE.captures_iter(&main.html) {
            if let Some(n) = linked_note(&vault, &c[1], user, state) {
                if n.kind == NoteKind::Markdown && !seen.contains(&n.slug) {
                    seen.push(n.slug.clone());
                    out.push(n.clone());
                }
            }
            if out.len() >= MAX_ZIP_LINKED_NOTES {
                break;
            }
        }
        out
    };

    let mut pages = vec![main];
    for entry in &linked {
        pages.push(render_page(state, user, entry).await?);
    }

    let file_names: HashMap<String, String> = pages
        .iter()
        .map(|p| (p.slug.clone(), format!("{}.html", safe_file_stem(&p.slug.replace('/', " - ")))))
        .collect();
    let main_file = file_names[&pages[0].slug].clone();
    let main_title = pages[0].title.clone();

    let mut assets = BTreeMap::new();
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    for (i, page) in pages.iter().enumerate() {
        let body = rewrite(
            &page.html,
            state,
            user,
            &mut Target::Bundle { pages: &file_names, assets: &mut assets },
        )
        .await;
        let back = (i > 0).then_some((main_file.as_str(), main_title.as_str()));
        let doc = html_document(state, page, &body, back);
        files.push((file_names[&page.slug].clone(), doc.into_bytes()));
    }
    for (path, name) in &assets {
        files.push((format!("assets/{name}"), tokio::fs::read(path).await?));
    }

    let folder = safe_file_stem(&main_title);
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in files {
        zip.start_file(format!("{folder}/{name}"), opts)?;
        zip.write_all(&data)?;
    }
    Ok(zip.finish()?.into_inner())
}

// ── PDF: print the note page with Chrome's headless shell ─────────────────────

/// The note as the site renders it (same stylesheet, light theme, MathJax and
/// Excalidraw scripts), without sidebars. Only nonce-tagged scripts may run, so
/// script in note content can neither execute nor navigate the printer.
async fn print_document(page: &Page, body: &str) -> anyhow::Result<String> {
    let site_css = tokio::fs::read_to_string("static/css/style.css").await?;
    let excalidraw_js = tokio::fs::read_to_string("static/js/excalidraw-embed.js").await?;
    let bases_js = tokio::fs::read_to_string("static/js/bases.js").await?;
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let csp = format!(
        "default-src 'none'; script-src 'nonce-{nonce}' 'strict-dynamic'; \
         style-src 'unsafe-inline' https://fonts.googleapis.com; \
         font-src data: https://fonts.gstatic.com https://cdn.jsdelivr.net https://esm.sh; \
         img-src data: blob:; connect-src https://esm.sh https://cdn.jsdelivr.net; \
         base-uri 'none'; form-action 'none'"
    );

    let body = YOUTUBE_IFRAME_RE.replace_all(
        body,
        r#"<a href="https://www.youtube.com/watch?v=$1">YouTube: https://www.youtube.com/watch?v=$1</a>"#,
    );
    let body = BASE_DATA_RE.replace_all(&body, "<x-base-data>$1</x-base-data>");
    let body = UNSAFE_MARKUP_RE.replace_all(&body, "");
    // Back to a JSON data block: browsers never execute type="application/json".
    let body = body
        .replace("<x-base-data>", r#"<script type="application/json" class="base-data">"#)
        .replace("</x-base-data>", "</script>");
    let tags: String = page
        .tags
        .iter()
        .map(|t| format!(r#"<span class="tag">#{}</span>"#, escape_html(t)))
        .collect();

    Ok(format!(
        r#"<!DOCTYPE html>
<html lang="de" data-theme="light">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{csp}">
<title>{title}</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Serif:ital,wght@0,400;0,600;0,700;1,400&family=Source+Sans+3:ital,wght@0,400;0,600;1,400&family=Source+Code+Pro:wght@400;500&display=block" rel="stylesheet">
<style>{site_css}</style>
<style>{print_css}</style>
<script nonce="{nonce}">MathJax = {{ tex: {{ inlineMath: [['\\(', '\\)']], displayMath: [['\\[', '\\]']], processEscapes: false }}, options: {{ skipHtmlTags: ['script','noscript','style','textarea','pre','code'] }} }};</script>
<script nonce="{nonce}" defer src="https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-chtml.js"></script>
</head>
<body>
<main class="center print-page">
<article class="note-article">
<header class="note-header">
<h1 class="note-title">{title}</h1>
{tags_block}
</header>
<div class="note-content markdown-body">
{body}
</div>
</article>
</main>
<script nonce="{nonce}">{excalidraw_js}</script>
<script nonce="{nonce}">{bases_js}</script>
</body>
</html>
"#,
        csp = csp,
        title = escape_html(&page.title),
        site_css = site_css,
        print_css = PRINT_CSS,
        nonce = nonce,
        tags_block = if tags.is_empty() { String::new() } else { format!(r#"<div class="note-tags">{tags}</div>"#) },
        body = body,
        excalidraw_js = excalidraw_js,
        bases_js = bases_js,
    ))
}

async fn print_pdf(html: &str) -> anyhow::Result<Vec<u8>> {
    let dir = TempDir::new()?;
    tokio::fs::write(dir.0.join("page.html"), html).await?;
    let page_url = format!("file://{}", dir.0.join("page.html").display());
    let profile = format!("--user-data-dir={}", dir.0.join("profile").display());
    let out = format!("--print-to-pdf={}", dir.0.join("out.pdf").display());
    // Defence in depth next to the CSP: every other host fails DNS resolution.
    let hosts = format!(
        "--host-resolver-rules=MAP * ~NOTFOUND, {}",
        PRINT_HOSTS.iter().map(|h| format!("EXCLUDE {h}")).collect::<Vec<_>>().join(", ")
    );
    let home = dir.0.to_string_lossy().to_string();
    run(
        &dir.0,
        "chrome-headless-shell",
        &[
            // The container offers no user namespaces for Chrome's sandbox; the page
            // runs only our own nonce-tagged scripts (see print_document).
            "--no-sandbox",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-extensions",
            "--disable-background-networking",
            "--disable-sync",
            "--no-first-run",
            "--no-default-browser-check",
            "--hide-scrollbars",
            "--mute-audio",
            &profile,
            &hosts,
            // Lets MathJax, web fonts and Excalidraw finish before printing.
            "--virtual-time-budget=20000",
            "--run-all-compositor-stages-before-draw",
            "--no-pdf-header-footer",
            &out,
            &page_url,
        ],
        &[("HOME", home.as_str()), ("XDG_CONFIG_HOME", home.as_str()), ("XDG_CACHE_HOME", home.as_str())],
    )
    .await?;
    Ok(tokio::fs::read(dir.0.join("out.pdf")).await?)
}

// ── Pandoc conversion (Word, ODT) ─────────────────────────────────────────────

/// Normalises site markup for pandoc: math spans for the Lua filter, and image
/// figures unwrapped (they have no caption, pandoc would print an empty one).
fn pandoc_input(page: &Page, body: &str) -> String {
    let body = body.replace(r#"<span class="math-inline">"#, r#"<span class="math inline">"#);
    let body = MATH_BLOCK_RE.replace_all(&body, r#"<p><span class="math display">$1</span></p>"#);
    let body = IMAGE_FIGURE_RE.replace_all(&body, "<p>$1</p>");
    format!(
        "<!DOCTYPE html><html lang=\"de\"><head><meta charset=\"utf-8\"><title>{}</title></head><body>{}{}</body></html>",
        escape_html(&page.title),
        tags_html(&page.tags),
        body
    )
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> std::io::Result<Self> {
        let path = std::env::temp_dir().join(format!("ob-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path)?;
        Ok(Self(path))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn convert(html: &str, title: &str, format: Format) -> anyhow::Result<Vec<u8>> {
    let dir = TempDir::new()?;
    tokio::fs::write(dir.0.join("in.html"), html).await?;
    tokio::fs::write(dir.0.join("math.lua"), MATH_FILTER).await?;
    let title_meta = format!("title={title}");
    // --sandbox: pandoc may only read the input file, so note content cannot
    // pull in server files or remote URLs.
    let common = [
        "in.html", "--sandbox", "-f", "html", "--lua-filter=math.lua",
        "-M", title_meta.as_str(), "-M", "lang=de",
    ];

    if !matches!(format, Format::Docx | Format::Odt) {
        anyhow::bail!("{} is not a pandoc format", format.ext());
    }
    let out = format!("out.{}", format.ext());
    let mut args = common.to_vec();
    args.extend(["-t", format.ext(), "-o", out.as_str()]);
    run(&dir.0, "pandoc", &args, &[]).await?;
    Ok(tokio::fs::read(dir.0.join(out)).await?)
}

async fn run(cwd: &FsPath, program: &str, args: &[&str], envs: &[(&str, &str)]) -> anyhow::Result<()> {
    let child = tokio::process::Command::new(program)
        .args(args)
        .envs(envs.iter().copied())
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(CONVERT_TIMEOUT, child)
        .await
        .map_err(|_| anyhow::anyhow!("{program}: timed out"))??;
    if !output.status.success() {
        anyhow::bail!("{program} failed: {}", String::from_utf8_lossy(&output.stderr).trim());
    }
    Ok(())
}

// ── Response ──────────────────────────────────────────────────────────────────

fn safe_file_stem(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| if c.is_alphanumeric() || " -_.()".contains(c) { c } else { '_' })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.');
    if cleaned.is_empty() {
        "Notiz".to_string()
    } else {
        cleaned.chars().take(120).collect()
    }
}

fn file_response(bytes: Vec<u8>, format: Format, title: &str) -> Response {
    let name = format!("{}.{}", safe_file_stem(title), format.ext());
    let ascii: String = name.chars().map(|c| if c.is_ascii() { c } else { '_' }).collect();
    let disposition = format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        ascii,
        urlencoding::encode(&name)
    );
    (
        [
            (header::CONTENT_TYPE, format.mime().to_string()),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        bytes,
    )
        .into_response()
}
