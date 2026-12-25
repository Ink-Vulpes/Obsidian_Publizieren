# Obsidian Publisher — Server

A Rust web server that renders an Obsidian vault in the browser. Notes are read straight from a vault folder on disk, users and permissions live in MySQL, and the vault is filled by the [Obsidian plugin](../Client/obsidian-publisher/README.md).

![Rust](https://img.shields.io/badge/built_with-Rust-orange) ![Docker](https://img.shields.io/badge/deploy-Docker-blue)

---

## Features

### Reading

- **Three-column layout** — file explorer · note · table of contents, backlinks and local graph; dark/light mode, collapsible panels, mobile layout
- **Obsidian Markdown** — wikilinks (`[[Note]]`, `[[Note|Alias]]`, `[[Note#Heading]]`), callouts, footnotes, tags, heading anchors, `==highlights==` (with 🔴🟠🟡🟢🔵🟣 colour prefixes)
- **Math** — `$inline$` and `$$block$$` via MathJax 3
- **Mermaid** — ` ```mermaid ` blocks are drawn in the browser (Mermaid 11, follows the light/dark theme), also when a DataviewJS block builds them from vault data (`dv.paragraph("```mermaid …")`); a faulty diagram shows its error and source. Exports keep the source as a code block
- **Link previews** — resting the pointer on a link to a note shows that note in a popover, as in Obsidian (links inside open further previews; not on touch screens). Same rights as the note page; translations are shown when already cached
- **Embeds** — images, PDFs, Excalidraw drawings (inline as SVG), YouTube links as privacy-friendly iframes
- **Canvas** (`.canvas`) — interactive viewer with pan, zoom and full screen
- **Excalidraw** (`.excalidraw`) — rendered with the Excalifont; the drawing page pans and zooms like the canvas viewer (drag or scroll, Ctrl + scroll or pinch to zoom, keyboard, full screen). Links in drawings (`[[Note#Heading]]`, `obsidian://open`, URLs) open like links in notes; links to notes the reader may not see are not clickable
- **Bases** (`.base` files and embedded `base` blocks) — interactive tables with filters and sorting
- **Dataview** — ` ```dataview ` query blocks are rendered as lists and tables; ` ```dataviewjs ` blocks run in the reader's browser with a Dataview-compatible `dv` API (`dv.pages`, `dv.table`, `dv.list`, `dv.taskList`, `dv.view`, …) over the notes that reader may see. Not available: most of Obsidian's `app` object (only `app.workspace.openLinkText`), `dv.io`, `dv.execute` and checking off tasks
- **Metadata sidebar** — frontmatter values, with wikilinks and Markdown links resolved to clickable links
- **Languages** — the interface (menus, login, admin area, MCP guide) has fixed German and English translations; notes can be machine-translated via [LibreTranslate](https://libretranslate.com), clearly marked as automatic and cached for a configurable time

### Finding

- **Quick search** (`Ctrl+K`) across all notes you are allowed to see
- **Advanced search** (`/search`) — full text (phrases in quotes), tag and frontmatter filters, sorting by name, creation/modification date or any frontmatter field
- **Graph** — D3 graph of the links around the current note

### Working with notes

- **Export** — download a note as PDF (site styling), DOCX, ODT, HTML, Markdown or a ZIP with linked notes and assets
- **Edit proposals** — users with the propose permission suggest changes in the browser; admins accept or reject them on the site or in the plugin
- **MCP endpoint** — connect Claude, Cursor & co. to the vault; read-only, restricted to what the token owner may see
- **GraphQL API** — everything the plugin and admin area use

### Access control

- **Publish flag** — only notes with `published: true` (field name configurable) are visible to non-admins
- **Groups** — limit notes to groups via frontmatter, a group query or server-side metadata
- **Permissions per user** — upload, user management, proposals, MCP, download, visibility overrides, folder restriction
- **Invitation links** — new users register through a one-time link (valid 48 h)
- **JWT sessions** — cookie for the browser, bearer token for plugin and API; auto-login link for opening the site from Obsidian

---

## Quick start with Docker

### Prerequisites

- Docker with Docker Compose
- For HTTPS: a domain pointing at the server, ports 80 and 443 open

### 1. Get the files

```bash
git clone https://github.com/Ink-Vulpes/Obsidian_Publizieren.git
cd Obsidian_Publizieren/Server
```

Only `docker-compose.yml`, `Caddyfile` and `config.yml` are needed on the host — the image is pulled from `ghcr.io/ink-vulpes/obsidian-publisher`.

### 2. Configure

```bash
cp config.yml.example config.yml
```

Change at least:

- `auth.session_secret` — a random string of 64+ characters (e.g. `openssl rand -base64 64`)
- `admin.password` — used only to create the first admin account
- `server.base_url` — the public URL (used for links in exports, auto-login and the MCP setup page)

Optionally create a `.env` next to `docker-compose.yml` for the database passwords (see [.env](#env)).

### 3. Choose how to expose it

**With a domain (HTTPS):** replace `deine-domain.de` in `Caddyfile` with your domain and set `base_url: "https://your-domain"`. Caddy fetches a Let's Encrypt certificate on first start.

**Locally:** leave `base_url: "http://localhost:3000"`. The web container is bound to `127.0.0.1:3000`; you can remove the `caddy` service. Set `WEB_PORT=3000` in `.env` to make it reachable from your LAN.

### 4. Start

```bash
docker compose up -d
```

On the first start the server

1. runs the database migrations,
2. creates the admin user from `config.yml` if the database has no users yet,
3. indexes the vault (initially empty — fill it with the plugin).

Log in, then open **Administration** (`/admin`) to invite users and adjust settings.

### Updating

```bash
docker compose pull && docker compose up -d
```

The vault (`vault-data`), the database (`mysql-data`) and the certificates (`caddy-data`) are Docker volumes and survive updates.

---

## Configuration

### config.yml

```yaml
server:
  port: 3000
  vault_path: "/vault"              # vault folder inside the container
  site_title: "My Digital Garden"
  site_description: "A collection of interconnected notes"
  base_url: "http://localhost:3000"

database:
  url: "mysql://obsidian:changeme@mysql:3306/obsidian"   # password = MYSQL_PASS

auth:
  session_secret: "64+ random characters"
  session_duration_hours: 168       # login lifetime (7 days)

admin:
  username: "admin"                 # created only if no user exists
  password: "changeme"

i18n:                               # optional
  default_language: "de"
  # locales_dir: "/app/locales-extra"

translation:                        # optional, see "Languages & translation"
  enabled: false
  libretranslate_url: "http://libretranslate:5000"
  source_language: "de"
  languages: ["en"]
  cache_enabled: true
  cache_ttl_hours: 168
```

The path is taken from `CONFIG_PATH` (default `config.yml`; `/app/config.yml` in the image). Without a config file the server falls back to the environment variables `PORT`, `VAULT_PATH`, `SITE_TITLE`, `SITE_DESCRIPTION`, `BASE_URL`, `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_USER` and `ADMIN_PASS`.

### .env

| Variable              | Default          | Description |
|-----------------------|------------------|-------------|
| `WEB_PORT`            | `127.0.0.1:3000` | Host binding of the web container (`3000` = all interfaces) |
| `MYSQL_ROOT_PASSWORD` | `rootchangeme`   | MySQL root password |
| `MYSQL_PASS`          | `changeme`       | Password of the `obsidian` DB user — must match `database.url` |
| `RUST_LOG`            | `info`           | Log level (`debug`, `info`, `warn`) |

### Settings in the admin area

| Setting | Default | Meaning |
|---------|---------|---------|
| Publish field | `published` | Frontmatter key that must be `true` for a note to be public. Empty = every note is published. |
| Group field   | `group`     | Frontmatter key that assigns a note to one or more groups. |

---

## Languages & translation

### Interface (fixed translations)

All of the site's own text — navigation, login and registration, search, admin area, the MCP guide and the JavaScript messages — comes from `locales/de.json` and `locales/en.json`. Both files must contain the same keys (`cargo test` checks this). A missing key falls back to English, then German.

The language of a request is chosen in this order:

1. `?lang=xx` in the URL (also stored in a `lang` cookie for one year)
2. the `lang` cookie
3. the browser's `Accept-Language`
4. `i18n.default_language`

The language switcher (globe icon in the sidebar, the admin header and the login page) offers the default language, every UI language and — with translation enabled — every note language. To add or override strings without rebuilding, put `<lang>.json` files into the folder named by `i18n.locales_dir`; they are merged over the built-in tables.

### Notes (LibreTranslate)

With `translation.enabled: true`, a note opened in another language than its own is translated by a LibreTranslate server. The page always shows a banner saying that the text was translated automatically and may contain errors, with a link to the original (`?original=1`).

- **Source language** — `translation.source_language`, or per note via the frontmatter key `lang` (also `language`, `sprache`).
- **Target languages** — `translation.languages`.
- **What is translated** — title, body and table of contents. Code blocks, inline code, math, scripts, embedded Bases and Excalidraw drawings are sent as placeholders and stay untouched; links keep their targets.
- **Cache** — with `cache_enabled: true` (default) a translation is stored in the `translation_cache` table for `cache_ttl_hours` (default 168 h). The key is a hash of the note's text, so an edited note is translated again. The first visitor sees the original with a "translation in progress" notice; the page reloads once the translation is ready. Expired entries are removed hourly.
- **Without cache** — `cache_enabled: false` translates on every page view and waits for the result before answering. This saves no CPU, but is always fresh.
- **Admin** — *Admin → Settings → Translation* shows whether LibreTranslate is reachable, the languages and the number of cached translations, and clears the cache.

A LibreTranslate service is included (commented out) in `docker-compose.yml`. Limit `LT_LOAD_ONLY` to the languages you need — every language pair is a model download.

---

## Who sees which note

A note is visible to a user when all of these hold:

1. **Published** — the publish field is `true`, *or* the user is admin or has **Sees all**.
2. **Group** — the user is in none of the groups, *or* in one of the note's groups, *or* has **Sees published** / **Sees all**.
3. **Folder** — the user has no folder restriction, *or* the note lies in one of the allowed folders.

Admins see everything.

### Groups

A note's groups come from three sources, which are combined:

- the **group field** in its frontmatter (`group: biology` or a list),
- **group queries** — a rule set stored with the group; every matching note belongs to it,
- **server-side metadata** — group assignments set in the plugin (*Externe Notiz-Metadaten bearbeiten*) or on the note page, stored in `_server_metadata.json` in the vault without touching the note itself.

Group queries have one condition per line; all lines must match. Lines starting with `#` are comments.

```text
# all published biology notes in the course folder
path starts_with "Courses/Biology"
tag = lecture
status != draft
```

Fields: any frontmatter key, or `tag`, `path`, `title`. Operators: `=`, `!=`, `contains`, `starts_with`, `ends_with`. Comparisons ignore case.

---

## Users & permissions

New users register via an **invitation link** created in the admin area or plugin. The admin from `config.yml` cannot be edited or deleted.

| Permission | Effect |
|------------|--------|
| `is_admin` | Everything; set only for the initial admin |
| `can_upload` | Sync with the plugin: upload, download, delete files, reload the vault |
| `can_manage_users` | Create invitation links, edit other users' permissions |
| `can_propose` | Submit edit proposals for notes |
| `can_use_mcp` | Use the MCP endpoint and create API tokens |
| `can_download` | Export notes (PDF, DOCX, ODT, HTML, MD, ZIP) |
| `sees_published` | Sees all published notes regardless of groups |
| `sees_all` | Sees all notes, including unpublished ones |
| `folder_restriction` | Limits the user to a list of folders (set via the GraphQL `update_permissions` mutation) |
| `can_manage_lists` | Legacy white-/blacklist permission; currently without effect |

Permission changes apply to the user's next request — no re-login needed.

---

## Edit proposals

Users with `can_propose` get a *propose change* button on each note. It opens an editor with the note's Markdown; the proposal is stored with an optional message. Admins review proposals under **Administration → Proposals** or in the plugin (diff view) and accept them — which overwrites the note on the server — or reject them. The accepted change reaches the local vault with the next sync.

---

## Export

Users with `can_download` (and admins) get a download menu on every Markdown note:

| Format | How it is made |
|--------|----------------|
| PDF  | The rendered note page, printed with Chrome's headless shell |
| DOCX, ODT | pandoc, math converted to native equations |
| HTML | Self-contained page with embedded images |
| MD   | The note's source |
| ZIP  | The note plus directly linked notes (up to 200) as HTML, with assets |

URL scheme: `/export/<format>/<note-slug>`. Both tools are included in the Docker image; for local development without Docker install `pandoc` and `chrome-headless-shell` on the `PATH`.

---

## MCP (AI assistants)

The server speaks the [Model Context Protocol](https://modelcontextprotocol.io) over HTTP at `POST /mcp`. Users with `can_use_mcp` open **MCP Setup** (`/mcp-setup`), create a named token (valid one year, revocable) and copy the ready-made configuration for Claude Desktop, Claude Code, Cursor, VS Code and others:

```json
{
  "mcpServers": {
    "obsidian": {
      "url": "https://your-domain/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

| Tool | Purpose |
|------|---------|
| `search_notes` | Full-text search, returns title, slug and excerpt |
| `read_note` | Full Markdown of a note |
| `list_notes` | All visible notes with title, slug and tags |
| `search_by_metadata` | Filter by frontmatter key/value and tags |

The assistant sees exactly the notes the token owner may see.

---

## API

### GraphQL — `POST /graphql`

The plugin and the admin pages talk to the server through GraphQL. Authenticate with `Authorization: Bearer <token>`; get a token with the `create_token(username, password)` mutation (or `POST /api/auth/token`), or create a long-lived one with `create_api_token(name)`. Field and argument names are `snake_case`.

| Queries | |
|---------|---|
| `me`, `users`, `groups`, `settings` | Current user, user list, groups with members and query, server settings |
| `note_list`, `file_tree`, `note(slug)` | Visible notes, explorer tree, a note with HTML, links, backlinks, frontmatter (source with download/MCP right) |
| `search_notes(text, tags, tag_ops, metadata, metadata_ops, limit, sort)`, `search_facets` | Advanced search and the available tags/fields; `tag_ops` / `metadata_ops` give `AND` or `OR` between each entry and the previous one (defaults: tags `OR`, metadata `AND`; AND binds stronger) |
| `file_manifest` | Path + SHA-256 of every vault file (sync, upload right) |
| `sync_log(limit, offset)`, `sync_log_entry(id)` | Sync log, newest first, with device, user, times, counts and `items` (files with action, size and error); upload right. Admins see all runs, others their own |
| `proposals`, `all_note_meta`, `api_tokens` | Pending proposals, server-side metadata, own API tokens |

| Mutations | |
|-----------|---|
| `create_token`, `create_api_token`, `revoke_api_token` | Tokens |
| `reload_vault`, `delete_file`, `delete_all_files`, `register_device` | Sync (upload right) |
| `log_sync(input)`, `clear_sync_log` | Record a finished sync run (upload right; sending the same `run_id` again adds nothing), empty the log (admin) |
| `create_invite`, `update_permissions`, `delete_user` | Users |
| `create_group`, `update_group`, `delete_group`, `add_group_member`, `remove_group_member` | Groups |
| `update_settings`, `set_note_meta` | Settings and server-side metadata |
| `clear_translation_cache` | Empty the note translation cache (admin) |
| `approve_proposal`, `reject_proposal` | Proposals (admin) |

### HTTP routes

| Route | Auth | Purpose |
|-------|------|---------|
| `GET /health` | — | Health check (`ok`) |
| `GET/POST /login`, `POST /logout`, `GET/POST /register/:token` | — | Browser login and registration |
| `GET /auto-login?token=…` | — | Turns a token into a session cookie (used by the plugin) |
| `POST /api/auth/token` | — | Token from username + password (legacy) |
| `GET /`, `/note/*path`, `/search` | user | Pages (`?lang=xx` switches language, `?original=1` shows an untranslated note) |
| `POST /api/translate` | user | Translate a note (`{slug, lang}`) and store it in the cache |
| `GET /api/search?q=`, `/api/graph`, `/api/files` | user | Quick search, graph data, visible file list |
| `POST /api/upload` | upload | Multipart upload (max. 500 MB per request) |
| `GET /api/sync/download?path=` | upload | Download a vault file |
| `GET /vault-assets/*` | user | Images and attachments from the vault |
| `GET /export/:format/*slug` | download | Note export |
| `GET /propose/*slug`, `POST /api/proposals` | propose | Edit proposals |
| `GET /mcp-setup`, `/mcp-setup/token(s)`, `POST /mcp` | MCP | Token manager and MCP endpoint |
| `/admin`, `/admin/users`, `/admin/groups`, `/admin/proposals`, `/admin/settings` | admin / user mgmt | Admin area |

---

## Project structure

```
Server/
├── src/
│   ├── main.rs              # Router, AppState, startup
│   ├── auth.rs              # JWT, auth middleware, API tokens, passwords
│   ├── config.rs            # config.yml / env vars
│   ├── i18n.rs              # Interface language, string tables, language middleware
│   ├── translate.rs         # LibreTranslate client and translation cache
│   ├── db.rs                # MySQL access, migrations
│   ├── vault.rs             # Vault index, links, publish and group flags
│   ├── query.rs             # Group query language
│   ├── sorting.rs           # Typed frontmatter sorting for search
│   ├── external_meta.rs     # _server_metadata.json
│   ├── graphql/             # Schema: query.rs, mutation.rs, types.rs
│   ├── parser/              # markdown, bases, canvas, dataview, excalidraw
│   ├── routes/              # note, api, auth, admin, export, mcp, proposals, translate
│   └── bin/uploader.rs      # Legacy uploader (see below)
├── templates/               # Tera templates, export CSS, pandoc math filter
├── locales/                 # Interface strings (de.json, en.json)
├── static/                  # CSS and JS (app, search, graph, bases, canvas, excalidraw)
├── migrations/              # 001–012, run automatically on start
├── config.yml.example
├── Dockerfile               # rust:1.89 build → debian:bookworm-slim + pandoc + Chrome headless shell
├── docker-compose.yml       # caddy + web + mysql
├── docker-compose.dev.yml   # Overlay: mounts ./static for live CSS/JS editing
├── local/                   # Local test server: MySQL + LibreTranslate + sample vault
└── Caddyfile
```

---

## Development

### Without Docker

Requires a current stable Rust toolchain (the image builds with 1.89) and a running MySQL 8 instance.

```bash
cp config.yml.example config.yml   # database.url → your MySQL, vault_path → a local folder
cargo run --bin obsidian-publisher
RUST_LOG=debug cargo run --bin obsidian-publisher   # verbose
```

The server listens on `server.port` (default 3000). Templates are compiled into the binary — restart after changing them; files in `static/` are served from disk.

### Local test server

`local/` contains a complete test setup on this machine — MySQL, LibreTranslate (German, English, French, Spanish) and a small sample vault with code, math, callouts and an English note. Login: `admin` / `admin`.

```bash
# Services in Docker, web server via cargo (fast rebuilds):
docker compose -f local/docker-compose.yml up -d mysql libretranslate
CONFIG_PATH=local/config.host.yml cargo run --bin obsidian-publisher

# Or everything in Docker, built from this checkout:
docker compose -f local/docker-compose.yml up -d --build
```

Open <http://localhost:3000>. LibreTranslate downloads its models on the first start (a few minutes); they are kept in the `lt-models` volume. Ports are bound to `127.0.0.1` only (web 3000, MySQL 3307, LibreTranslate 5001). `docker compose -f local/docker-compose.yml down -v` removes everything again.

### Docker with live static files

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

Changes in `static/` show up on the next browser refresh.

### Building the image by hand

The GitHub workflow builds and pushes the image on every push to `master`. To push manually:

```bash
bash push-image.sh [tag]     # or push-image.ps1 on Windows
```

### Legacy tools

`publish.py` and the `obsidian-uploader` binary are earlier upload clients. They call REST endpoints (`/api/files/manifest`, `/api/files/delete`, `/api/reload`) that have since been replaced by GraphQL and no longer work against the current server — use the plugin instead.
