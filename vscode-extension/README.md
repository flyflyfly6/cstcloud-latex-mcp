# CSTCloud LaTeX for VS Code

Mount, edit, compile, and bidirectionally sync your [CSTCloud LaTeX](https://latex.cstcloud.cn) (Overleaf CE) projects directly inside VS Code.

- **VS Code Marketplace Search**: `CSTCloud LaTeX` (`nowhere.cstcloud-latex`)
- **Marketplace URL**: <https://marketplace.visualstudio.com/items?itemName=nowhere.cstcloud-latex>

## Features

- **Project Explorer**: Browse all your CSTCloud LaTeX projects in the Activity Bar.
- **Bidirectional Sync**: Mount any cloud project to a local folder with real-time Socket.IO + local file watching, binary asset sync, and conflict-safe `.conflict-*` backups.
- **Auto-Resume**: Re-opening a previously mounted folder automatically resumes bidirectional sync.
- **Remote Compilation**: Trigger `pdflatex` / `xelatex` / `lualatex` on CSTCloud and inspect structured errors and warnings.

## Quick Start

1. Log in to [latex.cstcloud.cn](https://latex.cstcloud.cn) and copy your `overleaf.sid` cookie from browser DevTools.
2. Open the **CSTCloud LaTeX** sidebar and click the key icon (`CSTCloud: Set Session Cookie`), or run it from the Command Palette.
3. Click the cloud-download icon next to any project to sync it to a local folder and open it in VS Code.

## Publishing

1. Set your `"publisher"` ID in `package.json`.
2. Run `npm install && npm run package` (requires `@vscode/vsce`) to produce the `.vsix` package.
3. Run `vsce publish` for Visual Studio Marketplace (and `ovsx publish` for Open VSX).
