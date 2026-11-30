/**
 * MCP Tool: get_project_files
 *
 * Retrieves the file tree of a CSTCloud LaTeX project.
 */

import { z } from 'zod';
import type { CSTCloudClient } from '../api/client.js';
import { getProjectFileTree, flattenFileTree } from '../api/projects.js';

export const GET_PROJECT_FILES_TOOL = {
  name: 'get_project_files',
  description:
    'Get the file tree (all files and folders) of a CSTCloud LaTeX project. ' +
    'Returns a flat list of files with their IDs, names, types (doc/file), and full paths. ' +
    'You need the file ID from this list to read or write specific files.',
  schema: {
    project_id: z.string().describe('The project ID (from list_projects)'),
  },
};

export async function handleGetProjectFiles(
  client: CSTCloudClient,
  args: { project_id: string },
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const fileTree = await getProjectFileTree(client, args.project_id);
  const flatFiles = flattenFileTree(fileTree);

  if (flatFiles.length === 0) {
    return {
      content: [{
        type: 'text' as const,
        text: 'No files found in this project.',
      }],
    };
  }

  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify(flatFiles, null, 2),
    }],
  };
}
