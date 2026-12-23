/**
 * Local LaTeX project scanner for uploading to CSTCloud.
 *
 * - Walks the local directory honoring IgnoreMatcher (.cstcloudignore + built-in rules)
 * - Auto-detects the main LaTeX root document (containing uncommented \documentclass)
 * - Auto-detects the compiler (magic comment, .latexmkrc, or CJK packages)
 * - Excludes the root document's compiled output PDF (e.g. main.pdf) while keeping figure PDFs
 * - Optionally filters to only compilation dependencies via .fls and/or source reference parsing
 */

import fs from 'node:fs';
import path from 'node:path';
import { IgnoreMatcher, isTextDocument } from '../sync/ignore.js';

export type LaTeXCompiler = 'pdflatex' | 'xelatex' | 'lualatex' | 'latex';

export interface ScannedFile {
  /** POSIX-style relative path inside the project */
  relPath: string;
  /** Absolute local path */
  absPath: string;
  /** Whether to store as Overleaf text `doc` (true) or binary `file` (false) */
  isText: boolean;
  /** File size in bytes */
  size: number;
}

export interface SkippedFile {
  relPath: string;
  reason: string;
}

export interface ScanResult {
  localDir: string;
  files: ScannedFile[];
  skipped: SkippedFile[];
  detectedRootDoc: string | null;
  detectedCompiler: LaTeXCompiler | null;
  dependencySource: 'full_scan' | 'fls' | 'tex_parse';
}

export interface ScanOptions {
  rootDoc?: string;
  depsOnly?: boolean;
  includeBbl?: boolean;
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function stripLatexComments(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line) => {
      // Remove unescaped % comments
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

function walkAllFiles(rootDir: string, currentDir: string, out: string[]): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      // Skip common VCS/IDE dirs early for performance
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.vscode' || entry.name === '.idea') {
        continue;
      }
      walkAllFiles(rootDir, absPath, out);
    } else if (entry.isFile()) {
      out.push(absPath);
    }
  }
}

/**
 * Detect the main root .tex file in the project.
 */
export function detectRootDoc(
  localDir: string,
  texRelPaths: string[],
  explicitRootDoc?: string,
): string | null {
  if (explicitRootDoc) {
    const normalized = toPosix(explicitRootDoc).replace(/^\/+/, '');
    if (fs.existsSync(path.join(localDir, normalized))) {
      return normalized;
    }
    return normalized;
  }

  const candidates: Array<{ relPath: string; score: number }> = [];
  for (const relPath of texRelPaths) {
    const absPath = path.join(localDir, relPath);
    let content: string;
    try {
      content = fs.readFileSync(absPath, 'utf-8');
    } catch {
      continue;
    }

    const stripped = stripLatexComments(content);
    if (!/\\documentclass\b/.test(stripped)) continue;

    let score = 0;
    const base = path.basename(relPath).toLowerCase();
    const depth = relPath.split('/').length - 1;
    if (depth === 0) score += 20;
    if (base === 'main.tex') score += 15;
    else if (base === 'paper.tex' || base === 'ms.tex' || base === 'article.tex' || base === 'thesis.tex') score += 10;
    if (/\\begin\{document\}/.test(stripped)) score += 5;

    candidates.push({ relPath, score });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));
  return candidates[0].relPath;
}

/**
 * Detect the LaTeX compiler from magic comments, .latexmkrc, or CJK packages.
 */
export function detectCompiler(
  localDir: string,
  rootDocRelPath: string | null,
): LaTeXCompiler | null {
  // 1. Magic comment in root doc: % !TEX program = xelatex
  if (rootDocRelPath) {
    const rootAbs = path.join(localDir, rootDocRelPath);
    try {
      const content = fs.readFileSync(rootAbs, 'utf-8');
      const head = content.split(/\r?\n/).slice(0, 30).join('\n');
      const magic = head.match(/^%\s*!TEX\s+(?:TS-)?program\s*=\s*(\w+)/im);
      if (magic?.[1]) {
        const prog = magic[1].toLowerCase();
        if (prog === 'xelatex' || prog === 'lualatex' || prog === 'pdflatex' || prog === 'latex') {
          return prog;
        }
      }
    } catch {
      // ignore
    }
  }

  // 2. .latexmkrc / latexmkrc
  for (const name of ['.latexmkrc', 'latexmkrc']) {
    const rcPath = path.join(localDir, name);
    if (!fs.existsSync(rcPath)) continue;
    try {
      const rc = fs.readFileSync(rcPath, 'utf-8');
      if (/\$pdf_mode\s*=\s*5\b|\bxelatex\b/i.test(rc)) return 'xelatex';
      if (/\$pdf_mode\s*=\s*4\b|\blualatex\b/i.test(rc)) return 'lualatex';
      if (/\$pdf_mode\s*=\s*1\b|\bpdflatex\b/i.test(rc)) return 'pdflatex';
    } catch {
      // ignore
    }
  }

  // 3. Heuristic from root doc packages (CJK / fontspec)
  if (rootDocRelPath) {
    const rootAbs = path.join(localDir, rootDocRelPath);
    try {
      const stripped = stripLatexComments(fs.readFileSync(rootAbs, 'utf-8'));
      if (/\\usepackage(?:\[[^\]]*\])?\{[^}]*\b(?:xeCJK|ctex|fontspec|polyglossia)\b[^}]*\}/.test(stripped)
        || /\\documentclass(?:\[[^\]]*\])?\{ctex(?:art|rep|book)\}/.test(stripped)) {
        return 'xelatex';
      }
    } catch {
      // ignore
    }
  }

  return null;
}

