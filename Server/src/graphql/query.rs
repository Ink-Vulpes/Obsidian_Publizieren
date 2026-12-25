use async_graphql::{Context, Object, Result};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

use crate::AppState;
use crate::auth::CurrentUser;
use super::types::*;

pub struct QueryRoot;

fn get_user(ctx: &Context<'_>) -> Result<CurrentUser> {
    ctx.data::<CurrentUser>()
        .cloned()
        .map_err(|_| async_graphql::Error::new("Nicht authentifiziert"))
}

fn get_admin(ctx: &Context<'_>) -> Result<CurrentUser> {
    let user = get_user(ctx)?;
    if !user.is_admin {
        return Err(async_graphql::Error::new("Nur Admins"));
    }
    Ok(user)
}

fn get_upload_user(ctx: &Context<'_>) -> Result<CurrentUser> {
    let user = get_user(ctx)?;
    if !user.can_upload && !user.is_admin {
        return Err(async_graphql::Error::new("Keine Upload-Berechtigung"));
    }
    Ok(user)
}

/// Combines per-entry results; `ops[i]` connects entry `i + 1` with entry `i`, missing
/// connectors are `default`. AND binds stronger than OR, so the entries form OR-groups of
/// AND-connected entries and one fully true group is enough. No entries match everything.
fn combine(results: impl IntoIterator<Item = bool>, ops: &[LogicOp], default: LogicOp) -> bool {
    let mut any_group = false;
    let mut group = true;
    for (i, r) in results.into_iter().enumerate() {
        if i > 0 && ops.get(i - 1).copied().unwrap_or(default) == LogicOp::Or {
            any_group |= group;
            group = true;
        }
        group &= r;
    }
    any_group || group
}

/// Tag filter of the search; `filter` is lower-cased. Tags are OR-connected by default.
fn tags_match(note_tags: &[String], filter: &[String], ops: &[LogicOp]) -> bool {
    let has = |ft: &String| note_tags.iter().any(|t| t.to_lowercase() == *ft);
    combine(filter.iter().map(has), ops, LogicOp::Or)
}

/// Metadata filter of the search: a condition holds when the key exists and, if a value
/// is given, the field contains it (case-insensitive). Conditions are AND-connected by default.
fn metadata_match(
    frontmatter: &std::collections::HashMap<String, String>,
    filters: &[MetadataFilterInput],
    ops: &[LogicOp],
) -> bool {
    let holds = |mf: &MetadataFilterInput| {
        let key_lc = mf.key.to_lowercase();
        frontmatter.iter().find(|(k, _)| k.to_lowercase() == key_lc).is_some_and(|(_, v)| {
            mf.value.as_ref().map_or(true, |expected| v.to_lowercase().contains(&expected.to_lowercase()))
        })
    };
    combine(filters.iter().map(holds), ops, LogicOp::And)
}

/// Lower-cased search terms; `"quoted text"` stays one term.
fn search_terms(text: &str) -> Vec<String> {
    let mut terms = Vec::new();
    for (i, part) in text.split('"').enumerate() {
        if i % 2 == 1 {
            let phrase = part.trim();
            if !phrase.is_empty() {
                terms.push(phrase.to_lowercase());
            }
        } else {
            terms.extend(part.split_whitespace().map(str::to_lowercase));
        }
    }
    terms
}

/// ~200 characters around the first term found, cut on character boundaries.
fn search_excerpt(text: &str, terms: &[String]) -> String {
    const CONTEXT: usize = 100;
    let chars: Vec<char> = text.chars().collect();
    let lower: Vec<char> = chars.iter().map(|c| c.to_lowercase().next().unwrap_or(*c)).collect();
    let hit = terms.iter().find_map(|term| {
        let needle: Vec<char> = term.chars().collect();
        if needle.is_empty() || needle.len() > lower.len() {
            return None;
        }
        (0..=lower.len() - needle.len())
            .find(|&i| lower[i..i + needle.len()] == needle[..])
            .map(|i| (i, needle.len()))
    });
    match hit {
        Some((pos, len)) => {
            let start = pos.saturating_sub(CONTEXT);
            let end = (pos + len + CONTEXT).min(chars.len());
            format!(
                "{}{}{}",
                if start > 0 { "…" } else { "" },
                chars[start..end].iter().collect::<String>(),
                if end < chars.len() { "…" } else { "" }
            )
        }
        None => {
            let head: String = chars.iter().take(2 * CONTEXT).collect();
            if chars.len() > 2 * CONTEXT { format!("{head}…") } else { head }
        }
    }
}

