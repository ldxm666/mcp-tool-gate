/**
 * Universal Dynamic MCP Tool Gate Server (Stdio JSON-RPC 2.0).
 *
 * Works with ANY MCP-capable agent (DSH, Antigravity, Claude Code, Codex,
 * Cursor, Cline, Windsurf, OpenCode, etc.):
 * - Starts in < 50ms with ONLY 6 tiny meta-tools (~950 tokens total).
 * - Zero heavy backend processes spawned until actually invoked.
 * - Supports BOTH:
 *     1) `dynamic` mode (default): emits `notifications/tools/list_changed`
 *        on tool_open / tool_close so clients like DSH/Claude Code/Cursor
 *        dynamically mount ONLY opened tools and unmount closed ones, while
 *        keeping `tool_call` as a universal fallback.
 *     2) `proxy` mode: `tools/list` never mutates (100% KV-cache hit rate
 *        even on addition-only models); opened tools run via `tool_call`.
 * - Also supports single-server wrap mode (`--wrap <server>` or env
 *   `TOOLGATE_WRAP_CMD` / `TOOLGATE_WRAP_ARGS` / `TOOLGATE_WRAP_NAME`).
 */

import readline from 'node:readline';
import { BackendPool } from './backend-pool.mjs';
import { CatalogManager } from './catalog.mjs';
import { sanitizeToolDefinition } from './sanitizer.mjs';
import { ToolSearchEngine } from './search.mjs';
import {
  coerceStringArray,
  estimateToolTokens,
  formatParamSignature,
  makeExposedName,
  makeToolKey,
  truncate,
  writeJsonAtomic,
} from './utils.mjs';

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
  '2025-11-25',
]);

function buildDynamicServerRoster(catalog) {
  const servers = catalog?.servers || {};
  const entries = Object.entries(servers)
    .filter(([, s]) => s && s.enabled !== false && (s.toolCount || 0) > 0)
    .sort((a, b) => (b[1].toolCount || 0) - (a[1].toolCount || 0));
  if (entries.length === 0) return '';
  const summary = entries
    .map(([name, s]) => {
      const topGrps = (s.groups || [])
        .slice(0, 3)
        .map((g) => g.group)
        .join('/');
      return `${name}(${s.toolCount}${topGrps ? ':' + topGrps : ''})`;
    })
    .join(', ');
  return ` Available gated servers [${entries.length}, ALL closed until opened]: ${summary}.`;
}

