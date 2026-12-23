/**
 * Compilation API operations for CSTCloud LaTeX
 *
 * Triggers remote LaTeX compilation and retrieves logs/output.
 */

import type { CSTCloudClient } from './client.js';
import type { CompileResult, CompileLogEntry } from '../types/index.js';

/**
 * Trigger a LaTeX compilation for a project on the CSTCloud server.
 *
 * @param client    - Authenticated HTTP client
 * @param projectId - ID of the project to compile
 * @param options   - Compile options
 */
export async function compileProject(
  client: CSTCloudClient,
  projectId: string,
  options?: {
    rootDocId?: string;
    compiler?: 'pdflatex' | 'xelatex' | 'lualatex' | 'latex';
    draft?: boolean;
  }
): Promise<CompileResult> {
  const body = {
    rootDoc_id: options?.rootDocId || undefined,
    compiler: options?.compiler || undefined,
    draft: options?.draft ?? false,
    check: 'silent',
    incrementalCompilesEnabled: true,
  };

  const response = await client.post(`/project/${projectId}/compile`, body);

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(
      `Compilation request failed: HTTP ${response.status} ${response.statusText}. ` +
      (errorText ? `Server response: ${errorText}` : '')
    );
  }

  const data = await response.json() as CompileResult;
  return {
    status: data.status || 'error',
    compileGroup: data.compileGroup,
    outputFiles: Array.isArray(data.outputFiles) ? data.outputFiles : [],
    stats: data.stats,
  };
}

/**
 * Parse the compilation log text into structured entries.
 *
 * Extracts errors, warnings, and info messages with file/line references.
 */
export function parseCompileLog(logText: string): CompileLogEntry[] {
  const entries: CompileLogEntry[] = [];
  const lines = logText.split('\n');

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // LaTeX Error
    const errorMatch = line.match(/^!\s*(.*)/);
    if (errorMatch) {
      const fileLineMatch = findFileAndLine(lines, i);
      entries.push({
        level: 'error',
        message: errorMatch[1].trim(),
        file: fileLineMatch?.file,
        line: fileLineMatch?.line,
        raw: collectRawBlock(lines, i),
      });
      i++;
      continue;
    }

    // LaTeX Warning
    const warnMatch = line.match(/^(?:LaTeX|Package|Class)\s+Warning:\s*(.*)/i);
    if (warnMatch) {
      entries.push({
        level: 'warning',
        message: warnMatch[1].trim(),
        file: extractFileFromContext(lines, i),
        raw: line,
      });
      i++;
      continue;
    }

    // Overfull / Underfull box warnings
    const boxMatch = line.match(/^(Overfull|Underfull)\s+\\[hv]box\s+.*/);
    if (boxMatch) {
      entries.push({
        level: 'typesetting',
        message: line.trim(),
        raw: line,
      });
      i++;
      continue;
    }

    i++;
  }

  return entries;
}

/**
 * Get the compile log for a project's most recent compilation.
 * Fetches the log from the compile output files.
 */
export async function getCompileLog(
  client: CSTCloudClient,
  projectId: string,
  compileResult?: CompileResult
): Promise<{ raw: string; entries: CompileLogEntry[] }> {
  // If we have compile results, find the log file URL
  if (compileResult?.outputFiles) {
    const logFile = compileResult.outputFiles.find(
      (f) => f.path === 'output.log' || f.type === 'log'
    );
    if (logFile?.url) {
      const logUrl = logFile.url.startsWith('http')
        ? logFile.url
        : `/project/${projectId}/output/${logFile.path}`;
      try {
        const response = await client.get(logUrl, 'text/plain');
        if (response.ok) {
          const raw = await response.text();
          return { raw, entries: parseCompileLog(raw) };
        }
      } catch {
        // Fall through to try the default path
      }
    }
  }

  // Try default log path
  const response = await client.get(
    `/project/${projectId}/output/output.log`,
    'text/plain'
  );

  if (!response.ok) {
    // Try compile endpoint to get logs
    const compileResponse = await client.post(`/project/${projectId}/compile`, {
      check: 'silent',
      draft: false,
      incrementalCompilesEnabled: false,
      stopOnFirstError: false,
    });

    if (compileResponse.ok) {
      const data = await compileResponse.json() as CompileResult;
      const logFile = data.outputFiles?.find(
        (f) => f.path === 'output.log' || f.type === 'log'
      );
      if (logFile?.url) {
        const logResponse = await client.get(logFile.url, 'text/plain');
        if (logResponse.ok) {
          const raw = await logResponse.text();
          return { raw, entries: parseCompileLog(raw) };
        }
      }
    }

    return {
      raw: 'No compilation log available. Please compile the project first.',
      entries: [],
    };
  }

  const raw = await response.text();
  return { raw, entries: parseCompileLog(raw) };
}

/**
 * Download the compiled PDF from a project's most recent build.
 */
export async function downloadCompiledPdf(
  client: CSTCloudClient,
  projectId: string,
  compileResult?: CompileResult,
): Promise<Buffer> {
  const candidateUrls: string[] = [];

  if (compileResult?.outputFiles) {
    const pdfFile = compileResult.outputFiles.find(
      (f) => f.path === 'output.pdf' || f.type === 'pdf' || f.path.endsWith('.pdf'),
    );
    if (pdfFile?.url) {
      if (pdfFile.url.startsWith('http')) {
        try {
          const parsed = new URL(pdfFile.url);
          candidateUrls.push(parsed.pathname + parsed.search);
        } catch {
          candidateUrls.push(pdfFile.url);
        }
      } else {
        candidateUrls.push(
          pdfFile.url.startsWith('/') ? pdfFile.url : `/project/${encodeURIComponent(projectId)}/output/${pdfFile.url}`,
        );
      }
    }
  }

  candidateUrls.push(`/project/${encodeURIComponent(projectId)}/output/output.pdf`);

  let lastError: Error | null = null;
  for (const url of candidateUrls) {
    try {
      const buf = await client.downloadBuffer(url);
      if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
        return buf;
      }
      lastError = new Error(`Response from ${url} is not a valid PDF (${buf.length} bytes).`);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw new Error(
    `Failed to download compiled PDF for project ${projectId}. ` +
    'Please ensure compile_project succeeded first.' +
    (lastError ? ` Last error: ${lastError.message}` : ''),
  );
}

// ─── Internal helpers ───

function findFileAndLine(
  lines: string[],
  errorIndex: number
): { file?: string; line?: number } | undefined {
  // Look at surrounding lines for "l.123" pattern
  for (let j = errorIndex; j < Math.min(errorIndex + 5, lines.length); j++) {
    const lineMatch = lines[j].match(/^l\.(\d+)\s/);
    if (lineMatch) {
      return {
        file: extractFileFromContext(lines, errorIndex),
        line: parseInt(lineMatch[1], 10),
      };
    }
  }
  return { file: extractFileFromContext(lines, errorIndex) };
}

function extractFileFromContext(lines: string[], index: number): string | undefined {
  // Look backwards for the most recent file reference "(.../filename.tex"
  for (let j = index; j >= Math.max(0, index - 20); j--) {
    const fileMatch = lines[j].match(/\(([^\s()]*\.(?:tex|sty|cls|bib|bbl))/);
    if (fileMatch) return fileMatch[1];
  }
  return undefined;
}

function collectRawBlock(lines: string[], startIndex: number): string {
  const block: string[] = [];
  for (let j = startIndex; j < Math.min(startIndex + 5, lines.length); j++) {
    block.push(lines[j]);
    if (lines[j].trim() === '') break;
  }
  return block.join('\n');
}
