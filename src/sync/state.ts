/**
 * Persistent sync state store for CSTCloud bidirectional sync.
 *
 * Stored in ~/.cstcloud-sync/<projectId>.json so the synced project
 * directory stays completely clean.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SyncEntry {
  id: string;
  type: 'doc' | 'file' | 'folder';
  path: string;
  parentId: string;
  cloudHash: string;
  localHash: string;
  version?: number;
  updatedAt: number;
}

export interface SyncStateData {
  projectId: string;
  projectName: string;
  localDir: string;
  rootFolderId: string;
  lastSyncAt: number;
  entries: Record<string, SyncEntry>;
}

export function sha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function getSyncStateDir(): string {
  return path.join(os.homedir(), '.cstcloud-sync');
}

export function getSyncStatePath(projectId: string): string {
  return path.join(getSyncStateDir(), `${projectId}.json`);
}

export class SyncStateStore {
  private data: SyncStateData;
  private readonly filePath: string;

  constructor(projectId: string, projectName: string, localDir: string, rootFolderId: string) {
    this.filePath = getSyncStatePath(projectId);
    const existing = SyncStateStore.loadRaw(this.filePath);
    if (existing && path.resolve(existing.localDir) === path.resolve(localDir)) {
      this.data = existing;
      if (rootFolderId) this.data.rootFolderId = rootFolderId;
      if (projectName) this.data.projectName = projectName;
    } else {
      this.data = {
        projectId,
        projectName,
        localDir: path.resolve(localDir),
        rootFolderId,
        lastSyncAt: 0,
        entries: {},
      };
    }
  }

  private static loadRaw(filePath: string): SyncStateData | null {
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as SyncStateData;
      if (parsed && typeof parsed.entries === 'object') {
        return parsed;
      }
    } catch {
      // Corrupt state file — start fresh
    }
    return null;
  }

  getData(): SyncStateData {
    return this.data;
  }

  getEntry(relPath: string): SyncEntry | undefined {
    return this.data.entries[relPath];
  }

  getById(id: string): SyncEntry | undefined {
    for (const entry of Object.values(this.data.entries)) {
      if (entry.id === id) return entry;
    }
    return undefined;
  }

  setEntry(entry: SyncEntry): void {
    this.data.entries[entry.path] = entry;
  }

  deleteEntry(relPath: string): void {
    delete this.data.entries[relPath];
  }

  getAllEntries(): SyncEntry[] {
    return Object.values(this.data.entries);
  }

  setRootFolderId(rootFolderId: string): void {
    this.data.rootFolderId = rootFolderId;
  }

  markSynced(): void {
    this.data.lastSyncAt = Date.now();
  }

  save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }
}
