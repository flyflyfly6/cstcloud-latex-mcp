import * as vscode from 'vscode';
import type { CSTCloudClient } from '../../src/api/client.js';
import { listProjects } from '../../src/api/projects.js';
import { getSyncDirMapping } from '../../src/sync/mappings.js';
import type { Project } from '../../src/types/index.js';

export class ProjectTreeItem extends vscode.TreeItem {
  constructor(
    public readonly project: Project | null,
    label: string,
    isSyncing: boolean,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);

    if (!project) {
      this.contextValue = 'loginPrompt';
      this.iconPath = new vscode.ThemeIcon('key');
      this.command = {
        command: 'cstcloudLatex.login',
        title: 'Set CSTCloud Cookie',
      };
      return;
    }

    const mapping = getSyncDirMapping(project.id);
    const savedDir = mapping?.localDir;
    const pullDebounce = vscode.workspace
      .getConfiguration('cstcloudLatex.sync')
      .get<number>('pullDebounceSeconds', 3);

    this.contextValue = isSyncing ? 'syncingProject' : 'project';
    this.description = isSyncing
      ? 'Syncing'
      : savedDir
        ? savedDir
        : project.accessLevel || '';
    this.tooltip = [
      project.name,
      `ID: ${project.id}`,
      savedDir ? `同步目录: ${savedDir}` : '同步目录: 未设置',
      `同步间隔: ${pullDebounce === 0 ? '实时 (0s)' : `${pullDebounce}s`}`,
      `Last updated: ${project.lastUpdated || 'unknown'}`,
      '双击或点击右侧按钮开始同步并打开本地文件夹',
    ].join('\n');
    this.iconPath = new vscode.ThemeIcon(isSyncing ? 'sync~spin' : 'book');
    this.command = {
      command: 'cstcloudLatex.handleProjectClick',
      title: 'Handle Project Click',
      arguments: [this],
    };
  }
}

export class CSTCloudProjectsProvider implements vscode.TreeDataProvider<ProjectTreeItem> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<ProjectTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  constructor(
    private readonly getClient: () => Promise<CSTCloudClient | null>,
    private readonly isProjectSyncing: (projectId: string) => boolean,
  ) {}

  refresh(): void {
    this.onDidChangeTreeDataEmitter.fire();
  }

  getTreeItem(element: ProjectTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<ProjectTreeItem[]> {
    const client = await this.getClient();
    if (!client) {
      return [new ProjectTreeItem(null, 'Click to set CSTCloud Cookie', false)];
    }

    try {
      const projects = await listProjects(client);
      if (projects.length === 0) {
        return [];
      }
      return projects.map(
        (p) => new ProjectTreeItem(p, p.name, this.isProjectSyncing(p.id)),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`CSTCloud: Failed to list projects — ${msg}`);
      return [new ProjectTreeItem(null, 'Authentication failed — Click to update Cookie', false)];
    }
  }
}
