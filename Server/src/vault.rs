use std::collections::HashMap;
use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;
use once_cell::sync::Lazy;
use regex::Regex;

/// Minimal group descriptor used to apply query-based access control to vault notes.
pub struct GroupQuery {
    pub name: String,
    pub query: Option<String>,
}

/// Parse an inline YAML list value like `[a, b, c]` or a plain string.
pub fn parse_group_list(value: &str) -> Vec<String> {
    let v = value.trim();
    if v.starts_with('[') && v.ends_with(']') {
        v[1..v.len() - 1]
            .split(',')
            .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_lowercase())
            .filter(|s| !s.is_empty())
            .collect()
    } else if !v.is_empty() {
        vec![v.trim_matches('"').trim_matches('\'').to_lowercase()]
    } else {
        vec![]
    }
}

/// Extract a list field from any text, supporting both inline (`field: [a, b]`)
/// and YAML block list format. Does NOT require frontmatter delimiters.
pub fn extract_field_list_from_text(text: &str, field: &str) -> Vec<String> {
    let prefix_lc = format!("{}:", field.to_lowercase());
    let mut in_list = false;
    let mut items = Vec::new();

    for line in text.lines() {
        if !in_list {
            let trimmed = line.trim();
            if trimmed.to_lowercase().starts_with(&prefix_lc) {
                let rest = trimmed[field.len() + 1..].trim();
                if rest.is_empty() {
                    in_list = true;
                } else {
                    return parse_group_list(rest);
                }
            }
        } else {
            let trimmed = line.trim();
            if let Some(item) = trimmed.strip_prefix("- ") {
                let item = item.trim().trim_matches('"').trim_matches('\'').to_lowercase();
                if !item.is_empty() {
                    items.push(item);
                }
            } else if !trimmed.is_empty() {
                break;
            }
        }
    }
    items
}

/// Extract a list field from raw note content, supporting both inline (`field: [a, b]`)
/// and YAML block list format:
/// ```yaml
/// field:
///   - a
///   - b
/// ```
pub fn extract_field_list(content: &str, field: &str) -> Vec<String> {
    let Some(fm) = extract_frontmatter(content) else { return vec![] };
    let prefix_lc = format!("{}:", field.to_lowercase());
    let mut in_list = false;
    let mut items = Vec::new();

    for line in fm.lines() {
        if !in_list {
            let trimmed = line.trim();
            if trimmed.to_lowercase().starts_with(&prefix_lc) {
                let rest = trimmed[field.len() + 1..].trim();
                if rest.is_empty() {
                    // Block list follows on subsequent lines
                    in_list = true;
                } else {
                    // Inline value: `groups: [a, b]` or `groups: a`
                    return parse_group_list(rest);
                }
            }
        } else {
            let trimmed = line.trim();
            if let Some(item) = trimmed.strip_prefix("- ") {
                let item = item.trim().trim_matches('"').trim_matches('\'').to_lowercase();
                if !item.is_empty() {
                    items.push(item);
                }
            } else if !trimmed.is_empty() {
                // A non-empty, non-list line ends the block list
                break;
            }
        }
    }
    items
}

pub fn parse_frontmatter_fields(content: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(fm) = extract_frontmatter(content) else { return map };
    let mut current_key: Option<String> = None;
    let mut current_list: Vec<String> = Vec::new();

    for line in fm.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("- ") && current_key.is_some() {
            // Block list item
            let item = trimmed[2..].trim().trim_matches('"').trim_matches('\'').to_string();
            if !item.is_empty() {
                current_list.push(item);
            }
        } else {
            // Flush pending block list
            if let Some(key) = current_key.take() {
                if !current_list.is_empty() {
                    map.insert(key, format!("[{}]", current_list.join(", ")));
                    current_list.clear();
                }
            }
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim().to_string();
                let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
                if !key.is_empty() && !key.starts_with('#') && !key.starts_with('-') {
                    if val.is_empty() {
                        // Might be the start of a block list
                        current_key = Some(key);
                    } else {
                        map.insert(key, val);
                    }
                }
            }
        }
    }
    // Flush last pending block list
    if let Some(key) = current_key {
        if !current_list.is_empty() {
            map.insert(key, format!("[{}]", current_list.join(", ")));
        }
    }
    map
}

