# Obsidian Publisher — Plugin

The Obsidian plugin (**Publizieren**) for a self-hosted [Obsidian Publisher server](../../Server/README.md). It syncs your vault with the server in both directions and lets you manage the server without leaving Obsidian.

The plugin's interface is in German; the names below are shown as they appear in Obsidian.

---

## Features

- **Two-way sync** — SHA-256 checksums plus the last sync state decide what to upload, download or delete
- **Pending-changes panel** — review every change before it happens, file by file
- **Conflict handling** — keep local, keep server, skip, or merge both versions in a git-style editor
- **Auto-sync** — on startup and/or at a fixed interval, without dialogs
- **Settings sync** — optionally include `.obsidian/` (plugins, themes, snippets, hotkeys)
- **Fill a vault from the server** — set up a new device in one step
- **Publish toggle** — flip the publish field of the current note
- **Open the website logged in** — in the system browser or in Obsidian via the Surfing plugin
- **Admin panel** — users, invitations, groups and group queries, proposals, server settings
- **Edit proposals** — review proposals from the website with a diff and accept or reject them
- **Server-side metadata** — assign groups to notes without changing the files
- **Sync log** — history of all sync runs, as side panel or modal

---

## Installation

The plugin is not in the community plugin store and is installed manually.

### From a release

1. Download `main.js`, `manifest.json` and `styles.css` from the latest [`plugin-v*` release](https://github.com/Ink-Vulpes/Obsidian_Publizieren/releases).
2. Put them into `<vault>/.obsidian/plugins/obsidian-publisher/`.
3. Enable **Publizieren** under **Settings → Community plugins**.

### From source

```bash
cd Client/obsidian-publisher
npm install
npm run build
```

Copy `main.js`, `manifest.json` and `styles.css` into the plugin folder above.

---

## Setup

Open **Settings → Publizieren**:

| Setting | Meaning |
|---------|---------|
| **Server-URL** | Address of the server, e.g. `https://notes.example.com` |
| **Benutzername** / **Passwort** | Your server account. The account needs the **upload** permission to sync. |
| **Gerätename** | Name of this device as shown on the server |
| **Auto-Sync aktivieren** | Sync silently in the background |
| **Auto-Sync-Intervall** | Minutes between auto-syncs (default 30) |
| **Beim Start synchronisieren** | Sync silently when Obsidian starts |
| **Obsidian-Einstellungen synchronisieren** | Include `.obsidian/`. Excluded: `workspace.json`, `workspace-mobile.json`, `graph.json`, the cache and this plugin's own `data.json` (credentials and sync state). |
| **Vault vom Server befüllen** | Download every file from the server into this vault, overwriting existing files — for setting up a new device |
| **Verbindung testen** | Check that the server is reachable and the credentials work |

---

## How sync works

The plugin compares the server's file list (path + SHA-256) with the local vault and with the state recorded at the last sync:

| Situation | Proposed action |
|-----------|-----------------|
| New or changed locally | **Upload** |
| Changed on the server | **Download** |
| Changed on both sides since the last sync | **Conflict** |
| Exists only on the server (new there, or deleted locally) | **Download** or **delete on the server** |
| Deleted on the server, still present locally | **Delete locally** or **upload again** |

### Pending changes

The changes panel (ribbon: *git-compare*) lists all of the above. Click ↻ to recompute; for each file you can open a diff and pick the action. For conflicts choose **Lokal**, **Server**, **Skip** or **✎ Merge** — the merge editor shows both versions side by side and an editable result with conflict markers. Then start the sync.

### Silent sync and auto-sync

*Stille Synchronisierung* and auto-sync run without asking and use these defaults: conflicts → **local version wins**, server-only files → **download**, files deleted on the server → **delete locally**. To delete a file on the server, use the changes panel. The status bar shows progress; click it to open the log.

### Reset

*Server zurücksetzen und Vault hochladen* deletes all files on the server and uploads the whole local vault. It asks for confirmation first.

---

## Commands

All commands are in the command palette (`Ctrl/Cmd + P`):

| Command | What it does |
|---------|--------------|
| **Ausstehende Änderungen anzeigen** | Open the pending-changes panel |
| **Stille Synchronisierung (ohne Modal)** | Sync now with the defaults above |
| **Veröffentlichung umschalten** | Toggle the publish field of the current note |
| **Webseite öffnen (eingeloggt)** | Open the site, already logged in |
| **Admin-Panel öffnen** | Open the admin panel |
| **Änderungsanträge anzeigen** | Review edit proposals |
| **Externe Notiz-Metadaten bearbeiten** | Assign groups to notes on the server |
| **Protokoll-Panel öffnen** / **Protokoll-Modal öffnen** | Show the sync log |
| **Server zurücksetzen und Vault hochladen** | Wipe the server and upload the vault |

### Ribbon icons

| Icon | Action |
|------|--------|
| globe | Open the website |
| git-compare | Pending changes |
| history | Sync log |
| settings | Admin panel |
| file-diff | Edit proposals |

---

## Details

### Toggle publish

Reads the publish field name from the server (default `published`) and flips it in the current note's frontmatter: `true` ↔ `false`; a missing field becomes `true`; missing frontmatter is created. Sync afterwards to make the change visible on the site.

### Open the website

The plugin logs in with your credentials and opens `/auto-login?token=…`, which turns the token into a browser session. If the [Surfing](https://github.com/PKM-er/Obsidian-Surfing) plugin is enabled, the site opens in an Obsidian tab; otherwise in the system browser.

### Admin panel

What you can do depends on your permissions on the server.

| Tab | Content |
|-----|---------|
| **Benutzer** | Users and their permissions (upload, user management, proposals, MCP, download, sees published, sees all) and group memberships |
| **Einladung** | Create a one-time invitation link (valid 48 h) |
| **Anträge** | Pending edit proposals |
| **Gruppen** | Create and delete groups, manage members, edit the group query |
| **Einstellungen** | Publish field and group field |

### Edit proposals

Lists proposals submitted on the website with author, message and a diff against the current note. **Annehmen** writes the proposal to the server; your local copy is updated with the next sync. **Ablehnen** discards it.

### Server-side metadata

Assign groups to a note without editing it — useful for `.base` files, notes without frontmatter, or notes you do not want to change. The assignment is stored on the server (`_server_metadata.json`) and combined with the groups from frontmatter and group queries.

---

## Development

```bash
cd Client/obsidian-publisher
npm install
npm run dev     # watch mode
npm run build   # production bundle → main.js
```

For a quick test, symlink or copy `main.js`, `manifest.json` and `styles.css` into a test vault's plugin folder and reload Obsidian (or toggle the plugin).

### Releasing

Push a tag `plugin-v<version>` (e.g. `plugin-v1.0.19`). The workflow builds the plugin, writes the version into `manifest.json` and creates a GitHub release with the three files.

---

## Tech stack

| Component | Technology |
|-----------|------------|
| Language  | TypeScript |
| Framework | [Obsidian Plugin API](https://github.com/obsidianmd/obsidian-api) (min. app version 1.4.0, desktop and mobile) |
| Build     | [esbuild](https://esbuild.github.io/) 0.21 |
| Server API | GraphQL + REST upload/download, bearer token (JWT) |
