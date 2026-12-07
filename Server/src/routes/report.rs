//! `POST /api/report` — mails an error report about a note, or about any other page of
//! the site, to the configured address.

use axum::{
    extract::{Extension, Json, State},
    http::{header::USER_AGENT, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use lettre::message::Mailbox;
use serde::Deserialize;
use serde_json::json;

use crate::{
    auth::CurrentUser,
    i18n::{current, normalize, t},
    report::Report,
    AppState,
};

const KINDS: [&str; 5] = ["content", "translation", "display", "technical", "other"];
const MAX_MESSAGE: usize = 5000;
const MAX_QUOTE: usize = 2000;

#[derive(Deserialize)]
pub struct ReportBody {
    /// The note the report is about; empty for other pages (search, MCP setup, …).
    #[serde(default)]
    pub slug: String,
    /// Path and query of the page (`/search?tag=x`), used when there is no note.
    #[serde(default)]
    pub page: String,
    /// Title of that page as shown in the browser.
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub contact: String,
}

fn error(status: StatusCode, key: &str) -> Response {
    (status, Json(json!({ "error": t(&format!("report.{key}")) }))).into_response()
}

/// Cuts at a char boundary, so the limit never splits a character.
fn clip(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

/// A site-relative page path (`/search?q=x`); anything else is refused.
fn site_path(page: &str) -> Option<String> {
    let page = page.trim();
    let ok = page.starts_with('/')
        && !page.starts_with("//")
        && !page.starts_with("/\\")
        && page.len() <= 1000
        && !page.chars().any(|c| c.is_control() || c.is_whitespace());
    ok.then(|| page.to_string())
}

/// What the report is about: a note the user can see, or another page of the site.
struct Subject {
    title: String,
    note_path: Option<String>,
    url: String,
}

pub async fn submit_report(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    headers: HeaderMap,
    Json(body): Json<ReportBody>,
) -> Response {
    if !state.reporter.enabled() {
        return error(StatusCode::SERVICE_UNAVAILABLE, "error_disabled");
    }
    let base = state.config.server.base_url.trim_end_matches('/').to_string();
    let language = normalize(&current());
    let subject = if !body.slug.is_empty() {
        let vault = state.vault.read().await;
        match vault.notes.get(&body.slug) {
            Some(e) if crate::routes::api::note_visible(e, &user, &state) => Subject {
                title: e.title.clone(),
                note_path: Some(e.path.clone()),
                url: format!(
                    "{base}/note/{}?lang={language}",
                    e.slug.split('/').map(|p| urlencoding::encode(p).into_owned()).collect::<Vec<_>>().join("/")
                ),
            },
            _ => return error(StatusCode::NOT_FOUND, "error_note"),
        }
    } else {
        let Some(path) = site_path(&body.page) else {
            return error(StatusCode::BAD_REQUEST, "error_page");
        };
        let title = clip(&body.title, 200);
        Subject { title: if title.is_empty() { path.clone() } else { title }, note_path: None, url: format!("{base}{path}") }
    };
    let about = subject.note_path.clone().unwrap_or_else(|| subject.url.clone());

    let message = clip(&body.message, MAX_MESSAGE);
    if message.is_empty() {
        return error(StatusCode::BAD_REQUEST, "error_message");
    }
    let contact = match body.contact.trim() {
        "" => None,
        c => match c.parse::<Mailbox>() {
            Ok(m) => Some(m),
            Err(_) => return error(StatusCode::BAD_REQUEST, "error_contact"),
        },
    };
    if !state.reporter.allow(user.id) {
        return error(StatusCode::TOO_MANY_REQUESTS, "error_limit");
    }

    let kind = if KINDS.contains(&body.kind.as_str()) { body.kind.clone() } else { "other".into() };
    let report = Report {
        kind,
        message,
        quote: clip(&body.quote, MAX_QUOTE),
        contact,
        title: subject.title,
        note_path: subject.note_path,
        url: subject.url,
        username: user.username.clone(),
        language,
        // Helps with technical and display errors.
        user_agent: clip(headers.get(USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or(""), 300),
    };

    match state.reporter.send(&report).await {
        Ok(()) => {
            tracing::info!("Error report on \"{about}\" by {} sent", user.username);
            Json(json!({ "ok": true })).into_response()
        }
        Err(e) => {
            tracing::error!("Error report on \"{about}\" by {}: {e:#}", user.username);
            error(StatusCode::BAD_GATEWAY, "error_send")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_site_paths_are_accepted() {
        assert_eq!(site_path("/search?tag=rust&tagops=and").as_deref(), Some("/search?tag=rust&tagops=and"));
        assert!(site_path("https://evil.example/").is_none());
        assert!(site_path("//evil.example/").is_none());
        assert!(site_path(r"/\evil.example/").is_none());
        assert!(site_path("/a\nBcc: x").is_none());
        assert!(site_path("/a b").is_none());
        assert!(site_path("").is_none());
    }
}
