# Obsidian Publisher

A self-hosted alternative to Obsidian Publish: a Rust web server renders your vault as a website, and an Obsidian plugin keeps the vault in sync with it. Who sees what is controlled per user — with a publish flag in the frontmatter, groups, and fine-grained permissions.

```
Obsidian_Publizieren/
├── Server/                       Rust/Axum web server + MySQL (Docker image)
└── Client/obsidian-publisher/    Obsidian plugin (TypeScript)
```

---

## What you get

| Component | What it does |
|-----------|--------------|
| **Server** | Renders notes, canvases, Excalidraw drawings and Bases in the browser — with explorer, backlinks, graph, full-text and advanced search, note export (PDF, DOCX, ODT, HTML, Markdown, ZIP), edit proposals, an admin area, a GraphQL API and an MCP endpoint for AI assistants. The interface is available in German and English; notes can be machine-translated via LibreTranslate (marked as automatic, cached). |
| **Plugin** | Two-way, checksum-based sync between your local vault and the server, auto-sync and a publish toggle. One window inside Obsidian holds pending changes with conflict merge, the sync log, administration and proposal review. |

---

## Quick start

### 1. Start the server

```bash
cd Server
cp config.yml.example config.yml   # set session_secret, admin password, base_url
docker compose up -d
```

The bundled `docker-compose.yml` runs the web server, MySQL 8 and Caddy (automatic HTTPS). For production, put your domain into `Caddyfile` and `base_url`. Without a domain the server is reachable locally at **http://localhost:3000** — see [Server → Quick start](Server/README.md#quick-start-with-docker).

Log in with the admin account from `config.yml` and change its password.

### 2. Install the plugin

Download `main.js`, `manifest.json` and `styles.css` from the latest [`plugin-v*` release](https://github.com/Ink-Vulpes/Obsidian_Publizieren/releases) and put them into:

```
<vault>/.obsidian/plugins/obsidian-publisher/
```

Enable **Publizieren** under **Settings → Community plugins**, then enter the server URL, username and password in the plugin settings and click **Verbindung testen** (test connection).

### 3. Publish

Set `published: true` in the frontmatter of the notes you want to share (the field name is configurable) and sync. Admins see every note; other users see only published notes they have access to.

---

## Documentation

- [**Server**](Server/README.md) — features, Docker setup, configuration, languages & translation, local test server, visibility rules, permissions, groups, export, MCP, GraphQL API
- [**Plugin**](Client/obsidian-publisher/README.md) — installation, settings, sync behaviour, commands, administration

---

## Releases

| What | Trigger | Result |
|------|---------|--------|
| Server image | push to `master` (or a `server-v*` tag) | `ghcr.io/ink-vulpes/obsidian-publisher:latest` and `:sha-…` |
| Plugin | push to `master` with a new version in `manifest.json`, or tag `plugin-v<version>` | GitHub release with `main.js`, `manifest.json`, `styles.css` |

---

## Tech stack

| Layer      | Technology |
|------------|------------|
| Server     | Rust · Axum · Tera · comrak · async-graphql · sqlx · MySQL 8 |
| Translation | LibreTranslate (optional) |
| Export     | pandoc · Chrome headless shell |
| Frontend   | Vanilla JS · D3 · MathJax · Excalidraw |
| Plugin     | TypeScript · Obsidian API · esbuild |
| Deployment | Docker · Docker Compose · Caddy · ghcr.io |

## License

See [LICENSE](LICENSE).
