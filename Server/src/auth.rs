use axum::{
    extract::{Request, State},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
};
use axum_extra::extract::CookieJar;
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};

pub const SESSION_COOKIE: &str = "ob_session";

// ── JWT Claims ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Claims {
    pub sub: u32,
    pub username: String,
    pub is_admin: bool,
    pub can_upload: bool,
    pub can_manage_users: bool,
    pub can_manage_lists: bool,
    pub folder_restriction: bool,
    pub allowed_folders: Vec<String>,
    #[serde(default)]
    pub groups: Vec<String>,
    #[serde(default)]
    pub sees_published: bool,
    #[serde(default)]
    pub sees_all: bool,
    #[serde(default)]
    pub can_propose: bool,
    #[serde(default)]
    pub can_use_mcp: bool,
    /// Long-lived API/MCP token: valid only while its hash is stored in `mcp_tokens`.
    #[serde(default)]
    pub api: bool,
    pub exp: usize,
    pub iat: usize,
}

/// Information about the currently authenticated user, injected into request extensions.
#[derive(Debug, Clone, serde::Serialize)]
pub struct CurrentUser {
    pub id: u32,
    pub username: String,
    pub is_admin: bool,
    pub can_upload: bool,
    pub can_manage_users: bool,
    pub can_manage_lists: bool,
    pub can_access_admin: bool,
    pub folder_restriction: bool,
    pub allowed_folders: Vec<String>,
    pub groups: Vec<String>,
    pub sees_published: bool,
    pub sees_all: bool,
    pub can_propose: bool,
    pub can_use_mcp: bool,
    pub can_download: bool,
}

impl CurrentUser {
    pub fn can_see_note(&self, slug: &str) -> bool {
        if self.is_admin || !self.folder_restriction {
            return true;
        }
        self.allowed_folders.iter().any(|folder| {
            let f = folder.trim_end_matches('/');
            slug == f || slug.starts_with(&format!("{}/", f))
        })
    }
}

impl From<Claims> for CurrentUser {
    fn from(c: Claims) -> Self {
        let can_manage_users = c.can_manage_users;
        let can_manage_lists = c.can_manage_lists;
        CurrentUser {
            id: c.sub,
            username: c.username,
            is_admin: c.is_admin,
            can_upload: c.can_upload,
            can_manage_users,
            can_manage_lists,
            can_access_admin: c.is_admin || can_manage_users || can_manage_lists,
            folder_restriction: c.folder_restriction,
            allowed_folders: c.allowed_folders,
            groups: c.groups,
            sees_published: c.sees_published,
            sees_all: c.sees_all,
            can_propose: c.can_propose,
            can_use_mcp: c.can_use_mcp,
            // Not carried in the token; auth_layer fills it from the DB.
            can_download: c.is_admin,
        }
    }
}

impl CurrentUser {
    pub fn can_see_group_note(&self, required_groups: &[String]) -> bool {
        if self.is_admin {
            return true;
        }
        if self.groups.is_empty() {
            // User is not in any group — no group restriction applies
            return true;
        }
        // User is in at least one group: they may only see notes their groups cover
        required_groups.iter().any(|g| self.groups.contains(g))
    }
}

// ── JWT helpers ───────────────────────────────────────────────────────────────

pub fn create_jwt(
    user_id: u32,
    username: &str,
    is_admin: bool,
    can_upload: bool,
    can_manage_users: bool,
    can_manage_lists: bool,
    folder_restriction: bool,
    allowed_folders: Vec<String>,
    groups: Vec<String>,
    sees_published: bool,
    sees_all: bool,
    can_propose: bool,
    can_use_mcp: bool,
    duration_hours: i64,
    secret: &str,
) -> anyhow::Result<String> {
    let now = chrono::Utc::now().timestamp() as usize;
    let exp = now + (duration_hours as usize) * 3600;

    let claims = Claims {
        sub: user_id,
        username: username.to_string(),
        is_admin,
        can_upload,
        can_manage_users,
        can_manage_lists,
        folder_restriction,
        allowed_folders,
        groups,
        sees_published,
        sees_all,
        can_propose,
        can_use_mcp,
        api: false,
        exp,
        iat: now,
    };

    Ok(encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )?)
}

fn decode_claims(token: &str, secret: &str) -> Option<Claims> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.validate_exp = true;
    decode::<Claims>(token, &DecodingKey::from_secret(secret.as_bytes()), &validation)
        .ok()
        .map(|data| data.claims)
}

pub fn verify_jwt(token: &str, secret: &str) -> Option<CurrentUser> {
    decode_claims(token, secret).map(CurrentUser::from)
}

// ── API tokens (MCP and API clients) ──────────────────────────────────────────

pub const API_TOKEN_HOURS: i64 = 24 * 365;

pub struct IssuedApiToken {
    pub id: u32,
    pub token: String,
    pub expires_at: chrono::DateTime<chrono::Utc>,
}

