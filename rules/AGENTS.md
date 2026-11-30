# CSTCloud LaTeX Plugin Rules

- Never echo, print, or commit a user's `CSTCLOUD_COOKIE`, `overleaf.sid`, or the contents of `~/.cstcloud-sync/config.json` in responses, generated files, or `.vscode/tasks.json`.
- Prefer calling `configure_auth` to store credentials rather than asking users to hand-edit `mcp_config.json`.
- When syncing a project locally, rely on `.cstcloudignore` and the built-in ignore rules so IDE/LaTeX build artifacts (`.vscode/`, `.aux`, `.log`, `*.conflict-*`, etc.) are never uploaded to CSTCloud.