/**
 * Parse a .fls recorder file to collect project-local INPUT files.
 */
function parseFlsDependencies(localDir: string, rootDocRelPath: string | null): Set<string> | null {
  const flsCandidates: string[] = [];
  if (rootDocRelPath) {
    const stem = rootDocRelPath.replace(/\.tex$/i, '');
    flsCandidates.push(path.join(localDir, `${stem}.fls`));
  }
  try {
    for (const entry of fs.readdirSync(localDir)) {
      if (entry.toLowerCase().endsWith('.fls')) {
        const full = path.join(localDir, entry);
        if (!flsCandidates.includes(full)) flsCandidates.push(full);
      }
    }
  } catch {
    // ignore
  }

  const flsPath = flsCandidates.find((p) => fs.existsSync(p));
  if (!flsPath) return null;

  const deps = new Set<string>();
  const resolvedRoot = path.resolve(localDir);
  const content = fs.readFileSync(flsPath, 'utf-8');

  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^INPUT\s+(.+)$/);
    if (!m) continue;
    const raw = m[1].trim();
    const abs = path.resolve(path.dirname(flsPath), raw);
    if (!abs.startsWith(resolvedRoot + path.sep) && abs !== resolvedRoot) continue;
    if (!fs.existsSync(abs)) continue;
    try {
      if (fs.statSync(abs).isFile()) {
        deps.add(toPosix(path.relative(resolvedRoot, abs)));
      }
    } catch {
      // ignore
    }
  }

  if (rootDocRelPath) {
    deps.add(rootDocRelPath);
  }
  return deps.size > 0 ? deps : null;
}

/**
 * Lightweight fallback dependency discovery by parsing LaTeX source commands.
 */