fn tree_nodes(value: &serde_json::Value) -> Vec<FileTreeNodeGql> {
    value
        .as_array()
        .map(|nodes| {
            nodes
                .iter()
                .map(|n| FileTreeNodeGql {
                    name: n["name"].as_str().unwrap_or_default().to_string(),
                    is_folder: n["type"] == "folder",
                    slug: n["slug"].as_str().map(str::to_string),
                    kind: n["kind"].as_str().map(str::to_string),
                    children: tree_nodes(&n["children"]),
                })
                .collect()
        })
        .unwrap_or_default()
}

#[Object(rename_fields = "snake_case", rename_args = "snake_case")]
impl QueryRoot {
    async fn me(&self, ctx: &Context<'_>) -> Option<UserWithPermissionsGql> {
        let user = ctx.data::<CurrentUser>().ok()?.clone();
        let state = ctx.data::<AppState>().ok()?;
        let users = crate::db::list_users_with_permissions(&state.db).await.ok()?;
        users.into_iter().find(|u| u.id == user.id).map(UserWithPermissionsGql::from)
    }

    async fn users(&self, ctx: &Context<'_>) -> Result<Vec<UserWithPermissionsGql>> {
        let user = get_user(ctx)?;
        if !user.is_admin && !user.can_manage_users {
            return Err(async_graphql::Error::new("Keine Berechtigung"));
        }
        let state = ctx.data::<AppState>()?;
        let users = crate::db::list_users_with_permissions(&state.db).await
            .map_err(|e| async_graphql::Error::new(e.to_string()))?;
        Ok(users.into_iter().map(UserWithPermissionsGql::from).collect())
    }

    async fn groups(&self, ctx: &Context<'_>) -> Result<Vec<GroupGql>> {
        get_admin(ctx)?;
        let state = ctx.data::<AppState>()?;
        let groups = crate::db::list_groups_with_members(&state.db).await
            .map_err(|e| async_graphql::Error::new(e.to_string()))?;
        Ok(groups.into_iter().map(GroupGql::from).collect())
    }

    async fn settings(&self, ctx: &Context<'_>) -> Result<SettingsGql> {
        get_admin(ctx)?;
        let state = ctx.data::<AppState>()?;
        Ok(SettingsGql {
            publish_field: state.publish_field.read().unwrap().clone(),
            group_field: state.group_field.read().unwrap().clone(),
        })
    }

    /// Alle Dateien des Vaults mit Prüfsumme (für die Synchronisation; nur mit Upload-Recht).
    async fn file_manifest(&self, ctx: &Context<'_>) -> Result<Vec<FileManifestEntryGql>> {
        get_upload_user(ctx)?;
        let state = ctx.data::<AppState>()?;
        let vault_root = PathBuf::from(&state.config.server.vault_path);
        let mut entries = vec![];

        for ent in walkdir::WalkDir::new(&vault_root)
            .follow_links(true)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_file())
        {
            let path = ent.path();
            let rel = match path.strip_prefix(&vault_root) {
                Ok(r) => r.to_string_lossy().replace('\\', "/"),
                Err(_) => continue,
            };
            if rel == crate::external_meta::META_FILENAME {
                continue;
            }
            let meta = match std::fs::metadata(path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            let Ok(bytes) = std::fs::read(path) else { continue };
            let checksum = hex::encode(Sha256::digest(&bytes));
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            entries.push(FileManifestEntryGql {
                path: rel,
                size: meta.len(),
                checksum,
                modified,
            });
        }
        Ok(entries)
    }

