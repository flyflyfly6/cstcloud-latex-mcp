/**
 * Idempotent uploader for single files and full local LaTeX project directories.
 *
 * - Automatically creates missing cloud folders
 * - Creates or updates text docs via REST createDoc + Socket.IO OT writeDocument
 * - Uploads binary files via multipart uploadBinaryFile
 * - Optionally removes default placeholder main.tex if local project doesn't have one
 * - Supports dry_run preview mode
 */

import fs from 'node:fs';
import path from 'node:path';
import type { CSTCloudClient } from '../api/client.js';
import { writeDocument } from '../api/documents.js';
import {
  createDoc,
  createFolder,
  deleteEntity,
  uploadBinaryFile,
} from '../api/entities.js';
import { getProjectFileTree, updateProjectSettings } from '../api/projects.js';
import { isTextDocument } from '../sync/ignore.js';
import type { FileTreeItem } from '../types/index.js';
import {
  scanLocalProject,
  type LaTeXCompiler,
  type ScanOptions,
} from './scanner.js';

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.eps': 'application/postscript',
  '.ps': 'application/postscript',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.zip': 'application/zip',
};

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

interface CloudIndex {
  rootFolderId: string;
  foldersByPath: Map<string, string>;
  filesByPath: Map<string, { id: string; type: 'doc' | 'file'; parentId: string; name: string }>;
}

function buildCloudIndex(root: FileTreeItem): CloudIndex {
  const foldersByPath = new Map<string, string>();
  const filesByPath = new Map<string, { id: string; type: 'doc' | 'file'; parentId: string; name: string }>();

  foldersByPath.set('', root._id);

  function walk(node: FileTreeItem, prefix: string): void {
    if (node.docs) {
      for (const doc of node.docs) {
        const p = prefix ? `${prefix}/${doc.name}` : doc.name;
        filesByPath.set(p, { id: doc._id, type: 'doc', parentId: node._id, name: doc.name });
      }
    }
    if (node.fileRefs) {
      for (const file of node.fileRefs) {
        const p = prefix ? `${prefix}/${file.name}` : file.name;
        filesByPath.set(p, { id: file._id, type: 'file', parentId: node._id, name: file.name });
      }
    }
    if (node.folders) {
      for (const folder of node.folders) {
        const p = prefix ? `${prefix}/${folder.name}` : folder.name;
        foldersByPath.set(p, folder._id);
        walk(folder, p);
      }
    }
  }

  walk(root, '');
  return { rootFolderId: root._id, foldersByPath, filesByPath };
}

async function ensureCloudFolder(
  client: CSTCloudClient,
  projectId: string,
  index: CloudIndex,
  folderPath: string,
): Promise<string> {
  const normalized = toPosix(folderPath);
  if (!normalized) return index.rootFolderId;

  const existing = index.foldersByPath.get(normalized);
  if (existing) return existing;

  const parts = normalized.split('/');
  let currentPath = '';
  let parentId = index.rootFolderId;

  for (const part of parts) {
    currentPath = currentPath ? `${currentPath}/${part}` : part;
    const known = index.foldersByPath.get(currentPath);
    if (known) {
      parentId = known;
      continue;
    }
    const created = await createFolder(client, projectId, parentId, part);
    index.foldersByPath.set(currentPath, created._id);
    parentId = created._id;
  }

  return parentId;
}

export interface UploadSingleFileResult {
  entityId?: string;
  entityType: 'doc' | 'file';
  remotePath: string;
  action: 'created' | 'updated';
}

/**
 * Upload a single local file to a remote path inside a CSTCloud project.
 */
export async function uploadSingleFile(
  client: CSTCloudClient,
  projectId: string,
  localPath: string,
  remotePath?: string,
  existingIndex?: CloudIndex,
): Promise<UploadSingleFileResult> {
  const absLocal = path.resolve(localPath);
  if (!fs.existsSync(absLocal) || !fs.statSync(absLocal).isFile()) {
    throw new Error(`Local file does not exist: ${absLocal}`);
  }

  const targetPath = toPosix(remotePath || path.basename(absLocal));
  const dirPart = path.posix.dirname(targetPath);
  const fileName = path.posix.basename(targetPath);
  const folderPath = dirPart === '.' ? '' : dirPart;

  const index = existingIndex ?? buildCloudIndex(await getProjectFileTree(client, projectId));
  const parentFolderId = await ensureCloudFolder(client, projectId, index, folderPath);
  const existing = index.filesByPath.get(targetPath);
  const isText = isTextDocument(targetPath);

  if (isText) {
    const content = fs.readFileSync(absLocal, 'utf-8').replace(/\r\n/g, '\n');
    let docId: string;
    let action: 'created' | 'updated';

    if (existing && existing.type === 'doc') {
      docId = existing.id;
      action = 'updated';
    } else {
      const created = await createDoc(client, projectId, parentFolderId, fileName);
      docId = created._id;
      action = 'created';
      index.filesByPath.set(targetPath, { id: docId, type: 'doc', parentId: parentFolderId, name: fileName });
    }

    await writeDocument(client, projectId, docId, content);
    return {
      entityId: docId,
      entityType: 'doc',
      remotePath: targetPath,
      action,
    };
  }

  const buf = fs.readFileSync(absLocal);
  const mime = guessMimeType(targetPath);
  const res = await uploadBinaryFile(client, projectId, parentFolderId, fileName, buf, mime);
  const action: 'created' | 'updated' = existing ? 'updated' : 'created';
  if (res.entity_id) {
    index.filesByPath.set(targetPath, {
      id: res.entity_id,
      type: 'file',
      parentId: parentFolderId,
      name: fileName,
    });
  }
  return {
    entityId: res.entity_id,
    entityType: 'file',
    remotePath: targetPath,
    action,
  };
}

