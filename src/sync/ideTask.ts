/**
 * Generate or update .vscode/tasks.json in a synced project directory so
 * opening the folder in Antigravity / VS Code / Cursor auto-starts sync.
 *
 * Credentials are read from ~/.cstcloud-sync/config.json at runtime, so
 * tasks.json never contains plaintext cookies.
 */

import fs from 'node:fs';
import path from 'node:path';

const TASK_LABEL = 'CSTCloud Bidirectional Sync';

interface TasksJson {
  version: string;
  tasks: Array<Record<string, unknown>>;
}

export function ensureIdeAutoSyncTask(localDir: string, projectId: string): string {
  const vscodeDir = path.join(localDir, '.vscode');
  const tasksPath = path.join(vscodeDir, 'tasks.json');
  fs.mkdirSync(vscodeDir, { recursive: true });

  let existing: TasksJson = { version: '2.0.0', tasks: [] };
  if (fs.existsSync(tasksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(tasksPath, 'utf-8')) as Partial<TasksJson>;
      if (parsed && Array.isArray(parsed.tasks)) {
        existing = {
          version: parsed.version || '2.0.0',
          tasks: parsed.tasks,
        };
      }
    } catch {
      // Keep default structure if existing tasks.json is malformed
    }
  }

  const syncTask: Record<string, unknown> = {
    label: TASK_LABEL,
    type: 'shell',
    command: `npx -y cstcloud-latex-mcp sync ${projectId} "\${workspaceFolder}"`,
    isBackground: true,
    problemMatcher: [],
    presentation: {
      reveal: 'silent',
      panel: 'dedicated',
      clear: true,
    },
    runOptions: {
      runOn: 'folderOpen',
    },
  };

  const idx = existing.tasks.findIndex((t) => t.label === TASK_LABEL);
  if (idx >= 0) {
    existing.tasks[idx] = syncTask;
  } else {
    existing.tasks.push(syncTask);
  }

  fs.writeFileSync(tasksPath, JSON.stringify(existing, null, 2) + '\n', 'utf-8');
  return tasksPath;
}
