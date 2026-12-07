//! Machine translation of notes through a LibreTranslate server.
//!
//! The rendered note (title, HTML, table of contents) is sent to LibreTranslate
//! in one request. Parts that must not change — code, math, scripts, SVG and
//! interactive embeds — are swapped for placeholders first and put back
//! afterwards. Results are stored in `translation_cache` for
//! `cache_ttl_hours` (unless `cache_enabled` is off); the key is a hash of the
//! source HTML, so an edited note is translated again.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{anyhow, Context as _};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::MySqlPool;
use tokio::sync::OnceCell;

use crate::config::TranslationConfig;
use crate::i18n::normalize;

/// What gets translated: the parts of a rendered note that carry text.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NoteText {
    pub title: String,
    pub html: String,
    /// Heading texts of the table of contents, in order.
    pub toc: Vec<String>,
}

type Shared = Arc<OnceCell<Result<NoteText, String>>>;

pub struct Translator {
    cfg: TranslationConfig,
    db: MySqlPool,
    client: reqwest::Client,
    /// Requests for the same translation share one LibreTranslate call.
    inflight: Mutex<HashMap<String, Shared>>,
}

impl Translator {
    pub fn new(cfg: TranslationConfig, db: MySqlPool) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(cfg.timeout_seconds.max(5)))
            .build()
            .expect("reqwest client");
        Self { cfg, db, client, inflight: Mutex::new(HashMap::new()) }
    }

    pub fn enabled(&self) -> bool {
        self.cfg.enabled
    }

    pub fn cache_enabled(&self) -> bool {
        self.cfg.cache_enabled
    }

    pub fn default_source(&self) -> String {
        normalize(&self.cfg.source_language)
    }

    /// Whether a note written in `source` should be shown translated into `target`.
    /// Whether a note in `source` should be shown translated to `target`.
    /// Targets are the configured languages plus the site's main language, so
    /// a note written in another language (frontmatter `lang`) is translated
    /// into the main language too.
    pub fn wanted(&self, source: &str, target: &str) -> bool {
        self.cfg.enabled
            && source != target
            && (normalize(&self.cfg.source_language) == target
                || self.cfg.languages.iter().any(|l| normalize(l) == target))
    }

    pub fn cache_key(source: &str, target: &str, text: &NoteText) -> String {
        let mut h = Sha256::new();
        // Bump when the way notes are prepared for translation changes (v2: emoji kept).
        h.update(b"v2\0");
        h.update(source.as_bytes());
        h.update(b"\0");
        h.update(target.as_bytes());
        h.update(b"\0");
        h.update(serde_json::to_vec(text).unwrap_or_default());
        hex::encode(h.finalize())
    }

    /// A stored, unexpired translation.
    pub async fn cached(&self, key: &str) -> Option<NoteText> {
        if !self.cfg.cache_enabled {
            return None;
        }
        let row: Option<(String,)> = sqlx::query_as(
            "SELECT payload FROM translation_cache
             WHERE cache_key = ? AND created_at > (UTC_TIMESTAMP() - INTERVAL ? HOUR)",
        )
        .bind(key)
        .bind(self.cfg.cache_ttl_hours)
        .fetch_optional(&self.db)
        .await
        .map_err(|e| tracing::warn!("translation cache read: {e}"))
        .ok()
        .flatten();
        row.and_then(|(p,)| serde_json::from_str(&p).ok())
    }

    /// Translation from the cache, or a fresh one from LibreTranslate (then stored).
    pub async fn translate(
        self: &Arc<Self>,
        source: &str,
        target: &str,
        text: &NoteText,
    ) -> anyhow::Result<NoteText> {
        let key = Self::cache_key(source, target, text);
        if let Some(hit) = self.cached(&key).await {
            return Ok(hit);
        }

        let cell: Shared = {
            let mut map = self.inflight.lock().unwrap();
            map.entry(key.clone()).or_default().clone()
        };
        let result = cell
            .get_or_init(|| {
                let this = Arc::clone(self);
                let (key, source, target, text) = (key.clone(), source.to_string(), target.to_string(), text.clone());
                async move {
                    // A task of its own, so the work finishes (and is cached) even if
                    // the browser that asked for it goes away.
                    tokio::spawn(async move {
                        let out = this.call_libretranslate(&source, &target, &text).await?;
                        this.store(&key, &target, &out).await;
                        Ok::<_, anyhow::Error>(out)
                    })
                    .await
                    .map_err(|e| e.to_string())
                    .and_then(|r| r.map_err(|e| format!("{e:#}")))
                }
            })
            .await
            .clone();

        {
            let mut map = self.inflight.lock().unwrap();
            if map.get(&key).is_some_and(|c| Arc::ptr_eq(c, &cell)) {
                map.remove(&key);
            }
        }
        result.map_err(|e| anyhow!(e))
    }

    async fn store(&self, key: &str, target: &str, text: &NoteText) {
        if !self.cfg.cache_enabled {
            return;
        }
        let payload = match serde_json::to_string(text) {
            Ok(p) => p,
            Err(_) => return,
        };
        if let Err(e) = sqlx::query(
            "INSERT INTO translation_cache (cache_key, target_lang, payload, created_at)
             VALUES (?, ?, ?, UTC_TIMESTAMP())
             ON DUPLICATE KEY UPDATE payload = VALUES(payload), created_at = VALUES(created_at)",
        )
        .bind(key)
        .bind(target)
        .bind(payload)
        .execute(&self.db)
        .await
        {
            tracing::warn!("translation cache write: {e}");
        }
    }

    /// Removes expired translations; returns how many were deleted.
    pub async fn purge_expired(&self) -> anyhow::Result<u64> {
        let r = sqlx::query(
            "DELETE FROM translation_cache WHERE created_at <= (UTC_TIMESTAMP() - INTERVAL ? HOUR)",
        )
        .bind(self.cfg.cache_ttl_hours)
        .execute(&self.db)
        .await?;
        Ok(r.rows_affected())
    }

    /// Empties the whole cache; returns how many entries were deleted.
    pub async fn clear(&self) -> anyhow::Result<u64> {
        Ok(sqlx::query("DELETE FROM translation_cache").execute(&self.db).await?.rows_affected())
    }

    pub async fn cache_size(&self) -> u64 {
        sqlx::query_as::<_, (i64,)>("SELECT COUNT(*) FROM translation_cache")
            .fetch_one(&self.db)
            .await
            .map(|r| r.0.max(0) as u64)
            .unwrap_or(0)
    }

    /// Configuration and health for the admin settings page.
    pub async fn status(&self) -> serde_json::Value {
        use crate::i18n::language_name;
        let reachable = if self.cfg.enabled {
            let url = format!("{}/languages", self.cfg.libretranslate_url.trim_end_matches('/'));
            matches!(
                self.client.get(&url).timeout(Duration::from_secs(3)).send().await,
                Ok(r) if r.status().is_success()
            )
        } else {
            false
        };
        let source = self.default_source();
        serde_json::json!({
            "enabled": self.cfg.enabled,
            "url": self.cfg.libretranslate_url,
            "reachable": reachable,
            "source": language_name(&source),
            "targets": self.cfg.languages.iter().map(|l| language_name(&normalize(l))).collect::<Vec<_>>().join(", "),
            "cache_enabled": self.cfg.cache_enabled,
            "cache_ttl_hours": self.cfg.cache_ttl_hours,
            "cache_entries": if self.cfg.cache_enabled { self.cache_size().await } else { 0 },
        })
    }

    /// Deletes expired entries now and then every hour.
    pub fn spawn_cleanup(self: &Arc<Self>) {
        if !self.cfg.cache_enabled {
            return;
        }
        let this = Arc::clone(self);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(3600));
            loop {
                tick.tick().await;
                match this.purge_expired().await {
                    Ok(0) => {}
                    Ok(n) => tracing::info!("Removed {n} expired translations"),
                    Err(e) => tracing::warn!("translation cache cleanup: {e}"),
                }
            }
        });
    }

    async fn call_libretranslate(&self, source: &str, target: &str, text: &NoteText) -> anyhow::Result<NoteText> {
        // Title and headings are plain text: escaped, then protected like the body.
        let mut protected = Vec::with_capacity(2 + text.toc.len());
        protected.push(protect(&escape_text(&text.title)));
        protected.push(protect(&text.html));
        protected.extend(text.toc.iter().map(|t| protect(&escape_text(t))));
        let (q, kept): (Vec<String>, Vec<Vec<String>>) = protected.into_iter().unzip();

        let mut body = serde_json::json!({
            "q": q,
            "source": source,
            "target": target,
            "format": "html",
        });
        if let Some(k) = self.cfg.api_key.as_deref().filter(|k| !k.is_empty()) {
            body["api_key"] = k.into();
        }

        let url = format!("{}/translate", self.cfg.libretranslate_url.trim_end_matches('/'));
        let started = std::time::Instant::now();
        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await
            .with_context(|| format!("LibreTranslate is not reachable at {url}"))?;
        let status = resp.status();
        let json: serde_json::Value = resp.json().await.context("LibreTranslate sent no JSON")?;
        if !status.is_success() {
            let msg = json.get("error").and_then(|e| e.as_str()).unwrap_or("unknown error");
            return Err(anyhow!("LibreTranslate {status}: {msg}"));
        }
        let parts: Vec<String> = match json.get("translatedText") {
            Some(serde_json::Value::Array(a)) => a.iter().map(|v| v.as_str().unwrap_or("").to_string()).collect(),
            _ => return Err(anyhow!("unexpected LibreTranslate response")),
        };
        if parts.len() != q.len() {
            return Err(anyhow!("LibreTranslate returned {} parts for {}", parts.len(), q.len()));
        }
        tracing::info!(
            "Translated note \"{}\" {source} → {target} in {:.1}s",
            text.title,
            started.elapsed().as_secs_f32()
        );

        let mut restored = parts.iter().zip(&kept).map(|(p, k)| restore(p, k));
        let title = unescape_text(&restored.next().unwrap_or_default());
        let html = restored.next().unwrap_or_default();
        let toc = restored.map(|t| unescape_text(&t)).collect();
        Ok(NoteText { title, html, toc })
    }
}