function parseTexDependencies(localDir: string, rootDocRelPath: string): Set<string> {
  const visited = new Set<string>();
  const deps = new Set<string>();
  const queue: string[] = [rootDocRelPath];

  const resolveCandidate = (baseDir: string, rawRef: string, defaultExts: string[]): string | null => {
    const trimmed = rawRef.trim();
    if (!trimmed) return null;
    const candidates = [trimmed, ...defaultExts.map((ext) => `${trimmed}${ext}`)];
    for (const cand of candidates) {
      const fromBase = path.resolve(baseDir, cand);
      const fromRoot = path.resolve(localDir, cand);
      for (const abs of [fromBase, fromRoot]) {
        if (!abs.startsWith(path.resolve(localDir) + path.sep)) continue;
        if (fs.existsSync(abs)) {
          try {
            if (fs.statSync(abs).isFile()) {
              return toPosix(path.relative(localDir, abs));
            }
          } catch {
            // ignore
          }
        }
      }
    }
    return null;
  };

  while (queue.length > 0) {
    const rel = queue.shift()!;
    if (visited.has(rel)) continue;
    visited.add(rel);
    deps.add(rel);

    const abs = path.join(localDir, rel);
    if (!rel.toLowerCase().endsWith('.tex')) continue;
    let content: string;
    try {
      content = stripLatexComments(fs.readFileSync(abs, 'utf-8'));
    } catch {
      continue;
    }

    const baseDir = path.dirname(abs);

    // \input{...}, \include{...}, \subfile{...}
    for (const m of content.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
      const found = resolveCandidate(baseDir, m[1], ['.tex']);
      if (found && !visited.has(found)) queue.push(found);
    }

    // \includegraphics[...]{...}
    for (const m of content.matchAll(/\\includegraphics(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
      const found = resolveCandidate(baseDir, m[1], ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg']);
      if (found) deps.add(found);
    }

    // \bibliography{a,b} / \addbibresource{...}
    for (const m of content.matchAll(/\\bibliography\s*\{([^}]+)\}/g)) {
      for (const part of m[1].split(',')) {
        const found = resolveCandidate(baseDir, part, ['.bib']);
        if (found) deps.add(found);
      }
    }
    for (const m of content.matchAll(/\\addbibresource(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
      const found = resolveCandidate(baseDir, m[1], ['.bib']);
      if (found) deps.add(found);
    }

    // \bibliographystyle{...}
    for (const m of content.matchAll(/\\bibliographystyle\s*\{([^}]+)\}/g)) {
      const found = resolveCandidate(baseDir, m[1], ['.bst']);
      if (found) deps.add(found);
    }

    // \documentclass[...]{...}, \usepackage[...]{...} (for local .cls / .sty)
    for (const m of content.matchAll(/\\documentclass(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
      const found = resolveCandidate(baseDir, m[1], ['.cls']);
      if (found) deps.add(found);
    }
    for (const m of content.matchAll(/\\usepackage(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
      for (const part of m[1].split(',')) {
        const found = resolveCandidate(baseDir, part, ['.sty']);
        if (found) deps.add(found);
      }
    }
  }

  return deps;
}

/**
 * Scan a local directory and prepare the list of files to upload.
 */
export function scanLocalProject(localDir: string, options: ScanOptions = {}): ScanResult {
  const resolvedDir = path.resolve(localDir);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`Local directory does not exist or is not a directory: ${resolvedDir}`);
  }

  const ignore = new IgnoreMatcher(resolvedDir);
  const allAbsFiles: string[] = [];
  walkAllFiles(resolvedDir, resolvedDir, allAbsFiles);

  const allRelFiles = allAbsFiles
    .map((abs) => ({ abs, rel: toPosix(path.relative(resolvedDir, abs)) }))
    .sort((a, b) => a.rel.localeCompare(b.rel));

  const texRelPaths = allRelFiles
    .filter((f) => f.rel.toLowerCase().endsWith('.tex'))
    .map((f) => f.rel);

  const detectedRootDoc = detectRootDoc(resolvedDir, texRelPaths, options.rootDoc);
  const detectedCompiler = detectCompiler(resolvedDir, detectedRootDoc);

  // Determine the root document's compiled output PDF path (e.g. "main.tex" -> "main.pdf")
  const rootOutputPdf = detectedRootDoc
    ? detectedRootDoc.replace(/\.tex$/i, '.pdf').toLowerCase()
    : null;

  let dependencySet: Set<string> | null = null;
  let dependencySource: ScanResult['dependencySource'] = 'full_scan';

  if (options.depsOnly) {
    const flsDeps = parseFlsDependencies(resolvedDir, detectedRootDoc);
    if (flsDeps) {
      dependencySet = flsDeps;
      dependencySource = 'fls';
    } else if (detectedRootDoc) {
      dependencySet = parseTexDependencies(resolvedDir, detectedRootDoc);
      dependencySource = 'tex_parse';
    }
  }

  const files: ScannedFile[] = [];
  const skipped: SkippedFile[] = [];

  for (const { abs, rel } of allRelFiles) {
    const isBbl = rel.toLowerCase().endsWith('.bbl');

    // Allow .bbl explicitly when includeBbl is true
    if (isBbl && options.includeBbl) {
      const size = fs.statSync(abs).size;
      files.push({ relPath: rel, absPath: abs, isText: true, size });
      continue;
    }

    if (ignore.isIgnored(rel, false)) {
      skipped.push({ relPath: rel, reason: 'ignored by ignore rules' });
      continue;
    }

    if (rootOutputPdf && rel.toLowerCase() === rootOutputPdf) {
      skipped.push({ relPath: rel, reason: 'compiled output PDF matching root document' });
      continue;
    }

    if (dependencySet && !dependencySet.has(rel)) {
      skipped.push({ relPath: rel, reason: `not listed in ${dependencySource} dependencies` });
      continue;
    }

    const size = fs.statSync(abs).size;
    files.push({
      relPath: rel,
      absPath: abs,
      isText: isTextDocument(rel),
      size,
    });
  }

  return {
    localDir: resolvedDir,
    files,
    skipped,
    detectedRootDoc,
    detectedCompiler,
    dependencySource,
  };
}
