use async_graphql::*;

#[derive(SimpleObject, Clone)]
#[graphql(rename_fields = "snake_case")]
pub struct UserPermissionsGql {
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

impl From<&crate::db::UserPermissions> for UserPermissionsGql {
    fn from(p: &crate::db::UserPermissions) -> Self {
        Self {
            can_upload: p.can_upload,
            can_manage_users: p.can_manage_users,
            can_manage_lists: p.can_manage_lists,
            folder_restriction: p.folder_restriction,
            sees_published: p.sees_published,
            sees_all: p.sees_all,
            can_propose: p.can_propose,
            can_use_mcp: p.can_use_mcp,
            can_download: p.can_download,
        }
    }
}

#[derive(SimpleObject, Clone)]
#[graphql(rename_fields = "snake_case")]
pub struct UserWithPermissionsGql {
    pub id: u32,
    pub username: String,
    pub is_admin: bool,
    pub created_at: String,
    pub permissions: UserPermissionsGql,
    pub allowed_folders: Vec<String>,
    pub groups: Vec<String>,
}

impl From<crate::db::UserWithPermissions> for UserWithPermissionsGql {
    fn from(u: crate::db::UserWithPermissions) -> Self {
        Self {
            id: u.id,
            username: u.username,
            is_admin: u.is_admin,
            created_at: u.created_at.to_rfc3339(),
            permissions: UserPermissionsGql::from(&u.permissions),
            allowed_folders: u.allowed_folders,
            groups: u.groups,
        }
    }
}

#[derive(SimpleObject, Clone)]
#[graphql(rename_fields = "snake_case")]
pub struct GroupMemberGql {
    pub id: u32,
    pub username: String,
}

#[derive(SimpleObject, Clone)]
#[graphql(rename_fields = "snake_case")]
pub struct GroupGql {
    pub id: u32,
    pub name: String,
    pub query: Option<String>,
    pub members: Vec<GroupMemberGql>,
}

impl From<crate::db::GroupWithMembers> for GroupGql {
    fn from(g: crate::db::GroupWithMembers) -> Self {
        Self {
            id: g.id,
            name: g.name,
            query: g.query,
            members: g.members.into_iter().map(|m| GroupMemberGql { id: m.id, username: m.username }).collect(),
        }
    }
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct SettingsGql {
    pub publish_field: String,
    pub group_field: String,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct FileManifestEntryGql {
    pub path: String,
    pub size: u64,
    pub checksum: String,
    pub modified: i64,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct NoteEntryGql {
    pub slug: String,
    pub title: String,
    pub kind: String,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct ProposalGql {
    pub id: u32,
    pub note_slug: String,
    pub proposed_by: u32,
    pub proposer_username: String,
    pub proposed_content: String,
    pub message: Option<String>,
    pub created_at: String,
}

impl From<crate::db::Proposal> for ProposalGql {
    fn from(p: crate::db::Proposal) -> Self {
        Self {
            id: p.id,
            note_slug: p.note_slug,
            proposed_by: p.proposed_by,
            proposer_username: p.proposer_username,
            proposed_content: p.proposed_content,
            message: p.message,
            created_at: p.created_at.to_rfc3339(),
        }
    }
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct InvitePayloadGql {
    pub url: String,
    pub token: String,
    pub expires_hours: i32,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct DeleteAllResultGql {
    pub deleted: u32,
    pub errors: Vec<String>,
}

#[derive(InputObject)]
#[graphql(rename_fields = "snake_case")]
pub struct UpdatePermissionsInput {
    pub can_upload: bool,
    pub can_manage_users: bool,
    pub can_manage_lists: bool,
    pub folder_restriction: bool,
    pub sees_published: bool,
    pub sees_all: bool,
    pub can_propose: bool,
    pub can_use_mcp: bool,
    #[graphql(default)]
    pub can_download: bool,
    pub folders: Option<Vec<String>>,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct NoteMeta {
    pub slug: String,
    pub groups: Vec<String>,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct FrontmatterEntryGql {
    pub key: String,
    pub value: String,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct NoteSearchResultGql {
    pub slug: String,
    pub title: String,
    pub tags: Vec<String>,
    pub frontmatter: Vec<FrontmatterEntryGql>,
    pub excerpt: Option<String>,
    /// Erstellungsdatum (RFC 3339): Frontmatter (`created`, `erstellt am`, …), sonst Datei.
    pub created: Option<String>,
    /// Letzte Bearbeitung (RFC 3339): Frontmatter (`modified`, `geändert`, …), sonst Datei.
    pub modified: Option<String>,
}

#[derive(Enum, Copy, Clone, Eq, PartialEq)]
pub enum SearchSortBy {
    /// Titel
    Name,
    /// Erstellungsdatum
    Created,
    /// Letzte Bearbeitung
    Modified,
    /// Frontmatter-Feld aus `field`; die Ordnung folgt dem Feldtyp (Datum, Zahl, Ja/Nein, Text)
    Field,
}

#[derive(InputObject)]
#[graphql(rename_fields = "snake_case")]
pub struct SearchSortInput {
    pub by: SearchSortBy,
    /// Name des Frontmatter-Felds bei `by: FIELD`
    pub field: Option<String>,
    /// Absteigend (neu → alt, Z → A, 9 → 1, Ja zuerst). Notizen ohne Wert stehen immer am Ende.
    #[graphql(default)]
    pub descending: bool,
}

/// Connects a search entry with the one before it. AND binds stronger than OR:
/// `a AND b OR c` means `(a AND b) OR c`.
#[derive(Enum, Copy, Clone, Eq, PartialEq, Debug)]
pub enum LogicOp {
    And,
    Or,
}

#[derive(InputObject)]
#[graphql(rename_fields = "snake_case")]
pub struct MetadataFilterInput {
    /// Frontmatter-Schlüssel (Groß-/Kleinschreibung wird ignoriert).
    pub key: String,
    /// Optionaler Wert — fehlt er, wird nur geprüft ob der Schlüssel vorhanden ist.
    /// Enthält der Wert den Suchstring (case-insensitiv), gilt die Bedingung als erfüllt.
    pub value: Option<String>,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct FacetGql {
    pub name: String,
    /// Anzahl sichtbarer Notizen mit diesem Wert
    pub count: i32,
    /// Bei Metadaten-Feldern: date, number, boolean oder text
    pub kind: Option<String>,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct SearchFacetsGql {
    /// Tags, häufigste zuerst
    pub tags: Vec<FacetGql>,
    /// Frontmatter-Felder, häufigste zuerst
    pub metadata_keys: Vec<FacetGql>,
}

/// Verweis auf eine Notiz (für Links und Backlinks).
#[derive(SimpleObject, Clone)]
#[graphql(rename_fields = "snake_case")]
pub struct NoteRefGql {
    pub slug: String,
    pub title: String,
    pub kind: String,
}

impl From<&crate::vault::NoteEntry> for NoteRefGql {
    fn from(n: &crate::vault::NoteEntry) -> Self {
        Self { slug: n.slug.clone(), title: n.title.clone(), kind: n.kind.as_str().to_string() }
    }
}

/// Eine Notiz mit Inhalt, Metadaten und Verknüpfungen.
#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct NoteGql {
    pub slug: String,
    pub title: String,
    /// markdown, canvas, excalidraw oder base
    pub kind: String,
    /// Pfad der Datei im Vault
    pub path: String,
    pub tags: Vec<String>,
    /// Frontmatter in der Reihenfolge der Datei
    pub frontmatter: Vec<FrontmatterEntryGql>,
    /// Quelltext der Datei; nur mit Download- oder MCP-Recht, sonst `null`.
    pub content: Option<String>,
    /// Gerendertes HTML wie auf der Webseite (nur Markdown-Notizen).
    pub html: Option<String>,
    /// Notizen, auf die diese Notiz verlinkt (nur sichtbare).
    pub links: Vec<NoteRefGql>,
    /// Notizen, die auf diese Notiz verlinken (nur sichtbare).
    pub backlinks: Vec<NoteRefGql>,
}

/// Knoten im Dateibaum: Ordner (mit `children`) oder Notiz (mit `slug` und `kind`).
#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct FileTreeNodeGql {
    pub name: String,
    pub is_folder: bool,
    pub slug: Option<String>,
    pub kind: Option<String>,
    pub children: Vec<FileTreeNodeGql>,
}

/// Eine Synchronisation im Sync-Protokoll.
#[derive(SimpleObject)]
#[graphql(complex, rename_fields = "snake_case")]
pub struct SyncRunGql {
    pub id: u32,
    pub username: String,
    pub device_id: String,
    pub device_name: String,
    /// manual, auto, startup, reset oder init
    pub trigger: String,
    /// RFC 3339
    pub started_at: String,
    /// RFC 3339
    pub finished_at: String,
    pub uploaded: u32,
    pub downloaded: u32,
    pub deleted_remote: u32,
    pub deleted_local: u32,
    /// Anzahl fehlgeschlagener Dateien (in den anderen Zahlen nicht enthalten)
    pub errors: u32,
}

#[ComplexObject(rename_fields = "snake_case")]
impl SyncRunGql {
    /// Die betroffenen Dateien
    async fn items(&self, ctx: &Context<'_>) -> Result<Vec<SyncRunItemGql>> {
        let state = ctx.data::<crate::AppState>()?;
        let items = crate::db::list_sync_run_items(&state.db, self.id).await
            .map_err(|e| Error::new(e.to_string()))?;
        Ok(items.into_iter()
            .map(|i| SyncRunItemGql { action: i.action, path: i.path, size: i.size, error: i.error })
            .collect())
    }
}

impl From<crate::db::SyncRun> for SyncRunGql {
    fn from(r: crate::db::SyncRun) -> Self {
        Self {
            id: r.id,
            username: r.username,
            device_id: r.device_id,
            device_name: r.device_name,
            trigger: r.trigger_kind,
            started_at: r.started_at.to_rfc3339(),
            finished_at: r.finished_at.to_rfc3339(),
            uploaded: r.uploaded,
            downloaded: r.downloaded,
            deleted_remote: r.deleted_remote,
            deleted_local: r.deleted_local,
            errors: r.errors,
        }
    }
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct SyncRunItemGql {
    /// upload, download, delete_remote oder delete_local
    pub action: String,
    pub path: String,
    /// Größe in Bytes (bei Upload und Download)
    pub size: Option<i64>,
    /// Fehlermeldung; `null`, wenn die Aktion erfolgreich war
    pub error: Option<String>,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct SyncLogPageGql {
    /// Anzahl aller Einträge, die der Nutzer sehen darf
    pub total: i64,
    /// Neueste zuerst
    pub runs: Vec<SyncRunGql>,
}

#[derive(InputObject)]
#[graphql(rename_fields = "snake_case")]
pub struct SyncRunInput {
    /// Vom Client erzeugte UUID; ein erneutes Senden erzeugt keinen zweiten Eintrag.
    pub run_id: String,
    pub device_id: String,
    pub device_name: String,
    /// manual, auto, startup, reset oder init
    pub trigger: String,
    /// Unix-Zeit in Millisekunden
    pub started_at: i64,
    /// Unix-Zeit in Millisekunden
    pub finished_at: i64,
    pub items: Vec<SyncRunItemInput>,
}

#[derive(InputObject)]
#[graphql(rename_fields = "snake_case")]
pub struct SyncRunItemInput {
    /// upload, download, delete_remote oder delete_local
    pub action: String,
    pub path: String,
    pub size: Option<i64>,
    pub error: Option<String>,
}

/// Ein API-Token (z. B. für MCP). Der Token-Wert selbst wird nur beim Erstellen angezeigt.
#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct ApiTokenGql {
    pub id: u32,
    pub name: String,
    pub created_at: String,
    pub expires_at: String,
}

#[derive(SimpleObject)]
#[graphql(rename_fields = "snake_case")]
pub struct ApiTokenCreatedGql {
    pub id: u32,
    pub name: String,
    /// Nur jetzt sichtbar – sicher aufbewahren.
    pub token: String,
    pub expires_at: String,
}
