/**
 * Persistent Catalog & Server Registry Manager.
 *
 * - Reads/writes `config/servers.json`, `config/settings.json`, `config/rules.json`
 *   and `state/catalog.json`.
 * - Probes backend MCP servers (Stdio or Streamable HTTP) in parallel with
 *   per-server timeouts and error isolation to cache full tool schemas locally.
 * - Auto-classifies every tool into semantic capability groups and computes
 *   exact schema byte & token footprints.
 */

import { DEFAULT_SETTINGS } from './defaults.mjs';
import { buildServerGroups, classifyToolGroup } from './grouping.mjs';
import { createBackendClient } from './mcp-client.mjs';
import { sanitizeToolDefinition } from './sanitizer.mjs';
import {
  ensureDirs,
  estimateToolTokens,
  getPaths,
  makeExposedName,
  makeToolKey,
  readJson,
  writeJsonAtomic,
} from './utils.mjs';

export class CatalogManager {
  constructor(dataDir) {
    this.paths = getPaths(dataDir);
    ensureDirs(this.paths);
    this.settings = { ...DEFAULT_SETTINGS, ...(readJson(this.paths.settingsFile, {}) || {}) };
    this.serversConfig = readJson(this.paths.serversFile, { version: 1, servers: {} }) || { version: 1, servers: {} };
    if (!this.serversConfig.servers) this.serversConfig.servers = {};
    this.customRules = readJson(this.paths.rulesFile, []) || [];
    this.catalog = readJson(this.paths.catalogFile, { version: 1, updatedAt: null, servers: {} }) || {
      version: 1,
      updatedAt: null,
      servers: {},
    };
    if (!this.catalog.servers) this.catalog.servers = {};
  }

  reload() {
    this.settings = { ...DEFAULT_SETTINGS, ...(readJson(this.paths.settingsFile, {}) || {}) };
    this.serversConfig = readJson(this.paths.serversFile, { version: 1, servers: {} }) || { version: 1, servers: {} };
    if (!this.serversConfig.servers) this.serversConfig.servers = {};
    this.customRules = readJson(this.paths.rulesFile, []) || [];
    this.catalog = readJson(this.paths.catalogFile, { version: 1, updatedAt: null, servers: {} }) || {
      version: 1,
      updatedAt: null,
      servers: {},
    };
    if (!this.catalog.servers) this.catalog.servers = {};
  }

  saveSettings() {
    writeJsonAtomic(this.paths.settingsFile, this.settings);
  }

  saveServers() {
    writeJsonAtomic(this.paths.serversFile, this.serversConfig);
  }

  saveCatalog() {
    this.catalog.updatedAt = new Date().toISOString();
    writeJsonAtomic(this.paths.catalogFile, this.catalog);
  }

  getServerConfig(serverName) {
    return this.serversConfig.servers[serverName] || null;
  }

  listServerNames() {
    return Object.keys(this.serversConfig.servers).sort();
  }

  /**
   * Build catalog entry from a raw MCP tools/list response.
   */
  ingestServerTools(serverName, rawTools, meta = {}) {
    const cfg = this.getServerConfig(serverName) || {};
    const sanitizeOpts = {
      flattenUnions: cfg.flattenUnions ?? this.settings.flattenUnions,
      stripSurrogatePatterns: true,
      maxDescriptionChars: 0, // Keep full description in catalog; trim at expose time if configured
    };

    const indexed = [];
    let totalBytes = 0;
    let totalTokens = 0;

    for (const raw of rawTools) {
      if (!raw || !raw.name) continue;
      const clean = this.settings.sanitizeSchemas ? sanitizeToolDefinition(raw, sanitizeOpts) : raw;
      const { bytes, tokens } = estimateToolTokens(clean);
      const { group, groupDescription } = classifyToolGroup(serverName, clean.name, clean.description);
      totalBytes += bytes;
      totalTokens += tokens;
      indexed.push({
        name: clean.name,
        key: makeToolKey(serverName, clean.name),
        exposedName: makeExposedName(serverName, clean.name),
        description: clean.description || '',
        inputSchema: clean.inputSchema || { type: 'object', properties: {} },
        group,
        groupDescription,
        bytes,
        tokens,
      });
    }

    const groups = buildServerGroups(serverName, indexed);
    this.catalog.servers[serverName] = {
      enabled: cfg.enabled !== false,
      transport: cfg.transport || (cfg.url ? 'streamable-http' : 'stdio'),
      source: cfg.source || 'manual',
      syncedAt: new Date().toISOString(),
      syncStatus: 'ok',
      syncError: null,
      serverInfo: meta.serverInfo || null,
      instructions: meta.instructions || '',
      toolCount: indexed.length,
      totalBytes,
      totalTokens,
      groups,
      tools: indexed,
    };
    this.saveCatalog();
    return this.catalog.servers[serverName];
  }

