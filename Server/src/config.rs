use serde::Deserialize;

#[derive(Debug, Deserialize, Clone)]
pub struct Config {
    pub server: ServerConfig,
    pub database: DatabaseConfig,
    pub auth: AuthConfig,
    pub admin: AdminConfig,
    #[serde(default)]
    pub i18n: I18nConfig,
    #[serde(default)]
    pub translation: TranslationConfig,
    #[serde(default)]
    pub mail: MailConfig,
    #[serde(default)]
    pub reports: ReportsConfig,
}

/// Outgoing mail (SMTP), used for error reports.
#[derive(Debug, Deserialize, Clone)]
#[serde(default)]
pub struct MailConfig {
    pub smtp_host: String,
    pub smtp_port: u16,
    /// `starttls` (usually port 587), `tls` (usually 465) or `none` (local relays only).
    pub security: String,
    pub username: Option<String>,
    pub password: Option<String>,
    /// Sender, e.g. `Obsidian Publisher <noreply@example.com>`.
    pub from: String,
    pub timeout_seconds: u64,
}

impl Default for MailConfig {
    fn default() -> Self {
        Self {
            smtp_host: String::new(),
            smtp_port: 587,
            security: "starttls".into(),
            username: None,
            password: None,
            from: String::new(),
            timeout_seconds: 20,
        }
    }
}

/// "Report an error" form on notes; reports are mailed to `recipient`.
#[derive(Debug, Deserialize, Clone)]
#[serde(default)]
pub struct ReportsConfig {
    pub enabled: bool,
    /// One address or several separated by commas.
    pub recipient: String,
    /// Reports one user may send per hour.
    pub max_per_hour: u32,
}

impl Default for ReportsConfig {
    fn default() -> Self {
        Self { enabled: false, recipient: String::new(), max_per_hour: 10 }
    }
}

impl Config {
    /// Reports are offered only when they can actually be delivered.
    pub fn reports_usable(&self) -> bool {
        self.reports.enabled
            && !self.reports.recipient.trim().is_empty()
            && !self.mail.smtp_host.trim().is_empty()
            && !self.mail.from.trim().is_empty()
    }
}

/// Interface language (fixed translations of the site's own pages).
#[derive(Debug, Deserialize, Clone)]
#[serde(default)]
pub struct I18nConfig {
    /// Language when neither `?lang=`, the cookie nor the browser picks one.
    pub default_language: String,
    /// Optional folder with extra `<lang>.json` files (new languages or overrides).
    pub locales_dir: Option<String>,
}

impl Default for I18nConfig {
    fn default() -> Self {
        Self { default_language: "de".into(), locales_dir: None }
    }
}

/// Machine translation of notes through LibreTranslate.
#[derive(Debug, Deserialize, Clone)]
#[serde(default)]
pub struct TranslationConfig {
    pub enabled: bool,
    /// Base URL of the LibreTranslate server, e.g. `http://libretranslate:5000`.
    pub libretranslate_url: String,
    pub api_key: Option<String>,
    /// Language the notes are written in; a note's `lang`/`language` frontmatter overrides it.
    pub source_language: String,
    /// Languages notes can be translated into.
    pub languages: Vec<String>,
    pub timeout_seconds: u64,
    /// Store translations so each note is translated once per change.
    pub cache_enabled: bool,
    /// How long a stored translation stays valid.
    pub cache_ttl_hours: u64,
}

impl Default for TranslationConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            libretranslate_url: "http://libretranslate:5000".into(),
            api_key: None,
            source_language: "de".into(),
            languages: vec!["en".into()],
            timeout_seconds: 120,
            cache_enabled: true,
            cache_ttl_hours: 168,
        }
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct ServerConfig {
    pub port: u16,
    pub vault_path: String,
    pub site_title: String,
    pub site_description: String,
    pub base_url: String,
}

#[derive(Debug, Deserialize, Clone)]
pub struct DatabaseConfig {
    pub url: String,
}

#[derive(Debug, Deserialize, Clone)]
pub struct AuthConfig {
    pub session_secret: String,
    pub session_duration_hours: i64,
}

#[derive(Debug, Deserialize, Clone)]
pub struct AdminConfig {
    pub username: String,
    pub password: String,
}

impl Config {
    pub fn load() -> anyhow::Result<Self> {
        let path = std::env::var("CONFIG_PATH").unwrap_or_else(|_| "config.yml".to_string());

        if let Ok(content) = std::fs::read_to_string(&path) {
            return Ok(serde_yaml::from_str(&content)?);
        }

        // Last resort: build from env vars for backwards compatibility
        Ok(Config {
            server: ServerConfig {
                port: std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(3000),
                vault_path: std::env::var("VAULT_PATH").unwrap_or_else(|_| "./vault".to_string()),
                site_title: std::env::var("SITE_TITLE").unwrap_or_else(|_| "My Digital Garden".to_string()),
                site_description: std::env::var("SITE_DESCRIPTION")
                    .unwrap_or_else(|_| "A collection of interconnected notes".to_string()),
                base_url: std::env::var("BASE_URL").unwrap_or_else(|_| "http://localhost:3000".to_string()),
            },
            database: DatabaseConfig {
                url: std::env::var("DATABASE_URL")
                    .unwrap_or_else(|_| "mysql://obsidian:changeme@mysql:3306/obsidian".to_string()),
            },
            auth: AuthConfig {
                session_secret: std::env::var("SESSION_SECRET")
                    .unwrap_or_else(|_| "insecure-default-secret-change-me".to_string()),
                session_duration_hours: 168,
            },
            admin: AdminConfig {
                username: std::env::var("ADMIN_USER").unwrap_or_else(|_| "admin".to_string()),
                password: std::env::var("ADMIN_PASS").unwrap_or_else(|_| "changeme".to_string()),
            },
            i18n: I18nConfig::default(),
            translation: TranslationConfig::default(),
            mail: MailConfig::default(),
            reports: ReportsConfig::default(),
        })
    }
}
