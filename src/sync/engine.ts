/**
 * Bidirectional sync engine between a CSTCloud LaTeX project and a local directory.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { CSTCloudClient } from '../api/client.js';
import { readDocument, writeDocument } from '../api/documents.js';
import {
  createDoc,
  createFolder,
  deleteEntity,
  downloadBinaryFile,
  uploadBinaryFile,
} from '../api/entities.js';
import { getProjectFileTree } from '../api/projects.js';
import { OverleafSocket, type JoinedProjectData } from '../api/socket.js';
import type { FileTreeItem } from '../types/index.js';
import { IgnoreMatcher, isTextDocument } from './ignore.js';
import { sha256, SyncStateStore } from './state.js';

export interface SyncStats {
  pulled: number;
  pushed: number;
  deletedLocal: number;
  deletedCloud: number;
  conflicts: number;
  errors: number;
}

export interface SyncStatus {
  projectId: string;
  projectName: string;
  localDir: string;
  running: boolean;
  socketConnected: boolean;
  lastSyncAt: number;
  trackedFiles: number;
  stats: SyncStats;
  recentLogs: string[];
}

interface CloudFolderNode {
  id: string;
  name: string;
  path: string;
  parentId: string;
}

interface CloudFileNode {
  id: string;
  name: string;
  type: 'doc' | 'file';
  path: string;
  parentId: string;
}

interface LocalEntry {
  relPath: string;
  absPath: string;
  isDirectory: boolean;
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function formatTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function makeConflictPath(absPath: string): string {
  const dir = path.dirname(absPath);
  const ext = path.extname(absPath);
  const base = path.basename(absPath, ext);
  return path.join(dir, `${base}.conflict-${formatTimestamp()}${ext}`);
}

function flattenCloudTree(
  root: FileTreeItem,
): { folders: CloudFolderNode[]; files: CloudFileNode[] } {
  const folders: CloudFolderNode[] = [];
  const files: CloudFileNode[] = [];

  function walk(node: FileTreeItem, prefix: string): void {
    if (node.docs) {
      for (const doc of node.docs) {
        files.push({
          id: doc._id,
          name: doc.name,
          type: 'doc',
          path: prefix ? `${prefix}/${doc.name}` : doc.name,
          parentId: node._id,
        });
      }
    }
    if (node.fileRefs) {
      for (const file of node.fileRefs) {
        files.push({
          id: file._id,
          name: file.name,
          type: 'file',
          path: prefix ? `${prefix}/${file.name}` : file.name,
          parentId: node._id,
        });
      }
    }
    if (node.folders) {
      for (const folder of node.folders) {
        const folderPath = prefix ? `${prefix}/${folder.name}` : folder.name;
        folders.push({
          id: folder._id,
          name: folder.name,
          path: folderPath,
          parentId: node._id,
        });
        walk(folder, folderPath);
      }
    }
  }

  walk(root, '');
  return { folders, files };
}

export class BidirectionalSyncEngine {
  private readonly ignore: IgnoreMatcher;
  private state: SyncStateStore | null = null;
  private socket: OverleafSocket | null = null;
  private watcher: fs.FSWatcher | null = null;
  private reconcileTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private debounceTimers = new Map<string, NodeJS.Timeout>();
  private suppressedLocal = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  private running = false;
  private reconnectAttempt = 0;
  private projectName = '';
  private rootFolderId = '';
  private readonly recentLogs: string[] = [];
  private readonly stats: SyncStats = {
    pulled: 0,
    pushed: 0,
    deletedLocal: 0,
    deletedCloud: 0,
    conflicts: 0,
    errors: 0,
  };

  constructor(
    private readonly client: CSTCloudClient,
    private readonly projectId: string,
    private readonly localDir: string,
    private readonly logger?: (msg: string) => void,
  ) {
    fs.mkdirSync(localDir, { recursive: true });
    this.ignore = new IgnoreMatcher(localDir);
  }

  private log(msg: string): void {
    const line = `[${new Date().toISOString()}] ${msg}`;
    this.recentLogs.push(line);
    if (this.recentLogs.length > 50) {
      this.recentLogs.shift();
    }
    this.logger?.(line);
  }

  private suppress(relPath: string, ms: number = 1500): void {
    this.suppressedLocal.set(relPath, Date.now() + ms);
  }

  private isSuppressed(relPath: string): boolean {
    const until = this.suppressedLocal.get(relPath);
    if (!until) return false;
    if (Date.now() > until) {
      this.suppressedLocal.delete(relPath);
      return false;
    }
    return true;
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task).catch((err) => {
      this.stats.errors++;
      this.log(`Error: ${err instanceof Error ? err.message : String(err)}`);
    });
    return this.queue;
  }

  /**
   * Perform a one-shot full reconciliation and return current status.
   */
  async syncOnce(): Promise<SyncStatus> {
    await this.enqueue(() => this.reconcile());
    return this.getStatus();
  }

  /**
   * Start persistent bidirectional sync (Socket.IO + local fs.watch + periodic reconcile).
   */
  async start(): Promise<SyncStatus> {
    if (this.running) {
      return this.getStatus();
    }
    this.running = true;
    this.log(`Starting bidirectional sync for project ${this.projectId} <-> ${this.localDir}`);

    await this.connectSocket();
    await this.enqueue(() => this.reconcile());
    this.startLocalWatcher();

    this.reconcileTimer = setInterval(() => {
      if (this.running) {
        void this.enqueue(() => this.reconcile());
      }
    }, 60_000);

    return this.getStatus();
  }

  /**
   * Stop the sync daemon cleanly.
   */
  stop(): void {
    this.running = false;
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    this.log('Bidirectional sync stopped.');
  }

  getStatus(): SyncStatus {
    return {
      projectId: this.projectId,
      projectName: this.projectName || this.projectId,
      localDir: path.resolve(this.localDir),
      running: this.running,
      socketConnected: this.socket?.isConnected() ?? false,
      lastSyncAt: this.state?.getData().lastSyncAt ?? 0,
      trackedFiles: this.state ? this.state.getAllEntries().filter((e) => e.type !== 'folder').length : 0,
      stats: { ...this.stats },
      recentLogs: [...this.recentLogs],
    };
  }

  private async connectSocket(): Promise<void> {
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }

    const socket = new OverleafSocket(this.client, this.client.getAuth(), this.projectId);
    const project: JoinedProjectData = await socket.connect();
    this.socket = socket;
    this.reconnectAttempt = 0;

    this.projectName = project.name || this.projectId;
    const rootId = project.rootFolder?.[0]?._id ?? '';
    if (rootId) {
      this.rootFolderId = rootId;
    }
    if (!this.state) {
      this.state = new SyncStateStore(this.projectId, this.projectName, this.localDir, this.rootFolderId);
    } else if (this.rootFolderId) {
      this.state.setRootFolderId(this.rootFolderId);
    }

    this.log(`Socket.IO connected to "${this.projectName}"`);

    socket.on('otUpdateApplied', (args) => {
      const update = args[0] as { doc?: string } | undefined;
      if (update?.doc) {
        void this.enqueue(() => this.pullSingleDocById(update.doc!));
      } else {
        void this.enqueue(() => this.reconcile());
      }
    });

    const structuralEvents = [
      'reciveNewDoc',
      'receiveNewDoc',
      'reciveNewFile',
      'receiveNewFile',
      'reciveNewFolder',
      'receiveNewFolder',
      'removeEntity',
      'renameEntity',
      'moveEntity',
    ];
    for (const evt of structuralEvents) {
      socket.on(evt, () => {
        void this.enqueue(() => this.reconcile());
      });
    }

    socket.onClose(() => {
      if (!this.running) return;
      this.log('Socket.IO disconnected; scheduling reconnect...');
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return;
    const delays = [2000, 5000, 10000, 30000];
    const delay = delays[Math.min(this.reconnectAttempt, delays.length - 1)];
    this.reconnectAttempt++;

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (!this.running) return;
      try {
        await this.connectSocket();
        await this.enqueue(() => this.reconcile());
      } catch (err) {
        this.log(`Reconnect failed: ${err instanceof Error ? err.message : String(err)}`);
        this.scheduleReconnect();
      }
    }, delay);
  }

  private startLocalWatcher(): void {
    if (this.watcher) {
      this.watcher.close();
    }
    this.watcher = fs.watch(this.localDir, { recursive: true }, (_eventType, filename) => {
      if (!filename || !this.running) return;
      const relPath = toPosix(filename.toString());
      if (this.ignore.isIgnored(relPath, false) || this.isSuppressed(relPath)) {
        return;
      }

      const existingTimer = this.debounceTimers.get(relPath);
      if (existingTimer) clearTimeout(existingTimer);

      const timer = setTimeout(() => {
        this.debounceTimers.delete(relPath);
        void this.enqueue(() => this.handleLocalChange(relPath));
      }, 450);

      this.debounceTimers.set(relPath, timer);
    });
  }

  private scanLocalTree(): { folders: LocalEntry[]; files: LocalEntry[] } {
    const folders: LocalEntry[] = [];
    const files: LocalEntry[] = [];

    const walk = (absDir: string, prefix: string): void => {
      const entries = fs.readdirSync(absDir, { withFileTypes: true });
      for (const entry of entries) {
        const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        const absPath = path.join(absDir, entry.name);
        const isDir = entry.isDirectory();
        if (this.ignore.isIgnored(relPath, isDir)) continue;

        if (isDir) {
          folders.push({ relPath, absPath, isDirectory: true });
          walk(absPath, relPath);
        } else if (entry.isFile()) {
          files.push({ relPath, absPath, isDirectory: false });
        }
      }
    };

    walk(this.localDir, '');
    return { folders, files };
  }

  private async pullSingleDocById(docId: string): Promise<void> {
    if (!this.state) return;
    const entry = this.state.getById(docId);
    if (!entry || entry.type !== 'doc') {
      await this.reconcile();
      return;
    }

    const absPath = path.join(this.localDir, entry.path);
    const doc = await readDocument(this.client, this.projectId, docId);
    const cloudText = normalizeText(doc.lines.join('\n'));
    const cloudHash = sha256(cloudText);

    if (cloudHash === entry.cloudHash) {
      return;
    }

    if (fs.existsSync(absPath)) {
      const localText = normalizeText(fs.readFileSync(absPath, 'utf-8'));
      const localHash = sha256(localText);
      if (localHash !== entry.localHash && localHash !== cloudHash) {
        const conflictPath = makeConflictPath(absPath);
        this.suppress(toPosix(path.relative(this.localDir, conflictPath)));
        fs.writeFileSync(conflictPath, fs.readFileSync(absPath));
        this.stats.conflicts++;
        this.log(`Conflict on ${entry.path}: saved local copy to ${path.basename(conflictPath)}`);
      }
    }

    this.suppress(entry.path);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, cloudText, 'utf-8');

    this.state.setEntry({
      ...entry,
      cloudHash,
      localHash: cloudHash,
      version: doc.version,
      updatedAt: Date.now(),
    });
    this.state.markSynced();
    this.state.save();
    this.stats.pulled++;
    this.log(`↓ Pulled ${entry.path} (v${doc.version})`);
  }

  private async handleLocalChange(relPath: string): Promise<void> {
    if (!this.state) return;
    const absPath = path.join(this.localDir, relPath);
    const exists = fs.existsSync(absPath);
    const entry = this.state.getEntry(relPath);

    if (!exists) {
      if (!entry) return;
      try {
        await deleteEntity(this.client, this.projectId, entry.type, entry.id);
        this.state.deleteEntry(relPath);
        this.state.markSynced();
        this.state.save();
        this.stats.deletedCloud++;
        this.log(`✕ Deleted in cloud: ${relPath}`);
      } catch (err) {
        this.stats.errors++;
        this.log(`Failed deleting ${relPath} in cloud: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    const stat = fs.statSync(absPath);
    if (stat.isDirectory()) {
      if (!entry) {
        await this.ensureCloudFolder(relPath);
        this.state.markSynced();
        this.state.save();
      }
      return;
    }

    if (!entry) {
      await this.pushNewLocalFile(relPath, absPath);
      this.state.markSynced();
      this.state.save();
      return;
    }

    if (entry.type === 'doc') {
      const localText = normalizeText(fs.readFileSync(absPath, 'utf-8'));
      const localHash = sha256(localText);
      if (localHash === entry.localHash) return;

      const remoteDoc = await readDocument(this.client, this.projectId, entry.id);
      const remoteText = normalizeText(remoteDoc.lines.join('\n'));
      const remoteHash = sha256(remoteText);

      if (remoteHash !== entry.cloudHash && remoteHash !== localHash) {
        const conflictPath = makeConflictPath(absPath);
        this.suppress(toPosix(path.relative(this.localDir, conflictPath)));
        fs.writeFileSync(conflictPath, fs.readFileSync(absPath));
        this.suppress(relPath);
        fs.writeFileSync(absPath, remoteText, 'utf-8');
        this.state.setEntry({
          ...entry,
          cloudHash: remoteHash,
          localHash: remoteHash,
          version: remoteDoc.version,
          updatedAt: Date.now(),
        });
        this.state.markSynced();
        this.state.save();
        this.stats.conflicts++;
        this.log(`Conflict on ${relPath}: saved local copy to ${path.basename(conflictPath)}`);
        return;
      }

      await writeDocument(this.client, this.projectId, entry.id, localText);
      this.state.setEntry({
        ...entry,
        cloudHash: localHash,
        localHash,
        version: remoteDoc.version + 1,
        updatedAt: Date.now(),
      });
      this.state.markSynced();
      this.state.save();
      this.stats.pushed++;
      this.log(`↑ Pushed ${relPath}`);
    } else if (entry.type === 'file') {
      const buf = fs.readFileSync(absPath);
      const localHash = sha256(buf);
      if (localHash === entry.localHash) return;

      const parentFolderId = await this.ensureCloudParentFolder(relPath);
      const uploaded = await uploadBinaryFile(
        this.client,
        this.projectId,
        parentFolderId,
        path.basename(relPath),
        buf,
      );
      this.state.setEntry({
        ...entry,
        id: uploaded.entity_id || entry.id,
        cloudHash: localHash,
        localHash,
        updatedAt: Date.now(),
      });
      this.state.markSynced();
      this.state.save();
      this.stats.pushed++;
      this.log(`↑ Uploaded ${relPath}`);
    }
  }

  private async ensureCloudParentFolder(relPath: string): Promise<string> {
    const dir = toPosix(path.dirname(relPath));
    if (!dir || dir === '.') {
      return this.rootFolderId;
    }
    return this.ensureCloudFolder(dir);
  }

  private async ensureCloudFolder(relFolderPath: string): Promise<string> {
    if (!this.state) throw new Error('Sync state not initialized');
    const existing = this.state.getEntry(relFolderPath);
    if (existing && existing.type === 'folder') {
      return existing.id;
    }

    const parts = relFolderPath.split('/');
    let currentPath = '';
    let parentId = this.rootFolderId;

    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const tracked = this.state.getEntry(currentPath);
      if (tracked && tracked.type === 'folder') {
        parentId = tracked.id;
        continue;
      }
      const created = await createFolder(this.client, this.projectId, parentId, part);
      this.state.setEntry({
        id: created._id,
        type: 'folder',
        path: currentPath,
        parentId,
        cloudHash: '',
        localHash: '',
        updatedAt: Date.now(),
      });
      parentId = created._id;
      this.log(`↑ Created cloud folder: ${currentPath}`);
    }

    return parentId;
  }

  private async pushNewLocalFile(relPath: string, absPath: string): Promise<void> {
    if (!this.state) return;
    const parentId = await this.ensureCloudParentFolder(relPath);
    const name = path.basename(relPath);

    if (isTextDocument(relPath)) {
      const content = normalizeText(fs.readFileSync(absPath, 'utf-8'));
      const hash = sha256(content);
      const created = await createDoc(this.client, this.projectId, parentId, name);
      if (content.length > 0) {
        await writeDocument(this.client, this.projectId, created._id, content);
      }
      this.state.setEntry({
        id: created._id,
        type: 'doc',
        path: relPath,
        parentId,
        cloudHash: hash,
        localHash: hash,
        version: content.length > 0 ? 1 : 0,
        updatedAt: Date.now(),
      });
      this.stats.pushed++;
      this.log(`↑ Created cloud doc: ${relPath}`);
    } else {
      const buf = fs.readFileSync(absPath);
      const hash = sha256(buf);
      const uploaded = await uploadBinaryFile(this.client, this.projectId, parentId, name, buf);
      if (uploaded.entity_id) {
        this.state.setEntry({
          id: uploaded.entity_id,
          type: 'file',
          path: relPath,
          parentId,
          cloudHash: hash,
          localHash: hash,
          updatedAt: Date.now(),
        });
      }
      this.stats.pushed++;
      this.log(`↑ Uploaded new file: ${relPath}`);
    }
  }

  /**
   * Full 3-way reconciliation between cloud tree, local directory, and state store.
   */
  async reconcile(): Promise<void> {
    const rootTree = await getProjectFileTree(this.client, this.projectId);
    this.rootFolderId = rootTree._id;

    if (!this.state) {
      this.state = new SyncStateStore(this.projectId, this.projectName || this.projectId, this.localDir, this.rootFolderId);
    } else {
      this.state.setRootFolderId(this.rootFolderId);
    }

    const cloud = flattenCloudTree(rootTree);
    const cloudFolderMap = new Map(cloud.folders.map((f) => [f.path, f]));
    const cloudFileMap = new Map(cloud.files.map((f) => [f.path, f]));

    const local = this.scanLocalTree();
    const localFolderSet = new Set(local.folders.map((f) => f.relPath));
    const localFileMap = new Map(local.files.map((f) => [f.relPath, f]));

    // 1. Ensure cloud folders exist locally & track them
    for (const cf of cloud.folders) {
      if (this.ignore.isIgnored(cf.path, true)) continue;
      const absDir = path.join(this.localDir, cf.path);
      if (!fs.existsSync(absDir)) {
        this.suppress(cf.path);
        fs.mkdirSync(absDir, { recursive: true });
      }
      this.state.setEntry({
        id: cf.id,
        type: 'folder',
        path: cf.path,
        parentId: cf.parentId,
        cloudHash: '',
        localHash: '',
        updatedAt: Date.now(),
      });
    }

    // 2. Reconcile files present in cloud
    for (const cf of cloud.files) {
      if (this.ignore.isIgnored(cf.path, false)) continue;
      const absPath = path.join(this.localDir, cf.path);
      const tracked = this.state.getEntry(cf.path);
      const existsLocally = localFileMap.has(cf.path);

      if (cf.type === 'doc') {
        const doc = await readDocument(this.client, this.projectId, cf.id);
        const cloudText = normalizeText(doc.lines.join('\n'));
        const cloudHash = sha256(cloudText);

        if (!tracked && !existsLocally) {
          // New in cloud
          this.suppress(cf.path);
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          fs.writeFileSync(absPath, cloudText, 'utf-8');
          this.state.setEntry({
            id: cf.id,
            type: 'doc',
            path: cf.path,
            parentId: cf.parentId,
            cloudHash,
            localHash: cloudHash,
            version: doc.version,
            updatedAt: Date.now(),
          });
          this.stats.pulled++;
          this.log(`↓ Pulled ${cf.path}`);
        } else if (!tracked && existsLocally) {
          // Exists on both sides without state
          const localText = normalizeText(fs.readFileSync(absPath, 'utf-8'));
          const localHash = sha256(localText);
          if (localHash !== cloudHash) {
            const conflictPath = makeConflictPath(absPath);
            this.suppress(toPosix(path.relative(this.localDir, conflictPath)));
            fs.writeFileSync(conflictPath, fs.readFileSync(absPath));
            this.suppress(cf.path);
            fs.writeFileSync(absPath, cloudText, 'utf-8');
            this.stats.conflicts++;
            this.log(`Conflict on ${cf.path}: saved local copy to ${path.basename(conflictPath)}`);
          }
          this.state.setEntry({
            id: cf.id,
            type: 'doc',
            path: cf.path,
            parentId: cf.parentId,
            cloudHash,
            localHash: cloudHash,
            version: doc.version,
            updatedAt: Date.now(),
          });
        } else if (tracked && !existsLocally) {
          // Deleted locally
          if (cloudHash !== tracked.cloudHash) {
            // Cloud also changed -> restore cloud version
            this.suppress(cf.path);
            fs.mkdirSync(path.dirname(absPath), { recursive: true });
            fs.writeFileSync(absPath, cloudText, 'utf-8');
            this.state.setEntry({
              ...tracked,
              cloudHash,
              localHash: cloudHash,
              version: doc.version,
              updatedAt: Date.now(),
            });
            this.stats.pulled++;
            this.log(`↓ Restored ${cf.path} (modified in cloud)`);
          } else {
            await deleteEntity(this.client, this.projectId, 'doc', cf.id);
            this.state.deleteEntry(cf.path);
            this.stats.deletedCloud++;
            this.log(`✕ Deleted in cloud: ${cf.path}`);
          }
        } else if (tracked && existsLocally) {
          const localText = normalizeText(fs.readFileSync(absPath, 'utf-8'));
          const localHash = sha256(localText);
          const localChanged = localHash !== tracked.localHash;
          const cloudChanged = cloudHash !== tracked.cloudHash;

          if (localChanged && cloudChanged && localHash !== cloudHash) {
            const conflictPath = makeConflictPath(absPath);
            this.suppress(toPosix(path.relative(this.localDir, conflictPath)));
            fs.writeFileSync(conflictPath, fs.readFileSync(absPath));
            this.suppress(cf.path);
            fs.writeFileSync(absPath, cloudText, 'utf-8');
            this.state.setEntry({
              ...tracked,
              cloudHash,
              localHash: cloudHash,
              version: doc.version,
              updatedAt: Date.now(),
            });
            this.stats.conflicts++;
            this.log(`Conflict on ${cf.path}: saved local copy to ${path.basename(conflictPath)}`);
          } else if (cloudChanged) {
            this.suppress(cf.path);
            fs.writeFileSync(absPath, cloudText, 'utf-8');
            this.state.setEntry({
              ...tracked,
              cloudHash,
              localHash: cloudHash,
              version: doc.version,
              updatedAt: Date.now(),
            });
            this.stats.pulled++;
            this.log(`↓ Pulled ${cf.path}`);
          } else if (localChanged) {
            await writeDocument(this.client, this.projectId, cf.id, localText);
            this.state.setEntry({
              ...tracked,
              cloudHash: localHash,
              localHash,
              version: doc.version + 1,
              updatedAt: Date.now(),
            });
            this.stats.pushed++;
            this.log(`↑ Pushed ${cf.path}`);
          }
        }
      } else {
        // Binary file
        if (!tracked && !existsLocally) {
          const buf = await downloadBinaryFile(this.client, this.projectId, cf.id);
          const hash = sha256(buf);
          this.suppress(cf.path);
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          fs.writeFileSync(absPath, buf);
          this.state.setEntry({
            id: cf.id,
            type: 'file',
            path: cf.path,
            parentId: cf.parentId,
            cloudHash: hash,
            localHash: hash,
            updatedAt: Date.now(),
          });
          this.stats.pulled++;
          this.log(`↓ Downloaded ${cf.path}`);
        } else if (!tracked && existsLocally) {
          const localBuf = fs.readFileSync(absPath);
          const localHash = sha256(localBuf);
          const cloudBuf = await downloadBinaryFile(this.client, this.projectId, cf.id);
          const cloudHash = sha256(cloudBuf);
          if (localHash !== cloudHash) {
            const conflictPath = makeConflictPath(absPath);
            this.suppress(toPosix(path.relative(this.localDir, conflictPath)));
            fs.writeFileSync(conflictPath, localBuf);
            this.suppress(cf.path);
            fs.writeFileSync(absPath, cloudBuf);
            this.stats.conflicts++;
            this.log(`Conflict on ${cf.path}: saved local copy to ${path.basename(conflictPath)}`);
          }
          this.state.setEntry({
            id: cf.id,
            type: 'file',
            path: cf.path,
            parentId: cf.parentId,
            cloudHash,
            localHash: cloudHash,
            updatedAt: Date.now(),
          });
        } else if (tracked && !existsLocally) {
          await deleteEntity(this.client, this.projectId, 'file', cf.id);
          this.state.deleteEntry(cf.path);
          this.stats.deletedCloud++;
          this.log(`✕ Deleted in cloud: ${cf.path}`);
        } else if (tracked && existsLocally) {
          const localBuf = fs.readFileSync(absPath);
          const localHash = sha256(localBuf);
          const localChanged = localHash !== tracked.localHash;
          const cloudIdChanged = cf.id !== tracked.id;

          if (cloudIdChanged) {
            const cloudBuf = await downloadBinaryFile(this.client, this.projectId, cf.id);
            const cloudHash = sha256(cloudBuf);
            if (localChanged && localHash !== cloudHash) {
              const conflictPath = makeConflictPath(absPath);
              this.suppress(toPosix(path.relative(this.localDir, conflictPath)));
              fs.writeFileSync(conflictPath, localBuf);
              this.stats.conflicts++;
            }
            this.suppress(cf.path);
            fs.writeFileSync(absPath, cloudBuf);
            this.state.setEntry({
              ...tracked,
              id: cf.id,
              cloudHash,
              localHash: cloudHash,
              updatedAt: Date.now(),
            });
            this.stats.pulled++;
            this.log(`↓ Downloaded updated ${cf.path}`);
          } else if (localChanged) {
            const uploaded = await uploadBinaryFile(
              this.client,
              this.projectId,
              cf.parentId,
              cf.name,
              localBuf,
            );
            this.state.setEntry({
              ...tracked,
              id: uploaded.entity_id || cf.id,
              cloudHash: localHash,
              localHash,
              updatedAt: Date.now(),
            });
            this.stats.pushed++;
            this.log(`↑ Uploaded ${cf.path}`);
          }
        }
      }
    }

    // 3. Handle files deleted in cloud (present in state, absent in cloud)
    for (const entry of this.state.getAllEntries()) {
      if (entry.type === 'folder') {
        if (!cloudFolderMap.has(entry.path) && localFolderSet.has(entry.path)) {
          const absDir = path.join(this.localDir, entry.path);
          if (fs.existsSync(absDir) && fs.readdirSync(absDir).length === 0) {
            this.suppress(entry.path);
            fs.rmdirSync(absDir);
          }
          this.state.deleteEntry(entry.path);
        } else if (!cloudFolderMap.has(entry.path)) {
          this.state.deleteEntry(entry.path);
        }
        continue;
      }

      if (!cloudFileMap.has(entry.path)) {
        const absPath = path.join(this.localDir, entry.path);
        if (fs.existsSync(absPath)) {
          const localContent = entry.type === 'doc'
            ? normalizeText(fs.readFileSync(absPath, 'utf-8'))
            : fs.readFileSync(absPath);
          const localHash = sha256(localContent);
          if (localHash !== entry.localHash) {
            const conflictPath = makeConflictPath(absPath);
            this.suppress(toPosix(path.relative(this.localDir, conflictPath)));
            fs.renameSync(absPath, conflictPath);
            this.stats.conflicts++;
            this.log(`Conflict on ${entry.path} (deleted in cloud): kept local copy at ${path.basename(conflictPath)}`);
          } else {
            this.suppress(entry.path);
            fs.unlinkSync(absPath);
            this.stats.deletedLocal++;
            this.log(`✕ Deleted locally: ${entry.path}`);
          }
        }
        this.state.deleteEntry(entry.path);
      }
    }

    // 4. Push brand new local folders & files (not in cloud, not in state)
    for (const lf of local.folders) {
      if (!cloudFolderMap.has(lf.relPath) && !this.state.getEntry(lf.relPath)) {
        await this.ensureCloudFolder(lf.relPath);
      }
    }
    for (const lf of local.files) {
      if (!cloudFileMap.has(lf.relPath) && !this.state.getEntry(lf.relPath)) {
        await this.pushNewLocalFile(lf.relPath, lf.absPath);
      }
    }

    this.state.markSynced();
    this.state.save();
  }
}