function buildMetaTools(mode, catalog = null) {
  const roster = buildDynamicServerRoster(catalog);
  const callDesc =
    mode === 'proxy'
      ? 'Invoke an opened backend MCP tool (format "server:tool_name"). Use schemas returned by tool_open or tool_inspect.'
      : 'Invoke any backend MCP tool directly (format "server:tool_name"). Safe to call immediately right after tool_open or whenever the host client has not refreshed its native tool list yet.';

  return [
    {
      name: 'tool_catalog',
      description:
        `List all available backend MCP servers, capability groups, tool counts, token costs, and currently open tools.${roster}`,
      inputSchema: {
        type: 'object',
        properties: {
          server: {
            type: 'string',
            description: 'Optional server name to expand all its groups and tool names.',
          },
          only_open: {
            type: 'boolean',
            description: 'If true, only return currently open tools and token savings telemetry.',
          },
        },
      },
    },
    {
      name: 'tool_search',
      description:
        `MANDATORY FIRST STEP before shell/adb/script workarounds: search all gated MCP tools (Chinese or English keywords/intent) offline in <5ms, then open ONLY the minimal set via tool_open(replace=true). Re-search when stuck. NEVER guess adb coordinates or hand-roll scripts when a dedicated MCP server exists here!${roster}`,
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Task intent or 2-6 keywords in Chinese or English (e.g. "android UI点击 截图", "反编译APK 查类", "open binary pseudocode xrefs").',
          },
          server: {
            type: 'string',
            description: 'Optional server name filter (e.g. "android_root", "rea", "jadx_mcp", "ida").',
          },
          group: {
            type: 'string',
            description: 'Optional capability group filter (e.g. "rea/native-static" or "android_root/ui-interact").',
          },
          top_k: {
            type: 'integer',
            description: 'Max tools to return (default 15, max 50).',
          },
        },
        required: ['query'],
      },
    },
    {
      name: 'tool_open',
      description:
        'Open ONLY the specific tools/groups needed for the current task (pass replace=true at task start to close all others; replace=false when expanding while stuck). Opened tools mount under THIS gateway prefix (e.g. mcp__toolgate__<server>__<tool>), NOT mcp__<server>__<tool>; you can also invoke them immediately via tool_call(tool="server:name", arguments={...}).',
      inputSchema: {
        type: 'object',
        properties: {
          tools: {
            type: 'array',
            items: { type: 'string' },
            description: 'Tool identifiers to open, e.g. ["rea:open_binary", "rea:procedure_pseudo_code"].',
          },
          groups: {
            type: 'array',
            items: { type: 'string' },
            description: 'Capability group IDs to open, e.g. ["rea/native-static", "jadx_mcp/search-xrefs"].',
          },
          servers: {
            type: 'array',
            items: { type: 'string' },
            description: 'Whole small server names to open (avoid for giant servers like rea/ppt_mcp; use tools or groups instead).',
          },
          replace: {
            type: 'boolean',
            description: 'If true, closes all previously open tools and opens ONLY the newly requested set. Recommended at start of each task; use false when expanding mid-task.',
          },
          include_prerequisites: {
            type: 'boolean',
            description: 'Auto-include required session opener tools such as rea:open_binary or dexkit:dexkit_open (default: true).',
          },
          warm: {
            type: 'boolean',
            description: 'If true, pre-spawn the required backend server process(es) immediately instead of waiting for first call (default: false).',
          },
        },
      },
    },
    {
      name: 'tool_close',
      description:
        'Close unneeded tools/groups/servers to shrink context token usage, or set all=true to reset to minimal meta-tools only.',
      inputSchema: {
        type: 'object',
        properties: {
          tools: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific tool keys to close (e.g. ["rea:open_binary"]).',
          },
          groups: {
            type: 'array',
            items: { type: 'string' },
            description: 'Capability groups to close (e.g. ["rea/web-browser"]).',
          },
          servers: {
            type: 'array',
            items: { type: 'string' },
            description: 'Server names whose open tools should all be closed.',
          },
          all: {
            type: 'boolean',
            description: 'If true, close all currently open backend tools.',
          },
          stop_servers: {
            type: 'boolean',
            description: 'If true, also shut down idle backend processes for closed servers to free RAM.',
          },
        },
      },
    },
    {
      name: 'tool_inspect',
      description:
        'Inspect the full JSON input schema and prerequisite hints of 1-10 tools without opening an entire server.',
      inputSchema: {
        type: 'object',
        properties: {
          tools: {
            type: 'array',
            items: { type: 'string' },
            description: 'Tool identifiers to inspect (e.g. ["rea:open_binary", "dexsql:query"]).',
          },
        },
        required: ['tools'],
      },
    },
    {
      name: 'tool_call',
      description: callDesc,
      inputSchema: {
        type: 'object',
        properties: {
          tool: {
            type: 'string',
            description: 'Target tool identifier, e.g. "rea:open_binary" or "jadx_mcp:search_classes_by_keyword".',
          },
          arguments: {
            type: 'object',
            description: 'JSON arguments object matching the target tool inputSchema.',
          },
        },
        required: ['tool'],
      },
    },
  ];
}

export class ToolGateServer {
  constructor(options = {}) {
    this.dataDir = options.dataDir;
    this.debug = Boolean(options.debug || /^(1|true|yes)$/i.test(process.env.TOOLGATE_DEBUG || ''));
    this.catalogManager = new CatalogManager(this.dataDir);
    this.settings = { ...this.catalogManager.settings };

    // CLI / env overrides
    const envMode = options.mode || process.env.TOOLGATE_MODE;
    if (envMode === 'dynamic' || envMode === 'proxy') {
      this.settings.mode = envMode;
    }
    if (options.strictOpen !== undefined) this.settings.strictOpen = Boolean(options.strictOpen);
    if (options.maxActiveTools) this.settings.maxActiveTools = Number(options.maxActiveTools);

    // Optional single-server wrap filter or ad-hoc wrap from env
    this.wrapServer = options.wrapServer || process.env.TOOLGATE_WRAP_NAME || null;
    if (process.env.TOOLGATE_WRAP_CMD) {
      const name = this.wrapServer || 'wrapped';
      this.wrapServer = name;
      let args = [];
      if (process.env.TOOLGATE_WRAP_ARGS) {
        try {
          args = JSON.parse(process.env.TOOLGATE_WRAP_ARGS);
        } catch {
          args = process.env.TOOLGATE_WRAP_ARGS.split(' ').filter(Boolean);
        }
      }
      this.catalogManager.serversConfig.servers[name] = {
        transport: 'stdio',
        command: process.env.TOOLGATE_WRAP_CMD,
        args,
        cwd: process.env.TOOLGATE_WRAP_CWD || undefined,
        enabled: true,
        source: 'env-wrap',
      };
    }

    // If wrapping a single server, restrict visibility to that server only
    this.allowedServers = this.wrapServer ? new Set([this.wrapServer]) : null;

    this.metaTools = buildMetaTools(this.settings.mode, this._getFilteredCatalog());
    this.metaToolNames = new Set(this.metaTools.map((t) => t.name));
    this.metaTokens = this.metaTools.reduce((sum, t) => sum + estimateToolTokens(t).tokens, 0);

    // Active (opened) backend tools: Map<canonicalKey, { server, tool, exposedName, openedAt }>
    this.activeTools = new Map();
    // Reverse lookup: exposedName -> canonicalKey
    this.exposedIndex = new Map();
    // Track which servers already had their server instructions surfaced to the model
    this.surfacedServerInstructions = new Set();

    // Optional pre-opened core tools from settings.defaultOpenTools
    for (const ref of coerceStringArray(this.settings.defaultOpenTools)) {
      const hit = this.catalogManager.resolveToolRef(ref);
      if (!hit || hit.ambiguous) continue;
      if (this.allowedServers && !this.allowedServers.has(hit.server)) continue;
      const key = makeToolKey(hit.server, hit.tool.name);
      const exposedName = hit.tool.exposedName || makeExposedName(hit.server, hit.tool.name);
      this.activeTools.set(key, {
        server: hit.server,
        tool: hit.tool,
        exposedName,
        openedAt: new Date().toISOString(),
      });
      this.exposedIndex.set(exposedName, key);
    }

    // Session metrics
    this.sessionStartedAt = new Date().toISOString();
    this.sessionStats = {
      searches: 0,
      opens: 0,
      closes: 0,
      calls: 0,
      listChangedEmitted: 0,
      recentEvents: [],
    };

    this.searchEngine = new ToolSearchEngine(this.catalogManager.customRules);
    this._rebuildSearchIndex();

    this.pool = new BackendPool(
      (serverName) => {
        if (this.allowedServers && !this.allowedServers.has(serverName)) return null;
        return this.catalogManager.getServerConfig(serverName);
      },
      this.settings,
      {
        debug: this.debug,
        onBackendToolsChanged: (serverName, client) => this._handleBackendToolsChanged(serverName, client),
      },
    );

    this.initialized = false;
    this.stopping = false;
    this._writeLiveState();
  }