// ── Keeping code, math and embeds unchanged ───────────────────────────────────

/// Elements without nesting of the same tag; matched as a whole.
static KEEP_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#"(?is)<pre\b.*?</pre\s*>|<script\b.*?</script\s*>|<style\b.*?</style\s*>|<svg\b.*?</svg\s*>|<iframe\b.*?</iframe\s*>|<code\b.*?</code\s*>|<span class="math-inline">.*?</span>|<div class="math-block">.*?</div>|<div class="embed-pdf">.*?</div\s*>"#,
    )
    .unwrap()
});
/// Interactive embeds (their scripts rebuild them from data anyway) and DataviewJS code;
/// matched with nesting.
static KEEP_DIV_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)<div class="(?:bases-embed|base-root|excalidraw-embed|dataviewjs)\b[^"]*"[^>]*>"#).unwrap()
});
static DIV_TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)<div\b|</div\s*>").unwrap());
/// Emoji, symbols and arrows: LibreTranslate's models lack most of them and emit the
/// raw UTF-8 bytes instead (`❓` → `<0xE2><0x9D><0x93>`).
static SYMBOL_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"[\p{Extended_Pictographic}\p{So}\p{Emoji_Modifier}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}\u{2190}-\u{21FF}\u{27F0}-\u{27FF}\u{2900}-\u{297F}]+")
        .unwrap()
});
static TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"<[^>]*>").unwrap());
static PLACEHOLDER_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"<span\s+data-keep="(\d+)"\s*>\s*</span>"#).unwrap());

