/**
 * MCP Tool: write_file
 *
 * Writes (replaces) the content of a document in a CSTCloud LaTeX project.
 */

import { z } from 'zod';
import type { CSTCloudClient } from '../api/client.js';
import { writeDocument } from '../api/documents.js';

export const WRITE_FILE_TOOL = {
  name: 'write_file',
  description:
    'Write (replace) the content of a document in a CSTCloud LaTeX project. ' +
    'This replaces the entire file content with the provided text. ' +
    'WARNING: If another user is editing the same file simultaneously, changes may conflict. ' +
    'Use read_file first to get the current content, then modify and write back.',
  schema: {
    project_id: z.string().describe('The project ID'),
    file_id: z.string().describe('The file/document ID (from get_project_files)'),
    content: z.string().describe('The new full content of the file'),
  },
};

export async function handleWriteFile(
  client: CSTCloudClient,
  args: { project_id: string; file_id: string; content: string },
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const result = await writeDocument(
    client,
    args.project_id,
    args.file_id,
    args.content,
  );

  return {
    content: [{
      type: 'text' as const,
      text: result.message,
    }],
  };
}