  _getFilteredCatalog() {
    if (!this.allowedServers) return this.catalogManager.catalog;
    const filtered = { ...this.catalogManager.catalog, servers: {} };
    for (const s of this.allowedServers) {
      if (this.catalogManager.catalog.servers[s]) {
        filtered.servers[s] = this.catalogManager.catalog.servers[s];
      }
    }
    return filtered;
  }

  _rebuildSearchIndex() {
    this.searchEngine.rebuild(this._getFilteredCatalog());
  }

  _log(msg) {
    if (this.debug) {
      process.stderr.write(`[toolgate] ${msg}\n`);
    }
  }

  _recordEvent(type, detail) {
    this.sessionStats.recentEvents.push({
      at: new Date().toISOString(),
      type,
      detail,
    });
    if (this.sessionStats.recentEvents.length > 40) {
      this.sessionStats.recentEvents.shift();
    }
    this._writeLiveState();
  }

  _computeBudget() {
    const filtered = this._getFilteredCatalog();
    let totalCatalogTools = 0;
    let totalCatalogTokens = 0;
    for (const s of Object.values(filtered.servers || {})) {
      if (s.enabled === false) continue;
      totalCatalogTools += s.toolCount || 0;
      totalCatalogTokens += s.totalTokens || 0;
    }

    let openTokens = 0;
    for (const entry of this.activeTools.values()) {
      openTokens += entry.tool.tokens || 0;
    }

    const effectiveTokens =
      this.settings.mode === 'proxy' ? this.metaTokens : this.metaTokens + openTokens;
    const savedTokens = Math.max(0, totalCatalogTokens - effectiveTokens);
    const savedPercent =
      totalCatalogTokens > 0 ? Number(((savedTokens / totalCatalogTokens) * 100).toFixed(1)) : 0;

    return {
      mode: this.settings.mode,
      metaTools: this.metaTools.length,
      metaTokens: this.metaTokens,
      openTools: this.activeTools.size,
      openTokens,
      effectiveContextTokens: effectiveTokens,
      totalCatalogTools,
      totalCatalogTokens,
      savedTokens,
      savedPercent,
    };
  }

  _writeLiveState() {
    try {
      const state = {
        pid: process.pid,
        startedAt: this.sessionStartedAt,
        updatedAt: new Date().toISOString(),
        mode: this.settings.mode,
        wrapServer: this.wrapServer,
        budget: this._computeBudget(),
        runningBackends: this.pool ? this.pool.getRunningServers() : [],
        activeTools: [...this.activeTools.entries()].map(([key, e]) => ({
          key,
          server: e.server,
          name: e.tool.name,
          exposedName: e.exposedName,
          group: `${e.server}/${e.tool.group || 'general'}`,
          tokens: e.tool.tokens || 0,
          openedAt: e.openedAt,
        })),
        stats: this.sessionStats,
      };
      writeJsonAtomic(this.catalogManager.paths.liveSessionFile, state);
    } catch {
      // telemetry write failure should never break MCP protocol
    }
  }

