#!/usr/bin/env node

/**
 * cstcloud-latex-mcp — MCP Server for CSTCloud LaTeX
 *
 * Enables any MCP-compatible IDE (VS Code, Cursor, Antigravity, etc.)
 * to read, write, and compile LaTeX projects on latex.cstcloud.cn.
 *
 * Usage:
 *   CSTCLOUD_COOKIE="your-cookie" npx cstcloud-latex-mcp
 *
 * Or in MCP client configuration:
 *   {
 *     "mcpServers": {
 *       "cstcloud-latex": {
 *         "command": "npx",
 *         "args": ["cstcloud-latex-mcp"],
 *         "env": { "CSTCLOUD_COOKIE": "your-cookie-value" }
 *       }
 *     }
 *   }
 */

import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { initAuth, saveAuthConfig } from './auth/cookie.js';
import { CSTCloudClient } from './api/client.js';
import { BidirectionalSyncEngine } from './sync/engine.js';
import { ensureIdeAutoSyncTask } from './sync/ideTask.js';
import { syncManager } from './sync/manager.js';

import { handleConfigureAuth, CONFIGURE_AUTH_TOOL } from './tools/authTool.js';

import { handleListProjects, LIST_PROJECTS_TOOL } from './tools/listProjects.js';
import { handleGetProjectFiles, GET_PROJECT_FILES_TOOL } from './tools/getProjectFiles.js';
import { handleReadFile, READ_FILE_TOOL } from './tools/readFile.js';
import { handleWriteFile, WRITE_FILE_TOOL } from './tools/writeFile.js';
import { handleCompileProject, COMPILE_PROJECT_TOOL } from './tools/compileProject.js';
import { handleGetCompileLog, GET_COMPILE_LOG_TOOL } from './tools/getCompileLog.js';
import {
  GET_SYNC_DIR_TOOL,
  handleGetSyncDir,
  handleSetSyncDir,
  handleStartSync,
  handleStopSync,
  handleSyncStatus,
  SET_SYNC_DIR_TOOL,
  START_SYNC_TOOL,
  STOP_SYNC_TOOL,
  SYNC_STATUS_TOOL,
} from './tools/syncTools.js';
import {
  CREATE_PROJECT_TOOL,
  DOWNLOAD_PDF_TOOL,
  handleCreateProject,
  handleDownloadPdf,
  handleSetProjectSettings,
  handleUploadDirectory,
  handleUploadFile,
  SET_PROJECT_SETTINGS_TOOL,
  UPLOAD_DIRECTORY_TOOL,
  UPLOAD_FILE_TOOL,
} from './tools/projectPublishTools.js';

// Cache for compile results (keyed by project ID)
const compileCache = new Map<string, unknown>();

