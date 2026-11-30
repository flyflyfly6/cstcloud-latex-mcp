/**
 * Ignore rules and file-type classification for CSTCloud bidirectional sync.
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_IGNORE_PATTERNS = [
  '.git',
  '.vscode',
  '.idea',
  'node_modules',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '.cstcloudignore',
  '*.conflict-*',
  '*.aux',
  '*.log',
  '*.synctex.gz',
  '*.fls',
  '*.fdb_latexmk',
  '*.out',
  '*.toc',
  '*.lof',
  '*.lot',
  '*.bbl',
  '*.blg',
  '*.bcf',
  '*.run.xml',
  '*.nav',
  '*.snm',
  '*.vrb',
  '*.xdv',
  '*.dvi',
  '*.idx',
  '*.ind',
  '*.ilg',
  '*.swp',
  '*.swo',
  '*~',
  '.#*',
  '*.tmp',
  '*.bak',
];

const TEXT_EXTENSIONS = new Set([
  '.tex', '.bib', '.cls', '.sty', '.bst', '.def', '.cfg', '.ltx',
  '.dtx', '.ins', '.txt', '.md', '.json', '.yaml', '.yml', '.csv',
  '.tsv', '.py', '.sh', '.rnw', '.tikz', '.svg', '.xml', '.html',
  '.css', '.js', '.ts', '.toml', '.ini', '.conf',
]);

const TEXT_FILENAMES = new Set([
  'makefile', 'latexmkrc', '.latexmkrc', '.gitignore', 'readme', 'license',
]);

interface CompiledRule {
  regex: RegExp;
  dirOnly: boolean;
  matchFullPath: boolean;
}

function globToRegex(pattern: string): RegExp {
  let regexStr = '^';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
          continue;
        }
        regexStr += '.*';
        i += 2;
        continue;
      }
      regexStr += '[^/]*';
    } else if (ch === '?') {
      regexStr += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      regexStr += '\\' + ch;
    } else {
      regexStr += ch;
    }
    i++;
  }
  regexStr += '$';
  return new RegExp(regexStr);
}

function compileRule(rawPattern: string): CompiledRule | null {
  let pattern = rawPattern.trim();
  if (!pattern || pattern.startsWith('#')) return null;

  const dirOnly = pattern.endsWith('/');
  if (dirOnly) {
    pattern = pattern.slice(0, -1);
  }
  if (pattern.startsWith('/')) {
    pattern = pattern.slice(1);
  }
  if (!pattern) return null;

  const matchFullPath = pattern.includes('/');
  return {
    regex: globToRegex(pattern),
    dirOnly,
    matchFullPath,
  };
}

export class IgnoreMatcher {
  private readonly rules: CompiledRule[];

  constructor(localDir: string) {
    const patterns = [...DEFAULT_IGNORE_PATTERNS];
    const ignoreFile = path.join(localDir, '.cstcloudignore');
    if (fs.existsSync(ignoreFile)) {
      try {
        const content = fs.readFileSync(ignoreFile, 'utf-8');
        for (const line of content.split(/\r?\n/)) {
          patterns.push(line);
        }
      } catch {
        // Ignore unreadable .cstcloudignore
      }
    }

    this.rules = patterns
      .map(compileRule)
      .filter((r): r is CompiledRule => r !== null);
  }

  /**
   * Check whether a relative POSIX path should be ignored.
   */
  isIgnored(relPath: string, isDirectory: boolean = false): boolean {
    const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!normalized) return false;

    const segments = normalized.split('/');
    for (const rule of this.rules) {
      if (rule.dirOnly && !isDirectory) {
        // Still ignore files inside an ignored directory
        const parentSegments = segments.slice(0, -1);
        if (parentSegments.some((seg) => rule.regex.test(seg))) {
          return true;
        }
        continue;
      }

      if (rule.matchFullPath) {
        if (rule.regex.test(normalized)) return true;
      } else {
        // Match against any path segment (so `.git` ignores `.git/config` too)
        if (segments.some((seg) => rule.regex.test(seg))) return true;
      }
    }

    return false;
  }
}

/**
 * Determine if a local file should be created as an Overleaf text `doc`
 * rather than uploaded as a binary `file`.
 */
export function isTextDocument(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  if (TEXT_FILENAMES.has(base)) return true;
  const ext = path.extname(base);
  return TEXT_EXTENSIONS.has(ext);
}