  _writeRpc(obj) {
    process.stdout.write(JSON.stringify(obj) + '\n');
  }

  _emitToolsListChanged() {
    if (this.settings.mode !== 'dynamic') return false;
    this.sessionStats.listChangedEmitted += 1;
    this._writeRpc({
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
    });
    return true;
  }

  async _handleBackendToolsChanged(serverName, client) {
    try {
      const rawTools = await client.listTools(20_000);
      this.catalogManager.ingestServerTools(serverName, rawTools, {
        serverInfo: client.serverInfo,
        instructions: client.instructions,
      });
      this._rebuildSearchIndex();
      // Refresh schemas of any currently active tools from this server
      let touched = false;
      const byName = new Map((this.catalogManager.catalog.servers[serverName]?.tools || []).map((t) => [t.name, t]));
      for (const [key, entry] of [...this.activeTools]) {
        if (entry.server !== serverName) continue;
        const fresh = byName.get(entry.tool.name);
        if (fresh) {
          entry.tool = fresh;
          touched = true;
        } else {
          this.activeTools.delete(key);
          this.exposedIndex.delete(entry.exposedName);
          touched = true;
        }
      }
      if (touched) {
        this._emitToolsListChanged();
        this._writeLiveState();
      }
    } catch (err) {
      this._log(`Failed refreshing backend tools for ${serverName}: ${err.message}`);
    }
  }

  /**
   * Ensure a server has cached tools in catalog (if unsynced, sync live on demand).
   */
  async _ensureServerIndexed(serverName) {
    const existing = this.catalogManager.catalog.servers[serverName];
    if (existing && Array.isArray(existing.tools) && existing.tools.length > 0) return existing;
    const cfg = this.catalogManager.getServerConfig(serverName);
    if (!cfg) return null;
    const client = await this.pool.acquire(serverName);
    const rawTools = await client.listTools(Number(cfg.startupTimeoutMs || 25_000));
    const entry = this.catalogManager.ingestServerTools(serverName, rawTools, {
      serverInfo: client.serverInfo,
      instructions: client.instructions,
    });
    this._rebuildSearchIndex();
    return entry;
  }

  /**
   * Build the `tools/list` response for the host agent.
   */
  getExposedToolsList() {
    if (this.settings.mode === 'proxy') {
      return [...this.metaTools];
    }
    const list = [...this.metaTools];
    const usedNames = new Set(this.metaToolNames);
    const maxDesc = Number(this.settings.maxDescriptionChars || 0);

    for (const entry of this.activeTools.values()) {
      let exposedName = entry.exposedName;
      if (usedNames.has(exposedName)) {
        exposedName = makeExposedName(entry.server, `${entry.tool.name}_${usedNames.size}`);
        entry.exposedName = exposedName;
      }
      usedNames.add(exposedName);

      const clean = sanitizeToolDefinition(
        {
          name: exposedName,
          description: `[${entry.server}] ${entry.tool.description || ''}`.trim(),
          inputSchema: entry.tool.inputSchema,
        },
        {
          flattenUnions: this.settings.flattenUnions,
          stripSurrogatePatterns: true,
          maxDescriptionChars: maxDesc,
        },
      );
      list.push(clean);
    }
    return list;
  }

  async _handleToolCatalog(args = {}) {
    const budget = this._computeBudget();
    if (args.only_open) {
      return {
        budget,
        runningBackends: this.pool.getRunningServers(),
        openTools: [...this.activeTools.entries()].map(([key, e]) => ({
          tool: key,
          nativeName: this.settings.mode === 'dynamic' ? e.exposedName : null,
          group: `${e.server}/${e.tool.group || 'general'}`,
          tokens: e.tool.tokens || 0,
          params: formatParamSignature(e.tool.inputSchema),
        })),
      };
    }

    const filtered = this._getFilteredCatalog();
    if (args.server) {
      const sName = String(args.server).trim();
      if (this.allowedServers && !this.allowedServers.has(sName)) {
        return { error: `Server "${sName}" is not in allowed scope.` };
      }
      let sData = filtered.servers?.[sName];
      if (!sData || !sData.tools?.length) {
        try {
          sData = await this._ensureServerIndexed(sName);
        } catch (err) {
          return { error: `Server "${sName}" is not indexed and live sync failed: ${err.message}` };
        }
      }
      if (!sData) return { error: `Unknown server "${sName}"` };
      return {
        server: sName,
        toolCount: sData.toolCount,
        totalTokens: sData.totalTokens,
        running: this.pool.isRunning(sName),
        syncStatus: sData.syncStatus,
        groups: (sData.groups || []).map((g) => ({
          group: g.id,
          count: g.count,
          tokens: g.tokens,
          description: g.description,
          tools: (sData.tools || [])
            .filter((t) => (t.group || 'general') === g.group)
            .map((t) => `${sName}:${t.name}${this.activeTools.has(makeToolKey(sName, t.name)) ? ' [OPEN]' : ''}`),
        })),
      };
    }

    const servers = [];
    const allNames = this.allowedServers
      ? [...this.allowedServers]
      : [...new Set([...this.catalogManager.listServerNames(), ...Object.keys(filtered.servers || {})])].sort();

    for (const name of allNames) {
      const cfg = this.catalogManager.getServerConfig(name);
      const sData = filtered.servers?.[name];
      const enabled = cfg ? cfg.enabled !== false : sData?.enabled !== false;
      if (!enabled) continue;
      const openCount = [...this.activeTools.values()].filter((e) => e.server === name).length;
      servers.push({
        server: name,
        tools: sData?.toolCount || 0,
        open: openCount,
        tokens: sData?.totalTokens || 0,
        running: this.pool.isRunning(name),
        status: sData?.syncStatus || 'unsynced',
        groups: (sData?.groups || []).map((g) => `${g.id}(${g.count})`),
      });
    }

    return {
      budget,
      servers,
      tip: 'Call tool_search(query="...") to locate exact tools for your task, then tool_open(tools=[...], replace=true) to open ONLY what you need.',
    };
  }

