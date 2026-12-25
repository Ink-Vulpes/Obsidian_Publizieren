use chrono::{DateTime, Utc};
use sqlx::MySqlPool;

// ── Row types ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, sqlx::FromRow, serde::Serialize)]
pub struct User {
    pub id: u32,
    pub username: String,
    pub password_hash: String,
    pub is_admin: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow, serde::Serialize)]
pub struct UserPermissions {
    pub user_id: u32,
    pub can_upload: bool,
    pub can_manage_users: bool,
    pub can_manage_lists: bool,
    pub folder_restriction: bool,
    pub sees_published: bool,
    pub sees_all: bool,
    pub can_propose: bool,
    pub can_use_mcp: bool,
    pub can_download: bool,
}

impl Default for UserPermissions {
    fn default() -> Self {
        Self {
            user_id: 0,
            can_upload: false,
            can_manage_users: false,
            can_manage_lists: false,
            folder_restriction: false,
            sees_published: false,
            sees_all: false,
            can_propose: false,
            can_use_mcp: false,
            can_download: false,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Proposal {
    pub id: u32,
    pub note_slug: String,
    pub proposed_by: u32,
    pub proposer_username: String,
    pub proposed_content: String,
    pub message: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct UserWithPermissions {
    pub id: u32,
    pub username: String,
    pub is_admin: bool,
    pub created_at: DateTime<Utc>,
    pub permissions: UserPermissions,
    pub allowed_folders: Vec<String>,
    pub groups: Vec<String>,
}

#[derive(Debug, Clone, sqlx::FromRow, serde::Serialize)]
pub struct Group {
    pub id: u32,
    pub name: String,
    pub query: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GroupMember {
    pub id: u32,
    pub username: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GroupWithMembers {
    pub id: u32,
    pub name: String,
    pub query: Option<String>,
    pub members: Vec<GroupMember>,
}

// ── Connection ───────────────────────────────────────────────────────────────

pub async fn create_pool(database_url: &str) -> anyhow::Result<MySqlPool> {
    let pool = sqlx::MySqlPool::connect(database_url).await?;
    Ok(pool)
}

/// Run all embedded schema migrations (idempotent – every statement uses IF NOT EXISTS).
pub async fn run_migrations(pool: &MySqlPool) -> anyhow::Result<()> {
    for sql in &[
        include_str!("../migrations/001_init.sql"),
        include_str!("../migrations/002_sync.sql"),
        include_str!("../migrations/003_settings.sql"),
        include_str!("../migrations/004_drop_sessions.sql"),
        include_str!("../migrations/005_groups.sql"),
        include_str!("../migrations/006_user_visibility.sql"),
        include_str!("../migrations/007_proposals.sql"),
        include_str!("../migrations/008_group_query.sql"),
        include_str!("../migrations/009_mcp_permission.sql"),
        include_str!("../migrations/010_mcp_tokens.sql"),
        include_str!("../migrations/011_download_permission.sql"),
        include_str!("../migrations/012_translation_cache.sql"),
        include_str!("../migrations/013_sync_log.sql"),
    ] {
        // Windows checkouts have CRLF line endings.
        for stmt in sql.replace("\r\n", "\n").split(";\n") {
            let s = stmt.trim();
            if s.is_empty() { continue; }
            match sqlx::query(s).execute(pool).await {
                Ok(_) => {}
                Err(sqlx::Error::Database(db_err))
                    // 42S21 = SQLState for duplicate column name (MySQL ER_DUP_FIELDNAME)
                    if db_err.code().as_deref() == Some("42S21") => {}
                Err(e) => return Err(e.into()),
            }
        }
    }
    Ok(())
}

// ── Users ────────────────────────────────────────────────────────────────────

pub async fn count_users(pool: &MySqlPool) -> anyhow::Result<i64> {
    let row: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users")
        .fetch_one(pool)
        .await?;
    Ok(row.0)
}

pub async fn create_user(
    pool: &MySqlPool,
    username: &str,
    password_hash: &str,
    is_admin: bool,
) -> anyhow::Result<u32> {
    let res = sqlx::query("INSERT INTO users (username, password_hash, is_admin) VALUES (?, ?, ?)")
        .bind(username)
        .bind(password_hash)
        .bind(is_admin)
        .execute(pool)
        .await?;
    Ok(res.last_insert_id() as u32)
}

pub async fn find_user_by_username(pool: &MySqlPool, username: &str) -> anyhow::Result<Option<User>> {
    Ok(sqlx::query_as::<_, User>(
        "SELECT id, username, password_hash, is_admin, created_at FROM users WHERE username = ?",
    )
    .bind(username)
    .fetch_optional(pool)
    .await?)
}

pub async fn find_user_by_id(pool: &MySqlPool, id: u32) -> anyhow::Result<Option<User>> {
    Ok(sqlx::query_as::<_, User>(
        "SELECT id, username, password_hash, is_admin, created_at FROM users WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?)
}

pub async fn list_users(pool: &MySqlPool) -> anyhow::Result<Vec<User>> {
    Ok(sqlx::query_as::<_, User>(
        "SELECT id, username, password_hash, is_admin, created_at FROM users ORDER BY id",
    )
    .fetch_all(pool)
    .await?)
}

pub async fn list_users_with_permissions(pool: &MySqlPool) -> anyhow::Result<Vec<UserWithPermissions>> {
    let users = list_users(pool).await?;
    let mut result = Vec::with_capacity(users.len());
    for u in users {
        let perms = get_user_permissions(pool, u.id).await?;
        let folders = get_allowed_folders(pool, u.id).await?;
        let groups = get_user_group_names(pool, u.id).await?;
        result.push(UserWithPermissions {
            id: u.id,
            username: u.username,
            is_admin: u.is_admin,
            created_at: u.created_at,
            permissions: perms,
            allowed_folders: folders,
            groups,
        });
    }
    Ok(result)
}

pub async fn delete_user(pool: &MySqlPool, user_id: u32) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(user_id)
        .execute(pool)
        .await?;
    Ok(())
}

// ── Permissions ──────────────────────────────────────────────────────────────

pub async fn get_user_permissions(pool: &MySqlPool, user_id: u32) -> anyhow::Result<UserPermissions> {
    let perms = sqlx::query_as::<_, UserPermissions>(
        "SELECT user_id, can_upload, can_manage_users, can_manage_lists, folder_restriction,
                COALESCE(sees_published, FALSE) AS sees_published,
                COALESCE(sees_all, FALSE) AS sees_all,
                COALESCE(can_propose, FALSE) AS can_propose,
                COALESCE(can_use_mcp, FALSE) AS can_use_mcp,
                COALESCE(can_download, FALSE) AS can_download
         FROM user_permissions WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    Ok(perms.unwrap_or(UserPermissions { user_id, ..Default::default() }))
}

pub async fn upsert_permissions(pool: &MySqlPool, perms: &UserPermissions) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO user_permissions
           (user_id, can_upload, can_manage_users, can_manage_lists, folder_restriction,
            sees_published, sees_all, can_propose, can_use_mcp, can_download)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           can_upload = VALUES(can_upload),
           can_manage_users = VALUES(can_manage_users),
           can_manage_lists = VALUES(can_manage_lists),
           folder_restriction = VALUES(folder_restriction),
           sees_published = VALUES(sees_published),
           sees_all = VALUES(sees_all),
           can_propose = VALUES(can_propose),
           can_use_mcp = VALUES(can_use_mcp),
           can_download = VALUES(can_download)",
    )
    .bind(perms.user_id)
    .bind(perms.can_upload)
    .bind(perms.can_manage_users)
    .bind(perms.can_manage_lists)
    .bind(perms.folder_restriction)
    .bind(perms.sees_published)
    .bind(perms.sees_all)
    .bind(perms.can_propose)
    .bind(perms.can_use_mcp)
    .bind(perms.can_download)
    .execute(pool)
    .await?;
    Ok(())
}

// ── Proposals ─────────────────────────────────────────────────────────────────

pub async fn create_proposal(
    pool: &MySqlPool,
    note_slug: &str,
    proposed_by: u32,
    proposer_username: &str,
    proposed_content: &str,
    message: Option<&str>,
) -> anyhow::Result<u32> {
    let res = sqlx::query(
        "INSERT INTO proposals (note_slug, proposed_by, proposer_username, proposed_content, message)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(note_slug)
    .bind(proposed_by)
    .bind(proposer_username)
    .bind(proposed_content)
    .bind(message)
    .execute(pool)
    .await?;
    Ok(res.last_insert_id() as u32)
}

pub async fn list_proposals(pool: &MySqlPool) -> anyhow::Result<Vec<Proposal>> {
    // Also purge proposals older than 7 days while we're here
    sqlx::query("DELETE FROM proposals WHERE created_at < DATE_SUB(NOW(), INTERVAL 7 DAY)")
        .execute(pool)
        .await?;
    let rows: Vec<(u32, String, u32, String, String, Option<String>, DateTime<Utc>)> =
        sqlx::query_as(
            "SELECT id, note_slug, proposed_by, proposer_username, proposed_content, message, created_at
             FROM proposals ORDER BY created_at DESC",
        )
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|(id, note_slug, proposed_by, proposer_username, proposed_content, message, created_at)| {
            Proposal { id, note_slug, proposed_by, proposer_username, proposed_content, message, created_at }
        })
        .collect())
}

pub async fn get_proposal(pool: &MySqlPool, id: u32) -> anyhow::Result<Option<Proposal>> {
    let row: Option<(u32, String, u32, String, String, Option<String>, DateTime<Utc>)> =
        sqlx::query_as(
            "SELECT id, note_slug, proposed_by, proposer_username, proposed_content, message, created_at
             FROM proposals WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(row.map(|(id, note_slug, proposed_by, proposer_username, proposed_content, message, created_at)| {
        Proposal { id, note_slug, proposed_by, proposer_username, proposed_content, message, created_at }
    }))
}

pub async fn delete_proposal(pool: &MySqlPool, id: u32) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM proposals WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn get_allowed_folders(pool: &MySqlPool, user_id: u32) -> anyhow::Result<Vec<String>> {
    let rows: Vec<(String,)> =
        sqlx::query_as("SELECT folder_path FROM folder_access WHERE user_id = ? ORDER BY folder_path")
            .bind(user_id)
            .fetch_all(pool)
            .await?;
    Ok(rows.into_iter().map(|(p,)| p).collect())
}

pub async fn set_folder_access(pool: &MySqlPool, user_id: u32, folders: &[String]) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM folder_access WHERE user_id = ?")
        .bind(user_id)
        .execute(pool)
        .await?;
    for f in folders {
        sqlx::query("INSERT INTO folder_access (user_id, folder_path) VALUES (?, ?)")
            .bind(user_id)
            .bind(f)
            .execute(pool)
            .await?;
    }
    Ok(())
}

// ── Invite tokens ─────────────────────────────────────────────────────────────

pub async fn create_invite(
    pool: &MySqlPool,
    token: &str,
    created_by: u32,
    expires_at: DateTime<Utc>,
) -> anyhow::Result<()> {
    sqlx::query("INSERT INTO invite_tokens (token, created_by, expires_at) VALUES (?, ?, ?)")
        .bind(token)
        .bind(created_by)
        .bind(expires_at)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn is_invite_valid(pool: &MySqlPool, token: &str) -> anyhow::Result<bool> {
    let now = Utc::now();
    let row: Option<(String,)> = sqlx::query_as(
        "SELECT token FROM invite_tokens WHERE token = ? AND expires_at > ? AND used_at IS NULL",
    )
    .bind(token)
    .bind(now)
    .fetch_optional(pool)
    .await?;
    Ok(row.is_some())
}

/// Mark invite as used and return true if it was valid.
pub async fn consume_invite(pool: &MySqlPool, token: &str) -> anyhow::Result<bool> {
    if !is_invite_valid(pool, token).await? {
        return Ok(false);
    }
    sqlx::query("UPDATE invite_tokens SET used_at = NOW() WHERE token = ?")
        .bind(token)
        .execute(pool)
        .await?;
    Ok(true)
}

// ── App settings ─────────────────────────────────────────────────────────────

pub async fn get_setting(pool: &MySqlPool, key: &str) -> anyhow::Result<Option<String>> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT `value` FROM app_settings WHERE `key` = ?")
            .bind(key)
            .fetch_optional(pool)
            .await?;
    Ok(row.map(|(v,)| v))
}

pub async fn set_setting(pool: &MySqlPool, key: &str, value: &str) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO app_settings (`key`, `value`) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)",
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await?;
    Ok(())
}

// ── Vault file tracking ──────────────────────────────────────────────────────

pub async fn upsert_vault_file(
    pool: &MySqlPool,
    path: &str,
    checksum: &str,
    size: u64,
    uploaded_by: u32,
    device_id: Option<&str>,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO vault_files (path, checksum, size, modified_at, uploaded_by, device_id)
         VALUES (?, ?, ?, NOW(), ?, ?)
         ON DUPLICATE KEY UPDATE
           checksum    = VALUES(checksum),
           size        = VALUES(size),
           modified_at = NOW(),
           uploaded_by = VALUES(uploaded_by),
           device_id   = VALUES(device_id)",
    )
    .bind(path)
    .bind(checksum)
    .bind(size as i64)
    .bind(uploaded_by)
    .bind(device_id)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn delete_vault_file(pool: &MySqlPool, path: &str) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM vault_files WHERE path = ?")
        .bind(path)
        .execute(pool)
        .await?;
    Ok(())
}

// ── MCP Tokens ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, serde::Serialize, sqlx::FromRow)]
pub struct McpToken {
    pub id: u32,
    pub name: String,
    pub created_at: DateTime<Utc>,
}

pub async fn create_mcp_token(
    pool: &MySqlPool,
    user_id: u32,
    name: &str,
    token_hash: &str,
) -> anyhow::Result<u32> {
    let res = sqlx::query(
        "INSERT INTO mcp_tokens (user_id, name, token_hash) VALUES (?, ?, ?)",
    )
    .bind(user_id)
    .bind(name)
    .bind(token_hash)
    .execute(pool)
    .await?;
    Ok(res.last_insert_id() as u32)
}

pub async fn list_mcp_tokens(pool: &MySqlPool, user_id: u32) -> anyhow::Result<Vec<McpToken>> {
    let rows: Vec<McpToken> = sqlx::query_as(
        "SELECT id, name, created_at FROM mcp_tokens WHERE user_id = ? ORDER BY created_at DESC",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn mcp_token_exists(pool: &MySqlPool, user_id: u32, token_hash: &str) -> anyhow::Result<bool> {
    let row: Option<(u32,)> =
        sqlx::query_as("SELECT id FROM mcp_tokens WHERE user_id = ? AND token_hash = ? LIMIT 1")
            .bind(user_id)
            .bind(token_hash)
            .fetch_optional(pool)
            .await?;
    Ok(row.is_some())
}

pub async fn delete_mcp_token(pool: &MySqlPool, id: u32, user_id: u32) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM mcp_tokens WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

// ── Groups ───────────────────────────────────────────────────────────────────

pub async fn create_group(pool: &MySqlPool, name: &str, query: Option<&str>) -> anyhow::Result<u32> {
    let res = sqlx::query("INSERT INTO `groups` (name, query) VALUES (?, ?)")
        .bind(name)
        .bind(query)
        .execute(pool)
        .await?;
    Ok(res.last_insert_id() as u32)
}

pub async fn update_group_query(pool: &MySqlPool, group_id: u32, query: Option<&str>) -> anyhow::Result<()> {
    sqlx::query("UPDATE `groups` SET query = ? WHERE id = ?")
        .bind(query)
        .bind(group_id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn delete_group(pool: &MySqlPool, group_id: u32) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM `groups` WHERE id = ?")
        .bind(group_id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn list_groups(pool: &MySqlPool) -> anyhow::Result<Vec<Group>> {
    Ok(sqlx::query_as::<_, Group>(
        "SELECT id, name, query, created_at FROM `groups` ORDER BY name",
    )
    .fetch_all(pool)
    .await?)
}

pub async fn list_groups_with_members(pool: &MySqlPool) -> anyhow::Result<Vec<GroupWithMembers>> {
    let groups = list_groups(pool).await?;
    let mut result = Vec::with_capacity(groups.len());
    for g in groups {
        let rows: Vec<(u32, String)> = sqlx::query_as(
            "SELECT u.id, u.username FROM users u
             JOIN user_groups ug ON ug.user_id = u.id
             WHERE ug.group_id = ?
             ORDER BY u.username",
        )
        .bind(g.id)
        .fetch_all(pool)
        .await?;
        result.push(GroupWithMembers {
            id: g.id,
            name: g.name,
            query: g.query,
            members: rows.into_iter().map(|(id, username)| GroupMember { id, username }).collect(),
        });
    }
    Ok(result)
}

pub async fn get_user_group_names(pool: &MySqlPool, user_id: u32) -> anyhow::Result<Vec<String>> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT g.name FROM `groups` g
         JOIN user_groups ug ON ug.group_id = g.id
         WHERE ug.user_id = ?
         ORDER BY g.name",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|(n,)| n).collect())
}

pub async fn add_user_to_group(pool: &MySqlPool, user_id: u32, group_id: u32) -> anyhow::Result<()> {
    sqlx::query("INSERT IGNORE INTO user_groups (user_id, group_id) VALUES (?, ?)")
        .bind(user_id)
        .bind(group_id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn remove_user_from_group(pool: &MySqlPool, user_id: u32, group_id: u32) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM user_groups WHERE user_id = ? AND group_id = ?")
        .bind(user_id)
        .bind(group_id)
        .execute(pool)
        .await?;
    Ok(())
}

// ── Sync devices ─────────────────────────────────────────────────────────────

pub async fn upsert_sync_device(
    pool: &MySqlPool,
    device_id: &str,
    device_name: &str,
    user_id: u32,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO sync_devices (device_id, device_name, user_id, last_seen)
         VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           device_name = VALUES(device_name),
           user_id     = VALUES(user_id),
           last_seen   = NOW()",
    )
    .bind(device_id)
    .bind(device_name)
    .bind(user_id)
    .execute(pool)
    .await?;
    Ok(())
}

// ── Sync log ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SyncRun {
    pub id: u32,
    pub username: String,
    pub device_id: String,
    pub device_name: String,
    pub trigger_kind: String,
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
    pub uploaded: u32,
    pub downloaded: u32,
    pub deleted_remote: u32,
    pub deleted_local: u32,
    pub errors: u32,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SyncRunItem {
    pub action: String,
    pub path: String,
    pub size: Option<i64>,
    pub error: Option<String>,
}

pub struct NewSyncRun {
    pub run_id: String,
    pub device_id: String,
    pub device_name: String,
    pub trigger_kind: String,
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
    pub items: Vec<SyncRunItem>,
}

const SYNC_RUN_COLUMNS: &str = "id, username, device_id, device_name, trigger_kind, started_at, finished_at,
     uploaded, downloaded, deleted_remote, deleted_local, errors";

/// Stores a sync run with its files. Reporting the same `run_id` again returns the existing row.
pub async fn create_sync_run(
    pool: &MySqlPool,
    user_id: u32,
    username: &str,
    run: &NewSyncRun,
) -> anyhow::Result<u32> {
    let count = |action: &str| {
        run.items.iter().filter(|i| i.error.is_none() && i.action == action).count() as u32
    };
    let mut tx = pool.begin().await?;
    // LAST_INSERT_ID(id) makes last_insert_id() return the existing row on a duplicate.
    let res = sqlx::query(
        "INSERT INTO sync_runs
           (run_id, user_id, username, device_id, device_name, trigger_kind, started_at, finished_at,
            uploaded, downloaded, deleted_remote, deleted_local, errors)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)",
    )
    .bind(&run.run_id)
    .bind(user_id)
    .bind(username)
    .bind(&run.device_id)
    .bind(&run.device_name)
    .bind(&run.trigger_kind)
    .bind(run.started_at)
    .bind(run.finished_at)
    .bind(count("upload"))
    .bind(count("download"))
    .bind(count("delete_remote"))
    .bind(count("delete_local"))
    .bind(run.items.iter().filter(|i| i.error.is_some()).count() as u32)
    .execute(&mut *tx)
    .await?;
    let id = res.last_insert_id() as u32;

    let existing: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM sync_run_items WHERE sync_id = ?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if existing.0 == 0 {
        for chunk in run.items.chunks(500) {
            let mut insert =
                sqlx::QueryBuilder::new("INSERT INTO sync_run_items (sync_id, action, path, size, error) ");
            insert.push_values(chunk, |mut row, item| {
                row.push_bind(id)
                    .push_bind(&item.action)
                    .push_bind(&item.path)
                    .push_bind(item.size)
                    .push_bind(&item.error);
            });
            insert.build().execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    Ok(id)
}

/// Newest runs first, with the total number of runs. `user_id` limits both to one user.
pub async fn list_sync_runs(
    pool: &MySqlPool,
    user_id: Option<u32>,
    limit: u32,
    offset: u32,
) -> anyhow::Result<(i64, Vec<SyncRun>)> {
    let total: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM sync_runs WHERE ? IS NULL OR user_id = ?")
        .bind(user_id)
        .bind(user_id)
        .fetch_one(pool)
        .await?;
    let runs = sqlx::query_as(&format!(
        "SELECT {SYNC_RUN_COLUMNS} FROM sync_runs WHERE ? IS NULL OR user_id = ?
         ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?"
    ))
    .bind(user_id)
    .bind(user_id)
    .bind(limit)
    .bind(offset)
    .fetch_all(pool)
    .await?;
    Ok((total.0, runs))
}

pub async fn get_sync_run(pool: &MySqlPool, user_id: Option<u32>, id: u32) -> anyhow::Result<Option<SyncRun>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {SYNC_RUN_COLUMNS} FROM sync_runs WHERE id = ? AND (? IS NULL OR user_id = ?)"
    ))
    .bind(id)
    .bind(user_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?)
}

pub async fn list_sync_run_items(pool: &MySqlPool, sync_id: u32) -> anyhow::Result<Vec<SyncRunItem>> {
    Ok(sqlx::query_as("SELECT action, path, size, error FROM sync_run_items WHERE sync_id = ? ORDER BY id")
        .bind(sync_id)
        .fetch_all(pool)
        .await?)
}

/// Deletes the whole sync log; returns the number of runs.
pub async fn clear_sync_runs(pool: &MySqlPool) -> anyhow::Result<u64> {
    Ok(sqlx::query("DELETE FROM sync_runs").execute(pool).await?.rows_affected())
}
