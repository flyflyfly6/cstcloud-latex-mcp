/**
 * Type definitions for cstcloud-latex-mcp
 */

/** A LaTeX project on CSTCloud */
export interface Project {
  id: string;
  name: string;
  lastUpdated: string;
  owner?: {
    _id?: string;
    id?: string;
    first_name?: string;
    last_name?: string;
    firstName?: string;
    lastName?: string;
    email?: string;
  };
  accessLevel?: string;
  source?: string;
  archived?: boolean;
  trashed?: boolean;
}

/** A node in the project file tree */
export interface FileTreeItem {
  _id: string;
  name: string;
  type: 'file' | 'doc' | 'folder';
  /** Only present for folders */
  folders?: FileTreeItem[];
  /** Only present for folders — contained documents */
  docs?: FileTreeItem[];
  /** Only present for folders — contained binary files */
  fileRefs?: FileTreeItem[];
  /** Computed full path within the project */
  path?: string;
  /** linkedFileData if it's a linked file */
  linkedFileData?: unknown;
  /** created timestamp */
  created?: string;
}

/** Flattened file entry with its full path */
export interface FlatFileEntry {
  id: string;
  name: string;
  type: 'doc' | 'file';
  path: string;
}

/** Document content returned by the server */
export interface DocumentContent {
  lines: string[];
  version: number;
  pathname?: string;
  ranges?: unknown;
}

/** Result of a compilation request */
export interface CompileResult {
  status: 'success' | 'failure' | 'error' | 'timedout' | 'autocompile-backoff';
  compileGroup?: string;
  outputFiles: OutputFile[];
  stats?: Record<string, unknown>;
}

/** An output file from compilation */
export interface OutputFile {
  path: string;
  url: string;
  type: string;
  build: string;
}

/** Parsed compile log entry */
export interface CompileLogEntry {
  level: 'error' | 'warning' | 'info' | 'typesetting';
  message: string;
  file?: string;
  line?: number;
  raw: string;
}

/** Authentication state */
export interface AuthState {
  cookie: string;
  csrfToken: string;
  baseUrl: string;
}