fn placeholder(i: usize) -> String {
    format!(r#"<span data-keep="{i}"></span>"#)
}

/// Replaces untranslatable parts with numbered placeholders.
pub fn protect(html: &str) -> (String, Vec<String>) {
    let mut kept = Vec::new();

    // Balanced <div> blocks first, so their contents are not split up below.
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(m) = KEEP_DIV_RE.find(rest) {
        out.push_str(&rest[..m.start()]);
        let block = &rest[m.start()..];
        let mut depth = 0usize;
        let mut end = block.len();
        for t in DIV_TAG_RE.find_iter(block) {
            if t.as_str().starts_with("</") {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    end = t.end();
                    break;
                }
            } else {
                depth += 1;
            }
        }
        out.push_str(&placeholder(kept.len()));
        kept.push(block[..end].to_string());
        rest = &block[end..];
    }
    out.push_str(rest);

    let out = KEEP_RE
        .replace_all(&out, |c: &regex::Captures| {
            let p = placeholder(kept.len());
            kept.push(c[0].to_string());
            p
        })
        .into_owned();

    // Symbols only in text, never inside a tag's attributes.
    let mut result = String::with_capacity(out.len());
    let mut last = 0;
    let mut keep_symbols = |text: &str, result: &mut String| {
        let replaced = SYMBOL_RE.replace_all(text, |c: &regex::Captures| {
            let p = placeholder(kept.len());
            kept.push(c[0].to_string());
            p
        });
        result.push_str(&replaced);
    };
    for tag in TAG_RE.find_iter(&out) {
        keep_symbols(&out[last..tag.start()], &mut result);
        result.push_str(tag.as_str());
        last = tag.end();
    }
    keep_symbols(&out[last..], &mut result);
    (result, kept)
}