static WIKILINK_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\[\[([^\]|#\n]+?)(?:[|#][^\]]*)?\]\]").unwrap());

static INLINE_TAG_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?:^|\s)#([a-zA-Z][a-zA-Z0-9_/-]*)").unwrap());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum NoteKind {
    Markdown,
    Canvas,
    Excalidraw,
    Base,
}

impl NoteKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            NoteKind::Markdown => "markdown",
            NoteKind::Canvas => "canvas",
            NoteKind::Excalidraw => "excalidraw",
            NoteKind::Base => "base",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct NoteEntry {
    pub path: String,
    pub title: String,
    pub slug: String,
    pub kind: NoteKind,
    pub tags: Vec<String>,
    /// Wikilink targets as written in the note (e.g. "Ordner/Notiz").
    pub links_to: Vec<String>,
    /// Slugs of the notes those links resolve to (see `Vault::resolve_note`).
    pub link_slugs: Vec<String>,
    /// true when publish_field is empty (no filter) or when the note's frontmatter
    /// has publish_field: true.
    pub is_published: bool,
    /// All frontmatter key-value pairs (string representation).
    pub frontmatter: HashMap<String, String>,
    /// Group names required to see this note (empty = visible to all).
    pub required_groups: Vec<String>,
    /// File timestamps (unix seconds); see `crate::sorting` for frontmatter dates.
    pub file_created: Option<i64>,
    pub file_modified: Option<i64>,
}

/// Extensions that are served as vault assets (not rendered as notes).
const ASSET_EXTS: &[&str] = &[
    "pdf", "png", "jpg", "jpeg", "gif", "svg", "webp", "avif",
    "mp4", "webm", "mp3", "ogg", "wav",
    "zip", "docx", "xlsx", "pptx",
];

fn is_asset_ext(ext: &str) -> bool {
    ASSET_EXTS.contains(&ext.to_lowercase().as_str())
}

#[derive(Debug)]
pub struct Vault {
    pub root: PathBuf,
    pub notes: HashMap<String, NoteEntry>,
    pub backlinks: HashMap<String, Vec<String>>,
    /// title.lowercase() → all slugs with that note name, shallowest path first.
    notes_by_name: HashMap<String, Vec<String>>,
    /// slug.lowercase() → slug, for case-insensitive path links.
    slug_index: HashMap<String, String>,
    pub search_index: HashMap<String, String>,
    /// filename.lowercase() → vault-relative path (e.g. "doc.pdf" → "04 Anderes/doc.pdf")
    pub asset_paths: HashMap<String, String>,
    /// vault-relative path.lowercase() → vault-relative path
    asset_by_path: HashMap<String, String>,
}

/// Extensions Obsidian allows to be omitted or written in a wikilink to a note.
const NOTE_LINK_EXTS: &[&str] = &[".md", ".canvas", ".base", ".excalidraw"];

/// Resolves `.` and `..` segments; `None` if the path climbs above the vault root.
fn normalize_link_path(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            s => parts.push(s),
        }
    }
    Some(parts.join("/"))
}

fn parent_folder(slug: &str) -> &str {
    slug.rsplit_once('/').map_or("", |(dir, _)| dir)
}

