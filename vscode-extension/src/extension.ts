import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

import { CSTCloudClient } from '../../src/api/client.js';
import { compileProject } from '../../src/api/compile.js';
import { listProjects } from '../../src/api/projects.js';
import { initAuth, saveAuthConfig } from '../../src/auth/cookie.js';
import { BidirectionalSyncEngine } from '../../src/sync/engine.js';
import {
  getSyncDirMapping,
  listSyncDirMappings,
  resolveTargetSyncDir,
  setSyncDirMapping,
} from '../../src/sync/mappings.js';
import { getSyncStateDir, type SyncStateData } from '../../src/sync/state.js';
import type { Project } from '../../src/types/index.js';
import { CSTCloudProjectsProvider, type ProjectTreeItem } from './treeProvider.js';
import { runLocalCompile } from './localCompile.js';

const activeEngines = new Map<string, BidirectionalSyncEngine>();
let cachedClient: CSTCloudClient | null = null;
let statusBar: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
let treeProvider: CSTCloudProjectsProvider;

// Double-click detection state (VS Code TreeItem.command fires on single click)
let lastClickProjectId: string | null = null;
let lastClickTime = 0;
const DOUBLE_CLICK_WINDOW_MS = 400;

async function getClient(): Promise<CSTCloudClient | null> {
  if (cachedClient) return cachedClient;
  try {
    const auth = await initAuth();
    cachedClient = new CSTCloudClient(auth);
    return cachedClient;
  } catch {
    return null;
  }
}

function normalizeFsPath(p: string): string {
  return path.resolve(p).toLowerCase();
}

function isFolderAlreadyOpen(targetDir: string): boolean {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return false;
  const target = normalizeFsPath(targetDir);
  return folders.some((wf) => normalizeFsPath(wf.uri.fsPath) === target);
}

function stopOtherSyncSessions(keepProjectId?: string): void {
  for (const [id, engine] of activeEngines.entries()) {
    if (id !== keepProjectId) {
      outputChannel.appendLine(`Stopping sync for previous project ${id} before switching.`);
      engine.stop();
      activeEngines.delete(id);
    }
  }
}

function updateStatusBar(): void {
  if (activeEngines.size === 0) {
    statusBar.text = '$(cloud-offline) CSTCloud: Idle';
    statusBar.tooltip = 'No active CSTCloud bidirectional sync';
  } else {
    let totalFiles = 0;
    const names: string[] = [];
    for (const engine of activeEngines.values()) {
      const st = engine.getStatus();
      totalFiles += st.trackedFiles;
      names.push(st.projectName);
    }
    statusBar.text = `$(sync) CSTCloud: ${names.join(', ')} (${totalFiles})`;
    statusBar.tooltip = 'Click to view CSTCloud sync logs';
  }
  statusBar.show();
}

function getConfiguredPullDebounceSeconds(): number {
  const val = vscode.workspace
    .getConfiguration('cstcloudLatex.sync')
    .get<number>('pullDebounceSeconds', 3);
  return typeof val === 'number' && Number.isFinite(val) ? Math.max(0, val) : 3;
}

async function startSyncSession(
  client: CSTCloudClient,
  projectId: string,
  localDir: string,
): Promise<void> {
  const existing = activeEngines.get(projectId);
  if (existing) {
    existing.stop();
    activeEngines.delete(projectId);
  }

  const engine = new BidirectionalSyncEngine(
    client,
    projectId,
    localDir,
    (msg) => {
      outputChannel.appendLine(`[${projectId}] ${msg}`);
    },
    { pullDebounceSeconds: getConfiguredPullDebounceSeconds() },
  );
  activeEngines.set(projectId, engine);
  try {
    await engine.start();
    updateStatusBar();
    treeProvider.refresh();
  } catch (err) {
    engine.stop();
    activeEngines.delete(projectId);
    updateStatusBar();
    treeProvider.refresh();
    throw err;
  }
}