/// Puts the kept parts back; nested placeholders are resolved too.
pub fn restore(html: &str, kept: &[String]) -> String {
    let mut out = html.to_string();
    for _ in 0..4 {
        if !PLACEHOLDER_RE.is_match(&out) {
            break;
        }
        out = PLACEHOLDER_RE
            .replace_all(&out, |c: &regex::Captures| {
                c[1].parse::<usize>().ok().and_then(|i| kept.get(i)).cloned().unwrap_or_default()
            })
            .into_owned();
    }
    out
}

fn escape_text(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn unescape_text(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_and_restores() {
        let html = concat!(
            r#"<p>Hallo <code>x = 1</code> und <span class="math-inline">\(a^2\)</span></p>"#,
            r#"<pre><code class="language-rust">fn main() {}</code></pre>"#,
            r#"<div class="bases-embed"><div class="base-root"><p>Tabelle</p></div><script type="application/json" class="base-data">{}</script></div>"#,
            r#"<p>Ende</p>"#
        );
        let (p, kept) = protect(html);
        assert!(!p.contains("x = 1") && !p.contains("a^2") && !p.contains("Tabelle"));
        assert!(p.contains("Hallo") && p.contains("Ende"));
        assert_eq!(restore(&p, &kept), html);
    }

    #[test]
    fn protects_emoji_in_text_only() {
        let html = concat!(
            r#"<p><strong>❓ Wie viele?</strong> Viele 👍🏽 – 🇩🇪 ↩ ❤️ a → b</p>"#,
            r#"<img alt="😀 Bild" src="a.png">"#,
            r#"<div class="embed-pdf"><a href="/x.pdf">📄 04 Anderes/Anhang.pdf</a></div>"#
        );
        let (p, kept) = protect(html);
        assert!(!p.contains('❓') && !p.contains('👍') && !p.contains('🇩') && !p.contains("❤") && !p.contains('→'));
        assert!(!p.contains("Anderes"), "file names stay untranslated");
        assert!(p.contains(r#"alt="😀 Bild""#), "attributes are left alone");
        assert!(p.contains("Wie viele?") && p.contains("Viele"));
        assert_eq!(restore(&p, &kept), html);
    }

    #[test]
    fn restore_tolerates_spacing() {
        let kept = vec!["<code>k</code>".to_string()];
        assert_eq!(restore(r#"a <span data-keep="0"> </span> b"#, &kept), "a <code>k</code> b");
    }
}