async function main() {
  // ── Initialize authentication ──
  let auth;
  try {
    auth = await initAuth();
  } catch (error) {
    // If auth fails at startup, we still start the server
    // but tools will return helpful error messages
    console.error(`[cstcloud-latex-mcp] Auth warning: ${(error as Error).message}`);
    console.error('[cstcloud-latex-mcp] Starting server anyway; tools will attempt re-auth.');
    auth = null;
  }

  // ── Create MCP Server ──
  const server = new McpServer({
    name: 'cstcloud-latex-mcp',
    version: '0.2.0',
  });

  /**
   * Helper to get or create an authenticated client.
   * Lazily initializes auth if it wasn't available at startup.
   */
  let client: CSTCloudClient | null = auth ? new CSTCloudClient(auth) : null;

  async function getClient(): Promise<CSTCloudClient> {
    if (client) return client;
    const newAuth = await initAuth();
    client = new CSTCloudClient(newAuth);
    return client;
  }

  /**
   * Wrapper to handle errors consistently across all tools.
   */
  async function withErrorHandling<T>(
    fn: () => Promise<T>,
  ): Promise<T | { content: Array<{ type: 'text'; text: string }>; isError: true }> {
    try {
      return await fn();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [{ type: 'text' as const, text: `❌ Error: ${message}` }],
        isError: true,
      };
    }
  }

  // ── Register Tools ──

  // 1. list_projects
  server.tool(
    LIST_PROJECTS_TOOL.name,
    LIST_PROJECTS_TOOL.description,
    LIST_PROJECTS_TOOL.schema,
    async () => withErrorHandling(async () => {
      const c = await getClient();
      return handleListProjects(c);
    }),
  );

  // 2. get_project_files
  server.tool(
    GET_PROJECT_FILES_TOOL.name,
    GET_PROJECT_FILES_TOOL.description,
    GET_PROJECT_FILES_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleGetProjectFiles(c, args);
    }),
  );

  // 3. read_file
  server.tool(
    READ_FILE_TOOL.name,
    READ_FILE_TOOL.description,
    READ_FILE_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleReadFile(c, args);
    }),
  );

  // 4. write_file
  server.tool(
    WRITE_FILE_TOOL.name,
    WRITE_FILE_TOOL.description,
    WRITE_FILE_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleWriteFile(c, args);
    }),
  );

  // 5. compile_project
  server.tool(
    COMPILE_PROJECT_TOOL.name,
    COMPILE_PROJECT_TOOL.description,
    COMPILE_PROJECT_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleCompileProject(c, args, compileCache);
    }),
  );

  // 6. get_compile_log
  server.tool(
    GET_COMPILE_LOG_TOOL.name,
    GET_COMPILE_LOG_TOOL.description,
    GET_COMPILE_LOG_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleGetCompileLog(c, args, compileCache);
    }),
  );

  // 7. start_sync
  server.tool(
    START_SYNC_TOOL.name,
    START_SYNC_TOOL.description,
    START_SYNC_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleStartSync(c, args);
    }),
  );

  // 8. stop_sync
  server.tool(
    STOP_SYNC_TOOL.name,
    STOP_SYNC_TOOL.description,
    STOP_SYNC_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      return handleStopSync(args);
    }),
  );

  // 9. sync_status
  server.tool(
    SYNC_STATUS_TOOL.name,
    SYNC_STATUS_TOOL.description,
    SYNC_STATUS_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      return handleSyncStatus(args);
    }),
  );

  // 10. configure_auth
  server.tool(
    CONFIGURE_AUTH_TOOL.name,
    CONFIGURE_AUTH_TOOL.description,
    CONFIGURE_AUTH_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      return handleConfigureAuth(args, (newClient) => {
        client = newClient;
      });
    }),
  );

  // 11. create_project
  server.tool(
    CREATE_PROJECT_TOOL.name,
    CREATE_PROJECT_TOOL.description,
    CREATE_PROJECT_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleCreateProject(c, args);
    }),
  );

  // 12. upload_file
  server.tool(
    UPLOAD_FILE_TOOL.name,
    UPLOAD_FILE_TOOL.description,
    UPLOAD_FILE_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleUploadFile(c, args);
    }),
  );

  // 13. upload_directory
  server.tool(
    UPLOAD_DIRECTORY_TOOL.name,
    UPLOAD_DIRECTORY_TOOL.description,
    UPLOAD_DIRECTORY_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleUploadDirectory(c, args);
    }),
  );

  // 14. set_project_settings
  server.tool(
    SET_PROJECT_SETTINGS_TOOL.name,
    SET_PROJECT_SETTINGS_TOOL.description,
    SET_PROJECT_SETTINGS_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleSetProjectSettings(c, args);
    }),
  );

  // 15. download_pdf
  server.tool(
    DOWNLOAD_PDF_TOOL.name,
    DOWNLOAD_PDF_TOOL.description,
    DOWNLOAD_PDF_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      const c = await getClient();
      return handleDownloadPdf(c, args, compileCache);
    }),
  );

  // 16. set_sync_dir
  server.tool(
    SET_SYNC_DIR_TOOL.name,
    SET_SYNC_DIR_TOOL.description,
    SET_SYNC_DIR_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      return handleSetSyncDir(args);
    }),
  );

  // 17. get_sync_dir
  server.tool(
    GET_SYNC_DIR_TOOL.name,
    GET_SYNC_DIR_TOOL.description,
    GET_SYNC_DIR_TOOL.schema,
    async (args) => withErrorHandling(async () => {
      return handleGetSyncDir(args);
    }),
  );

  process.on('SIGINT', () => {
    syncManager.stopAll();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    syncManager.stopAll();
    process.exit(0);
  });

  // ── Start the server ──
  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error('[cstcloud-latex-mcp] Server started successfully');
  console.error('[cstcloud-latex-mcp] Registered tools: list_projects, get_project_files, read_file, write_file, compile_project, get_compile_log, start_sync, stop_sync, sync_status, set_sync_dir, get_sync_dir, configure_auth, create_project, upload_file, upload_directory, set_project_settings, download_pdf');
}

async function runCliSync(args: string[]): Promise<void> {
  const once = args.includes('--once');
  const noIdeTask = args.includes('--no-ide-task');
  const positional = args.filter((a) => !a.startsWith('-'));
  const projectId = positional[0];
  if (!projectId) {
    console.error('Usage: cstcloud-latex-mcp sync <projectId> [localDir] [--once] [--no-ide-task]');
    process.exit(1);
  }

  const localDir = path.resolve(positional[1] || `./cstcloud-${projectId}`);
  const auth = await initAuth();
  const client = new CSTCloudClient(auth);
  const engine = new BidirectionalSyncEngine(client, projectId, localDir, (msg) => {
    console.log(msg);
  });

  if (!noIdeTask) {
    ensureIdeAutoSyncTask(localDir, projectId);
  }

  if (once) {
    const status = await engine.syncOnce();
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  await engine.start();
  console.log(`Syncing project ${projectId} <-> ${localDir}. Press Ctrl+C to stop.`);

  const shutdown = () => {
    engine.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function runCliAuth(args: string[]): Promise<void> {
  const cookie = args[0] || process.env.CSTCLOUD_COOKIE;
  const baseUrl = args[1] || process.env.CSTCLOUD_BASE_URL;
  if (!cookie) {
    console.error('Usage: cstcloud-latex-mcp auth "<overleaf.sid-cookie>" [baseUrl]');
    process.exit(1);
  }
  const configPath = saveAuthConfig(cookie, baseUrl);
  process.env.CSTCLOUD_COOKIE = cookie;
  const auth = await initAuth(baseUrl);
  console.log(`Authentication verified for ${auth.baseUrl} and saved to ${configPath}`);
}

const cliArgs = process.argv.slice(2);
if (cliArgs[0] === 'sync') {
  runCliSync(cliArgs.slice(1)).catch((error) => {
    console.error('[cstcloud-latex-sync] Fatal error:', error);
    process.exit(1);
  });
} else if (cliArgs[0] === 'auth') {
  runCliAuth(cliArgs.slice(1)).catch((error) => {
    console.error('[cstcloud-latex-auth] Fatal error:', error);
    process.exit(1);
  });
} else {
  main().catch((error) => {
    console.error('[cstcloud-latex-mcp] Fatal error:', error);
    process.exit(1);
  });
}