    /// Sync-Protokoll, neueste Einträge zuerst (Upload-Recht). Admins sehen alle Einträge,
    /// andere Nutzer nur ihre eigenen.
    async fn sync_log(
        &self,
        ctx: &Context<'_>,
        #[graphql(default = 50)] limit: i32,
        #[graphql(default = 0)] offset: i32,
    ) -> Result<SyncLogPageGql> {
        let user = get_upload_user(ctx)?;
        let state = ctx.data::<AppState>()?;
        let owner = (!user.is_admin).then_some(user.id);
        let (total, runs) = crate::db::list_sync_runs(
            &state.db, owner, limit.clamp(1, 200) as u32, offset.max(0) as u32,
        ).await.map_err(|e| async_graphql::Error::new(e.to_string()))?;
        Ok(SyncLogPageGql { total, runs: runs.into_iter().map(SyncRunGql::from).collect() })
    }

    /// Ein Eintrag des Sync-Protokolls; `null`, wenn er fehlt oder einem anderen Nutzer gehört.
    async fn sync_log_entry(&self, ctx: &Context<'_>, id: u32) -> Result<Option<SyncRunGql>> {
        let user = get_upload_user(ctx)?;
        let state = ctx.data::<AppState>()?;
        let owner = (!user.is_admin).then_some(user.id);
        let run = crate::db::get_sync_run(&state.db, owner, id).await
            .map_err(|e| async_graphql::Error::new(e.to_string()))?;
        Ok(run.map(SyncRunGql::from))
    }

    /// Alle Notizen, die der Nutzer sehen darf.
    async fn note_list(&self, ctx: &Context<'_>) -> Result<Vec<NoteEntryGql>> {
        let user = get_user(ctx)?;
        let state = ctx.data::<AppState>()?;
        let vault = state.vault.read().await;
        let mut notes: Vec<NoteEntryGql> = vault
            .notes
            .values()
            .filter(|n| crate::routes::api::note_visible(n, &user, state))
            .map(|n| NoteEntryGql {
                slug: n.slug.clone(),
                title: n.title.clone(),
                kind: n.kind.as_str().to_string(),
            })
            .collect();
        notes.sort_by(|a, b| a.slug.cmp(&b.slug));
        Ok(notes)
    }

    /// Dateibaum wie im Explorer der Webseite (nur sichtbare Notizen).
    async fn file_tree(&self, ctx: &Context<'_>) -> Result<Vec<FileTreeNodeGql>> {
        let user = get_user(ctx)?;
        let state = ctx.data::<AppState>()?;
        let vault = state.vault.read().await;
        let tree = crate::routes::note::build_file_tree_json_filtered(&vault, &user, state);
        Ok(tree_nodes(&tree))
    }

    /// Eine Notiz per Slug, Pfad oder Name (Auflösung wie bei Wikilinks).
    /// `null`, wenn sie nicht existiert oder der Nutzer sie nicht sehen darf.
    async fn note(&self, ctx: &Context<'_>, slug: String) -> Result<Option<NoteGql>> {
        let user = get_user(ctx)?;
        let state = ctx.data::<AppState>()?;
        let vault = state.vault.read().await;
        let visible = |n: &crate::vault::NoteEntry| crate::routes::api::note_visible(n, &user, state);

        let Some(entry) = vault.notes.get(&slug).or_else(|| vault.resolve_note(&slug, None)) else {
            return Ok(None);
        };
        if !visible(entry) {
            return Ok(None);
        }

        let source = tokio::fs::read_to_string(vault.root.join(&entry.path)).await
            .map_err(|e| async_graphql::Error::new(e.to_string()))?;
        let html = (entry.kind == crate::vault::NoteKind::Markdown).then(|| {
            crate::parser::markdown::parse_markdown(&source, &vault, &|n| visible(&n), &entry.slug).html
        });

        // Same order as in the file (the stored map is unordered).
        let mut frontmatter: Vec<FrontmatterEntryGql> = entry.frontmatter.iter()
            .map(|(k, v)| FrontmatterEntryGql { key: k.clone(), value: v.clone() })
            .collect();
        frontmatter.sort_by_key(|f| source.find(&format!("\n{}:", f.key)).unwrap_or(usize::MAX));

        Ok(Some(NoteGql {
            slug: entry.slug.clone(),
            title: entry.title.clone(),
            kind: entry.kind.as_str().to_string(),
            path: entry.path.clone(),
            tags: entry.tags.clone(),
            frontmatter,
            // The raw file is already available to these rights (export, MCP read_note).
            content: (user.is_admin || user.can_download || user.can_use_mcp).then_some(source),
            html,
            links: entry.link_slugs.iter()
                .filter_map(|s| vault.notes.get(s))
                .filter(|n| visible(n))
                .map(NoteRefGql::from)
                .collect(),
            backlinks: vault.get_backlinks(&entry.slug).into_iter()
                .filter(|n| visible(n))
                .map(NoteRefGql::from)
                .collect(),
        }))
    }