async function promptAndSaveSyncDir(project: Project): Promise<string | undefined> {
  const existingMapping = getSyncDirMapping(project.id);
  const defaultUri = existingMapping?.localDir && fs.existsSync(existingMapping.localDir)
    ? vscode.Uri.file(existingMapping.localDir)
    : undefined;

  const selected = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    defaultUri,
    openLabel: '选择本地同步目录',
  });
  if (!selected || selected.length === 0) return undefined;

  const targetDir = resolveTargetSyncDir(selected[0].fsPath, project.name, project.id);
  setSyncDirMapping(project.id, targetDir, project.name);
  treeProvider.refresh();
  return targetDir;
}

async function syncAndOpenProject(client: CSTCloudClient, project: Project): Promise<void> {
  const existingMapping = getSyncDirMapping(project.id);
  let targetDir = existingMapping?.localDir;

  if (!targetDir) {
    targetDir = await promptAndSaveSyncDir(project);
    if (!targetDir) return;
  } else {
    // Keep project name fresh in mappings
    setSyncDirMapping(project.id, targetDir, project.name);
  }

  const alreadyOpen = isFolderAlreadyOpen(targetDir);

  if (!alreadyOpen) {
    // Switching to another project/folder: stop current sync session(s) first
    stopOtherSyncSessions(project.id);
    updateStatusBar();
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `正在同步 "${project.name}" <-> ${targetDir}...`,
    },
    async () => {
      await startSyncSession(client, project.id, targetDir!);
    },
  );

  if (!alreadyOpen) {
    // Close current folder and open the target local sync folder in the same window
    await vscode.commands.executeCommand(
      'vscode.openFolder',
      vscode.Uri.file(targetDir),
      { forceNewWindow: false },
  );
  } else {
    void vscode.window.showInformationMessage(`已同步 "${project.name}" (${targetDir})`);
  }
}

async function autoResumeWorkspaceSync(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return;

  const client = await getClient();
  if (!client) return;

  // 1. Check shared mappings.json first
  for (const mapping of listSyncDirMappings()) {
    if (!mapping.projectId || !mapping.localDir) continue;
    const normalizedDir = normalizeFsPath(mapping.localDir);
    const matched = folders.some((wf) => normalizeFsPath(wf.uri.fsPath) === normalizedDir);
    if (matched && !activeEngines.has(mapping.projectId)) {
      outputChannel.appendLine(
        `Auto-resuming sync (mapping) for ${mapping.projectName || mapping.projectId} <-> ${mapping.localDir}`,
  );
      await startSyncSession(client, mapping.projectId, mapping.localDir);
      return;
    }
  }

  // 2. Fallback to legacy per-project sync state files
  const stateDir = getSyncStateDir();
  if (!fs.existsSync(stateDir)) return;

  const files = fs
    .readdirSync(stateDir)
    .filter((f) => f.endsWith('.json') && f !== 'config.json' && f !== 'mappings.json');
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(stateDir, file), 'utf-8');
      const state = JSON.parse(raw) as SyncStateData;
      if (!state.projectId || !state.localDir) continue;

      const normalizedStateDir = normalizeFsPath(state.localDir);
      const matched = folders.some(
        (wf) => normalizeFsPath(wf.uri.fsPath) === normalizedStateDir,
  );
      if (matched && !activeEngines.has(state.projectId)) {
        outputChannel.appendLine(
          `Auto-resuming sync for ${state.projectName || state.projectId} <-> ${state.localDir}`,
  );
        setSyncDirMapping(state.projectId, state.localDir, state.projectName);
        await startSyncSession(client, state.projectId, state.localDir);
      }
    } catch {
      // Ignore malformed state files
    }
  }
}

async function pickProject(client: CSTCloudClient, item?: ProjectTreeItem): Promise<Project | undefined> {
  if (item?.project) return item.project;
  const projects = await listProjects(client);
  if (projects.length === 0) {
    void vscode.window.showInformationMessage('No CSTCloud LaTeX projects found.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    projects.map((p) => ({
      label: p.name,
      description: p.id,
      project: p,
    })),
    { placeHolder: 'Select a CSTCloud LaTeX project' },
  );
  return picked?.project;
}

