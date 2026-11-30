/**
 * MCP tool to configure and persist CSTCloud authentication credentials.
 */

import { z } from 'zod';
import { initAuth, saveAuthConfig } from '../auth/cookie.js';
import { CSTCloudClient } from '../api/client.js';

export const CONFIGURE_AUTH_TOOL = {
  name: 'configure_auth',
  description:
    'Save and verify your CSTCloud LaTeX session cookie (overleaf.sid) to ~/.cstcloud-sync/config.json ' +
    'so all CSTCloud tools and bidirectional sync work without editing mcp_config.json.',
  schema: {
    cookie: z
      .string()
      .describe('Your overleaf.sid cookie value (or full Cookie header) from latex.cstcloud.cn'),
    base_url: z
      .string()
      .optional()
      .describe('Optional CSTCloud server URL (defaults to https://latex.cstcloud.cn)'),
  },
};

export async function handleConfigureAuth(
  args: { cookie: string; base_url?: string },
  onAuthenticated: (client: CSTCloudClient) => void,
) {
  const configPath = saveAuthConfig(args.cookie, args.base_url);
  process.env.CSTCLOUD_COOKIE = args.cookie.trim();
  if (args.base_url) {
    process.env.CSTCLOUD_BASE_URL = args.base_url.trim();
  }
  const auth = await initAuth(args.base_url);
  const client = new CSTCloudClient(auth);
  onAuthenticated(client);

  return {
    content: [
      {
        type: 'text' as const,
        text: `✅ CSTCloud authentication verified and saved to ${configPath} (server: ${auth.baseUrl}).`,
      },
    ],
  };
}
