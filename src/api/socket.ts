/**
 * Lightweight Socket.IO v0.9 client for CSTCloud / Overleaf CE.
 *
 * Overleaf CE uses Socket.IO 0.9.x (protocol v1) for real-time project access:
 * - joinProject -> receives `joinProjectResponse` with full `rootFolder`
 * - joinDoc     -> ack returns `[err, lines, version, ...]`
 * - applyOtUpdate -> ack confirms OT operation applied
 */

import WebSocket from 'ws';
import type { CSTCloudClient } from './client.js';
import type { AuthState, FileTreeItem } from '../types/index.js';

export interface JoinedProjectData {
  _id: string;
  name: string;
  rootDoc_id?: string;
  rootFolder: FileTreeItem[];
}

export interface JoinedDocData {
  lines: string[];
  version: number;
}

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Overleaf CE / ShareJS transmits UTF-8 document text as Latin-1 byte-strings.
 * Decode a single Latin-1 line back to proper UTF-8, falling back safely if
 * the string already contains non-Latin-1 Unicode or invalid UTF-8 bytes.
 */
function decodeOverleafLine(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line.charCodeAt(i) > 0xff) return line;
  }
  try {
    return utf8FatalDecoder.decode(Buffer.from(line, 'latin1'));
  } catch {
    return line;
  }
}

/**
 * Encode UTF-8 text into Overleaf CE's Latin-1 byte-string representation
 * so OT character positions (`p`) and payloads match ShareJS on the server.
 */
function encodeOverleafText(text: string): string {
  return Buffer.from(text, 'utf8').toString('latin1');
}

export class OverleafSocket {
  private ws: WebSocket | null = null;
  private msgId = 1;
  private pendingAcks = new Map<string, {
    resolve: (args: unknown[]) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }>();
  private eventHandlers = new Map<string, Array<(args: unknown[]) => void>>();
  private closeHandlers: Array<() => void> = [];
  private connected = false;

  constructor(
    private readonly client: CSTCloudClient,
    private readonly auth: AuthState,
    private readonly projectId: string,
  ) {}