function registerMcpProviderSafely(context: vscode.ExtensionContext): void {
  const lm = (vscode as unknown as {
    lm?: {
      registerMcpServerDefinitionProvider?: (
        id: string,
        provider: {
          provideMcpServerDefinitions: () => unknown[];
        },
      ) => vscode.Disposable;
    };
    McpStdioServerDefinition?: new (label: string, command: string, args?: string[]) => unknown;
  });

  if (typeof lm.lm?.registerMcpServerDefinitionProvider === 'function' && lm.McpStdioServerDefinition) {
    const Ctor = lm.McpStdioServerDefinition;
    try {
      const disposable = lm.lm.registerMcpServerDefinitionProvider('cstcloud-latex.mcp', {
        provideMcpServerDefinitions: () => [
          new Ctor('CSTCloud LaTeX', 'npx', ['-y', 'cstcloud-latex-mcp']),
        ],
      });
      context.subscriptions.push(disposable);
    } catch {
      // Ignore if host editor does not support MCP definition providers
    }
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  outputChannel = vscode.window.createOutputChannel('CSTCloud LaTeX');
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'cstcloudLatex.showLogs';
  context.subscriptions.push(outputChannel, statusBar);

  treeProvider = new CSTCloudProjectsProvider(
    getClient,
    (projectId) => activeEngines.has(projectId),
  );
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('cstcloudProjects', treeProvider),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('cstcloudLatex.login', async () => {
      const cookie = await vscode.window.showInputBox({
        prompt: 'Paste your overleaf.sid cookie from latex.cstcloud.cn',
        password: true,
        ignoreFocusOut: true,
      });
      if (!cookie) return;

      try {
        saveAuthConfig(cookie);
        const auth = await initAuth();
        cachedClient = new CSTCloudClient(auth);
        void vscode.window.showInformationMessage('CSTCloud cookie verified and saved.');
        treeProvider.refresh();
        await autoResumeWorkspaceSync();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`CSTCloud login failed: ${msg}`);
      }
    }),

    vscode.commands.registerCommand('cstcloudLatex.refreshProjects', () => {
      treeProvider.refresh();
    }),

    vscode.commands.registerCommand('cstcloudLatex.mountProject', async (item?: ProjectTreeItem) => {
      const client = await getClient();
      if (!client) {
        void vscode.window.showWarningMessage('Please set your CSTCloud Cookie first.');
        await vscode.commands.executeCommand('cstcloudLatex.login');
        return;
      }

      const project = await pickProject(client, item);
      if (!project) return;

      await syncAndOpenProject(client, project);
    }),

    vscode.commands.registerCommand('cstcloudLatex.setSyncDir', async (item?: ProjectTreeItem) => {
      const client = await getClient();
      if (!client) {
        void vscode.window.showWarningMessage('Please set your CSTCloud Cookie first.');
        await vscode.commands.executeCommand('cstcloudLatex.login');
        return;
      }

      const project = await pickProject(client, item);
      if (!project) return;

      const savedDir = await promptAndSaveSyncDir(project);
      if (savedDir) {
        void vscode.window.showInformationMessage(
          `已保存 "${project.name}" 的同步目录：${savedDir}（点击“同步”即可开始同步并打开）`,
  );
      }
    }),

    vscode.commands.registerCommand('cstcloudLatex.setPullDebounce', async () => {
      const current = getConfiguredPullDebounceSeconds();
      const input = await vscode.window.showInputBox({
        prompt: '设置云端改动拉取到本地的等待秒数（0 表示实时拉取，默认 3）',
        value: String(current),
        ignoreFocusOut: true,
        validateInput: (val) => {
          const trimmed = val.trim();
          if (!trimmed) return '请输入一个非负数字';
          const num = Number(trimmed);
          if (!Number.isFinite(num) || num < 0) return '请输入大于或等于 0 的数字';
          return undefined;
        },
      });
      if (input === undefined) return;

      const seconds = Math.max(0, Number(input.trim()));
      await vscode.workspace
        .getConfiguration('cstcloudLatex.sync')
        .update('pullDebounceSeconds', seconds, vscode.ConfigurationTarget.Global);
      treeProvider.refresh();
      void vscode.window.showInformationMessage(
        seconds === 0
          ? '已设为实时拉取（0 秒），立即生效。'
          : `已将云端拉取防抖间隔设为 ${seconds} 秒，立即生效。`,
      );
    }),

    vscode.commands.registerCommand('cstcloudLatex.handleProjectClick', async (item?: ProjectTreeItem) => {
      if (!item?.project) return;
      const now = Date.now();
      const pid = item.project.id;

      if (lastClickProjectId === pid && now - lastClickTime <= DOUBLE_CLICK_WINDOW_MS) {
        lastClickProjectId = null;
        lastClickTime = 0;
        const client = await getClient();
        if (!client) {
          void vscode.window.showWarningMessage('Please set your CSTCloud Cookie first.');
          await vscode.commands.executeCommand('cstcloudLatex.login');
          return;
        }
        await syncAndOpenProject(client, item.project);
      } else {
        lastClickProjectId = pid;
        lastClickTime = now;
      }
    }),

    vscode.commands.registerCommand('cstcloudLatex.stopSync', async (item?: ProjectTreeItem) => {
      let projectId = item?.project?.id;
      if (!projectId) {
        const activeIds = Array.from(activeEngines.keys());
        if (activeIds.length === 0) {
          void vscode.window.showInformationMessage('No active CSTCloud sync sessions.');
          return;
        }
        projectId = activeIds.length === 1
          ? activeIds[0]
          : await vscode.window.showQuickPick(activeIds, { placeHolder: 'Select project to stop' });
      }
      if (!projectId) return;

      const engine = activeEngines.get(projectId);
      if (engine) {
        engine.stop();
        activeEngines.delete(projectId);
        updateStatusBar();
        treeProvider.refresh();
        void vscode.window.showInformationMessage(`Stopped CSTCloud sync for ${projectId}.`);
      }
    }),

    vscode.commands.registerCommand('cstcloudLatex.compileProject', async (item?: ProjectTreeItem) => {
      const client = await getClient();
      if (!client) {
        void vscode.window.showWarningMessage('Please set your CSTCloud Cookie first.');
        return;
      }
      const project = await pickProject(client, item);
      if (!project) return;

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Compiling "${project.name}" on CSTCloud...`,
        },
        async () => {
          const result = await compileProject(client, project.id);
          if (result.status === 'success') {
            void vscode.window.showInformationMessage(`Compiled "${project.name}" successfully.`);
          } else {
            void vscode.window.showWarningMessage(`Compile finished with status: ${result.status}`);
          }
        },
  );
    }),

    vscode.commands.registerCommand('cstcloudLatex.localCompile', async () => {
      await runLocalCompile(outputChannel);
    }),

    vscode.commands.registerCommand('cstcloudLatex.showLogs', () => {
      outputChannel.show();
    }),

    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!doc.fileName.toLowerCase().endsWith('.tex')) return;
      const onSave = vscode.workspace
        .getConfiguration('cstcloudLatex.localCompile')
        .get<boolean>('onSave', false);
      if (onSave) {
        void runLocalCompile(outputChannel, doc, { isAutoSave: true });
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('cstcloudLatex.sync.pullDebounceSeconds')) {
        const seconds = getConfiguredPullDebounceSeconds();
        for (const engine of activeEngines.values()) {
          engine.setPullDebounceSeconds(seconds);
        }
      }
    }),
  );

  registerMcpProviderSafely(context);
  updateStatusBar();
  void autoResumeWorkspaceSync();
}

export function deactivate(): void {
  for (const engine of activeEngines.values()) {
    engine.stop();
  }
  activeEngines.clear();
}