  async _handleToolSearch(args = {}) {
    this.sessionStats.searches += 1;
    const query = String(args.query || '').trim();
    const topK = Number(args.top_k || this.settings.defaultSearchTopK || 15);
    const activeSet = new Set(this.activeTools.keys());

    // If wrapping a single unsynced server, auto-sync it on first search
    if (this.wrapServer && !(this.catalogManager.catalog.servers[this.wrapServer]?.tools?.length > 0)) {
      try {
        await this._ensureServerIndexed(this.wrapServer);
      } catch (err) {
        return { error: `Failed to index wrapped server "${this.wrapServer}": ${err.message}` };
      }
    }

    const res = this.searchEngine.search(query, {
      topK,
      server: args.server,
      group: args.group,
      activeSet,
    });

    const prereqs = this.searchEngine.resolvePrerequisites(
      res.matches.map((m) => m.tool),
      this._getFilteredCatalog(),
    );

    this._recordEvent('search', { query, matches: res.returned });

    return {
      ...res,
      prerequisitesSuggested: prereqs.added,
      workflowHints: prereqs.hints,
      budget: this._computeBudget(),
      nextStep:
        res.matches.length > 0
          ? 'Analyze the matches above and call tool_open(tools=[...], replace=true) at task start (or replace=false if expanding while stuck).'
          : 'No exact match. Try broader keywords, English/Chinese synonyms, or call tool_catalog() to browse servers and groups.',
    };
  }

