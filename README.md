# cstcloud-latex-mcp

简体中文 | [English](README.en.md)

> 在任意 IDE 中编辑 [latex.cstcloud.cn](https://latex.cstcloud.cn) 上 LaTeX 项目的 MCP Server 与 VS Code / Cursor / Antigravity 插件。

一个 [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) 服务器及 VS Code / Cursor / Antigravity 扩展，让你可以在 VS Code、Cursor、Antigravity 以及任何兼容 MCP 的编辑器中直接管理、编辑、本地/云端编译并双向同步中国科技云（CSTCloud）LaTeX 项目。

## VS Code / Cursor / Antigravity 插件

在 **VS Code 扩展商店** 或 **Open VSX** 中搜索 **`CSTCloud LaTeX`**（或 **`nowhere.cstcloud-latex`**），或通过以下链接直接安装：
- <https://marketplace.visualstudio.com/items?itemName=nowhere.cstcloud-latex>

插件主要能力：
- **同步目录记忆**：每篇论文的本地同步路径保存于 `~/.cstcloud-sync/mappings.json`，与 MCP Server 共享；首次选择路径后自动记忆，再次点击同步或双击论文直接同步并打开本地文件夹。
- **右键菜单与实时拉取**：右键论文支持 **`同步`**、**`同步目录`**、**`同步间隔`**（默认 `3` 秒防抖，`0` 表示实时拉取，修改后热生效）及 **`停止同步`**。
- **本地编译并预览 PDF**：打开 `.tex` 文件时，编辑区右上角提供 **`▶`（本地编译并预览pdf）** 按钮，自动调用本机 `latexmk` 编译并在右侧分屏打开生成的 PDF。

## 功能特性

- 📋 **项目列表** — 浏览你在 CSTCloud 上的所有 LaTeX 项目
- 📁 **文件树** — 查看任意项目的完整文件/文件夹结构
- 📖 **读取文件** — 读取 `.tex`、`.bib`、`.cls`、`.sty` 等源文件
- ✏️ **写入文件** — 修改并保存文件内容到云端
- 🔨 **远程编译** — 触发云端 LaTeX 编译（pdflatex、xelatex、lualatex）
- 📊 **编译日志** — 获取结构化的错误和警告报告
- 🔄 **双向同步** — 本地与云端实时双向同步，支持断线重连和冲突备份
- 🚀 **新建与上传** — 新建项目、幂等上传本地目录、自动检测主文档/编译器并对比本地与云端 PDF

## 快速开始

### 1. 获取 Cookie

1. 登录 [latex.cstcloud.cn](https://latex.cstcloud.cn)
2. 按 `F12` 打开开发者工具 → **Application** → **Cookies**
3. 复制 `overleaf.sid` 的 Cookie 值

### 2. 配置 IDE

#### VS Code / Cursor

在 MCP 配置（`.vscode/mcp.json` 或用户设置）中添加：

```json
{
  "mcpServers": {
    "cstcloud-latex": {
      "command": "npx",
      "args": ["cstcloud-latex-mcp"],
      "env": {
        "CSTCLOUD_COOKIE": "你的-overleaf.sid-cookie-值"
      }
    }
  }
}
```

#### Antigravity

在 MCP 配置文件中添加：

```json
{
  "mcpServers": {
    "cstcloud-latex": {
      "command": "npx",
      "args": ["cstcloud-latex-mcp"],
      "env": {
        "CSTCLOUD_COOKIE": "你的-overleaf.sid-cookie-值"
      }
    }
  }
}
```

### 3. MCP 工具列表

配置完成后，AI 助手可以调用以下 17 个工具：

| 工具 | 说明 |
|------|------|
| `list_projects` | 列出所有 LaTeX 项目 |
| `get_project_files` | 获取指定项目的文件树 |
| `read_file` | 读取文档内容 |
| `write_file` | 更新文档内容 |
| `compile_project` | 触发云端 LaTeX 编译 |
| `get_compile_log` | 获取编译错误与警告日志 |
| `start_sync` | 启动双向同步（未传 `local_dir` 时自动复用已保存路径；默认停止其他会话） |
| `stop_sync` | 停止指定的双向同步会话 |
| `sync_status` | 查看活跃同步会话与最近日志 |
| `configure_auth` | 验证并保存 CSTCloud 会话 Cookie 至 `~/.cstcloud-sync/config.json` |
| `set_sync_dir` | 在 `~/.cstcloud-sync/mappings.json` 中保存或修改项目的本地同步目录 |
| `get_sync_dir` | 查询已保存的项目与本地目录映射 |
| `create_project` | 在 CSTCloud 上新建 LaTeX 项目 |
| `upload_file` | 上传单个本地文件（文本或二进制）到项目 |
| `upload_directory` | 幂等上传本地 LaTeX 目录，支持自动检测主文档/编译器与 `dry_run` 预览 |
| `set_project_settings` | 设置项目主文档（rootDoc）和编译器 |
| `download_pdf` | 下载云端编译生成的 PDF，并可选与本地 PDF 做一致性对比 |

### 4. 双向同步（在 IDE 中直接打开）

```bash
# 持续双向同步
CSTCLOUD_COOKIE="your-cookie" node dist/index.js sync <projectId> ./my-paper

# 单次对账同步
CSTCLOUD_COOKIE="your-cookie" node dist/index.js sync <projectId> ./my-paper --once
```

也可以直接让 AI 调用 `start_sync`。同步状态保存在 `~/.cstcloud-sync/` 中，默认忽略 IDE 与 LaTeX 临时构建产物（可通过 `.cstcloudignore` 自定义）。

**对话示例：**

> **你：** “列出我在 CSTCloud 上的 LaTeX 项目”
>
> **AI：** *（调用 `list_projects`）* “你有 3 个项目：……”
>
> **你：** “打开我毕业论文项目的 main.tex 并修复参考文献报错”
>
> **AI：** *（调用 `get_project_files` → `read_file` → `write_file` → `compile_project` → `get_compile_log`）*

## 环境变量

| 变量 | 必填 | 说明 |
|------|------|------|
| `CSTCLOUD_COOKIE` | ✅ | `overleaf.sid` 会话 Cookie |
| `CSTCLOUD_BASE_URL` | ❌ | 自定义服务地址（默认：`https://latex.cstcloud.cn`） |
| `CSTCLOUD_PULL_DEBOUNCE_SEC` | ❌ | 云端停止编辑后等待多少秒再拉取到本地（`0` 为实时，默认：`3`） |

## 本地开发

```bash
# 克隆仓库
git clone https://github.com/flyflyfly6/cstcloud-latex-mcp.git
cd cstcloud-latex-mcp

# 安装依赖
npm install

# 编译
npm run build

# 本地运行
CSTCLOUD_COOKIE="your-cookie" node dist/index.js
```

## 路线图

- [x] 项目列表与文件树
- [x] 文档读取与写入
- [x] 远程编译与日志解析
- [x] 双向文件同步（本地 ↔ 云端）
- [x] 新建项目、上传本地目录与自动设置主文档/编译器
- [x] PDF 下载与轻量本地/云端一致性对比
- [x] VS Code / Cursor / Antigravity 插件本地 `latexmk` 编译与分屏预览 PDF
- [ ] 多服务器支持

## 开源协议

[MIT](LICENSE)
