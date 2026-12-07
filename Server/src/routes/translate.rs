//! `POST /api/translate` — translates a note into a language and stores the
//! result, so the note page can then be served from the cache.

use axum::{
    extract::{Extension, Json, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;

use crate::{
    auth::CurrentUser,
    i18n::{normalize, t},
    translate::NoteText,
    vault::{NoteEntry, NoteKind},
    AppState,
};

#[derive(Deserialize)]
pub struct TranslateBody {
    pub slug: String,
    pub lang: String,
}

/// Language a note is written in: its `lang` / `language` frontmatter, else the configured one.
pub fn note_language(state: &AppState, entry: &NoteEntry) -> String {
    entry
        .frontmatter
        .iter()
        .find(|(k, _)| matches!(k.to_lowercase().as_str(), "lang" | "language" | "sprache"))
        .map(|(_, v)| normalize(v.trim_matches(['"', '\''])))
        .filter(|l| !l.is_empty())
        .unwrap_or_else(|| state.translator.default_source())
}

/// The translatable text of a rendered Markdown note, exactly as the note page renders it.
pub async fn note_text(state: &AppState, user: &CurrentUser, entry: &NoteEntry) -> NoteText {
    let path = state.vault.read().await.root.join(&entry.path);
    let content = tokio::fs::read_to_string(&path).await.unwrap_or_default();
    let vault = state.vault.read().await;
    let visible = |n: &NoteEntry| crate::routes::api::note_visible(n, user, state);
    let parsed = crate::parser::markdown::parse_markdown(&content, &vault, &visible, &entry.slug);
    NoteText {
        title: if parsed.title.is_empty() { entry.title.clone() } else { parsed.title },
        html: parsed.html,
        toc: parsed.toc.into_iter().map(|e| e.title).collect(),
    }
}

pub async fn translate_note(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<TranslateBody>,
) -> Response {
    let err = |code: StatusCode, msg: String| (code, Json(json!({ "error": msg }))).into_response();

    let entry = {
        let vault = state.vault.read().await;
        match vault.notes.get(&body.slug) {
            Some(e) if crate::routes::api::note_visible(e, &user, &state) => e.clone(),
            _ => return err(StatusCode::NOT_FOUND, t("translation.error_not_found")),
        }
    };
    if entry.kind != NoteKind::Markdown {
        return err(StatusCode::BAD_REQUEST, t("translation.error_not_found"));
    }

    let target = normalize(&body.lang);
    let source = note_language(&state, &entry);
    if !state.translator.wanted(&source, &target) {
        return err(StatusCode::BAD_REQUEST, t("translation.error_language"));
    }

    let text = note_text(&state, &user, &entry).await;
    match state.translator.translate(&source, &target, &text).await {
        Ok(_) => Json(json!({ "ok": true, "cached": state.translator.cache_enabled() })).into_response(),
        Err(e) => {
            tracing::warn!("translate {} → {}: {:#}", entry.slug, target, e);
            err(StatusCode::BAD_GATEWAY, format!("{} ({e})", t("translation.failed")))
        }
    }
}
