/**
 * Project-related API operations for CSTCloud LaTeX
 */

import { load as cheerioLoad } from 'cheerio';
import type { CSTCloudClient } from './client.js';
import { withProjectSocket } from './socket.js';
import type { Project, FileTreeItem, FlatFileEntry } from '../types/index.js';

/**
 * List all projects accessible to the authenticated user.
 *
 * CSTCloud/Overleaf embeds the project list as JSON in the HTML page.
 * We try the JSON API first, then fall back to HTML scraping.
 */
export async function listProjects(client: CSTCloudClient): Promise<Project[]> {
  // Try JSON API first (some Overleaf instances support this)
  try {
    const response = await client.get('/api/project');
    if (response.ok) {
      const data = await response.json() as { projects?: Project[] };
      if (data.projects && Array.isArray(data.projects)) {
        return data.projects.map(normalizeProject);
      }
      if (Array.isArray(data)) {
        return (data as Project[]).map(normalizeProject);
      }
    }
  } catch {
    // Fall through to HTML scraping
  }

  // Fall back to scraping the project page
  const html = await client.getHtml('/project');
  return extractProjectsFromHtml(html);
}

/**
 * Get the file tree of a project.
 * Returns the hierarchical tree structure by fetching the project join data.
 */
export async function getProjectFileTree(
  client: CSTCloudClient,
  projectId: string
): Promise<FileTreeItem> {
  // Primary: Overleaf CE returns the full rootFolder (with doc/file IDs) via Socket.IO joinProject
  try {
    return await withProjectSocket(
      client,
      client.getAuth(),
      projectId,
      async (_socket, project) => {
        if (Array.isArray(project.rootFolder) && project.rootFolder.length > 0) {
          return project.rootFolder[0];
        }
        throw new Error('Empty rootFolder in joinProjectResponse');
      },
    );
  } catch {
    // Fall through to HTML scraping
  }

  // Fallback: load the project page and extract rootFolder if embedded
  const html = await client.getHtml(`/project/${projectId}`);
  return extractFileTreeFromHtml(html, projectId);
}

/**
 * Create a new project on CSTCloud (Overleaf CE).
 *
 * Uses `POST /project/new` with `{ projectName, template: 'none' }`.
 */
export async function createProject(
  client: CSTCloudClient,
  projectName: string,
  template: string = 'none',
): Promise<{ projectId: string; name: string; url: string }> {
  const trimmed = projectName.trim();
  if (!trimmed) {
    throw new Error('Project name must not be empty.');
  }

  const response = await client.post('/project/new', {
    projectName: trimmed,
    template,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `Failed to create project "${trimmed}": HTTP ${response.status} ${response.statusText}` +
      (text ? ` — ${text.slice(0, 300)}` : ''),
    );
  }

  const data = (await response.json()) as {
    project_id?: string;
    projectId?: string;
    _id?: string;
    id?: string;
  };
  const projectId = data.project_id || data.projectId || data._id || data.id;
  if (!projectId) {
    throw new Error(
      `Project creation succeeded but response did not include project_id: ${JSON.stringify(data)}`,
    );
  }

  const baseUrl = client.getAuth().baseUrl.replace(/\/+$/, '');
  return {
    projectId,
    name: trimmed,
    url: `${baseUrl}/project/${projectId}`,
  };
}

/**
 * Update project settings (root document and/or LaTeX compiler).
 *
 * Uses `POST /project/:id/settings` (Overleaf CE).
 */
export async function updateProjectSettings(
  client: CSTCloudClient,
  projectId: string,
  settings: {
    rootDocId?: string;
    compiler?: 'pdflatex' | 'xelatex' | 'lualatex' | 'latex';
  },
): Promise<{ updated: Record<string, string> }> {
  const body: Record<string, string> = {};
  if (settings.rootDocId) body.rootDocId = settings.rootDocId;
  if (settings.compiler) body.compiler = settings.compiler;

  if (Object.keys(body).length === 0) {
    return { updated: {} };
  }

  const response = await client.post(
    `/project/${encodeURIComponent(projectId)}/settings`,
    body,
  );

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `Failed to update project settings for ${projectId}: HTTP ${response.status} ${response.statusText}` +
      (text ? ` — ${text.slice(0, 300)}` : ''),
    );
  }

  return { updated: body };
}