impl Vault {
    /// `publish_field`: frontmatter key to check for `true`; empty string = no filter (all visible).
    /// `group_field`: frontmatter key for group-based access control; default "group".
    pub fn load(root: &str, publish_field: &str, group_field: &str) -> anyhow::Result<Self> {
        let root = PathBuf::from(root);
        if !root.exists() {
            std::fs::create_dir_all(&root)?;
        }

        let mut notes: HashMap<String, NoteEntry> = HashMap::new();
        let mut notes_by_name: HashMap<String, Vec<String>> = HashMap::new();
        let mut search_index: HashMap<String, String> = HashMap::new();
        let mut asset_paths: HashMap<String, String> = HashMap::new();
        let mut asset_by_path: HashMap<String, String> = HashMap::new();

        for entry in WalkDir::new(&root)
            .follow_links(true)
            .into_iter()
            .filter_entry(|e| {
                !e.file_name().to_string_lossy().starts_with('.')
            })
        {
            let entry = match entry {
                Ok(e) => e,
                Err(e) => {
                    tracing::warn!("Walker error: {}", e);
                    continue;
                }
            };

            if !entry.file_type().is_file() {
                continue;
            }

            let path = entry.path();
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");

            // Track asset files for link resolution
            if is_asset_ext(ext) {
                let rel_path = path
                    .strip_prefix(&root)
                    .unwrap_or(path)
                    .to_string_lossy()
                    .replace('\\', "/");
                let filename = path
                    .file_name()
                    .map(|f| f.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                asset_by_path.insert(rel_path.to_lowercase(), rel_path.clone());
                asset_paths.entry(filename).or_insert(rel_path);
                continue;
            }

            let kind = match ext {
                "md" => {
                    if is_excalidraw_md(path) {
                        NoteKind::Excalidraw
                    } else {
                        NoteKind::Markdown
                    }
                }
                "canvas" => NoteKind::Canvas,
                "excalidraw" => NoteKind::Excalidraw,
                "base" => NoteKind::Base,
                _ => continue,
            };

            let rel_path = path
                .strip_prefix(&root)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/");

            let title = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Untitled")
                .to_string();

            let slug = rel_path
                .strip_suffix(".md")
                .or_else(|| rel_path.strip_suffix(".canvas"))
                .or_else(|| rel_path.strip_suffix(".excalidraw"))
                .or_else(|| rel_path.strip_suffix(".base"))
                .unwrap_or(&rel_path)
                .to_string();

            let (tags, links_to) = if kind == NoteKind::Markdown {
                extract_note_metadata(path)
            } else {
                (vec![], vec![])
            };

            let (is_published, frontmatter, required_groups) = if kind == NoteKind::Markdown {
                if let Ok(content) = std::fs::read_to_string(path) {
                    let plain = strip_markdown(&content);
                    search_index.insert(slug.clone(), plain);
                    let published = if publish_field.is_empty() {
                        true
                    } else {
                        extract_frontmatter_bool(&content, publish_field)
                    };
                    let fm = parse_frontmatter_fields(&content);
                    let groups = extract_field_list(&content, group_field);
                    (published, fm, groups)
                } else {
                    (false, HashMap::new(), vec![])
                }
            } else if kind == NoteKind::Base {
                // .base files are always published, but may have group restrictions via group_field
                let groups = if let Ok(content) = std::fs::read_to_string(path) {
                    extract_field_list_from_text(&content, group_field)
                } else {
                    vec![]
                };
                (true, HashMap::new(), groups)
            } else {
                (false, HashMap::new(), vec![])
            };

            notes_by_name.entry(title.to_lowercase()).or_default().push(slug.clone());

            let unix = |t: std::io::Result<std::time::SystemTime>| {
                t.ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
            };
            let fs_meta = entry.metadata().ok();
            let file_created = fs_meta.as_ref().and_then(|m| unix(m.created()));
            let file_modified = fs_meta.as_ref().and_then(|m| unix(m.modified()));

            notes.insert(
                slug.clone(),
                NoteEntry {
                    path: rel_path,
                    title,
                    slug,
                    kind,
                    tags,
                    links_to,
                    link_slugs: Vec::new(),
                    is_published,
                    frontmatter,
                    required_groups,
                    file_created,
                    file_modified,
                },
            );
        }

        // Apply external metadata overrides (_server_metadata.json).
        // Non-markdown files (base/canvas/excalidraw) are admin-only unless an external
        // metadata entry explicitly makes them visible.
        let ext_meta = crate::external_meta::read(root.to_str().unwrap_or(""));
        for (slug, note) in notes.iter_mut() {
            let is_non_markdown = matches!(note.kind, NoteKind::Base | NoteKind::Canvas | NoteKind::Excalidraw);
            if let Some(ext) = ext_meta.get(slug) {
                if let Some(groups) = &ext.groups {
                    if !groups.is_empty() {
                        note.required_groups = groups.iter().map(|g| g.to_lowercase()).collect();
                    }
                }
                // An external metadata entry makes non-markdown files visible to users
                if is_non_markdown {
                    note.is_published = true;
                }
            } else if is_non_markdown {
                // No external metadata entry → only admins can see this file
                note.is_published = false;
            }
        }

        // Deterministic order for duplicate names: shallowest path first, then alphabetical.
        for slugs in notes_by_name.values_mut() {
            slugs.sort_by(|a, b| {
                (a.matches('/').count(), a.as_str()).cmp(&(b.matches('/').count(), b.as_str()))
            });
        }
        let slug_index = notes.keys().map(|s| (s.to_lowercase(), s.clone())).collect();

        let mut vault = Vault {
            root,
            notes,
            backlinks: HashMap::new(),
            notes_by_name,
            slug_index,
            search_index,
            asset_paths,
            asset_by_path,
        };
        vault.resolve_all_links();

        tracing::info!("Loaded {} notes and {} assets from vault", vault.notes.len(), vault.asset_paths.len());
        Ok(vault)
    }

    /// Fills `link_slugs` and `backlinks` using the same resolution as rendered links.
    fn resolve_all_links(&mut self) {
        let resolved: Vec<(String, Vec<String>)> = self
            .notes
            .values()
            .map(|note| {
                let mut targets: Vec<String> = Vec::new();
                for link in &note.links_to {
                    if let Some(t) = self.resolve_note(link, Some(&note.slug)) {
                        if t.slug != note.slug && !targets.contains(&t.slug) {
                            targets.push(t.slug.clone());
                        }
                    }
                }
                (note.slug.clone(), targets)
            })
            .collect();

        for (source, targets) in resolved {
            for target in &targets {
                self.backlinks.entry(target.clone()).or_default().push(source.clone());
            }
            if let Some(note) = self.notes.get_mut(&source) {
                note.link_slugs = targets;
            }
        }
        for sources in self.backlinks.values_mut() {
            sources.sort();
        }
    }

    /// Augments `required_groups` for every note by evaluating each group's query.
    ///
    /// Groups with an empty / None query are skipped.
    /// This is called after `load()` so that query-based restrictions are additive
    /// on top of the frontmatter-based `group:` field.
    pub fn apply_group_queries(&mut self, groups: &[GroupQuery]) {
        for note in self.notes.values_mut() {
            for group in groups {
                let Some(query) = &group.query else { continue };
                let query = query.trim();
                if query.is_empty() {
                    continue;
                }
                if crate::query::evaluate_query(query, &note.frontmatter, &note.tags, &note.slug, &note.title) {
                    if !note.required_groups.contains(&group.name) {
                        note.required_groups.push(group.name.clone());
                    }
                }
            }
        }
    }

    /// Note by name (file name without extension); with duplicates the shallowest path wins.
    pub fn find_by_title(&self, title: &str) -> Option<&NoteEntry> {
        let slug = self.notes_by_name.get(&title.to_lowercase())?.first()?;
        self.notes.get(slug)
    }

    /// Resolves a wikilink target like Obsidian does. `source` is the slug of the
    /// linking note (for relative paths and to prefer notes in its own folder).
    ///
    /// Order: exact vault path → path relative to the source note → note name.
    /// For the name step a folder in the link only ranks candidates, so a link
    /// whose folder is outdated still finds a note of that name.
    pub fn resolve_note(&self, target: &str, source: Option<&str>) -> Option<&NoteEntry> {
        // `\` comes from aliases in tables: [[Note\|Alias]]
        let target = target.trim().trim_end_matches('\\').trim().trim_start_matches('/');
        if target.is_empty() {
            return None;
        }

        if let Some(n) = normalize_link_path(target).and_then(|p| self.note_at_path(&p)) {
            return Some(n);
        }
        if let Some(dir) = source.map(parent_folder).filter(|d| !d.is_empty()) {
            if let Some(n) =
                normalize_link_path(&format!("{dir}/{target}")).and_then(|p| self.note_at_path(&p))
            {
                return Some(n);
            }
        }

        let (folder_hint, name) = match target.rsplit_once('/') {
            Some((folder, name)) => (Some(folder), name),
            None => (None, target),
        };
        let name = name.to_lowercase();
        let candidates = self.notes_by_name.get(&name).or_else(|| {
            let stripped = NOTE_LINK_EXTS.iter().find_map(|ext| name.strip_suffix(ext))?;
            self.notes_by_name.get(stripped)
        })?;

        let hint = folder_hint
            .map(|f| f.split('/').filter(|s| !matches!(*s, "" | "." | "..")).collect::<Vec<_>>().join("/").to_lowercase())
            .filter(|h| !h.is_empty());
        let source_dir = source.map(parent_folder);
        candidates
            .iter()
            .filter_map(|slug| self.notes.get(slug))
            // `min_by_key` keeps the first of equal keys, so the shallowest-first order breaks ties.
            .min_by_key(|n| {
                let dir = parent_folder(&n.slug).to_lowercase();
                let hint_miss = hint.as_ref().is_some_and(|h| dir != *h && !dir.ends_with(&format!("/{h}")));
                let other_folder = source_dir.is_some_and(|d| parent_folder(&n.slug) != d);
                (hint_miss, other_folder)
            })
    }

    fn note_at_path(&self, path: &str) -> Option<&NoteEntry> {
        let path = path.to_lowercase();
        let slug = self.slug_index.get(&path).or_else(|| {
            let stripped = NOTE_LINK_EXTS.iter().find_map(|ext| path.strip_suffix(ext))?;
            self.slug_index.get(stripped)
        })?;
        self.notes.get(slug)
    }

    /// Resolve an asset (by vault path, else by file name) to its /vault-assets/ URL.
    pub fn resolve_asset(&self, name: &str) -> Option<String> {
        let by_path = normalize_link_path(name.trim())
            .and_then(|p| self.asset_by_path.get(&p.to_lowercase()));
        let rel = match by_path {
            Some(rel) => rel,
            None => {
                let key = std::path::Path::new(name.trim())
                    .file_name()?
                    .to_string_lossy()
                    .to_lowercase();
                self.asset_paths.get(&key)?
            }
        };
        Some(format!(
            "/vault-assets/{}",
            rel.split('/').map(urlencoding::encode).collect::<Vec<_>>().join("/")
        ))
    }

    pub fn get_backlinks(&self, slug: &str) -> Vec<&NoteEntry> {
        self.backlinks
            .get(slug)
            .map(|slugs| {
                slugs
                    .iter()
                    .filter_map(|s| self.notes.get(s.as_str()))
                    .collect()
            })
            .unwrap_or_default()
    }
}

fn is_excalidraw_md(path: &Path) -> bool {
    std::fs::read_to_string(path)
        .map(|c| {
            c.contains("excalidraw-plugin:")
                || c.contains("tags: [excalidraw]")
                || c.contains("tags:\n  - excalidraw")
        })
        .unwrap_or(false)
}

fn extract_note_metadata(path: &Path) -> (Vec<String>, Vec<String>) {
    let content = match std::fs::read_to_string(path) {
        Ok(c) => c,
        Err(_) => return (vec![], vec![]),
    };
    (extract_tags(&content), extract_wikilinks(&content))
}

pub fn extract_tags(content: &str) -> Vec<String> {
    let mut tags = vec![];

    if let Some(fm) = extract_frontmatter(content) {
        let mut in_tags = false;
        for line in fm.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("tags:") {
                let rest = trimmed["tags:".len()..].trim();
                if rest.starts_with('[') {
                    let inner = rest.trim_matches(|c| c == '[' || c == ']');
                    for t in inner.split(',') {
                        let t = t.trim().trim_matches('"').trim_matches('\'');
                        if !t.is_empty() {
                            tags.push(t.to_string());
                        }
                    }
                    in_tags = false;
                } else {
                    in_tags = true;
                }
            } else if in_tags && trimmed.starts_with("- ") {
                tags.push(trimmed[2..].trim().to_string());
            } else if in_tags && !trimmed.is_empty() && !trimmed.starts_with('-') {
                in_tags = false;
            }
        }
    }