  /**
   * Connect to one backend MCP server, fetch its full tools/list, cache it, and close.
   */
  async syncServer(serverName, options = {}) {
    const cfg = this.getServerConfig(serverName);
    if (!cfg) throw new Error(`Server "${serverName}" not found in servers.json`);
    if (cfg.enabled === false && !options.includeDisabled) {
      return { server: serverName, status: 'skipped_disabled', toolCount: 0, totalTokens: 0 };
    }

    const timeoutMs = Number(options.timeoutMs || cfg.startupTimeoutMs || this.settings.syncTimeoutMs || 25_000);
    const client = createBackendClient(serverName, cfg, { debug: options.debug });
    const started = Date.now();
    try {
      await client.connect(timeoutMs);
      const rawTools = await client.listTools(timeoutMs);
      const entry = this.ingestServerTools(serverName, rawTools, {
        serverInfo: client.serverInfo,
        instructions: client.instructions,
      });
      return {
        server: serverName,
        status: 'ok',
        toolCount: entry.toolCount,
        totalBytes: entry.totalBytes,
        totalTokens: entry.totalTokens,
        groups: entry.groups.length,
        durationMs: Date.now() - started,
      };
    } catch (err) {
      const prev = this.catalog.servers[serverName];
      this.catalog.servers[serverName] = {
        ...(prev || {
          enabled: cfg.enabled !== false,
          transport: cfg.transport || (cfg.url ? 'streamable-http' : 'stdio'),
          source: cfg.source || 'manual',
          toolCount: 0,
          totalBytes: 0,
          totalTokens: 0,
          groups: [],
          tools: [],
        }),
        enabled: cfg.enabled !== false,
        lastAttemptAt: new Date().toISOString(),
        syncStatus: 'error',
        syncError: err.message,
      };
      this.saveCatalog();
      return {
        server: serverName,
        status: 'error',
        error: err.message,
        cachedTools: prev?.toolCount || 0,
        durationMs: Date.now() - started,
      };
    } finally {
      await client.close().catch(() => {});
    }
  }

  /**
   * Sync multiple or all configured servers with bounded concurrency.
   */
  async syncAll(options = {}) {
    const names = options.servers && options.servers.length > 0 ? options.servers : this.listServerNames();
    const concurrency = Math.max(1, Number(options.concurrency || 3));
    const results = [];
    let idx = 0;

    const worker = async () => {
      while (idx < names.length) {
        const name = names[idx++];
        if (options.onProgress) options.onProgress({ phase: 'start', server: name });
        const res = await this.syncServer(name, options);
        results.push(res);
        if (options.onProgress) options.onProgress({ phase: 'done', ...res });
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, () => worker()));
    return results;
  }

  /**
   * Compute global catalog statistics.
   */
  getStats() {
    let totalServers = 0;
    let syncedServers = 0;
    let totalTools = 0;
    let totalBytes = 0;
    let totalTokens = 0;
    const perServer = [];

    const allNames = new Set([...this.listServerNames(), ...Object.keys(this.catalog.servers)]);
    for (const name of [...allNames].sort()) {
      const cfg = this.getServerConfig(name);
      const cat = this.catalog.servers[name];
      const enabled = cfg ? cfg.enabled !== false : cat?.enabled !== false;
      totalServers += 1;
      if (cat?.syncStatus === 'ok') syncedServers += 1;
      const toolCount = cat?.toolCount || 0;
      const bytes = cat?.totalBytes || 0;
      const tokens = cat?.totalTokens || 0;
      if (enabled) {
        totalTools += toolCount;
        totalBytes += bytes;
        totalTokens += tokens;
      }
      perServer.push({
        server: name,
        enabled,
        transport: cfg?.transport || cat?.transport || 'stdio',
        source: cfg?.source || cat?.source || 'manual',
        syncStatus: cat?.syncStatus || 'unsynced',
        syncError: cat?.syncError || null,
        syncedAt: cat?.syncedAt || null,
        toolCount,
        totalBytes: bytes,
        totalTokens: tokens,
        groups: (cat?.groups || []).map((g) => ({ id: g.id, count: g.count, tokens: g.tokens, description: g.description })),
      });
    }

    return {
      updatedAt: this.catalog.updatedAt,
      totalServers,
      syncedServers,
      totalTools,
      totalBytes,
      totalTokens,
      perServer,
    };
  }