    /// Eigene API-Tokens (benötigt das MCP-Recht).
    async fn api_tokens(&self, ctx: &Context<'_>) -> Result<Vec<ApiTokenGql>> {
        let user = super::require_token_manager(ctx)?;
        let state = ctx.data::<AppState>()?;
        let tokens = crate::db::list_mcp_tokens(&state.db, user.id).await
            .map_err(|e| async_graphql::Error::new(e.to_string()))?;
        Ok(tokens.into_iter().map(|t| ApiTokenGql {
            id: t.id,
            name: t.name,
            created_at: t.created_at.to_rfc3339(),
            expires_at: super::api_token_expiry(t.created_at),
        }).collect())
    }

    async fn proposals(&self, ctx: &Context<'_>) -> Result<Vec<ProposalGql>> {
        get_admin(ctx)?;
        let state = ctx.data::<AppState>()?;
        let proposals = crate::db::list_proposals(&state.db).await
            .map_err(|e| async_graphql::Error::new(e.to_string()))?;
        Ok(proposals.into_iter().map(ProposalGql::from).collect())
    }

    async fn all_note_meta(&self, ctx: &Context<'_>) -> Result<Vec<NoteMeta>> {
        get_admin(ctx)?;
        let state = ctx.data::<AppState>()?;
        let meta = crate::external_meta::read(&state.config.server.vault_path);
        Ok(meta.into_iter().map(|(slug, nm)| NoteMeta {
            slug,
            groups: nm.groups.unwrap_or_default(),
        }).collect())
    }

