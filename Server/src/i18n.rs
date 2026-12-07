//! Interface language: fixed translations for the site's own pages.
//!
//! Strings live in `locales/<lang>.json` (built in) and, optionally, in extra
//! JSON files from `i18n.locales_dir`. A missing key falls back to English,
//! then German. The language of a request is chosen by the middleware
//! [`language_layer`] (`?lang=` → cookie → `Accept-Language` → default) and
//! kept in a task-local, so templates and handlers can read it without
//! threading it through every call.

use std::collections::{BTreeMap, HashMap};

use axum::{
    extract::Request,
    http::{header, HeaderValue},
    middleware::Next,
    response::Response,
};
use once_cell::sync::OnceCell;
use serde::Serialize;
use serde_json::Value;

use crate::config::Config;

const BUILTIN: &[(&str, &str)] = &[
    ("de", include_str!("../locales/de.json")),
    ("en", include_str!("../locales/en.json")),
];
/// Used when a key is missing in the requested language.
const FALLBACK_CHAIN: &[&str] = &["en", "de"];
const COOKIE: &str = "lang";

tokio::task_local! {
    static LANG: String;
}

static I18N: OnceCell<I18n> = OnceCell::new();

pub struct I18n {
    /// Fully merged string tables (fallbacks already applied).
    locales: HashMap<String, Value>,
    /// Languages offered in the switcher, in display order.
    offered: Vec<String>,
    default: String,
    /// Notes are machine-translated (translation.enabled).
    translates_notes: bool,
    /// The "report an error" form is configured (shown on notes).
    reports_enabled: bool,
}

#[derive(Serialize, Clone)]
pub struct LanguageOption {
    pub code: String,
    pub name: String,
    /// Interface strings exist for this language (otherwise English is shown).
    pub has_ui: bool,
}

impl I18n {
    fn build(config: &Config) -> Self {
        let mut raw: BTreeMap<String, Value> = BUILTIN
            .iter()
            .map(|(code, json)| {
                let v: Value = serde_json::from_str(json)
                    .unwrap_or_else(|e| panic!("locales/{code}.json is invalid: {e}"));
                (code.to_string(), v)
            })
            .collect();

        // Extra or overriding locale files.
        if let Some(dir) = config.i18n.locales_dir.as_deref().filter(|d| !d.is_empty()) {
            match std::fs::read_dir(dir) {
                Ok(entries) => {
                    for entry in entries.flatten() {
                        let path = entry.path();
                        if path.extension().and_then(|e| e.to_str()) != Some("json") {
                            continue;
                        }
                        let Some(code) = path.file_stem().and_then(|s| s.to_str()).map(normalize) else {
                            continue;
                        };
                        match std::fs::read_to_string(&path).map_err(anyhow::Error::from).and_then(|s| {
                            serde_json::from_str::<Value>(&s).map_err(anyhow::Error::from)
                        }) {
                            Ok(v) => {
                                let slot = raw.entry(code).or_insert_with(|| Value::Object(Default::default()));
                                deep_merge(slot, &v);
                            }
                            Err(e) => tracing::warn!("Skipping locale file {}: {}", path.display(), e),
                        }
                    }
                }
                Err(e) => tracing::warn!("Cannot read locales_dir {dir}: {e}"),
            }
        }

        let mut locales = HashMap::new();
        for code in raw.keys() {
            let mut merged = Value::Object(Default::default());
            // Lowest priority first.
            for fb in FALLBACK_CHAIN.iter().rev() {
                if let Some(v) = raw.get(*fb) {
                    deep_merge(&mut merged, v);
                }
            }
            deep_merge(&mut merged, &raw[code]);
            locales.insert(code.clone(), merged);
        }

        let default = normalize(&config.i18n.default_language);
        let mut offered: Vec<String> = Vec::new();
        let mut push = |c: String| {
            if !c.is_empty() && !offered.contains(&c) {
                offered.push(c);
            }
        };
        push(default.clone());
        for code in raw.keys() {
            push(code.clone());
        }
        if config.translation.enabled {
            push(normalize(&config.translation.source_language));
            for l in &config.translation.languages {
                push(normalize(l));
            }
        }

        I18n {
            locales,
            offered,
            default,
            translates_notes: config.translation.enabled,
            reports_enabled: config.reports_usable(),
        }
    }

    fn strings(&self, lang: &str) -> &Value {
        self.locales
            .get(lang)
            .or_else(|| FALLBACK_CHAIN.iter().find_map(|l| self.locales.get(*l)))
            .expect("built-in locales exist")
    }

    fn pick(&self, requested: Option<&str>, cookie: Option<&str>, accept: Option<&str>) -> String {
        let ok = |c: &str| self.offered.iter().any(|o| o == c);
        if let Some(l) = requested.map(normalize).filter(|l| ok(l)) {
            return l;
        }
        if let Some(l) = cookie.map(normalize).filter(|l| ok(l)) {
            return l;
        }
        if let Some(accept) = accept {
            // Order of preference as sent; q-values are rarely needed for this.
            for part in accept.split(',') {
                let tag = part.split(';').next().unwrap_or("").trim();
                let l = normalize(tag);
                if ok(&l) {
                    return l;
                }
            }
        }
        self.default.clone()
    }
}

pub fn init(config: &Config) {
    let _ = I18N.set(I18n::build(config));
}

fn get() -> &'static I18n {
    I18N.get().expect("i18n::init was not called")
}