    for cap in INLINE_TAG_RE.captures_iter(&without_code(content)) {
        tags.push(cap[1].to_string());
    }

    tags.sort();
    tags.dedup();
    tags
}

/// Content with fenced code blocks and inline code blanked out: like Obsidian, tags and
/// links written inside code (e.g. a DataviewJS script) do not count.
fn without_code(content: &str) -> String {
    static INLINE_CODE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"`[^`\n]+`").unwrap());
    let mut out = String::with_capacity(content.len());
    let mut fence: Option<String> = None;
    for line in content.lines() {
        let trimmed = line.trim_start();
        match &fence {
            Some(f) => {
                if trimmed.starts_with(f.as_str()) {
                    fence = None;
                }
            }
            None if trimmed.starts_with("```") || trimmed.starts_with("~~~") => {
                let marker: String = trimmed.chars().take_while(|c| *c == '`' || *c == '~').collect();
                fence = Some(marker);
            }
            None => out.push_str(&INLINE_CODE_RE.replace_all(line, " ")),
        }
        out.push('\n');
    }
    out
}

pub fn extract_wikilinks(content: &str) -> Vec<String> {
    WIKILINK_RE
        .captures_iter(&without_code(content))
        .map(|c| c[1].trim().to_string())
        .collect()
}

pub fn extract_frontmatter(content: &str) -> Option<&str> {
    let c = content.trim_start_matches('\u{feff}');
    if !c.starts_with("---") {
        return None;
    }
    let after = c.get(3..)?;
    let end = after.find("\n---")?;
    Some(&after[..end])
}

