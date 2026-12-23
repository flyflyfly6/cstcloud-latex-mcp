import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

import { parseCompileLog } from '../../src/api/compile.js';
import { detectCompiler, detectRootDoc, type LaTeXCompiler } from '../../src/upload/scanner.js';

let compiling = false;
let pendingCompileDoc: vscode.TextDocument | null = null;

function stripComments(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line) => {
      let out = '';
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\' && i + 1 < line.length) {
          out += line[i] + line[i + 1];
          i++;
          continue;
        }
        if (line[i] === '%') break;
        out += line[i];
      }
      return out;
    })
    .join('\n');
}

function resolveProjectRoot(activeFilePath: string): string {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(activeFilePath));
  if (folder) return folder.uri.fsPath;
  return path.dirname(activeFilePath);
}

function listTexFilesRelative(rootDir: string): string[] {
  const results: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.tex')) {
        results.push(rel);
      }
    }
  };
  walk(rootDir, '');
  return results;
}

function resolveTargetTex(activeFilePath: string): { projectDir: string; rootTexRel: string } {
  const projectDir = resolveProjectRoot(activeFilePath);
  const activeRel = path.relative(projectDir, activeFilePath).replace(/\\/g, '/');

  // If the currently open .tex file contains an uncommented \documentclass, compile it directly
  try {
    const content = fs.readFileSync(activeFilePath, 'utf-8');
    if (/\\documentclass\b/.test(stripComments(content))) {
      return { projectDir, rootTexRel: activeRel };
    }
  } catch {
    // Fall back to project root detection
  }

  const texFiles = listTexFilesRelative(projectDir);
  const detected = detectRootDoc(projectDir, texFiles);
  return { projectDir, rootTexRel: detected || activeRel };
}

function resolveCompiler(projectDir: string, rootTexRel: string): LaTeXCompiler {
  const config = vscode.workspace.getConfiguration('cstcloudLatex.localCompile');
  const configured = config.get<string>('compiler', 'auto');
  if (configured === 'pdflatex' || configured === 'xelatex' || configured === 'lualatex' || configured === 'latex') {
    return configured;
  }
  return detectCompiler(projectDir, rootTexRel) || 'pdflatex';
}

function isPdfAlreadyOpen(pdfPath: string): boolean {
  const normalizedTarget = path.resolve(pdfPath).toLowerCase();
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input as { uri?: vscode.Uri } | undefined;
      if (input?.uri && path.resolve(input.uri.fsPath).toLowerCase() === normalizedTarget) {
        return true;
      }
    }
  }
  return false;
}

async function openPdfInSplit(pdfPath: string): Promise<void> {
  if (isPdfAlreadyOpen(pdfPath)) {
    return;
  }
  const pdfUri = vscode.Uri.file(pdfPath);
  await vscode.commands.executeCommand('vscode.open', pdfUri, {
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: true,
    preview: false,
  });
}

function buildLatexmkArgs(compiler: LaTeXCompiler, rootTexRel: string): string[] {
  const engineFlag =
    compiler === 'xelatex'
      ? '-xelatex'
      : compiler === 'lualatex'
        ? '-lualatex'
        : '-pdf';

  return [
    engineFlag,
    '-interaction=nonstopmode',
    '-file-line-error',
    '-synctex=1',
    rootTexRel,
  ];
}

