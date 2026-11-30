/**
 * Authentication module for CSTCloud LaTeX
 *
 * Handles Cookie-based authentication and CSRF token extraction.
 * Users obtain the `overleaf.sid` cookie by logging into latex.cstcloud.cn
 * in their browser and copying it from DevTools.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load as cheerioLoad } from 'cheerio';
import type { AuthState } from '../types/index.js';

const DEFAULT_BASE_URL = 'https://latex.cstcloud.cn';

export interface StoredAuthConfig {
  cookie?: string;
  baseUrl?: string;
  updatedAt?: number;
}

export function getAuthConfigPath(): string {
  return path.join(os.homedir(), '.cstcloud-sync', 'config.json');
}

export function loadAuthConfig(): StoredAuthConfig | null {
  const configPath = getAuthConfigPath();
  if (!fs.existsSync(configPath)) return null;
  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    return JSON.parse(raw) as StoredAuthConfig;
  } catch {
    return null;
  }
}

export function saveAuthConfig(cookie: string, baseUrl?: string): string {
  const configPath = getAuthConfigPath();
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const existing = loadAuthConfig() ?? {};
  const next: StoredAuthConfig = {
    ...existing,
    cookie: cookie.trim(),
    baseUrl: baseUrl?.trim() || existing.baseUrl || DEFAULT_BASE_URL,
    updatedAt: Date.now(),
  };
  fs.writeFileSync(configPath, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
  return configPath;
}

/**
 * Read the authentication cookie from CSTCLOUD_COOKIE env var or ~/.cstcloud-sync/config.json.
 * @throws if neither is configured
 */
export function getCookieFromEnv(): string {
  const cookie = process.env.CSTCLOUD_COOKIE || loadAuthConfig()?.cookie;
  if (!cookie) {
    throw new Error(
      'CSTCloud authentication cookie is not configured.\n' +
      'Please log in to latex.cstcloud.cn in your browser, copy the "overleaf.sid" cookie, and either:\n' +
      '1. Call the configure_auth tool with your cookie, OR\n' +
      '2. Run: npx cstcloud-latex-mcp auth "<cookie>", OR\n' +
      '3. Set the CSTCLOUD_COOKIE environment variable.'
    );
  }
  return cookie;
}

/**
 * Build the Cookie header string from the raw cookie value.
 * Handles both "overleaf.sid=VALUE" and bare "VALUE" formats.
 */
export function buildCookieHeader(cookieValue: string): string {
  if (cookieValue.includes('overleaf.sid=') || cookieValue.includes('sharelatex.sid=')) {
    return cookieValue;
  }
  return `overleaf.sid=${cookieValue}`;
}

/**
 * Extract the CSRF token from an HTML page served by CSTCloud.
 * The token is embedded as `window.csrfToken = "..."` or in a meta tag
 * named `ol-csrfToken`.
 */
export function extractCsrfToken(html: string): string {
  // Try meta tag approach first
  const $ = cheerioLoad(html);

  // Method 1: <meta name="ol-csrfToken" content="...">
  const metaToken = $('meta[name="ol-csrfToken"]').attr('content');
  if (metaToken) return metaToken;

  // Method 2: <input name="_csrf" value="...">
  const inputToken = $('input[name="_csrf"]').attr('value');
  if (inputToken) return inputToken;

  // Method 3: window.csrfToken = "..."  (inline script)
  const scriptMatch = html.match(/csrfToken\s*[=:]\s*["']([^"']+)["']/);
  if (scriptMatch?.[1]) return scriptMatch[1];

  // Method 4: ol-csrfToken data attribute
  const dataToken = $('[data-ol-csrfToken]').attr('data-ol-csrfToken');
  if (dataToken) return dataToken;

  throw new Error(
    'Could not extract CSRF token from CSTCloud page.\n' +
    'The cookie may have expired. Please log in again and update CSTCLOUD_COOKIE.'
  );
}

/**
 * Fetch a page from CSTCloud and extract the CSRF token.
 */
export async function fetchCsrfToken(baseUrl: string, cookieHeader: string): Promise<string> {
  const url = `${baseUrl}/project`;
  const response = await fetch(url, {
    headers: {
      'Cookie': cookieHeader,
      'Accept': 'text/html',
      'User-Agent': 'cstcloud-latex-mcp/0.1.0',
    },
    redirect: 'follow',
  });

  if (!response.ok) {
    if (response.status === 401 || response.status === 302) {
      throw new Error(
        `Authentication failed (HTTP ${response.status}). ` +
        'Your cookie may have expired. Please log in again and update CSTCLOUD_COOKIE.'
      );
    }
    throw new Error(`Failed to fetch CSRF token: HTTP ${response.status}`);
  }

  const html = await response.text();
  return extractCsrfToken(html);
}

/**
 * Initialize the full authentication state: validate the cookie and fetch a CSRF token.
 */
export async function initAuth(baseUrl?: string): Promise<AuthState> {
  const stored = loadAuthConfig();
  const resolvedBaseUrl = baseUrl || process.env.CSTCLOUD_BASE_URL || stored?.baseUrl || DEFAULT_BASE_URL;
  const rawCookie = getCookieFromEnv();
  const cookieHeader = buildCookieHeader(rawCookie);
  const csrfToken = await fetchCsrfToken(resolvedBaseUrl, cookieHeader);

  return {
    cookie: cookieHeader,
    csrfToken,
    baseUrl: resolvedBaseUrl,
  };
}