  async _handleToolOpen(args = {}) {
    this.sessionStats.opens += 1;
    const reqTools = coerceStringArray(args.tools);
    const reqGroups = coerceStringArray(args.groups);
    const reqServers = coerceStringArray(args.servers);
    const replace = Boolean(args.replace);
    const includePrereqs = args.include_prerequisites !== false && this.settings.autoPrerequisites !== false;
    const warm = Boolean(args.warm);

    // Ensure requested servers are indexed if they were never synced before
    for (const sName of reqServers) {
      if (this.allowedServers && !this.allowedServers.has(sName)) continue;
      if (!this.catalogManager.catalog.servers[sName]?.tools?.length) {
        try {
          await this._ensureServerIndexed(sName);
        } catch (err) {
          this._log(`On-demand index of "${sName}" failed: ${err.message}`);
        }
      }
    }
    // Also ensure servers referenced in "server:tool" are indexed if missing
    for (const ref of reqTools) {
      const colon = ref.indexOf(':');
      if (colon > 0) {
        const sName = ref.slice(0, colon);
        if ((!this.allowedServers || this.allowedServers.has(sName)) && !this.catalogManager.catalog.servers[sName]?.tools?.length) {
          try {
            await this._ensureServerIndexed(sName);
          } catch {}
        }
      }
    }

    const resolvedKeys = new Set();
    const unresolved = [];
    const ambiguous = [];

    for (const ref of reqTools) {
      const hit = this.catalogManager.resolveToolRef(ref);
      if (!hit) {
        unresolved.push(ref);
      } else if (hit.ambiguous) {
        ambiguous.push({ ref, candidates: hit.candidates });
      } else if (this.allowedServers && !this.allowedServers.has(hit.server)) {
        unresolved.push(ref);
      } else {
        resolvedKeys.add(makeToolKey(hit.server, hit.tool.name));
      }
    }

    for (const gRef of reqGroups) {
      const keys = this.catalogManager.resolveGroupTools(gRef);
      if (keys.length === 0) {
        unresolved.push(`group:${gRef}`);
      } else {
        for (const k of keys) {
          const sName = k.slice(0, k.indexOf(':'));
          if (!this.allowedServers || this.allowedServers.has(sName)) resolvedKeys.add(k);
        }
      }
    }

    for (const sName of reqServers) {
      if (this.allowedServers && !this.allowedServers.has(sName)) {
        unresolved.push(`server:${sName}`);
        continue;
      }
      const keys = this.catalogManager.resolveServerTools(sName);
      if (keys.length === 0) unresolved.push(`server:${sName}`);
      else for (const k of keys) resolvedKeys.add(k);
    }

    // Auto-add prerequisites (e.g. rea:open_binary)
    let autoAddedPrereqs = [];
    let workflowHints = [];
    if (includePrereqs && resolvedKeys.size > 0) {
      const pr = this.searchEngine.resolvePrerequisites([...resolvedKeys], this._getFilteredCatalog());
      autoAddedPrereqs = pr.added;
      workflowHints = pr.hints;
      for (const k of pr.added) resolvedKeys.add(k);
    }

    // If replace=true, close everything NOT in resolvedKeys
    const closed = [];
    if (replace) {
      for (const [key, entry] of [...this.activeTools]) {
        if (!resolvedKeys.has(key)) {
          this.activeTools.delete(key);
          this.exposedIndex.delete(entry.exposedName);
          closed.push(key);
        }
      }
    }

    const cap = Number(this.settings.maxActiveTools || 40);
    const openedNow = [];
    const alreadyOpen = [];
    const skippedCap = [];
    const touchedServers = new Set();

    for (const key of resolvedKeys) {
      if (this.activeTools.has(key)) {
        alreadyOpen.push(key);
        touchedServers.add(key.slice(0, key.indexOf(':')));
        continue;
      }
      if (this.activeTools.size >= cap) {
        skippedCap.push(key);
        continue;
      }
      const hit = this.catalogManager.resolveToolRef(key);
      if (!hit || hit.ambiguous) continue;
      const exposedName = hit.tool.exposedName || makeExposedName(hit.server, hit.tool.name);
      this.activeTools.set(key, {
        server: hit.server,
        tool: hit.tool,
        exposedName,
        openedAt: new Date().toISOString(),
      });
      this.exposedIndex.set(exposedName, key);
      openedNow.push(key);
      touchedServers.add(hit.server);
    }

    const changed = openedNow.length > 0 || closed.length > 0;
    const listChangedSent = changed ? this._emitToolsListChanged() : false;
    // Brief settle window so host MCP clients (e.g. DSH) finish their async tools/list
    // refresh BEFORE the agent's very next turn begins — prevents 1-turn stale-list errors!
    const settleMs = Number(this.settings.listChangedSettleMs ?? 65);
    if (listChangedSent && settleMs > 0) {
      await new Promise((r) => setTimeout(r, settleMs));
    }

    // Collect newly opened backend server instructions (first time each server is opened)
    const serverInstructions = {};
    for (const sName of touchedServers) {
      if (this.surfacedServerInstructions.has(sName)) continue;
      const inst = this.catalogManager.catalog.servers[sName]?.instructions;
      if (inst && inst.trim()) {
        serverInstructions[sName] = inst.trim().slice(0, 1800);
        this.surfacedServerInstructions.add(sName);
      }
    }

    // Optional warm-up of backend processes
    const warmStatus = {};
    if (warm && touchedServers.size > 0) {
      await Promise.all(
        [...touchedServers].map(async (sName) => {
          try {
            await this.pool.acquire(sName);
            warmStatus[sName] = 'ready';
          } catch (err) {
            warmStatus[sName] = `error: ${err.message}`;
          }
        }),
      );
    }

    this._recordEvent('open', {
      replace,
      opened: openedNow.length,
      closed: closed.length,
      totalOpen: this.activeTools.size,
    });

    // Return compact specs of the opened tools so BOTH dynamic and non-refreshing clients can call immediately
    const openSpecs = [...resolvedKeys]
      .filter((k) => this.activeTools.has(k))
      .map((k) => {
        const e = this.activeTools.get(k);
        return {
          tool: k,
          exposedRawName: this.settings.mode === 'dynamic' ? e.exposedName : null,
          hostToolNameExample: this.settings.mode === 'dynamic' ? `mcp__toolgate__${e.exposedName}` : null,
          params: formatParamSignature(e.tool.inputSchema, 12),
          required: e.tool.inputSchema?.required || [],
          summary: truncate(e.tool.description, 220),
        };
      });

    return {
      ok: true,
      mode: this.settings.mode,
      replace,
      openedNow,
      alreadyOpen,
      autoAddedPrerequisites: autoAddedPrereqs,
      closed,
      unresolved,
      ambiguous,
      skippedDueToCap: skippedCap.length > 0 ? { limit: cap, tools: skippedCap } : undefined,
      workflowHints,
      serverInstructions: Object.keys(serverInstructions).length > 0 ? serverInstructions : undefined,
      warmStatus: warm ? warmStatus : undefined,
      toolsListNotificationSent: listChangedSent,
      budget: this._computeBudget(),
      specs: openSpecs,
      usageNote:
        this.settings.mode === 'dynamic'
          ? 'IMPORTANT: Opened native tools are prefixed by THIS gateway (e.g. mcp__toolgate__<server>__<tool>), NOT mcp__<server>__<tool>. You can call the newly exposed mcp__toolgate__... tool directly OR invoke tool_call(tool="server:name", arguments={...}) unambiguously.'
          : 'Call any opened tool via tool_call(tool="server:name", arguments={...}). Call tool_inspect(tools=[...]) if you need full nested JSON schemas.',
    };
  }

