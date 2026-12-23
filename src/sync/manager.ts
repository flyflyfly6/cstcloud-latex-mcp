/**
 * Singleton manager for active bidirectional sync sessions (used by MCP tools).
 */

import type { CSTCloudClient } from '../api/client.js';
import { BidirectionalSyncEngine, type SyncStatus } from './engine.js';

class SyncManager {
  private readonly sessions = new Map<string, BidirectionalSyncEngine>();

  async startSync(
    client: CSTCloudClient,
    projectId: string,
    localDir: string,
    options?: { stopOthers?: boolean; pullDebounceSeconds?: number },
  ): Promise<SyncStatus> {
    const stopOthers = options?.stopOthers ?? true;
    if (stopOthers) {
      for (const [id, otherEngine] of this.sessions.entries()) {
        if (id !== projectId) {
          otherEngine.stop();
          this.sessions.delete(id);
        }
      }
    }

    const existing = this.sessions.get(projectId);
    if (existing) {
      if (typeof options?.pullDebounceSeconds === 'number') {
        existing.setPullDebounceSeconds(options.pullDebounceSeconds);
      }
      return existing.getStatus();
    }

    const engine = new BidirectionalSyncEngine(
      client,
      projectId,
      localDir,
      (msg) => {
        console.error(`[sync:${projectId}] ${msg}`);
      },
      { pullDebounceSeconds: options?.pullDebounceSeconds },
    );
    this.sessions.set(projectId, engine);
    try {
      return await engine.start();
    } catch (err) {
      engine.stop();
      this.sessions.delete(projectId);
      throw err;
    }
  }

  stopSync(projectId: string): boolean {
    const existing = this.sessions.get(projectId);
    if (!existing) return false;
    existing.stop();
    this.sessions.delete(projectId);
    return true;
  }

  stopAll(): void {
    for (const engine of this.sessions.values()) {
      engine.stop();
    }
    this.sessions.clear();
  }

  getStatus(projectId?: string): SyncStatus[] {
    if (projectId) {
      const engine = this.sessions.get(projectId);
      return engine ? [engine.getStatus()] : [];
    }
    return Array.from(this.sessions.values()).map((e) => e.getStatus());
  }
}

export const syncManager = new SyncManager();