/**
 * Flatten a hierarchical file tree into a list of files with full paths.
 */
export function flattenFileTree(root: FileTreeItem, prefix: string = ''): FlatFileEntry[] {
  const result: FlatFileEntry[] = [];

  // Add docs in this folder
  if (root.docs) {
    for (const doc of root.docs) {
      result.push({
        id: doc._id,
        name: doc.name,
        type: 'doc',
        path: prefix ? `${prefix}/${doc.name}` : doc.name,
      });
    }
  }

  // Add binary file refs in this folder
  if (root.fileRefs) {
    for (const file of root.fileRefs) {
      result.push({
        id: file._id,
        name: file.name,
        type: 'file',
        path: prefix ? `${prefix}/${file.name}` : file.name,
      });
    }
  }

  // Recurse into sub-folders
  if (root.folders) {
    for (const folder of root.folders) {
      const folderPath = prefix ? `${prefix}/${folder.name}` : folder.name;
      result.push(...flattenFileTree(folder, folderPath));
    }
  }

  return result;
}

// ─── Internal helpers ───

function normalizeProject(raw: Partial<Project> & { _id?: string; id?: string }): Project {
  return {
    id: raw._id || raw.id || '',
    name: raw.name || 'Untitled',
    lastUpdated: raw.lastUpdated || '',
    owner: raw.owner,
    accessLevel: raw.accessLevel,
    source: raw.source,
    archived: raw.archived ?? false,
    trashed: raw.trashed ?? false,
  };
}

function extractProjectsFromHtml(html: string): Project[] {
  const $ = cheerioLoad(html);

  // Overleaf embeds projects data in a script tag or meta tag
  // Try: <meta name="ol-projects" content='[...]'>
  const metaContent = $('meta[name="ol-projects"]').attr('content');
  if (metaContent) {
    try {
      const projects = JSON.parse(metaContent);
      if (Array.isArray(projects)) {
        return projects.map(normalizeProject);
      }
    } catch {
      // Fall through
    }
  }

  // Try: <meta name="ol-prefetchedProjectsBlob" ...>
  const blobContent = $('meta[name="ol-prefetchedProjectsBlob"]').attr('content');
  if (blobContent) {
    try {
      const blob = JSON.parse(blobContent);
      const projects = blob.projects || blob;
      if (Array.isArray(projects)) {
        return projects.map(normalizeProject);
      }
    } catch {
      // Fall through
    }
  }

  // Try inline script: window.data.projects = [...]
  const scriptMatch = html.match(/projects\s*[=:]\s*(\[[\s\S]*?\])\s*[,;\n]/);
  if (scriptMatch?.[1]) {
    try {
      const projects = JSON.parse(scriptMatch[1]);
      if (Array.isArray(projects)) {
        return projects.map(normalizeProject);
      }
    } catch {
      // Fall through
    }
  }

  throw new Error(
    'Could not extract project list from CSTCloud. ' +
    'The page format may have changed, or authentication may have failed.'
  );
}

function extractFileTreeFromHtml(html: string, projectId: string): FileTreeItem {
  const $ = cheerioLoad(html);

  // Try: <meta name="ol-rootFolder" content='[...]'>
  const metaContent = $('meta[name="ol-rootFolder"]').attr('content');
  if (metaContent) {
    try {
      const rootFolder = JSON.parse(metaContent);
      if (Array.isArray(rootFolder) && rootFolder.length > 0) {
        return rootFolder[0] as FileTreeItem;
      }
      return rootFolder as FileTreeItem;
    } catch {
      // Fall through
    }
  }

  // Try inline script patterns
  const patterns = [
    /rootFolder\s*[=:]\s*(\[[\s\S]*?\])\s*[,;\n]/,
    /"rootFolder"\s*:\s*(\[[\s\S]*?\])\s*[,}]/,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      try {
        const rootFolder = JSON.parse(match[1]);
        if (Array.isArray(rootFolder) && rootFolder.length > 0) {
          return rootFolder[0] as FileTreeItem;
        }
        return rootFolder as FileTreeItem;
      } catch {
        // Try next pattern
      }
    }
  }

  throw new Error(
    `Could not extract file tree for project ${projectId}. ` +
    'The page format may have changed.'
  );
}
