/**
 * Persistent project-to-local-folder mappings shared between the MCP server
 * and the VS Code / Antigravity extension.
 *
 * Stored in ~/.cstcloud-sync/mappings.json so saved paths survive plugin
 * reloads, reinstalls, and switching between IDEs.
 */

import fs from 'node:fs';
import path from 'node:path';
import { getSyncStateDir } from './state.js';

export interface ProjectFolderMapping {
  projectId: string;
  projectName?: string;
  localDir: string;
  updatedAt: number;
}

interface MappingsFile {
  mappings: Record<string, ProjectFolderMapping>;
}

export function getMappingsFilePath(): string {
  return path.join(getSyncStateDir(), 'mappings.json');
}

function loadMappingsFile(): MappingsFile {
  const filePath = getMappingsFilePath();
  if (!fs.existsSync(filePath)) {
    return { mappings: {} };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<MappingsFile>;
    if (parsed && typeof parsed.mappings === 'object' && parsed.mappings !== null) {
      return { mappings: parsed.mappings };
    }
  } catch {
    // Corrupt file — start fresh
  }
  return { mappings: {} };
}

function saveMappingsFile(data: MappingsFile): void {
  const filePath = getMappingsFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

export function getSyncDirMapping(projectId: string): ProjectFolderMapping | undefined {
  const data = loadMappingsFile();
  return data.mappings[projectId];
}

export function listSyncDirMappings(): ProjectFolderMapping[] {
  const data = loadMappingsFile();
  return Object.values(data.mappings).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function setSyncDirMapping(
  projectId: string,
  localDir: string,
  projectName?: string,
): ProjectFolderMapping {
  const data = loadMappingsFile();
  const existing = data.mappings[projectId];
  const entry: ProjectFolderMapping = {
    projectId,
    projectName: projectName || existing?.projectName,
    localDir: path.resolve(localDir),
    updatedAt: Date.now(),
  };
  data.mappings[projectId] = entry;
  saveMappingsFile(data);
  return entry;
}

export function sanitizeProjectFolderName(projectName: string, fallbackId: string): string {
  const cleaned = projectName.replace(/[<>:"/\\|?*]+/g, '_').trim();
  return cleaned || fallbackId;
}

function hasDirectTexFiles(dirPath: string): boolean {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    return entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith('.tex'));
  } catch {
    return false;
  }
}

/**
 * Resolve the target sync folder from a user-selected directory.
 *
 * - If the selected folder name already matches the sanitized project name,
 *   or already contains `.tex` files directly, use it as-is.
 * - Otherwise, append a project-named subfolder so files are not scattered
 *   directly on Desktop or a parent folder.
 */
export function resolveTargetSyncDir(
  selectedDir: string,
  projectName: string,
  projectId: string,
): string {
  const resolved = path.resolve(selectedDir);
  const safeName = sanitizeProjectFolderName(projectName, projectId);
  if (path.basename(resolved).toLowerCase() === safeName.toLowerCase()) {
    return resolved;
  }
  if (hasDirectTexFiles(resolved)) {
    return resolved;
  }
  return path.join(resolved, safeName);
}
