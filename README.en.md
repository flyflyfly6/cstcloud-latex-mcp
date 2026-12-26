# cstcloud-latex-mcp

[简体中文](README.md) | English

> MCP Server for editing LaTeX projects on [latex.cstcloud.cn](https://latex.cstcloud.cn) from any IDE.

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server and VS Code / Cursor / Antigravity extension that lets you manage, edit, compile, and bidirectionally sync your CSTCloud LaTeX projects directly from VS Code, Cursor, Antigravity, and any other MCP-compatible editor.

## VS Code / Cursor / Antigravity Extension

Search **`CSTCloud LaTeX`** (or **`nowhere.cstcloud-latex`**) in the **VS Code Extensions Marketplace** (or Open VSX), or install directly from:
- <https://marketplace.visualstudio.com/items?itemName=nowhere.cstcloud-latex>

## Features

- 📋 **List Projects** — Browse all your LaTeX projects
- 📁 **File Tree** — View the full file/folder structure of any project
- 📖 **Read Files** — Read `.tex`, `.bib`, `.cls`, and other source files
- ✏️ **Write Files** — Edit and save file content back to the cloud
- 🔨 **Compile** — Trigger remote LaTeX compilation (pdflatex, xelatex, lualatex)
- 📊 **Compile Logs** — Get structured error/warning reports from build logs

## Quick Start

### 1. Get Your Cookie

1. Visit [latex.cstcloud.cn](https://latex.cstcloud.cn) and log in
2. Open DevTools (F12) → Application → Cookies
3. Copy the value of the `overleaf.sid` cookie

### 2. Configure Your IDE

#### VS Code / Cursor

Add to your MCP settings (`.vscode/mcp.json` or user settings):

```json
{
  "mcpServers": {
    "cstcloud-latex": {
      "command": "npx",
      "args": ["cstcloud-latex-mcp"],
      "env": {
        "CSTCLOUD_COOKIE": "your-overleaf.sid-cookie-value"
      }
    }
  }
}
```

#### Antigravity

Add to your MCP configuration:

```json
{
  "mcpServers": {
    "cstcloud-latex": {
      "command": "npx",
      "args": ["cstcloud-latex-mcp"],
      "env": {
        "CSTCLOUD_COOKIE": "your-overleaf.sid-cookie-value"
      }
    }
  }
}
```

### 3. Start Using

Once configured, your AI assistant can use these tools:

| Tool | Description |
|------|-------------|
| `list_projects` | List all your LaTeX projects |
| `get_project_files` | Get the file tree of a project |
| `read_file` | Read a document's content |
| `write_file` | Update a document's content |
| `compile_project` | Trigger remote LaTeX compilation |
| `get_compile_log` | Get compilation errors and warnings |
| `start_sync` | Start real-time bidirectional sync (reuses saved folder if `local_dir` omitted; stops other sessions by default) |
| `stop_sync` | Stop an active bidirectional sync session |
| `sync_status` | Inspect active sync sessions and logs |
| `configure_auth` | Verify and save your CSTCloud session cookie to `~/.cstcloud-sync/config.json` |
| `set_sync_dir` | Save or update a project's local sync directory in `~/.cstcloud-sync/mappings.json` |
| `get_sync_dir` | Query saved project-to-folder sync mappings |
| `create_project` | Create a new LaTeX project on CSTCloud |
| `upload_file` | Upload a single local file (text or binary) to a project |
| `upload_directory` | Idempotently upload a local LaTeX folder with auto-detection and `dry_run` preview |
| `set_project_settings` | Set the project's main root document and compiler |
| `download_pdf` | Download the compiled PDF and optionally compare against a local PDF |

### 4. Bidirectional Sync (Open in IDE)

Sync any CSTCloud project to a local folder and open it directly in your IDE:

```bash
# Continuous bidirectional sync
CSTCLOUD_COOKIE="your-cookie" node dist/index.js sync <projectId> ./my-paper

# One-shot reconciliation
CSTCLOUD_COOKIE="your-cookie" node dist/index.js sync <projectId> ./my-paper --once
```

Or ask your AI assistant to call `start_sync` with `project_id` and `local_dir`. Sync metadata is stored in `~/.cstcloud-sync/`, and IDE/LaTeX temporary files are ignored by default (customizable via `.cstcloudignore`).

**Example conversation:**

> **You:** "Show me my LaTeX projects on CSTCloud"
>
> **AI:** *(calls `list_projects`)* "You have 3 projects: ..."
>
> **You:** "Open the main.tex file in my thesis project and fix the bibliography errors"
>
> **AI:** *(calls `get_project_files` → `read_file` → `write_file` → `compile_project` → `get_compile_log`)*

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `CSTCLOUD_COOKIE` | ✅ | Your `overleaf.sid` session cookie |
| `CSTCLOUD_BASE_URL` | ❌ | Custom server URL (default: `https://latex.cstcloud.cn`) |
| `CSTCLOUD_PULL_DEBOUNCE_SEC` | ❌ | Seconds to wait after cloud edits stop before pulling to local (`0` = real-time, default: `3`) |

## Development

```bash
# Clone the repo
git clone https://github.com/flyflyfly6/cstcloud-latex-mcp.git
cd cstcloud-latex-mcp

# Install dependencies
npm install

# Build
npm run build

# Run locally
CSTCLOUD_COOKIE="your-cookie" node dist/index.js
```

## Roadmap

- [x] Project listing and file tree
- [x] Document read/write
- [x] Remote compilation and log parsing
- [x] Bidirectional file sync (local ↔ cloud)
- [x] Create project, upload local folder, and configure root doc/compiler
- [x] PDF download and lightweight local-vs-cloud consistency comparison
- [ ] Multi-server support

## License

[MIT](LICENSE)