  async _handleToolClose(args = {}) {
    this.sessionStats.closes += 1;
    const all = Boolean(args.all);
    const reqTools = coerceStringArray(args.tools);
    const reqGroups = coerceStringArray(args.groups);
    const reqServers = coerceStringArray(args.servers);
    const stopServers = Boolean(args.stop_servers);

    const toClose = new Set();
    if (all) {
      for (const key of this.activeTools.keys()) toClose.add(key);
    } else {
      for (const ref of reqTools) {
        const hit = this.catalogManager.resolveToolRef(ref);
        if (hit && !hit.ambiguous) toClose.add(makeToolKey(hit.server, hit.tool.name));
        else if (this.activeTools.has(ref)) toClose.add(ref);
      }
      for (const gRef of reqGroups) {
        for (const k of this.catalogManager.resolveGroupTools(gRef)) {
          if (this.activeTools.has(k)) toClose.add(k);
        }
      }
      for (const sName of reqServers) {
        for (const [k, e] of this.activeTools) {
          if (e.server === sName) toClose.add(k);
        }
      }
    }

    const affectedServers = new Set();
    const closed = [];
    for (const key of toClose) {
      const entry = this.activeTools.get(key);
      if (!entry) continue;
      this.activeTools.delete(key);
      this.exposedIndex.delete(entry.exposedName);
      affectedServers.add(entry.server);
      closed.push(key);
    }

    const stoppedProcesses = [];
    if (stopServers) {
      for (const sName of affectedServers) {
        const stillHasOpen = [...this.activeTools.values()].some((e) => e.server === sName);
        if (!stillHasOpen) {
          const stopped = await this.pool.stopServer(sName);
          if (stopped) stoppedProcesses.push(sName);
        }
      }
    }

    const listChangedSent = closed.length > 0 ? this._emitToolsListChanged() : false;
    const settleMs = Number(this.settings.listChangedSettleMs ?? 65);
    if (listChangedSent && settleMs > 0) {
      await new Promise((r) => setTimeout(r, settleMs));
    }
    this._recordEvent('close', { closed: closed.length, remainingOpen: this.activeTools.size });

    return {
      ok: true,
      closed,
      stoppedProcesses,
      toolsListNotificationSent: listChangedSent,
      budget: this._computeBudget(),
    };
  }

  async _handleToolInspect(args = {}) {
    const refs = coerceStringArray(args.tools).slice(0, 12);
    const results = [];
    const unresolved = [];

    for (const ref of refs) {
      const hit = this.catalogManager.resolveToolRef(ref);
      if (!hit) {
        unresolved.push(ref);
      } else if (hit.ambiguous) {
        results.push({ ref, ambiguous: true, candidates: hit.candidates });
      } else {
        const key = makeToolKey(hit.server, hit.tool.name);
        const prereq = this.searchEngine.resolvePrerequisites([key], this._getFilteredCatalog());
        results.push({
          tool: key,
          server: hit.server,
          group: `${hit.server}/${hit.tool.group || 'general'}`,
          open: this.activeTools.has(key),
          nativeName: this.settings.mode === 'dynamic' ? hit.tool.exposedName : null,
          tokens: hit.tool.tokens || 0,
          description: hit.tool.description,
          inputSchema: hit.tool.inputSchema,
          prerequisites: prereq.added,
          hints: prereq.hints,
        });
      }
    }
    return { tools: results, unresolved };
  }

  async _invokeBackendTool(serverName, rawToolName, toolArgs) {
    this.sessionStats.calls += 1;
    this._recordEvent('call', { tool: makeToolKey(serverName, rawToolName) });
    return this.pool.callTool(serverName, rawToolName, toolArgs || {});
  }

