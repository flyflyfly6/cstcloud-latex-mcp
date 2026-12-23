/**
 * MCP tools for managing bidirectional sync sessions and saved sync directories:
 * - start_sync
 * - stop_sync
 * - sync_status
 * - set_sync_dir
 * - get_sync_dir
 */

import path from 'node:path';
import { z } from 'zod';
import type { CSTCloudClient } from '../api/client.js';
import { ensureIdeAutoSyncTask } from '../sync/ideTask.js';
import { syncManager } from '../sync/manager.js';
import {
  getSyncDirMapping,
  listSyncDirMappings,
  setSyncDirMapping,
} from '../sync/mappings.js';

export const START_SYNC_TOOL = {
  name: 'start_sync',
  description:
    'Start real-time bidirectional sync between a CSTCloud LaTeX project and a local folder. ' +
    'If local_dir is omitted, reuses the saved directory from ~/.cstcloud-sync/mappings.json; ' +
    'if local_dir is provided, saves it as the default directory for this project. ' +
    'By default, stops any other active sync session when switching to another project.',
  schema: {
    project_id: z.string().describe('The CSTCloud project ID (from list_projects)'),
    local_dir: z
      .string()
      .optional()
      .describe('Optional local directory path. If omitted, uses the previously saved directory from mappings.json'),
    stop_others: z
      .boolean()
      .optional()
      .describe('Stop other active sync sessions before starting this one (default: true)'),
    pull_debounce_seconds: z
      .number()
      .min(0)
      .optional()
      .describe('Seconds to wait after cloud edits stop before pulling to local (0 = real-time, default: 3 or CSTCLOUD_PULL_DEBOUNCE_SEC)'),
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

export const SET_SYNC_DIR_TOOL = {
  name: 'set_sync_dir',
  description:
    'Save or update the local sync directory for a CSTCloud project in ~/.cstcloud-sync/mappings.json ' +
    'without starting sync or opening the folder. Subsequent start_sync calls and the VS Code extension ' +
    'will reuse this saved directory automatically.',
  schema: {
    project_id: z.string().describe('The CSTCloud project ID'),
    local_dir: z.string().describe('Absolute or relative local directory path to associate with this project'),
    project_name: z.string().optional().describe('Optional project name for display'),
  },
};

export const GET_SYNC_DIR_TOOL = {
  name: 'get_sync_dir',
  description:
    'Get the saved local sync directory mapping from ~/.cstcloud-sync/mappings.json. ' +
    'Omit project_id to list all saved project-to-folder mappings.',
  schema: {
    project_id: z.string().optional().describe('Optional CSTCloud project ID to look up'),
  },
};

export async function handleStartSync(
  client: CSTCloudClient,
  args: {
    project_id: string;
    local_dir?: string;
    stop_others?: boolean;
    pull_debounce_seconds?: number;
    setup_ide_task?: boolean;
  },
) {
  let resolvedDir: string;
  if (args.local_dir) {
    resolvedDir = path.resolve(args.local_dir);
  } else {
    const saved = getSyncDirMapping(args.project_id);
    if (!saved?.localDir) {
      throw new Error(
        `No saved local sync directory found for project ${args.project_id}. ` +
        'Please pass local_dir or call set_sync_dir first.',
      );
    }
    resolvedDir = path.resolve(saved.localDir);
  }

  const status = await syncManager.startSync(client, args.project_id, resolvedDir, {
    stopOthers: args.stop_others ?? true,
    pullDebounceSeconds: args.pull_debounce_seconds,
  });
  setSyncDirMapping(args.project_id, resolvedDir, status.projectName);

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

export async function handleSetSyncDir(args: {
  project_id: string;
  local_dir: string;
  project_name?: string;
}) {
  const saved = setSyncDirMapping(args.project_id, args.local_dir, args.project_name);
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          {
            message: `Saved sync directory for project ${saved.projectId}: ${saved.localDir}`,
            mapping: saved,
          },
          null,
          2,
        ),
      },
    ],
  };
}

export async function handleGetSyncDir(args: { project_id?: string }) {
  if (args.project_id) {
    const mapping = getSyncDirMapping(args.project_id);
    return {
      content: [
        {
          type: 'text' as const,
          text: mapping
            ? JSON.stringify(mapping, null, 2)
            : `No saved sync directory mapping found for project ${args.project_id}.`,
        },
      ],
    };
  }

  const mappings = listSyncDirMappings();
  return {
    content: [
      {
        type: 'text' as const,
        text: mappings.length > 0
          ? JSON.stringify(mappings, null, 2)
          : 'No saved sync directory mappings found.',
      },
    ],
  };
}