/// `de-AT` → `de`, `EN` → `en`.
pub fn normalize(code: &str) -> String {
    code.trim()
        .split(['-', '_'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn deep_merge(target: &mut Value, src: &Value) {
    match (target, src) {
        (Value::Object(t), Value::Object(s)) => {
            for (k, v) in s {
                match t.get_mut(k) {
                    Some(existing) if existing.is_object() && v.is_object() => deep_merge(existing, v),
                    _ => {
                        t.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (t, s) => *t = s.clone(),
    }
}

/// Language used when nothing else decides (also for mails to the admin).
pub fn default_language() -> String {
    get().default.clone()
}

/// Language of the current request (default language outside a request).
pub fn current() -> String {
    LANG.try_with(|l| l.clone()).unwrap_or_else(|_| get().default.clone())
}

/// Interface string for the current request, e.g. `t("login.invalid")`.
pub fn t(key: &str) -> String {
    t_in(&current(), key)
}

pub fn t_in(lang: &str, key: &str) -> String {
    let mut v = get().strings(lang);
    for part in key.split('.') {
        match v.get(part) {
            Some(next) => v = next,
            None => return key.to_string(),
        }
    }
    v.as_str().map(str::to_string).unwrap_or_else(|| key.to_string())
}

/// Native name of a language, e.g. `fr` → `Français`.
pub fn language_name(code: &str) -> String {
    let name = match code {
        "ar" => "العربية",
        "cs" => "Čeština",
        "da" => "Dansk",
        "de" => "Deutsch",
        "el" => "Ελληνικά",
        "en" => "English",
        "es" => "Español",
        "fi" => "Suomi",
        "fr" => "Français",
        "hu" => "Magyar",
        "it" => "Italiano",
        "ja" => "日本語",
        "ko" => "한국어",
        "nl" => "Nederlands",
        "pl" => "Polski",
        "pt" => "Português",
        "ro" => "Română",
        "ru" => "Русский",
        "sv" => "Svenska",
        "tr" => "Türkçe",
        "uk" => "Українська",
        "zh" => "中文",
        _ => return code.to_uppercase(),
    };
    name.to_string()
}

pub fn languages() -> Vec<LanguageOption> {
    let i = get();
    i.offered
        .iter()
        .map(|c| LanguageOption { code: c.clone(), name: language_name(c), has_ui: i.locales.contains_key(c) })
        .collect()
}

/// Adds `lang`, `tr` (string table) and `languages` to a template context.
pub fn extend_context(ctx: &mut tera::Context) {
    let lang = current();
    ctx.insert("lang", &lang);
    ctx.insert("lang_name", &language_name(&lang));
    ctx.insert("tr", get().strings(&lang));
    ctx.insert("languages", &languages());
    ctx.insert("translates_notes", &get().translates_notes);
    ctx.insert("reports_enabled", &get().reports_enabled);
}

/// Templates that always render in the request's language.
pub struct Templates(pub tera::Tera);

impl Templates {
    pub fn render(&self, name: &str, ctx: &tera::Context) -> tera::Result<String> {
        let mut ctx = ctx.clone();
        extend_context(&mut ctx);
        self.0.render(name, &ctx)
    }
}

// ── Middleware ────────────────────────────────────────────────────────────────

fn query_lang(req: &Request) -> Option<String> {
    req.uri().query().and_then(|q| {
        q.split('&').find_map(|pair| {
            let (k, v) = pair.split_once('=')?;
            (k == "lang").then(|| urlencoding::decode(v).map(|s| s.into_owned()).unwrap_or_default())
        })
    })
}

fn cookie_lang(req: &Request) -> Option<String> {
    req.headers()
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| {
            let (k, v) = c.trim().split_once('=')?;
            (k == COOKIE).then(|| v.to_string())
        })
}

/// Picks the language for the request; `?lang=xx` also stores it in a cookie.
pub async fn language_layer(req: Request, next: Next) -> Response {
    let i = get();
    let requested = query_lang(&req);
    let accept = req
        .headers()
        .get(header::ACCEPT_LANGUAGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let lang = i.pick(requested.as_deref(), cookie_lang(&req).as_deref(), accept.as_deref());
    let remember = requested.is_some_and(|r| normalize(&r) == lang);

    let mut resp = LANG.scope(lang.clone(), next.run(req)).await;
    if remember {
        let cookie = format!("{COOKIE}={lang}; Path=/; Max-Age=31536000; SameSite=Lax");
        if let Ok(v) = HeaderValue::from_str(&cookie) {
            resp.headers_mut().append(header::SET_COOKIE, v);
        }
    }
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_locales_have_the_same_keys() {
        fn keys(prefix: &str, v: &Value, out: &mut Vec<String>) {
            if let Value::Object(m) = v {
                for (k, v) in m {
                    keys(&format!("{prefix}{k}."), v, out);
                }
            } else {
                out.push(prefix.trim_end_matches('.').to_string());
            }
        }
        let parse = |s: &str| serde_json::from_str::<Value>(s).unwrap();
        let (mut de, mut en) = (vec![], vec![]);
        keys("", &parse(BUILTIN[0].1), &mut de);
        keys("", &parse(BUILTIN[1].1), &mut en);
        de.sort();
        en.sort();
        let only_de: Vec<_> = de.iter().filter(|k| !en.contains(k)).collect();
        let only_en: Vec<_> = en.iter().filter(|k| !de.contains(k)).collect();
        assert!(only_de.is_empty() && only_en.is_empty(), "only de: {only_de:?}, only en: {only_en:?}");
    }

    #[test]
    fn normalizes_codes() {
        assert_eq!(normalize("de-AT"), "de");
        assert_eq!(normalize(" EN_us "), "en");
    }
}
