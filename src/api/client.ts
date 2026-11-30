/**
 * HTTP client for CSTCloud LaTeX API
 *
 * Wraps fetch with authentication headers (Cookie + CSRF token).
 * All requests go through this client to ensure consistent auth handling.
 */

import type { AuthState } from '../types/index.js';

export class CSTCloudClient {
  private auth: AuthState;

  constructor(auth: AuthState) {
    this.auth = auth;
  }

  /** Get the current authentication state */
  getAuth(): AuthState {
    return this.auth;
  }

  /** Update the CSRF token (e.g. after re-authentication) */
  setCsrfToken(token: string): void {
    this.auth.csrfToken = token;
  }

  /** Common headers for all requests */
  private baseHeaders(): Record<string, string> {
    return {
      'Cookie': this.auth.cookie,
      'User-Agent': 'cstcloud-latex-mcp/0.1.0',
    };
  }

  /**
   * Perform a GET request.
   * @param path - URL path relative to the base URL (e.g. "/project")
   * @param accept - Accept header value (default: "application/json")
   */
  async get(path: string, accept: string = 'application/json'): Promise<Response> {
    const url = `${this.auth.baseUrl}${path}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        ...this.baseHeaders(),
        'Accept': accept,
      },
      redirect: 'follow',
    });

    this.checkAuth(response);
    return response;
  }

  /**
   * Perform a POST request with JSON body.
   * @param path - URL path relative to the base URL
   * @param body - Request body (will be JSON-serialized)
   */
  async post(path: string, body?: unknown): Promise<Response> {
    const url = `${this.auth.baseUrl}${path}`;
    const headers: Record<string, string> = {
      ...this.baseHeaders(),
      'Accept': 'application/json',
      'X-Csrf-Token': this.auth.csrfToken,
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'follow',
    });

    this.checkAuth(response);
    return response;
  }

  /**
   * Perform a POST request with multipart/form-data body (for file uploads).
   */
  async postForm(path: string, formData: FormData): Promise<Response> {
    const url = `${this.auth.baseUrl}${path}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        ...this.baseHeaders(),
        'Accept': 'application/json',
        'X-Csrf-Token': this.auth.csrfToken,
      },
      body: formData,
      redirect: 'follow',
    });

    this.checkAuth(response);
    return response;
  }

  /**
   * Perform a DELETE request.
   */
  async delete(path: string): Promise<Response> {
    const url = `${this.auth.baseUrl}${path}`;
    const response = await fetch(url, {
      method: 'DELETE',
      headers: {
        ...this.baseHeaders(),
        'Accept': 'application/json',
        'X-Csrf-Token': this.auth.csrfToken,
      },
      redirect: 'follow',
    });

    this.checkAuth(response);
    return response;
  }

  /**
   * Download a binary file (e.g. compiled PDF).
   * Returns the response body as a Buffer.
   */
  async downloadBuffer(path: string): Promise<Buffer> {
    const url = `${this.auth.baseUrl}${path}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: this.baseHeaders(),
      redirect: 'follow',
    });

    this.checkAuth(response);
    if (!response.ok) {
      throw new Error(`Download failed: HTTP ${response.status} ${response.statusText}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  /**
   * Get the raw HTML of a page (used for CSRF token refresh, etc.)
   */
  async getHtml(path: string): Promise<string> {
    const response = await this.get(path, 'text/html');
    if (!response.ok) {
      throw new Error(`Failed to fetch page: HTTP ${response.status}`);
    }
    return response.text();
  }

  /**
   * Check the response for authentication failures.
   */
  private checkAuth(response: Response): void {
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `Authentication failed (HTTP ${response.status}). ` +
        'Your cookie may have expired. Please log in to latex.cstcloud.cn ' +
        'again and update the CSTCLOUD_COOKIE environment variable.'
      );
    }
  }
}