  /**
   * Connect to the project's Socket.IO room and wait for `joinProjectResponse`.
   */
  async connect(): Promise<JoinedProjectData> {
    const handshakeRes = await this.client.get(
      `/socket.io/1/?projectId=${encodeURIComponent(this.projectId)}&t=${Date.now()}`,
      'text/plain',
    );
    if (!handshakeRes.ok) {
      throw new Error(`Socket.IO handshake failed: HTTP ${handshakeRes.status}`);
    }

    const handshakeText = await handshakeRes.text();
    const sessionId = handshakeText.split(':')[0];
    if (!sessionId) {
      throw new Error(`Invalid Socket.IO handshake response: ${handshakeText}`);
    }

    const wsBase = this.auth.baseUrl.replace(/^http/, 'ws');
    const wsUrl = `${wsBase}/socket.io/1/websocket/${sessionId}?projectId=${encodeURIComponent(this.projectId)}`;

    return new Promise<JoinedProjectData>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.close();
          reject(new Error(`Timeout connecting to project ${this.projectId} over Socket.IO`));
        }
      }, 15000);

      const ws = new WebSocket(wsUrl, {
        headers: {
          Cookie: this.auth.cookie,
          Origin: this.auth.baseUrl,
        },
      });
      this.ws = ws;

      this.onEvent('joinProjectResponse', (args) => {
        const payload = args[0] as { project?: JoinedProjectData } | undefined;
        if (!settled && payload?.project) {
          settled = true;
          this.connected = true;
          clearTimeout(timeout);
          resolve(payload.project);
        }
      });

      ws.on('message', (rawData) => {
        const msg = rawData.toString();

        if (msg === '1::') {
          this.sendRaw(`5:${this.msgId++}+::${JSON.stringify({
            name: 'joinProject',
            args: [{ project_id: this.projectId }],
          })}`);
          return;
        }

        if (msg.startsWith('2::')) {
          this.sendRaw('2::');
          return;
        }

        if (msg.startsWith('5:::')) {
          try {
            const evt = JSON.parse(msg.slice(4)) as { name: string; args?: unknown[] };
            const handlers = this.eventHandlers.get(evt.name);
            if (handlers) {
              for (const handler of handlers) {
                handler(evt.args ?? []);
              }
            }
          } catch {
            // Ignore malformed event frames
          }
          return;
        }

        if (msg.startsWith('6:::')) {
          const body = msg.slice(4);
          const plusIdx = body.indexOf('+');
          const id = plusIdx === -1 ? body : body.slice(0, plusIdx);
          const pending = this.pendingAcks.get(id);
          if (!pending) return;

          this.pendingAcks.delete(id);
          clearTimeout(pending.timer);
          if (plusIdx === -1) {
            pending.resolve([]);
            return;
          }
          try {
            const parsed = JSON.parse(body.slice(plusIdx + 1)) as unknown[];
            pending.resolve(parsed);
          } catch (err) {
            pending.reject(err instanceof Error ? err : new Error(String(err)));
          }
        }
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });

      ws.on('close', () => {
        this.connected = false;
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error('Socket.IO connection closed before joinProjectResponse'));
        }
        for (const handler of this.closeHandlers) {
          try {
            handler();
          } catch {
            // Ignore handler errors
          }
        }
      });
    });
  }

  /**
   * Join a document and retrieve its lines and current OT version.
   */
  async joinDoc(docId: string): Promise<JoinedDocData> {
    const ack = await this.emitWithAck('joinDoc', docId, { encodeRanges: true });
    const [err, lines, version] = ack as [unknown, string[] | undefined, number | undefined];
    if (err) {
      throw new Error(`joinDoc failed for ${docId}: ${JSON.stringify(err)}`);
    }
    return {
      lines: Array.isArray(lines) ? lines.map(decodeOverleafLine) : [],
      version: typeof version === 'number' ? version : 0,
    };
  }

  /**
   * Apply a minimal OT diff between `oldContent` and `newContent` on an already-joined document.
   */
  async applyFullReplace(
    docId: string,
    oldContent: string,
    newContent: string,
    version: number,
  ): Promise<void> {
    if (oldContent === newContent) return;

    const encodedOld = encodeOverleafText(oldContent);
    const encodedNew = encodeOverleafText(newContent);

    let prefix = 0;
    const minLen = Math.min(encodedOld.length, encodedNew.length);
    while (prefix < minLen && encodedOld[prefix] === encodedNew[prefix]) {
      prefix++;
    }

    let oldEnd = encodedOld.length;
    let newEnd = encodedNew.length;
    while (oldEnd > prefix && newEnd > prefix && encodedOld[oldEnd - 1] === encodedNew[newEnd - 1]) {
      oldEnd--;
      newEnd--;
    }

    const deleted = encodedOld.slice(prefix, oldEnd);
    const inserted = encodedNew.slice(prefix, newEnd);

    const op: Array<{ p: number; d?: string; i?: string }> = [];
    if (deleted.length > 0) {
      op.push({ p: prefix, d: deleted });
    }
    if (inserted.length > 0) {
      op.push({ p: prefix, i: inserted });
    }
    if (op.length === 0) return;

    const ack = await this.emitWithAck('applyOtUpdate', docId, {
      doc: docId,
      op,
      v: version,
    });
    const [err] = ack as [unknown];
    if (err) {
      throw new Error(`applyOtUpdate failed for ${docId}: ${JSON.stringify(err)}`);
    }
  }

  /**
   * Check whether the socket is currently connected and joined.
   */
  isConnected(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  /**
   * Subscribe to a Socket.IO server event. Returns an unsubscribe function.
   */
  on(name: string, handler: (args: unknown[]) => void): () => void {
    this.onEvent(name, handler);
    return () => {
      const list = this.eventHandlers.get(name);
      if (!list) return;
      const idx = list.indexOf(handler);
      if (idx !== -1) list.splice(idx, 1);
    };
  }

  /**
   * Subscribe to socket close events. Returns an unsubscribe function.
   */
  onClose(handler: () => void): () => void {
    this.closeHandlers.push(handler);
    return () => {
      const idx = this.closeHandlers.indexOf(handler);
      if (idx !== -1) this.closeHandlers.splice(idx, 1);
    };
  }

  /**
   * Close the WebSocket connection and reject any pending acks.
   */
  close(): void {
    this.connected = false;
    for (const [id, pending] of this.pendingAcks.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Socket closed'));
      this.pendingAcks.delete(id);
    }
    this.eventHandlers.clear();
    this.closeHandlers = [];
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
  }

  private onEvent(name: string, handler: (args: unknown[]) => void): void {
    const existing = this.eventHandlers.get(name) ?? [];
    existing.push(handler);
    this.eventHandlers.set(name, existing);
  }

  private emitWithAck(name: string, ...args: unknown[]): Promise<unknown[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Socket.IO is not connected'));
    }

    const id = String(this.msgId++);
    return new Promise<unknown[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(id);
        reject(new Error(`Timeout waiting for ack of "${name}"`));
      }, 15000);

      this.pendingAcks.set(id, { resolve, reject, timer });
      this.sendRaw(`5:${id}+::${JSON.stringify({ name, args })}`);
    });
  }

  private sendRaw(frame: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(frame);
    }
  }
}

/**
 * Run a callback with a connected OverleafSocket, ensuring cleanup afterwards.
 */
export async function withProjectSocket<T>(
  client: CSTCloudClient,
  auth: AuthState,
  projectId: string,
  fn: (socket: OverleafSocket, project: JoinedProjectData) => Promise<T>,
): Promise<T> {
  const socket = new OverleafSocket(client, auth, projectId);
  try {
    const project = await socket.connect();
    return await fn(socket, project);
  } finally {
    socket.close();
  }
}
