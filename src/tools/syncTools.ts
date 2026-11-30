/**
 * MCP tools for managing bidirectional sync sessions:
 * - start_sync
 * - stop_sync
 * - sync_status
 */

import path from 'node:path';
import { z } from 'zod';
import type { CSTCloudClient } from '../api/client.js';
import { ensureIdeAutoSyncTask } from '../sync/ideTask.js';
import { syncManager } from '../sync/manager.js';

export const START_SYNC_TOOL = {
  name: 'start_sync',
  description:
    'Start real-time bidirectional sync between a CSTCloud LaTeX project and a local folder, ' +
    'so you can open and edit the project directly in your IDE. Performs an initial sync immediately ' +
    'and keeps syncing in the background.',
  schema: {
    project_id: z.string().describe('The CSTCloud project ID (from list_projects)'),
    local_dir: z
      .string()
      .describe('Absolute or relative local directory path to sync the project into'),
    setup_ide_task: z
      .boolean()
      .optional()
      .describe('Auto-create .vscode/tasks.json for folderOpen auto-sync (default: true)'),
  },
};

export const STOP_SYNC_TOOL = {
  name: 'stop_sync',
  description: 'Stop an active bidirectional sync session for a CSTCloud LaTeX project.',
  schema: {
    project_id: z.string().describe('The CSTCloud project ID to stop syncing'),
  },
};

export const SYNC_STATUS_TOOL = {
  name: 'sync_status',
  description:
    'Get the status, statistics, and recent sync logs for active CSTCloud bidirectional sync sessions.',
  schema: {
    project_id: z
      .string()
      .optional()
      .describe('Optional project ID to filter; omit to list all active sync sessions'),
  },
};

export async function handleStartSync(
  client: CSTCloudClient,
  args: { project_id: string; local_dir: string; setup_ide_task?: boolean },
) {
  const resolvedDir = path.resolve(args.local_dir);
  const status = await syncManager.startSync(client, args.project_id, resolvedDir);
  let ideTaskPath: string | undefined;
  if (args.setup_ide_task !== false) {
    ideTaskPath = ensureIdeAutoSyncTask(resolvedDir, args.project_id);
  }
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          {
            message: `Bidirectional sync started for "${status.projectName}" <-> ${status.localDir}`,
            ideAutoSyncTask: ideTaskPath,
            status,
          },
          null,
          2,
        ),
      },
    ],
  };
}

export async function handleStopSync(args: { project_id: string }) {
  const stopped = syncManager.stopSync(args.project_id);
  return {
    content: [
      {
        type: 'text' as const,
        text: stopped
          ? `Stopped bidirectional sync for project ${args.project_id}.`
          : `No active sync session found for project ${args.project_id}.`,
      },
    ],
  };
}

export async function handleSyncStatus(args: { project_id?: string }) {
  const statuses = syncManager.getStatus(args.project_id);
  return {
    content: [
      {
        type: 'text' as const,
        text:
          statuses.length > 0
            ? JSON.stringify(statuses, null, 2)
            : 'No active bidirectional sync sessions.',
      },
    ],
  };
}
