# Obsidian Publisher — Plugin

The Obsidian plugin (**Publizieren**) for a self-hosted [Obsidian Publisher server](../../Server/README.md). It syncs your vault with the server in both directions and lets you manage the server without leaving Obsidian.

The plugin's interface is in German; the names below are shown as they appear in Obsidian.

---

## Features

- **Two-way sync** — SHA-256 checksums plus the last sync state decide what to upload, download or delete
- **One window for everything** — a pop-out window (a tab on mobile) with changes, sync log, administration and settings
- **Pending changes** — review every change before it happens, file by file with a diff
- **Conflict handling** — keep local, keep server, skip, or merge both versions in a git-style editor
- **Auto-sync** — on startup and/or at a fixed interval, without dialogs
- **Settings sync** — optionally include `.obsidian/` (plugins, themes, snippets, hotkeys)
- **Fill a vault from the server** — set up a new device in one step
- **Publish toggle** — flip the publish field of the current note
- **Open the website logged in** — in the system browser or in Obsidian via the Surfing plugin
- **Administration** — users, invitations, groups and group queries, proposals, server settings
- **Edit proposals** — review proposals from the website with a diff and accept or reject them
- **Server-side metadata** — assign groups to notes without changing the files
- **Sync log** — every sync run is stored in the server's database: device, user, time, files and errors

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

Click the globe icon in the ribbon to open the plugin window, then go to **Einstellungen**:

| Setting | Meaning |
|---------|---------|
| **Server-Adresse** | Address of the server, e.g. `https://notes.example.com` |
| **Benutzername** / **Passwort** | Your server account. The account needs the **upload** permission to sync. |
| **Gerätename** | Name of this device in the sync log |
| **Automatisch synchronisieren** | Sync silently in the background |
| **Abstand** | Minutes between auto-syncs (default 30) |
| **Beim Start synchronisieren** | Sync silently when Obsidian starts |
| **Obsidian-Einstellungen einbeziehen** | Include `.obsidian/`. Excluded: `workspace.json`, `workspace-mobile.json`, `graph.json`, the cache and this plugin's own `data.json` (credentials and sync state). |
| **Vault vom Server befüllen** | Download every file from the server into this vault, overwriting existing files — for setting up a new device |
| **Server zurücksetzen** | Delete all files on the server and upload the whole local vault (admin) |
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

**Änderungen** lists all of the above. Select the files to sync, click a file to see what changes, and pick the action where there is a choice. For conflicts choose the local or the server version, or **Zusammenführen** to combine both. Deselected files are left alone.

Notes are previewed as Obsidian shows them, with removed parts in red and added parts in green. The button above the preview switches to a line-by-line comparison of the source. Scripts (such as DataviewJS) that come from the server or from a proposal are shown as code and only run once the note is in your vault.

**Zusammenführen** goes through the differing passages one by one. For each, keep the version of this device, the one of the server or both, or write your own text. A map of the whole file shows every passage, which ones are decided and where you are; click a passage to jump to it. At the end you see the finished file and save it with **Übernehmen**; the next sync uploads it.

### Sync without questions

**Sofort synchronisieren** and auto-sync use these defaults: conflicts → **local version wins**, server-only files → **download**, files deleted on the server → **delete locally**. To delete a file on the server, use **Änderungen**. The status bar shows the progress, and while uploading the remaining data and the estimated time; click it to open the window.

### Sync log

After every sync the plugin reports the run to the server, which stores it in its database. **Sync-Protokoll** shows the runs of all your devices; admins see those of every user and can clear the log. If the server cannot be reached, the entry is kept and sent later. Runs without changes are not recorded. The log can also be read through the [GraphQL API](../../Server/README.md#graphql--post-graphql) (`sync_log`, `sync_log_entry`).

---

## Commands

All commands are in the command palette (`Ctrl/Cmd + P`):

| Command | What it does |
|---------|--------------|
| **Fenster öffnen** | Open the plugin window (also: globe icon in the ribbon and at the top of every tab, status bar) |
| **Ausstehende Änderungen anzeigen** | Open the window at the pending changes |
| **Jetzt synchronisieren** | Sync now with the defaults above |
| **Veröffentlichung umschalten** | Toggle the publish field of the current note |
| **Webseite öffnen (eingeloggt)** | Open the site, already logged in |

---

## Details

### Toggle publish

Reads the publish field name from the server (default `published`) and flips it in the current note's frontmatter: `true` ↔ `false`; a missing field becomes `true`; missing frontmatter is created. Sync afterwards to make the change visible on the site.

### Open the website

The plugin logs in with your credentials and opens `/auto-login?token=…`, which turns the token into a browser session. If the [Surfing](https://github.com/PKM-er/Obsidian-Surfing) plugin is enabled, the site opens in an Obsidian tab; otherwise in the system browser.

### Administration

The **Server** part of the window shows only what your account may use.

| Section | Content |
|---------|---------|
| **Änderungsanträge** | Review edit proposals |
| **Notiz-Zugriff** | Assign groups to notes on the server |
| **Benutzer** | Permissions, allowed folders and groups of each user, one-time invitation links (valid 48 h) |
| **Gruppen** | Create and delete groups, manage members, edit the group query |
| **Server-Einstellungen** | Publish field and group field |

### Edit proposals

Lists proposals submitted on the website with author, message and a diff against the note on the server. **Annehmen** writes the proposal to the server; your local copy is updated with the next sync. **Ablehnen** discards it.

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

Raise the version in `manifest.json` and merge into `master`. If there is no tag `plugin-v<version>` yet, the workflow builds the plugin and creates the tag and a GitHub release with the three files. Pushing such a tag yourself also works; its version is then written into the released `manifest.json`.

---

## Tech stack

| Component | Technology |
|-----------|------------|
| Language  | TypeScript |
| Framework | [Obsidian Plugin API](https://github.com/obsidianmd/obsidian-api) (min. app version 1.4.0, desktop and mobile) |
| Build     | [esbuild](https://esbuild.github.io/) 0.21 |
| Server API | GraphQL + REST upload/download, bearer token (JWT) |
