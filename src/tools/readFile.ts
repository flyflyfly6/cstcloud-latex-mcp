/**
 * MCP Tool: read_file
 *
 * Reads the content of a document in a CSTCloud LaTeX project.
 */

import { z } from 'zod';
import type { CSTCloudClient } from '../api/client.js';
import { readDocument } from '../api/documents.js';

export const READ_FILE_TOOL = {
  name: 'read_file',
  description:
    'Read the content of a document (.tex, .bib, .cls, .sty, etc.) in a CSTCloud LaTeX project. ' +
    'Returns the full text content of the file. ' +
    'Use get_project_files first to find the file ID.',
  schema: {
    project_id: z.string().describe('The project ID'),
    file_id: z.string().describe('The file/document ID (from get_project_files)'),
  },
};

export async function handleReadFile(
  client: CSTCloudClient,
  args: { project_id: string; file_id: string },
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const doc = await readDocument(client, args.project_id, args.file_id);
  const text = doc.lines.join('\n');

  return {
    content: [{
      type: 'text' as const,
      text,
    }],
  };
}
