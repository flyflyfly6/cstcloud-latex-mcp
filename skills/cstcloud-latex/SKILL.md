---
name: cstcloud-latex
description: Manage, edit, compile, and bidirectionally sync CSTCloud (latex.cstcloud.cn) LaTeX projects using the cstcloud-latex MCP server. Activate when the user wants to work with CSTCloud Overleaf projects, mount them as local IDE folders, or configure CSTCloud authentication.
---

# CSTCloud LaTeX Workflow

## 1. First-Time Authentication
If any `cstcloud-latex` tool fails with an authentication or missing cookie error:
1. Ask the user to log in to `https://latex.cstcloud.cn` in their browser, open DevTools (`F12`) -> Application -> Cookies, and copy the `overleaf.sid` cookie value.
2. Call `configure_auth` with `cookie` (and optional `base_url`). This verifies the session and saves it to `~/.cstcloud-sync/config.json` with `0600` permissions so no manual `mcp_config.json` editing is needed.

## 2. Browsing & Quick Cloud Edits
- Use `list_projects` to discover project IDs, names, and access levels.
- Use `get_project_files` to inspect the project file tree (`doc` vs `file`).
- Use `read_file` and `write_file` for quick targeted edits on `.tex`, `.bib`, `.cls`, or `.sty` documents.

## 3. Mounting a Project as a Local IDE Folder (Bidirectional Sync)
When the user wants to open and edit a CSTCloud project directly in their IDE:
1. Call `start_sync` with `project_id` and `local_dir` (e.g. `./<project-name>`).
2. `start_sync` performs an initial 3-way sync (text docs + binary files like PDFs/images), starts real-time Socket.IO + local `fs.watch` syncing, and creates `.vscode/tasks.json` for `folderOpen` auto-sync without embedding plaintext cookies.
3. Tell the user to open `local_dir` in their IDE (`File -> Open Folder...`) and run **`Tasks: Allow Automatic Tasks`** once so sync auto-starts whenever they open that folder.
4. Use `sync_status` to inspect active sync sessions or `stop_sync` to stop one.

## 4. Remote Compilation & Error Fixing
- Call `compile_project` to trigger `pdflatex`, `xelatex`, or `lualatex` on CSTCloud.
- Call `get_compile_log` to retrieve structured errors and warnings, fix the source files, and re-compile until clean.
