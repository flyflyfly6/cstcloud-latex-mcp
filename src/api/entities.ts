/**
 * Entity CRUD & binary file operations for CSTCloud LaTeX (Overleaf CE).
 *
 * Covers binary file download/upload, creating docs/folders,
 * and renaming/moving/deleting entities.
 */

import type { CSTCloudClient } from './client.js';

export type EntityType = 'doc' | 'file' | 'folder';

/**
 * Download a binary file (image, PDF, etc.) from a CSTCloud project.
 */
export async function downloadBinaryFile(
  client: CSTCloudClient,
  projectId: string,
  fileId: string,
): Promise<Buffer> {
  return client.downloadBuffer(`/project/${encodeURIComponent(projectId)}/file/${encodeURIComponent(fileId)}`);
}

/**
 * Create a new text document in a folder.
 */
export async function createDoc(
  client: CSTCloudClient,
  projectId: string,
  parentFolderId: string,
  name: string,
): Promise<{ _id: string; name: string }> {
  const res = await client.post(`/project/${encodeURIComponent(projectId)}/doc`, {
    name,
    parent_folder_id: parentFolderId,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to create doc "${name}": HTTP ${res.status} ${text}`);
  }
  return (await res.json()) as { _id: string; name: string };
}

/**
 * Create a new folder inside a parent folder.
 */
export async function createFolder(
  client: CSTCloudClient,
  projectId: string,
  parentFolderId: string,
  name: string,
): Promise<{ _id: string; name: string }> {
  const res = await client.post(`/project/${encodeURIComponent(projectId)}/folder`, {
    name,
    parent_folder_id: parentFolderId,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to create folder "${name}": HTTP ${res.status} ${text}`);
  }
  return (await res.json()) as { _id: string; name: string };
}

/**
 * Upload a binary file into a folder.
 */
export async function uploadBinaryFile(
  client: CSTCloudClient,
  projectId: string,
  parentFolderId: string,
  fileName: string,
  content: Buffer,
  mimeType: string = 'application/octet-stream',
): Promise<{ entity_id?: string; entity_type?: string }> {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(content)], { type: mimeType });
  form.append('qqfile', blob, fileName);

  const res = await client.postForm(
    `/project/${encodeURIComponent(projectId)}/upload?folder_id=${encodeURIComponent(parentFolderId)}`,
    form,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to upload file "${fileName}": HTTP ${res.status} ${text}`);
  }
  return (await res.json()) as { entity_id?: string; entity_type?: string };
}

/**
 * Rename a doc, file, or folder.
 */
export async function renameEntity(
  client: CSTCloudClient,
  projectId: string,
  entityType: EntityType,
  entityId: string,
  newName: string,
): Promise<void> {
  const res = await client.post(
    `/project/${encodeURIComponent(projectId)}/${entityType}/${encodeURIComponent(entityId)}/rename`,
    { name: newName },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to rename ${entityType} ${entityId}: HTTP ${res.status} ${text}`);
  }
}

/**
 * Delete a doc, file, or folder.
 */
export async function deleteEntity(
  client: CSTCloudClient,
  projectId: string,
  entityType: EntityType,
  entityId: string,
): Promise<void> {
  const res = await client.delete(
    `/project/${encodeURIComponent(projectId)}/${entityType}/${encodeURIComponent(entityId)}`,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to delete ${entityType} ${entityId}: HTTP ${res.status} ${text}`);
  }
}