  async _handleToolCallMeta(args = {}) {
    const ref = String(args.tool || '').trim();
    if (!ref) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Missing required parameter "tool" (expected "server:tool_name").' }],
      };
    }

    const hit = this.catalogManager.resolveToolRef(ref);
    if (!hit) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Tool "${ref}" not found in catalog. Call tool_search(query="...") first.` }],
      };
    }
    if (hit.ambiguous) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Tool name "${ref}" is ambiguous across servers: ${hit.candidates.join(', ')}. Use full "server:tool_name" format.`,
          },
        ],
      };
    }

    const key = makeToolKey(hit.server, hit.tool.name);
    if (this.settings.strictOpen && !this.activeTools.has(key)) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Strict mode: "${key}" is not open yet. Call tool_open(tools=["${key}"]) first.`,
          },
        ],
      };
    }

    // Track in active set if not already open (in non-strict mode) so telemetry reflects reality
    if (!this.activeTools.has(key) && this.activeTools.size < Number(this.settings.maxActiveTools || 40)) {
      const exposedName = hit.tool.exposedName || makeExposedName(hit.server, hit.tool.name);
      this.activeTools.set(key, {
        server: hit.server,
        tool: hit.tool,
        exposedName,
        openedAt: new Date().toISOString(),
      });
      this.exposedIndex.set(exposedName, key);
      this._emitToolsListChanged();
    }

    try {
      const result = await this._invokeBackendTool(hit.server, hit.tool.name, args.arguments || {});
      return result;
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Backend call "${key}" failed: ${err.message}` }],
      };
    }
  }

  _wrapJsonResult(obj) {
    return {
      content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }],
    };
  }

  async handleRpcMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const { id, method, params } = msg;

    // Notifications (no id)
    if (id === undefined || id === null) {
      if (method === 'notifications/initialized') {
        this.initialized = true;
      }
      return;
    }

    try {
      let result;
      switch (method) {
        case 'initialize': {
          const reqVer = params?.protocolVersion;
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(reqVer) ? reqVer : '2025-03-26';
          result = {
            protocolVersion,
            capabilities: {
              tools: { listChanged: this.settings.mode === 'dynamic' },
            },
            serverInfo: {
              name: 'mcp-tool-gate',
              version: '1.0.0',
            },
            instructions: this.catalogManager.buildCompactInstructions(this.settings.mode),
          };
          break;
        }

        case 'ping': {
          result = {};
          break;
        }

        case 'tools/list': {
          result = { tools: this.getExposedToolsList() };
          break;
        }

        case 'tools/call': {
          const name = params?.name;
          const toolArgs = params?.arguments || {};

          if (name === 'tool_catalog') {
            result = this._wrapJsonResult(await this._handleToolCatalog(toolArgs));
          } else if (name === 'tool_search') {
            result = this._wrapJsonResult(await this._handleToolSearch(toolArgs));
          } else if (name === 'tool_open') {
            result = this._wrapJsonResult(await this._handleToolOpen(toolArgs));
          } else if (name === 'tool_close') {
            result = this._wrapJsonResult(await this._handleToolClose(toolArgs));
          } else if (name === 'tool_inspect') {
            result = this._wrapJsonResult(await this._handleToolInspect(toolArgs));
          } else if (name === 'tool_call') {
            result = await this._handleToolCallMeta(toolArgs);
          } else {
            // Direct call to a dynamically exposed backend tool!
            const key = this.exposedIndex.get(name);
            let target = key ? this.activeTools.get(key) : null;
            if (!target) {
              // Fallback: resolve by exposedName from catalog if client called cached name
              const hit = this.catalogManager.resolveToolRef(name);
              if (hit && !hit.ambiguous) {
                target = { server: hit.server, tool: hit.tool };
              }
            }
            if (!target) {
              result = {
                isError: true,
                content: [
                  {
                    type: 'text',
                    text: `Tool "${name}" is not currently open. Call tool_search(query="...") and tool_open(...) first.`,
                  },
                ],
              };
            } else {
              try {
                result = await this._invokeBackendTool(target.server, target.tool.name, toolArgs);
              } catch (err) {
                result = {
                  isError: true,
                  content: [
                    {
                      type: 'text',
                      text: `Backend tool "${target.server}:${target.tool.name}" failed: ${err.message}`,
                    },
                  ],
                };
              }
            }
          }
          break;
        }

        case 'resources/list': {
          result = { resources: [] };
          break;
        }
        case 'resources/templates/list': {
          result = { resourceTemplates: [] };
          break;
        }
        case 'prompts/list': {
          result = { prompts: [] };
          break;
        }

        default: {
          this._writeRpc({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          });
          return;
        }
      }

      this._writeRpc({ jsonrpc: '2.0', id, result });
    } catch (err) {
      this._writeRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || String(err) },
      });
    }
  }

  startStdio() {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

    rl.on('line', (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (err) {
        this._log(`Invalid JSON-RPC line on stdin: ${err.message}`);
        return;
      }
      this.handleRpcMessage(msg).catch((err) => {
        this._log(`Unhandled RPC error: ${err.message}`);
      });
    });

    const shutdown = async () => {
      if (this.stopping) return;
      this.stopping = true;
      try {
        rl.close();
      } catch {}
      await this.pool.stopAll();
      process.exit(0);
    };

    rl.on('close', shutdown);
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.stdout.on('error', shutdown);
  }
}
