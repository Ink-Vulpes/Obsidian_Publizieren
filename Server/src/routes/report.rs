//! `POST /api/report` — mails an error report about a note to the configured address.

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
    pub slug: String,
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

pub async fn submit_report(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    headers: HeaderMap,
    Json(body): Json<ReportBody>,
) -> Response {
    if !state.reporter.enabled() {
        return error(StatusCode::SERVICE_UNAVAILABLE, "error_disabled");
    }
    let entry = {
        let vault = state.vault.read().await;
        match vault.notes.get(&body.slug) {
            Some(e) if crate::routes::api::note_visible(e, &user, &state) => e.clone(),
            _ => return error(StatusCode::NOT_FOUND, "error_note"),
        }
    };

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
    let language = normalize(&current());
    let url = format!(
        "{}/note/{}?lang={}",
        state.config.server.base_url.trim_end_matches('/'),
        entry.slug.split('/').map(|p| urlencoding::encode(p).into_owned()).collect::<Vec<_>>().join("/"),
        language
    );
    let report = Report {
        kind,
        message,
        quote: clip(&body.quote, MAX_QUOTE),
        contact,
        note_title: entry.title.clone(),
        note_path: entry.path.clone(),
        url,
        username: user.username.clone(),
        language,
        // Helps with technical and display errors.
        user_agent: clip(headers.get(USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or(""), 300),
    };

    match state.reporter.send(&report).await {
        Ok(()) => {
            tracing::info!("Error report on \"{}\" by {} sent", entry.path, user.username);
            Json(json!({ "ok": true })).into_response()
        }
        Err(e) => {
            tracing::error!("Error report on \"{}\" by {}: {e:#}", entry.path, user.username);
            error(StatusCode::BAD_GATEWAY, "error_send")
        }
    }
}