  /**
   * Look up a tool by canonical key ("server:name"), exposedName ("server__name"),
   * or unique bare name ("open_binary").
   */
  resolveToolRef(ref) {
    if (!ref || typeof ref !== 'string') return null;
    const trimmed = ref.trim();

    // 1) Direct "server:tool"
    const colon = trimmed.indexOf(':');
    if (colon > 0) {
      const server = trimmed.slice(0, colon);
      const name = trimmed.slice(colon + 1);
      const s = this.catalog.servers[server];
      if (!s) return null;
      const tool = (s.tools || []).find((t) => t.name === name);
      return tool ? { server, tool } : null;
    }

    // 2) Exact exposedName match (e.g. "rea__open_binary")
    for (const [server, s] of Object.entries(this.catalog.servers)) {
      if (s.enabled === false) continue;
      for (const tool of s.tools || []) {
        if (tool.exposedName === trimmed || `${server}__${tool.name}` === trimmed) {
          return { server, tool };
        }
      }
    }

    // 3) Unique bare tool name match across enabled servers
    const matches = [];
    for (const [server, s] of Object.entries(this.catalog.servers)) {
      if (s.enabled === false) continue;
      for (const tool of s.tools || []) {
        if (tool.name === trimmed) matches.push({ server, tool });
      }
    }
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      return { ambiguous: true, candidates: matches.map((m) => makeToolKey(m.server, m.tool.name)) };
    }
    return null;
  }

  /**
   * Resolve group selector ("rea/native-static" or "native-static").
   */
  resolveGroupTools(groupRef) {
    if (!groupRef || typeof groupRef !== 'string') return [];
    const trimmed = groupRef.trim().toLowerCase();
    const out = [];
    for (const [server, s] of Object.entries(this.catalog.servers)) {
      if (s.enabled === false) continue;
      for (const tool of s.tools || []) {
        const gid = `${server}/${tool.group || 'general'}`.toLowerCase();
        if (gid === trimmed || (trimmed.indexOf('/') === -1 && (tool.group || '').toLowerCase() === trimmed)) {
          out.push(makeToolKey(server, tool.name));
        }
      }
    }
    return out;
  }

  /**
   * Resolve all tools of a server.
   */
  resolveServerTools(serverName) {
    const s = this.catalog.servers[serverName];
    if (!s || s.enabled === false) return [];
    return (s.tools || []).map((t) => makeToolKey(serverName, t.name));
  }

  /**
   * Compact, high-signal instructions string injected via MCP `initialize.instructions`.
   * Typically ~250-450 tokens regardless of whether you have 100 or 1,000 backend tools!
   */
  buildCompactInstructions(mode = 'dynamic') {
    const stats = this.getStats();
    const lines = [
      'ToolGate Dynamic MCP Router is active. Instead of loading hundreds of tool schemas upfront, all backend MCP tools stay closed until you open only what the current task needs.',
      '',
      'Mandatory Workflow (follow on every task):',
      '1. START OF TASK: Before calling domain tools, call `tool_search` (or `tool_catalog`) to discover relevant tools, analyze the minimal set needed, and call `tool_open(tools=[...], replace=true)` so ONLY needed tools are open and all others stay closed.',
      '2. WHEN STUCK OR PIVOTING: If current tools fail, hit a dead end, or reveal a new subsystem (e.g., JNI/native, network, UI, DB), call `tool_search` again with the blocker keywords and call `tool_open(tools=[...], replace=false)` to open the newly needed tools.',
      '3. TASK SWITCH / CLEANUP: When moving to an unrelated task, call `tool_open(..., replace=true)` or `tool_close(all=true)`.',
      mode === 'dynamic'
        ? '4. INVOKING OPENED TOOLS: Opened tools appear natively in your tool list immediately; if your host client did not refresh the tool list mid-turn, call them via `tool_call(tool="server:name", arguments={...})`.'
        : '4. INVOKING OPENED TOOLS: Proxy mode is active for 100% KV-cache stability; invoke opened tools via `tool_call(tool="server:name", arguments={...})` using the schemas returned by `tool_open` / `tool_inspect`.',
    ];

    const activeServers = stats.perServer.filter((s) => s.enabled && s.toolCount > 0);
    if (activeServers.length > 0) {
      lines.push(
        '',
        `Indexed Backend Catalog (${activeServers.length} servers, ${stats.totalTools} tools, ~${Math.round(stats.totalTokens / 1000)}K tokens saved while closed):`,
      );
      for (const s of activeServers) {
        const topGroups = s.groups
          .slice(0, 5)
          .map((g) => `${g.id.split('/')[1]}(${g.count})`)
          .join(', ');
        lines.push(`- ${s.server} [${s.toolCount} tools, ~${Math.round(s.totalTokens / 1000)}K tok]: ${topGroups}`);
      }
    }
    return lines.join('\n');
  }
}