export async function runLocalCompile(
  outputChannel: vscode.OutputChannel,
  targetDoc?: vscode.TextDocument,
  options?: { isAutoSave?: boolean },
): Promise<void> {
  const doc = targetDoc ?? vscode.window.activeTextEditor?.document;
  if (!doc || !doc.fileName.toLowerCase().endsWith('.tex')) {
    if (!options?.isAutoSave) {
      void vscode.window.showWarningMessage('请先打开一个 .tex 文件再执行本地编译。');
    }
    return;
  }

  if (compiling) {
    if (options?.isAutoSave) {
      pendingCompileDoc = doc;
    } else {
      void vscode.window.showInformationMessage('本地编译正在进行中，请稍候...');
    }
    return;
  }

  // Auto-save dirty .tex files before manual compilation
  if (!options?.isAutoSave) {
    for (const openDoc of vscode.workspace.textDocuments) {
      if (openDoc.isDirty && openDoc.fileName.toLowerCase().endsWith('.tex')) {
        await openDoc.save();
      }
    }
  }

  const { projectDir, rootTexRel } = resolveTargetTex(doc.fileName);
  const compiler = resolveCompiler(projectDir, rootTexRel);
  const latexmkPath = vscode.workspace
    .getConfiguration('cstcloudLatex.localCompile')
    .get<string>('latexmkPath', 'latexmk');

  const args = buildLatexmkArgs(compiler, rootTexRel);
  const pdfPath = path.join(projectDir, rootTexRel.replace(/\.tex$/i, '.pdf'));
  const logPath = path.join(projectDir, rootTexRel.replace(/\.tex$/i, '.log'));
  const prevPdfMtimeMs = fs.existsSync(pdfPath) ? fs.statSync(pdfPath).mtimeMs : 0;

  compiling = true;
  outputChannel.appendLine(
    `[Local Compile] Running: ${latexmkPath} ${args.join(' ')} (cwd: ${projectDir})`,
  );

  try {
    const exitCode = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `本地编译中 (${compiler}): ${rootTexRel}`,
      },
      () =>
        new Promise<number>((resolve, reject) => {
          const proc = spawn(latexmkPath, args, {
            cwd: projectDir,
            windowsHide: true,
          });

          proc.stdout.on('data', (chunk: Buffer) => {
            outputChannel.append(chunk.toString());
          });
          proc.stderr.on('data', (chunk: Buffer) => {
            outputChannel.append(chunk.toString());
          });
          proc.on('error', (err) => {
            reject(err);
          });
          proc.on('close', (code) => {
            resolve(code ?? 1);
          });
        }),
    );

    const pdfUpdated = fs.existsSync(pdfPath) && fs.statSync(pdfPath).mtimeMs > prevPdfMtimeMs;

    if (exitCode === 0 && fs.existsSync(pdfPath)) {
      outputChannel.appendLine(`[Local Compile] Success -> ${pdfPath}`);
      await openPdfInSplit(pdfPath);
      if (!options?.isAutoSave) {
        void vscode.window.showInformationMessage(`本地编译完成：${path.basename(pdfPath)}`);
      }
    } else {
      let errorSummary = `退出码 ${exitCode}`;
      if (fs.existsSync(logPath)) {
        const logText = fs.readFileSync(logPath, 'utf-8');
        const entries = parseCompileLog(logText);
        const errors = entries.filter((e) => e.level === 'error');
        if (errors.length > 0) {
          errorSummary = `${errors.length} 个错误，首个：${errors[0].message}`;
        }
      }
      if (pdfUpdated) {
        outputChannel.appendLine(`[Local Compile] Finished with errors (${errorSummary}), opening updated PDF -> ${pdfPath}`);
        await openPdfInSplit(pdfPath);
        outputChannel.show(true);
        void vscode.window.showWarningMessage(`本地编译有报错但已更新 PDF（${rootTexRel}）：${errorSummary}`);
      } else {
        outputChannel.appendLine(`[Local Compile] Failed: ${errorSummary}`);
        outputChannel.show(true);
        void vscode.window.showErrorMessage(`本地编译失败（${rootTexRel}）：${errorSummary}`);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    outputChannel.appendLine(`[Local Compile] Error spawning ${latexmkPath}: ${msg}`);
    outputChannel.show(true);
    void vscode.window.showErrorMessage(`无法启动 ${latexmkPath}：${msg}`);
  } finally {
    compiling = false;
    if (pendingCompileDoc) {
      const next = pendingCompileDoc;
      pendingCompileDoc = null;
      void runLocalCompile(outputChannel, next, { isAutoSave: true });
    }
  }
}
