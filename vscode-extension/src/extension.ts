import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

import { CSTCloudClient } from '../../src/api/client.js';
import { compileProject } from '../../src/api/compile.js';
import { listProjects } from '../../src/api/projects.js';
import { initAuth, saveAuthConfig } from '../../src/auth/cookie.js';
import { BidirectionalSyncEngine } from '../../src/sync/engine.js';
import { getSyncStateDir, type SyncStateData } from '../../src/sync/state.js';
import type { Project } from '../../src/types/index.js';
import { CSTCloudProjectsProvider, type ProjectTreeItem } from './treeProvider.js';

const activeEngines = new Map<string, BidirectionalSyncEngine>();
let cachedClient: CSTCloudClient | null = null;
let statusBar: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
let treeProvider: CSTCloudProjectsProvider;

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

  const engine = new BidirectionalSyncEngine(client, projectId, localDir, (msg) => {
    outputChannel.appendLine(`[${projectId}] ${msg}`);
  });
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

async function autoResumeWorkspaceSync(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return;

  const stateDir = getSyncStateDir();
  if (!fs.existsSync(stateDir)) return;

  const client = await getClient();
  if (!client) return;

  const files = fs.readdirSync(stateDir).filter((f) => f.endsWith('.json') && f !== 'config.json');
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(stateDir, file), 'utf-8');
      const state = JSON.parse(raw) as SyncStateData;
      if (!state.projectId || !state.localDir) continue;

      const normalizedStateDir = path.resolve(state.localDir).toLowerCase();
      const matched = folders.some(
        (wf) => path.resolve(wf.uri.fsPath).toLowerCase() === normalizedStateDir,
      );
      if (matched && !activeEngines.has(state.projectId)) {
        outputChannel.appendLine(`Auto-resuming sync for ${state.projectName || state.projectId} <-> ${state.localDir}`);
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

      const selected = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Select Local Sync Folder',
      });
      if (!selected || selected.length === 0) return;

      const baseDir = selected[0].fsPath;
      const safeName = project.name.replace(/[<>:"/\\|?*]+/g, '_').trim() || project.id;
      const targetDir = path.basename(baseDir).toLowerCase() === safeName.toLowerCase()
        ? baseDir
        : path.join(baseDir, safeName);

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Syncing "${project.name}" to ${targetDir}...`,
        },
        async () => {
          await startSyncSession(client, project.id, targetDir);
        },
      );

      const action = await vscode.window.showInformationMessage(
        `Synced "${project.name}" to ${targetDir}`,
        'Open Folder',
      );
      if (action === 'Open Folder') {
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(targetDir));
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

    vscode.commands.registerCommand('cstcloudLatex.showLogs', () => {
      outputChannel.show();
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