/// Returns true when the frontmatter contains `field: true` (case-insensitive value).
pub fn extract_frontmatter_bool(content: &str, field: &str) -> bool {
    let Some(fm) = extract_frontmatter(content) else { return false };
    let prefix = format!("{}:", field);
    for line in fm.lines() {
        let trimmed = line.trim();
        if trimmed.to_lowercase().starts_with(&prefix.to_lowercase()) {
            let value = trimmed[prefix.len()..].trim().to_lowercase();
            return value == "true";
        }
    }
    false
}

fn strip_markdown(content: &str) -> String {
    let body = if let Some(fm_end) = content.find("\n---\n") {
        let after = &content[fm_end + 5..];
        after
    } else if content.starts_with("---") {
        content
    } else {
        content
    };

    let re_code = Regex::new(r"```[\s\S]*?```").unwrap();
    let re_links = Regex::new(r"\[\[([^\]|]+)(?:\|[^\]]+)?\]\]").unwrap();
    let re_md_links = Regex::new(r"\[([^\]]+)\]\([^)]+\)").unwrap();
    let re_headings = Regex::new(r"#+\s+").unwrap();
    let re_html = Regex::new(r"<[^>]+>").unwrap();
    let re_ws = Regex::new(r"\s+").unwrap();

    let s = re_code.replace_all(body, " ");
    let s = re_links.replace_all(&s, "$1");
    let s = re_md_links.replace_all(&s, "$1");
    let s = re_headings.replace_all(&s, "");
    let s = re_html.replace_all(&s, "");
    let s = re_ws.replace_all(&s, " ");
    s.trim().to_string()
}