    /// Sucht Notizen anhand von Volltext, Tags und/oder Frontmatter-Feldern.
    /// Alle angegebenen Filter werden mit UND verknüpft;
    /// mehrere `tags` werden mit ODER verknüpft (mind. eines muss passen).
    /// `text`: alle Wörter müssen in Titel oder Text vorkommen; "in Anführungszeichen" als Phrase.
    async fn search_notes(
        &self,
        ctx: &Context<'_>,
        text: Option<String>,
        tags: Option<Vec<String>>,
        metadata: Option<Vec<MetadataFilterInput>>,
        #[graphql(desc = "Verknüpfung jedes Tags mit dem vorherigen (Länge = Anzahl Tags − 1); fehlende Einträge: OR. AND bindet stärker als OR.")]
        tag_ops: Option<Vec<LogicOp>>,
        #[graphql(desc = "Verknüpfung jeder Metadaten-Bedingung mit der vorherigen; fehlende Einträge: AND. AND bindet stärker als OR.")]
        metadata_ops: Option<Vec<LogicOp>>,
        #[graphql(default = 50)] limit: i32,
        #[graphql(desc = "Sortierung; ohne Angabe nach Name A → Z.")] sort: Option<SearchSortInput>,
    ) -> Result<Vec<NoteSearchResultGql>> {
        let user = get_user(ctx)?;
        let state = ctx.data::<AppState>()?;
        let vault = state.vault.read().await;
        let visible = |n: &&crate::vault::NoteEntry| crate::routes::api::note_visible(n, &user, state);

        let terms = search_terms(text.as_deref().unwrap_or(""));
        let tags_lc: Option<Vec<String>> = tags.map(|ts| ts.iter().map(|t| t.to_lowercase()).collect());

        let mut matched: Vec<&crate::vault::NoteEntry> = vec![];

        for note in vault.notes.values().filter(visible) {

            // Text filter: every term in title or body
            if !terms.is_empty() {
                let title_lc = note.title.to_lowercase();
                let body_lc = vault.search_index.get(&note.slug).map(|t| t.to_lowercase()).unwrap_or_default();
                if !terms.iter().all(|t| title_lc.contains(t.as_str()) || body_lc.contains(t.as_str())) {
                    continue;
                }
            }

            if let Some(filter_tags) = &tags_lc {
                if !tags_match(&note.tags, filter_tags, tag_ops.as_deref().unwrap_or_default()) {
                    continue;
                }
            }
            if let Some(filters) = &metadata {
                if !metadata_match(&note.frontmatter, filters, metadata_ops.as_deref().unwrap_or_default()) {
                    continue;
                }
            }

            matched.push(note);
        }

        // Sort before truncating, otherwise the kept subset depends on hash order.
        use crate::sorting::{self, SortValue};
        let by = sort.as_ref().map_or(SearchSortBy::Name, |s| s.by);
        let descending = sort.as_ref().is_some_and(|s| s.descending);
        let field = sort.as_ref().and_then(|s| s.field.clone()).filter(|f| !f.trim().is_empty());
        if by == SearchSortBy::Field && field.is_none() {
            return Err(async_graphql::Error::new("Sortierung nach Feld braucht `field`"));
        }
        // Field type over all visible notes, so it matches what search_facets reports.
        let kind = field.as_deref().map(|f| {
            sorting::detect_kind(vault.notes.values().filter(visible).filter_map(|n| sorting::field_value(n, f)))
        });
        let sort_value = |n: &crate::vault::NoteEntry| -> Option<SortValue> {
            match by {
                SearchSortBy::Name => Some(SortValue::Text(sorting::text_key(&n.title))),
                SearchSortBy::Created => sorting::created_at(n).map(SortValue::Int),
                SearchSortBy::Modified => sorting::modified_at(n).map(SortValue::Int),
                SearchSortBy::Field => sorting::field_sort_value(n, field.as_deref()?, kind?),
            }
        };
        let mut keyed: Vec<(Option<SortValue>, &crate::vault::NoteEntry)> =
            matched.into_iter().map(|n| (sort_value(n), n)).collect();
        keyed.sort_by(|(a, na), (b, nb)| {
            sorting::compare(a, b, descending)
                .then_with(|| sorting::text_key(&na.title).cmp(&sorting::text_key(&nb.title)))
                .then_with(|| na.slug.cmp(&nb.slug))
        });
        keyed.truncate(limit.clamp(1, 500) as usize);

        let rfc3339 = |ts: i64| chrono::DateTime::from_timestamp(ts, 0).map(|d| d.to_rfc3339());
        Ok(keyed.into_iter().map(|(_, note)| {
            let mut fm: Vec<FrontmatterEntryGql> = note.frontmatter.iter()
                .map(|(k, v)| FrontmatterEntryGql { key: k.clone(), value: v.clone() })
                .collect();
            fm.sort_by(|a, b| a.key.cmp(&b.key));
            NoteSearchResultGql {
                slug: note.slug.clone(),
                title: note.title.clone(),
                tags: note.tags.clone(),
                frontmatter: fm,
                excerpt: vault.search_index.get(&note.slug).map(|t| search_excerpt(t, &terms)),
                created: sorting::created_at(note).and_then(rfc3339),
                modified: sorting::modified_at(note).and_then(rfc3339),
            }
        }).collect())
    }

