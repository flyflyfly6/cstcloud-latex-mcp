/**
 * MCP Tool: list_projects
 *
 * Lists all LaTeX projects on the user's CSTCloud account.
 */

import type { CSTCloudClient } from '../api/client.js';
import { listProjects } from '../api/projects.js';

export const LIST_PROJECTS_TOOL = {
  name: 'list_projects',
  description:
    'List all LaTeX projects on your CSTCloud (latex.cstcloud.cn) account. ' +
    'Returns project names, IDs, last-updated timestamps, and owner info. ' +
    'Use this to discover available projects before reading or editing files.',
  schema: {} as const,
};

export async function handleListProjects(
  client: CSTCloudClient,
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const projects = await listProjects(client);

  if (projects.length === 0) {
    return {
      content: [{
        type: 'text' as const,
        text: 'No projects found on your CSTCloud account.',
      }],
    };
  }

  // Format as a readable list
  const projectList = projects
    .filter((p) => !p.archived && !p.trashed)
    .map((p) => ({
      id: p.id,
      name: p.name,
      lastUpdated: p.lastUpdated,
      owner: p.owner
        ? `${p.owner.firstName || p.owner.first_name || ''} ${p.owner.lastName || p.owner.last_name || ''}`.trim() || p.owner.email || 'unknown'
        : 'unknown',
      accessLevel: p.accessLevel || 'unknown',
    }));

  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify(projectList, null, 2),
    }],
  };
}
