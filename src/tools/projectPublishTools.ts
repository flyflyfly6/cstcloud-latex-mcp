/**
 * MCP Tools for creating CSTCloud projects, uploading local LaTeX files/directories,
 * updating project settings (rootDoc / compiler), and downloading/comparing compiled PDFs.
 */

import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { CSTCloudClient } from '../api/client.js';
import { downloadCompiledPdf } from '../api/compile.js';
import {
  createProject,
  flattenFileTree,
  getProjectFileTree,
  updateProjectSettings,
} from '../api/projects.js';
import type { CompileResult } from '../types/index.js';
import { comparePdfs, inspectPdf } from '../upload/pdfCompare.js';
import { uploadDirectory, uploadSingleFile } from '../upload/uploader.js';

// ── 1. create_project ──

export const CREATE_PROJECT_TOOL = {
  name: 'create_project',
  description:
    'Create a new LaTeX project on CSTCloud (latex.cstcloud.cn). ' +
    'Returns the new project ID, name, and web URL. ' +
    'Use upload_directory afterwards to upload local LaTeX source files and assets.',
  schema: {
    name: z.string().min(1).describe('Name of the new LaTeX project'),
    template: z
      .string()
      .optional()
      .describe('Overleaf template type (default: "none" for a blank/default project)'),
  },
};

export async function handleCreateProject(
  client: CSTCloudClient,
  args: { name: string; template?: string },
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const result = await createProject(client, args.name, args.template ?? 'none');
  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify(result, null, 2),
    }],
  };
}

// ── 2. upload_file ──

export const UPLOAD_FILE_TOOL = {
  name: 'upload_file',
  description:
    'Upload a single local file (text source like .tex/.bib/.cls/.sty or binary asset like .pdf/.png/.eps) ' +
    'to a CSTCloud LaTeX project. Automatically creates missing parent folders and updates existing files in place.',
  schema: {
    project_id: z.string().describe('The target CSTCloud project ID'),
    local_path: z.string().describe('Absolute or relative path to the local file'),
    remote_path: z
      .string()
      .optional()
      .describe('Destination POSIX path inside the project (default: local file name)'),
  },
};

export async function handleUploadFile(
  client: CSTCloudClient,
  args: { project_id: string; local_path: string; remote_path?: string },
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const result = await uploadSingleFile(
    client,
    args.project_id,
    args.local_path,
    args.remote_path,
  );
  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify(result, null, 2),
    }],
  };
}

// ── 3. upload_directory ──

export const UPLOAD_DIRECTORY_TOOL = {
  name: 'upload_directory',
  description:
    'Idempotently upload a local LaTeX project directory to a CSTCloud project. ' +
    'Honors IgnoreMatcher (.cstcloudignore + built-in build-artifact exclusions), ' +
    'auto-excludes the compiled output PDF matching the root document (while keeping figure PDFs), ' +
    'auto-detects rootDoc and compiler, applies project settings, and optionally removes a default placeholder main.tex. ' +
    'Set dry_run=true to preview the upload/skip/remove plan before modifying the cloud project.',
  schema: {
    project_id: z.string().describe('The target CSTCloud project ID'),
    local_dir: z.string().describe('Path to the local LaTeX project directory'),
    root_doc: z
      .string()
      .optional()
      .describe('Explicit main .tex relative path (auto-detected if omitted)'),
    compiler: z
      .enum(['pdflatex', 'xelatex', 'lualatex', 'latex'])
      .optional()
      .describe('Override LaTeX compiler setting (auto-detected from magic comment / .latexmkrc / CJK packages if omitted)'),
    deps_only: z
      .boolean()
      .optional()
      .describe('If true, upload only files referenced by local .fls recorder or LaTeX source commands (default: false)'),
    include_bbl: z
      .boolean()
      .optional()
      .describe('If true, include .bbl files in the upload (default: false)'),
    remove_default_main: z
      .boolean()
      .optional()
      .describe('If true (default), remove cloud placeholder main.tex when local project uses a different root doc'),
    apply_detected_settings: z
      .boolean()
      .optional()
      .describe('If true (default), apply detected rootDoc and compiler settings to the CSTCloud project'),
    dry_run: z
      .boolean()
      .optional()
      .describe('If true, preview what would be created, updated, skipped, or removed without making changes'),
  },
};

