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
Project-to-local-folder mappings are shared in `~/.cstcloud-sync/mappings.json` between the MCP server and the VS Code / Antigravity extension.
- Call `get_sync_dir` (with optional `project_id`) to check saved local sync paths.
- Call `set_sync_dir` to configure/change a project's local sync folder without starting sync or opening it.
- Call `start_sync` with `project_id` and optional `local_dir`:
  - If `local_dir` is omitted, `start_sync` automatically reuses the saved path from `mappings.json`.
  - If `local_dir` is provided, it saves/updates the mapping in `mappings.json`.
  - Switching to another project automatically stops the previous active sync session (`stop_others: true` by default).
  - `start_sync` performs an initial 3-way sync (text docs + binary files like PDFs/images), starts real-time Socket.IO + local `fs.watch` syncing, and creates `.vscode/tasks.json` for `folderOpen` auto-sync without embedding plaintext cookies.
- Tell the user to open `local_dir` in their IDE (`File -> Open Folder...`) and run **`Tasks: Allow Automatic Tasks`** once so sync auto-starts whenever they open that folder.
- Use `sync_status` to inspect active sync sessions or `stop_sync` to stop one.

## 4. Remote Compilation & Error Fixing
- Call `compile_project` to trigger `pdflatex`, `xelatex`, or `lualatex` on CSTCloud.
- Call `get_compile_log` to retrieve structured errors and warnings, fix the source files, and re-compile until clean.

## 5. Create New Project & Publish a Local LaTeX Folder
When the user wants to publish a local LaTeX project to a brand-new CSTCloud project and verify that it compiles to a PDF matching their local build:
1. Call `create_project` with `name` to create the new project and get its `project_id`.
2. Optionally call `upload_directory` with `dry_run: true` first to preview which files will be uploaded, updated, skipped (e.g. build artifacts and root output PDF), or removed (e.g. placeholder `main.tex`). Set `deps_only: true` if the user only wants `.fls`/source-referenced dependencies uploaded, or `include_bbl: true` if a prebuilt `.bbl` is required.
3. Call `upload_directory` with `project_id` and `local_dir` (`dry_run: false`). It idempotently uploads text docs and binary assets, creates subfolders, removes placeholder `main.tex` when appropriate, and applies the auto-detected `root_doc` and `compiler`.
4. If the root document or compiler needs adjustment, call `set_project_settings`.
5. Call `compile_project` and `get_compile_log` to fix any missing files, packages, or compiler mismatches until compilation succeeds cleanly.
6. Call `download_pdf` with `output_path` (e.g. `<local_dir>/.cstcloud-output.pdf`, avoiding overwriting the local build) and `compare_with` pointing to the locally compiled PDF to verify page count, file size, and (when `pdftotext` is available) extracted text consistency.
7. Do not start background bidirectional sync automatically; afterwards, offer to call `start_sync` if the user wants ongoing sync.