    /// Tags und Frontmatter-Felder aller sichtbaren Notizen mit Häufigkeit (für Suchfilter).
    async fn search_facets(&self, ctx: &Context<'_>) -> Result<SearchFacetsGql> {
        let user = get_user(ctx)?;
        let state = ctx.data::<AppState>()?;
        let vault = state.vault.read().await;
        let mut tags: std::collections::BTreeMap<String, i32> = Default::default();
        let mut keys: std::collections::BTreeMap<String, Vec<&str>> = Default::default();
        for note in vault.notes.values().filter(|n| crate::routes::api::note_visible(n, &user, state)) {
            for tag in &note.tags {
                *tags.entry(tag.clone()).or_default() += 1;
            }
            for (key, value) in &note.frontmatter {
                keys.entry(key.clone()).or_default().push(value.as_str());
            }
        }
        let by_count = |mut facets: Vec<FacetGql>| {
            facets.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
            facets
        };
        let tag_facets = tags.into_iter().map(|(name, count)| FacetGql { name, count, kind: None }).collect();
        let key_facets = keys.into_iter().map(|(name, values)| FacetGql {
            name,
            count: values.len() as i32,
            kind: Some(crate::sorting::detect_kind(values.into_iter()).as_str().to_string()),
        }).collect();
        Ok(SearchFacetsGql { tags: by_count(tag_facets), metadata_keys: by_count(key_facets) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combine_respects_precedence() {
        use LogicOp::{And, Or};
        // a AND b OR c = (a AND b) OR c
        assert!(combine([false, true, true], &[And, Or], Or));
        // a OR b AND c = a OR (b AND c)
        assert!(combine([true, false, false], &[Or, And], Or));
        assert!(!combine([false, true, false], &[Or, And], Or));
        // defaults fill missing connectors
        assert!(combine([false, true], &[], Or));
        assert!(!combine([false, true], &[], And));
        assert!(combine(Vec::<bool>::new(), &[], And));
        assert!(!combine([false], &[], Or));
    }

    #[test]
    fn tag_connectors() {
        use LogicOp::{And, Or};
        let note = vec!["Rust".to_string(), "Web".to_string()];
        let f = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(tags_match(&note, &f(&["rust", "python"]), &[]));
        assert!(!tags_match(&note, &f(&["rust", "python"]), &[And]));
        assert!(tags_match(&note, &f(&["rust", "python", "web"]), &[And, Or]));
        assert!(tags_match(&note, &f(&[]), &[]));
    }

    #[test]
    fn metadata_connectors() {
        use LogicOp::Or;
        let fm: std::collections::HashMap<String, String> =
            [("Status".to_string(), "In Arbeit".to_string()), ("autor".to_string(), "Anna".to_string())].into();
        let c = |k: &str, v: Option<&str>| MetadataFilterInput { key: k.into(), value: v.map(Into::into) };
        let mixed = [c("status", Some("arbeit")), c("autor", Some("Bernd"))];
        assert!(!metadata_match(&fm, &mixed, &[]));
        assert!(metadata_match(&fm, &mixed, &[Or]));
        assert!(metadata_match(&fm, &[c("STATUS", None), c("autor", Some("ann"))], &[]));
    }

    #[test]
    fn terms_split_words_and_keep_phrases() {
        assert_eq!(search_terms(r#"Rust  "Docker Compose" Höhe"#), vec!["rust", "docker compose", "höhe"]);
        assert!(search_terms("   ").is_empty());
    }

    #[test]
    fn excerpt_cuts_on_character_boundaries() {
        // Multi-byte characters around the hit used to make byte slicing panic.
        let text = format!("{}Treffer{}", "äöü".repeat(60), "ßẞ".repeat(60));
        let ex = search_excerpt(&text, &["treffer".to_string()]);
        assert!(ex.contains("Treffer") && ex.starts_with('…') && ex.ends_with('…'));
        assert_eq!(search_excerpt("kurz", &["fehlt".to_string()]), "kurz");
    }
}
