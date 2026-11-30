/**
 * MCP Tool: compile_project
 *
 * Triggers remote LaTeX compilation on the CSTCloud server.
 */

import { z } from 'zod';
import type { CSTCloudClient } from '../api/client.js';
import { compileProject } from '../api/compile.js';

export const COMPILE_PROJECT_TOOL = {
  name: 'compile_project',
  description:
    'Trigger a remote LaTeX compilation for a CSTCloud project. ' +
    'Returns the compilation status (success/failure) and a list of output files. ' +
    'After compiling, use get_compile_log to see detailed error messages.',
  schema: {
    project_id: z.string().describe('The project ID'),
    compiler: z
      .enum(['pdflatex', 'xelatex', 'lualatex', 'latex'])
      .optional()
      .describe('LaTeX compiler to use (default: project setting, usually pdflatex)'),
  },
};

export async function handleCompileProject(
  client: CSTCloudClient,
  args: { project_id: string; compiler?: 'pdflatex' | 'xelatex' | 'lualatex' | 'latex' },
  compileCache: Map<string, unknown>,
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const result = await compileProject(client, args.project_id, {
    compiler: args.compiler,
  });

  // Cache the compile result for get_compile_log to use
  compileCache.set(args.project_id, result);

  const summary = {
    status: result.status,
    outputFiles: result.outputFiles.map((f) => ({
      path: f.path,
      type: f.type,
    })),
  };

  const statusEmoji = result.status === 'success' ? '✅' : '❌';
  const statusText = `${statusEmoji} Compilation ${result.status}`;

  return {
    content: [{
      type: 'text' as const,
      text: `${statusText}\n\n${JSON.stringify(summary, null, 2)}`,
    }],
  };
}
