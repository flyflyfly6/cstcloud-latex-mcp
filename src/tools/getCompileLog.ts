/**
 * MCP Tool: get_compile_log
 *
 * Retrieves and parses the compilation log from the most recent build.
 */

import { z } from 'zod';
import type { CSTCloudClient } from '../api/client.js';
import { getCompileLog } from '../api/compile.js';
import type { CompileResult } from '../types/index.js';

export const GET_COMPILE_LOG_TOOL = {
  name: 'get_compile_log',
  description:
    'Get the compilation log from the most recent LaTeX build of a CSTCloud project. ' +
    'Returns both the raw log text and parsed error/warning entries with file and line information. ' +
    'Call compile_project first to trigger a compilation.',
  schema: {
    project_id: z.string().describe('The project ID'),
    raw: z
      .boolean()
      .optional()
      .describe('If true, return the full raw log. If false (default), return only parsed errors/warnings.'),
  },
};

export async function handleGetCompileLog(
  client: CSTCloudClient,
  args: { project_id: string; raw?: boolean },
  compileCache: Map<string, unknown>,
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const cachedResult = compileCache.get(args.project_id) as CompileResult | undefined;
  const { raw, entries } = await getCompileLog(client, args.project_id, cachedResult);

  if (args.raw) {
    return {
      content: [{
        type: 'text' as const,
        text: raw,
      }],
    };
  }

  // Return parsed entries with summary
  const errors = entries.filter((e) => e.level === 'error');
  const warnings = entries.filter((e) => e.level === 'warning');

  const summary = [
    `📋 Compile Log Summary: ${errors.length} error(s), ${warnings.length} warning(s)`,
    '',
  ];

  if (errors.length > 0) {
    summary.push('## Errors');
    for (const err of errors) {
      const location = [err.file, err.line ? `line ${err.line}` : '']
        .filter(Boolean)
        .join(', ');
      summary.push(`- **${err.message}**${location ? ` (${location})` : ''}`);
    }
    summary.push('');
  }

  if (warnings.length > 0) {
    summary.push('## Warnings');
    for (const warn of warnings) {
      summary.push(`- ${warn.message}${warn.file ? ` (${warn.file})` : ''}`);
    }
    summary.push('');
  }

  if (entries.length === 0) {
    summary.push('No errors or warnings found in the log.');
  }

  return {
    content: [{
      type: 'text' as const,
      text: summary.join('\n'),
    }],
  };
}
