/**
 * Lazy Backend MCP Connection Pool.
 *
 * - Zero processes spawned at ToolGate startup.
 * - Spawns a backend MCP server ONLY when one of its tools is actually invoked
 *   (or explicitly warmed/synced).
 * - Deduplicates concurrent startup calls so parallel tool calls share one spawn.
 * - Automatically reaps idle processes after `idleTimeoutMs` unless `sticky: true`.
 */

import { createBackendClient } from './mcp-client.mjs';

export class BackendPool {
  constructor(getServerConfig, settings = {}, options = {}) {
    this.getServerConfig = getServerConfig;
    this.settings = settings;
    this.debug = Boolean(options.debug);
    this.onBackendToolsChanged = options.onBackendToolsChanged || null;
    this.entries = new Map();
    this.reaper = null;

    const idleMs = Number(settings.idleTimeoutMs ?? 600_000);
    if (idleMs > 0) {
      this.reaper = setInterval(() => this._reapIdle(), Math.min(60_000, Math.max(10_000, Math.floor(idleMs / 4))));
      if (typeof this.reaper.unref === 'function') this.reaper.unref();
    }
  }

  isRunning(serverName) {
    const e = this.entries.get(serverName);
    return Boolean(e && e.client && e.client.connected && !e.client.closed);
  }

  getRunningServers() {
    const out = [];
    for (const [name, e] of this.entries) {
      if (e.client && e.client.connected && !e.client.closed) {
        out.push({
          server: name,
          lastUsedAt: e.lastUsedAt,
          idleSeconds: Math.floor((Date.now() - e.lastUsedAt) / 1000),
          sticky: Boolean(e.config.sticky),
        });
      }
    }
    return out;
  }

  async acquire(serverName) {
    const config = this.getServerConfig(serverName);
    if (!config) {
      throw new Error(`Unknown backend MCP server: "${serverName}"`);
    }
    if (config.enabled === false) {
      throw new Error(`Backend MCP server "${serverName}" is disabled in servers.json`);
    }

    let entry = this.entries.get(serverName);
    if (entry?.client && entry.client.connected && !entry.client.closed) {
      entry.lastUsedAt = Date.now();
      return entry.client;
    }

    if (entry?.connecting) {
      const client = await entry.connecting;
      entry.lastUsedAt = Date.now();
      return client;
    }

    const client = createBackendClient(serverName, config, { debug: this.debug });
    entry = {
      config,
      client,
      lastUsedAt: Date.now(),
      connecting: null,
    };
    this.entries.set(serverName, entry);

    client.on('close', () => {
      const cur = this.entries.get(serverName);
      if (cur && cur.client === client) {
        this.entries.delete(serverName);
      }
    });

    client.on('tools_list_changed', () => {
      if (this.onBackendToolsChanged) {
        this.onBackendToolsChanged(serverName, client);
      }
    });

    const connectTimeout = Number(config.startupTimeoutMs || this.settings.syncTimeoutMs || 35_000);
    entry.connecting = client
      .connect(connectTimeout)
      .then(() => {
        entry.connecting = null;
        entry.lastUsedAt = Date.now();
        return client;
      })
      .catch(async (err) => {
        entry.connecting = null;
        if (this.entries.get(serverName) === entry) {
          this.entries.delete(serverName);
        }
        await client.close().catch(() => {});
        throw err;
      });

    return entry.connecting;
  }

  async callTool(serverName, rawToolName, args) {
    const config = this.getServerConfig(serverName);
    const timeoutMs = Number(config?.toolCallTimeoutMs || this.settings.defaultCallTimeoutMs || 300_000);
    const client = await this.acquire(serverName);
    const entry = this.entries.get(serverName);
    if (entry) entry.lastUsedAt = Date.now();
    try {
      const res = await client.callTool(rawToolName, args, timeoutMs);
      if (entry) entry.lastUsedAt = Date.now();
      return res;
    } catch (err) {
      // If connection died mid-call, clear entry so next attempt cleanly respawns
      if (client.closed) {
        if (this.entries.get(serverName)?.client === client) {
          this.entries.delete(serverName);
        }
      }
      throw err;
    }
  }

  async stopServer(serverName) {
    const entry = this.entries.get(serverName);
    if (!entry) return false;
    this.entries.delete(serverName);
    await entry.client.close().catch(() => {});
    return true;
  }

  async _reapIdle() {
    const defaultIdle = Number(this.settings.idleTimeoutMs ?? 600_000);
    if (defaultIdle <= 0) return;
    const now = Date.now();
    for (const [name, entry] of [...this.entries]) {
      if (entry.connecting) continue;
      if (entry.config.sticky) continue;
      const limit = Number(entry.config.idleTimeoutMs ?? defaultIdle);
      if (limit > 0 && now - entry.lastUsedAt > limit) {
        if (this.debug) {
          process.stderr.write(`[toolgate] Reaping idle backend "${name}" (idle ${Math.round((now - entry.lastUsedAt) / 1000)}s)\n`);
        }
        await this.stopServer(name);
      }
    }
  }

  async stopAll() {
    if (this.reaper) {
      clearInterval(this.reaper);
      this.reaper = null;
    }
    const all = [...this.entries.values()];
    this.entries.clear();
    await Promise.allSettled(all.map((e) => e.client.close()));
  }
}
