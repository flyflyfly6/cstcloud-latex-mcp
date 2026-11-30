/**
 * Document read/write API operations for CSTCloud LaTeX
 *
 * Uses Overleaf's Socket.IO v0.9 protocol (`joinDoc` / `applyOtUpdate`)
 * because Overleaf CE does not expose REST endpoints for doc contents.
 */

import type { CSTCloudClient } from './client.js';
import { withProjectSocket } from './socket.js';
import type { DocumentContent } from '../types/index.js';

/**
 * Read the content of a document (.tex, .bib, .cls, etc.) in a project.
 */
export async function readDocument(
  client: CSTCloudClient,
  projectId: string,
  docId: string
): Promise<DocumentContent> {
  return withProjectSocket(
    client,
    client.getAuth(),
    projectId,
    async (socket) => {
      const { lines, version } = await socket.joinDoc(docId);
      return { lines, version };
    },
  );
}

/**
 * Write (replace) the content of a document in a project.
 *
 * Joins the document to obtain its current content and OT version,
 * then applies an atomic OT replace operation.
 */
export async function writeDocument(
  client: CSTCloudClient,
  projectId: string,
  docId: string,
  content: string
): Promise<{ success: boolean; message: string }> {
  const newLines = content.split('\n');

  return withProjectSocket(
    client,
    client.getAuth(),
    projectId,
    async (socket) => {
      const { lines: oldLines, version } = await socket.joinDoc(docId);
      const oldContent = oldLines.join('\n');

      if (oldContent === content) {
        return {
          success: true,
          message: `No changes needed (${newLines.length} lines unchanged).`,
        };
      }

      await socket.applyFullReplace(docId, oldContent, content, version);
      return {
        success: true,
        message: `Document updated successfully (${newLines.length} lines, OT v${version} -> v${version + 1}).`,
      };
    },
  );
}