export async function handleUploadDirectory(
  client: CSTCloudClient,
  args: {
    project_id: string;
    local_dir: string;
    root_doc?: string;
    compiler?: 'pdflatex' | 'xelatex' | 'lualatex' | 'latex';
    deps_only?: boolean;
    include_bbl?: boolean;
    remove_default_main?: boolean;
    apply_detected_settings?: boolean;
    dry_run?: boolean;
  },
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const result = await uploadDirectory(client, args.project_id, args.local_dir, {
    rootDoc: args.root_doc,
    compiler: args.compiler,
    depsOnly: args.deps_only,
    includeBbl: args.include_bbl,
    removeDefaultMain: args.remove_default_main,
    applyDetectedSettings: args.apply_detected_settings,
    dryRun: args.dry_run,
  });

  const summary = {
    projectId: result.projectId,
    localDir: result.localDir,
    dryRun: result.dryRun,
    dependencySource: result.dependencySource,
    detectedRootDoc: result.detectedRootDoc,
    detectedCompiler: result.detectedCompiler,
    appliedSettings: result.appliedSettings,
    counts: {
      created: result.created.length,
      updated: result.updated.length,
      skipped: result.skipped.length,
      removed: result.removed.length,
      errors: result.errors.length,
    },
    created: result.created,
    updated: result.updated,
    removed: result.removed,
    skipped: result.skipped,
    errors: result.errors,
  };

  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify(summary, null, 2),
    }],
  };
}

// ── 4. set_project_settings ──

export const SET_PROJECT_SETTINGS_TOOL = {
  name: 'set_project_settings',
  description:
    'Update CSTCloud project settings such as the main root document (by relative path or doc ID) ' +
    'and the LaTeX compiler (pdflatex, xelatex, lualatex, latex).',
  schema: {
    project_id: z.string().describe('The CSTCloud project ID'),
    root_doc: z
      .string()
      .optional()
      .describe('Main document relative path (e.g. "Template.tex") or document ID'),
    compiler: z
      .enum(['pdflatex', 'xelatex', 'lualatex', 'latex'])
      .optional()
      .describe('LaTeX compiler to configure for the project'),
  },
};

export async function handleSetProjectSettings(
  client: CSTCloudClient,
  args: {
    project_id: string;
    root_doc?: string;
    compiler?: 'pdflatex' | 'xelatex' | 'lualatex' | 'latex';
  },
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  let rootDocId: string | undefined;

  if (args.root_doc) {
    // Check if it looks like a 24-hex Mongo ObjectId
    if (/^[a-f0-9]{24}$/i.test(args.root_doc)) {
      rootDocId = args.root_doc;
    } else {
      const target = args.root_doc.replace(/\\/g, '/').replace(/^\/+/, '');
      const tree = await getProjectFileTree(client, args.project_id);
      const flat = flattenFileTree(tree);
      const match = flat.find((f) => f.type === 'doc' && f.path === target);
      if (!match) {
        throw new Error(`Root document "${args.root_doc}" not found in project ${args.project_id}.`);
      }
      rootDocId = match.id;
    }
  }

  const res = await updateProjectSettings(client, args.project_id, {
    rootDocId,
    compiler: args.compiler,
  });

  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({ projectId: args.project_id, updated: res.updated }, null, 2),
    }],
  };
}

// ── 5. download_pdf ──

export const DOWNLOAD_PDF_TOOL = {
  name: 'download_pdf',
  description:
    'Download the most recently compiled PDF from a CSTCloud project to a local path. ' +
    'Optionally compares page count, file size, and (when pdftotext is installed) extracted text against a local reference PDF.',
  schema: {
    project_id: z.string().describe('The CSTCloud project ID'),
    output_path: z
      .string()
      .describe('Local file path where the downloaded PDF should be saved (recommended: .cstcloud-output.pdf to avoid overwriting local build)'),
    compare_with: z
      .string()
      .optional()
      .describe('Optional path to a locally compiled PDF to compare against for consistency verification'),
  },
};

export async function handleDownloadPdf(
  client: CSTCloudClient,
  args: { project_id: string; output_path: string; compare_with?: string },
  compileCache: Map<string, unknown>,
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const cachedResult = compileCache.get(args.project_id) as CompileResult | undefined;
  const pdfBuffer = await downloadCompiledPdf(client, args.project_id, cachedResult);

  const absOut = path.resolve(args.output_path);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  fs.writeFileSync(absOut, pdfBuffer);

  const cloudInfo = inspectPdf(absOut);
  const payload: Record<string, unknown> = {
    savedTo: absOut,
    cloudPdf: cloudInfo,
  };

  if (args.compare_with) {
    const absLocal = path.resolve(args.compare_with);
    if (!fs.existsSync(absLocal)) {
      payload.comparisonWarning = `Reference local PDF not found: ${absLocal}`;
    } else {
      payload.comparison = comparePdfs(absOut, absLocal);
    }
  }

  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify(payload, null, 2),
    }],
  };
}