#[cfg(test)]
mod tests {
    #[test]
    fn code_does_not_count_for_tags_and_links() {
        let note = "Text #echt [[Echt]]\n```dataviewjs\ndv.pages(\"#rust\"); // [[Alpha]]\n```\nInline `#auch-nicht [[Beta]]` ende\n";
        assert_eq!(super::extract_tags(note), vec!["echt".to_string()]);
        assert_eq!(super::extract_wikilinks(note), vec!["Echt".to_string()]);
    }

    use super::*;

    fn vault_with(files: &[(&str, &str)]) -> (Vault, PathBuf) {
        let root = std::env::temp_dir().join(format!("vault-test-{}", uuid::Uuid::new_v4()));
        for (path, content) in files {
            let p = root.join(path);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, content).unwrap();
        }
        (Vault::load(root.to_str().unwrap(), "", "group").unwrap(), root)
    }

    fn resolve(v: &Vault, target: &str, source: Option<&str>) -> Option<String> {
        v.resolve_note(target, source).map(|n| n.slug.clone())
    }

    #[test]
    fn resolves_paths_names_and_variants() {
        let (v, root) = vault_with(&[
            ("index.md", "[[Technologie/Rust]] [[Docker]] [[Gibt es nicht]]"),
            ("Technologie/Rust.md", "[[Docker]] [[../Projekte/Rust]]"),
            ("Technologie/Docker.md", ""),
            ("Projekte/Rust.md", ""),
            ("Projekte/Sub/Plan.md", ""),
        ]);
        let some = |s: &str| Some(s.to_string());

        assert_eq!(resolve(&v, "Technologie/Docker", None), some("Technologie/Docker"));
        assert_eq!(resolve(&v, "technologie/docker", None), some("Technologie/Docker"));
        assert_eq!(resolve(&v, "Docker.md", None), some("Technologie/Docker"));
        assert_eq!(resolve(&v, "Technologie/Docker\\", None), some("Technologie/Docker"));
        assert_eq!(resolve(&v, "./Technologie/Docker", None), some("Technologie/Docker"));
        assert_eq!(resolve(&v, "../index", Some("Projekte/Rust")), some("index"));
        assert_eq!(resolve(&v, "Sub/Plan", Some("Projekte/Rust")), some("Projekte/Sub/Plan"));
        assert_eq!(resolve(&v, "Gibt es nicht", None), None);
        assert_eq!(resolve(&v, "../../zu weit", Some("Projekte/Rust")), None);

        // Duplicate names: folder in the link, then the linking note's folder, then shallowest/alphabetical.
        assert_eq!(resolve(&v, "Projekte/Rust", None), some("Projekte/Rust"));
        assert_eq!(resolve(&v, "Rust", Some("Technologie/Docker")), some("Technologie/Rust"));
        assert_eq!(resolve(&v, "Rust", Some("Projekte/Sub/Plan")), some("Projekte/Rust"));
        assert_eq!(resolve(&v, "Rust", None), some("Projekte/Rust"));
        // Outdated folder still finds the note by name.
        assert_eq!(resolve(&v, "Archiv/Docker", None), some("Technologie/Docker"));

        // Backlinks use the same resolution.
        assert_eq!(v.notes["index"].link_slugs, vec!["Technologie/Rust", "Technologie/Docker"]);
        assert_eq!(v.backlinks["Projekte/Rust"], vec!["Technologie/Rust"]);
        assert_eq!(v.backlinks["Technologie/Docker"], vec!["Technologie/Rust", "index"]);

        std::fs::remove_dir_all(root).unwrap();
    }
}