export interface UploadDirectoryOptions extends ScanOptions {
  removeDefaultMain?: boolean;
  dryRun?: boolean;
  applyDetectedSettings?: boolean;
  compiler?: LaTeXCompiler;
}

export interface UploadDirectoryResult {
  projectId: string;
  localDir: string;
  dryRun: boolean;
  dependencySource: 'full_scan' | 'fls' | 'tex_parse';
  detectedRootDoc: string | null;
  detectedCompiler: LaTeXCompiler | null;
  appliedSettings: Record<string, string>;
  created: string[];
  updated: string[];
  skipped: Array<{ relPath: string; reason: string }>;
  removed: string[];
  errors: Array<{ relPath: string; error: string }>;
}

/**
 * Scan and idempotently upload a local LaTeX project directory to CSTCloud.
 */
export async function uploadDirectory(
  client: CSTCloudClient,
  projectId: string,
  localDir: string,
  options: UploadDirectoryOptions = {},
): Promise<UploadDirectoryResult> {
  const scan = scanLocalProject(localDir, {
    rootDoc: options.rootDoc,
    depsOnly: options.depsOnly,
    includeBbl: options.includeBbl,
  });

  const removeDefaultMain = options.removeDefaultMain ?? true;
  const dryRun = options.dryRun ?? false;
  const applyDetectedSettings = options.applyDetectedSettings ?? true;
  const effectiveCompiler = options.compiler ?? scan.detectedCompiler;

  const created: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];
  const errors: Array<{ relPath: string; error: string }> = [];
  let appliedSettings: Record<string, string> = {};

  const tree = await getProjectFileTree(client, projectId);
  const index = buildCloudIndex(tree);

  const localPathSet = new Set(scan.files.map((f) => f.relPath));
  const shouldRemoveDefaultMain =
    removeDefaultMain &&
    index.filesByPath.has('main.tex') &&
    !localPathSet.has('main.tex') &&
    scan.detectedRootDoc !== null &&
    scan.detectedRootDoc !== 'main.tex';

  if (dryRun) {
    for (const file of scan.files) {
      if (index.filesByPath.has(file.relPath)) {
        updated.push(file.relPath);
      } else {
        created.push(file.relPath);
      }
    }
    if (shouldRemoveDefaultMain) {
      removed.push('main.tex');
    }
    return {
      projectId,
      localDir: scan.localDir,
      dryRun: true,
      dependencySource: scan.dependencySource,
      detectedRootDoc: scan.detectedRootDoc,
      detectedCompiler: effectiveCompiler,
      appliedSettings: {},
      created,
      updated,
      skipped: scan.skipped,
      removed,
      errors,
    };
  }

  for (const file of scan.files) {
    try {
      const res = await uploadSingleFile(client, projectId, file.absPath, file.relPath, index);
      if (res.action === 'created') {
        created.push(file.relPath);
      } else {
        updated.push(file.relPath);
      }
    } catch (err) {
      errors.push({
        relPath: file.relPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (applyDetectedSettings) {
    const settingsPayload: { rootDocId?: string; compiler?: LaTeXCompiler } = {};
    if (scan.detectedRootDoc) {
      const rootEntry = index.filesByPath.get(scan.detectedRootDoc);
      if (rootEntry?.type === 'doc') {
        settingsPayload.rootDocId = rootEntry.id;
      }
    }
    if (effectiveCompiler) {
      settingsPayload.compiler = effectiveCompiler;
    }

    if (settingsPayload.rootDocId || settingsPayload.compiler) {
      try {
        const res = await updateProjectSettings(client, projectId, settingsPayload);
        appliedSettings = res.updated;
      } catch (err) {
        errors.push({
          relPath: '<project settings>',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  if (shouldRemoveDefaultMain) {
    const defaultMain = index.filesByPath.get('main.tex');
    if (defaultMain && defaultMain.type === 'doc') {
      try {
        await deleteEntity(client, projectId, 'doc', defaultMain.id);
        removed.push('main.tex');
      } catch (err) {
        errors.push({
          relPath: 'main.tex (cleanup)',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return {
    projectId,
    localDir: scan.localDir,
    dryRun: false,
    dependencySource: scan.dependencySource,
    detectedRootDoc: scan.detectedRootDoc,
    detectedCompiler: effectiveCompiler,
    appliedSettings,
    created,
    updated,
    skipped: scan.skipped,
    removed,
    errors,
  };
}