/// Issues a revocable API token. Rights are read from the DB on every request,
/// so the token only carries the identity.
pub async fn issue_api_token(
    state: &crate::AppState,
    user: &CurrentUser,
    name: &str,
) -> anyhow::Result<IssuedApiToken> {
    let now = chrono::Utc::now();
    let expires_at = now + chrono::Duration::hours(API_TOKEN_HOURS);
    let claims = Claims {
        sub: user.id,
        username: user.username.clone(),
        is_admin: user.is_admin,
        can_upload: false,
        can_manage_users: false,
        can_manage_lists: false,
        folder_restriction: false,
        allowed_folders: vec![],
        groups: vec![],
        sees_published: false,
        sees_all: false,
        can_propose: false,
        can_use_mcp: false,
        api: true,
        exp: expires_at.timestamp() as usize,
        iat: now.timestamp() as usize,
    };
    let token = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(state.config.auth.session_secret.as_bytes()),
    )?;
    let id = crate::db::create_mcp_token(&state.db, user.id, name, &token_hash(&token)).await?;
    Ok(IssuedApiToken { id, token, expires_at })
}

fn token_hash(token: &str) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(token.as_bytes()))
}

/// Tokens issued before the `api` claim existed are recognised by their
/// lifetime, which no login session reaches.
fn is_api_token(claims: &Claims, session_hours: i64) -> bool {
    claims.api || claims.exp.saturating_sub(claims.iat) > session_hours.max(0) as usize * 3600
}

// ── Live permission refresh ───────────────────────────────────────────────────

/// The JWT only proves identity; rights are reloaded so admin changes apply
/// immediately. Returns `None` if the user has been deleted.
async fn load_current_user(db: &sqlx::MySqlPool, user_id: u32) -> anyhow::Result<Option<CurrentUser>> {
    let Some(user) = crate::db::find_user_by_id(db, user_id).await? else {
        return Ok(None);
    };
    let (perms, allowed_folders, groups) = tokio::try_join!(
        crate::db::get_user_permissions(db, user_id),
        crate::db::get_allowed_folders(db, user_id),
        crate::db::get_user_group_names(db, user_id),
    )?;

    let is_admin = user.is_admin;
    let can_manage_users = is_admin || perms.can_manage_users;
    let can_manage_lists = is_admin || perms.can_manage_lists;
    Ok(Some(CurrentUser {
        id: user.id,
        username: user.username,
        is_admin,
        can_upload: is_admin || perms.can_upload,
        can_manage_users,
        can_manage_lists,
        can_access_admin: is_admin || can_manage_users || can_manage_lists,
        folder_restriction: !is_admin && perms.folder_restriction,
        allowed_folders,
        groups,
        sees_published: perms.sees_published,
        sees_all: perms.sees_all,
        can_propose: perms.can_propose,
        can_use_mcp: perms.can_use_mcp,
        can_download: is_admin || perms.can_download,
    }))
}

// ── Axum middleware ───────────────────────────────────────────────────────────

/// Session cookie first, then `Authorization: Bearer`; the first valid token wins.
fn request_token(jar: &CookieJar, req: &Request, secret: &str) -> Option<(String, Claims)> {
    let cookie = jar.get(SESSION_COOKIE).map(|c| c.value().to_string());
    let bearer = req
        .headers()
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_string);
    [cookie, bearer]
        .into_iter()
        .flatten()
        .find_map(|t| decode_claims(&t, secret).map(|c| (t, c)))
}

/// `None` for revoked API tokens and deleted users.
async fn authenticate(
    state: &crate::AppState,
    token: &str,
    claims: &Claims,
) -> anyhow::Result<Option<CurrentUser>> {
    if is_api_token(claims, state.config.auth.session_duration_hours)
        && !crate::db::mcp_token_exists(&state.db, claims.sub, &token_hash(token)).await?
    {
        return Ok(None);
    }
    load_current_user(&state.db, claims.sub).await
}

pub async fn auth_layer(
    State(state): State<crate::AppState>,
    jar: CookieJar,
    mut req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_string();
    let secret = &state.config.auth.session_secret;

    let user = match request_token(&jar, &req, secret) {
        None => None,
        // Static assets need no rights; skip the DB round-trips for them.
        Some((_, claims)) if path.starts_with("/static/") => Some(CurrentUser::from(claims)),
        Some((token, claims)) => match authenticate(&state, &token, &claims).await {
            Ok(user) => user,
            Err(e) => {
                tracing::error!("authenticate({}): {}", claims.sub, e);
                return axum::http::StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
        },
    };

    // GraphQL endpoint: always pass through, inject Option<CurrentUser> for optional auth
    if path == "/graphql" {
        req.extensions_mut().insert(user);
        return next.run(req).await;
    }

    // Authenticated request: inject CurrentUser and continue
    if let Some(u) = user {
        req.extensions_mut().insert(u);
        return next.run(req).await;
    }

    // Public routes: pass through without authentication
    let is_public = path == "/login"
        || path == "/health"
        || path == "/api/auth/token"
        || path == "/auto-login"
        || path.starts_with("/register/")
        || path.starts_with("/static/");

    if is_public {
        return next.run(req).await;
    }

    let encoded = urlencoding::encode(&path).to_string();
    Redirect::to(&format!("/login?next={}", encoded)).into_response()
}

// ── Token generator (for invite tokens etc.) ──────────────────────────────────

pub fn generate_token() -> String {
    uuid::Uuid::new_v4().to_string()
}

// ── Password helpers ──────────────────────────────────────────────────────────

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    use argon2::{password_hash::SaltString, Argon2, PasswordHasher};

    let salt = SaltString::generate(&mut rand::rngs::OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| anyhow::anyhow!("password hash: {}", e))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    use argon2::{password_hash::PasswordHash, Argon2, PasswordVerifier};

    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}
