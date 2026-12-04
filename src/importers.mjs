/**
 * Multi-Agent MCP Server Auto-Importers (Read-Only).
 *
 * Automatically discovers and parses existing MCP server definitions from:
 *  - DSH (DeepSeek Harness): ~/.dsh/profiles/{web,tauri}/cordis.patch.yml
 *  - Antigravity: ~/.gemini/config/mcp_config.json + plugins/* /mcp_config.json
 *  - Codex: ~/.codex/config.toml
 *  - Claude Code / Claude Desktop: ~/.claude.json, %APPDATA%/Claude/claude_desktop_config.json
 *  - Cursor / Generic mcpServers JSON files
 */

import fs from 'node:fs';
import path from 'node:path';
import { getHomeDir } from './utils.mjs';

const SKIP_SELF_NAMES = new Set(['toolgate', 'mcp-tool-gate', 'mcp_tool_gate']);
const SKIP_INTERNAL_NAMES = new Set(['node_repl', 'cua_repl', 'file-locator', 'token-monitor', 'locator', 'monitor']);

function unquoteYaml(val) {
  const s = val.trim();
  if (!s) return '';
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1).replace(/\\([\\"nrt])/g, (_, ch) => {
        if (ch === 'n') return '\n';
        if (ch === 'r') return '\r';
        if (ch === 't') return '\t';
        return ch;
      });
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

/**
 * Parse `@deepseek-ai/dsh-mcp-client` entries from a DSH `cordis.patch.yml`.
 * Zero external dependencies — handles YAML lists, nested config/args/env/headers,
 * Windows paths, comments, and `disabled: true`.
 */
export function parseDshCordisYaml(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const servers = {};

  // Locate each `- id: ...` item block inside the file
  const items = [];
  let cur = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.search(/\S/);

    // New list item with `- id:`
    const idMatch = line.match(/^(\s*)-\s+id:\s*(.+)$/);
    if (idMatch) {
      if (cur) items.push(cur);
      cur = { indent: idMatch[1].length, id: unquoteYaml(idMatch[2]), lines: [line] };
      continue;
    }

    if (cur) {
      // If a sibling or parent list item starts at <= cur.indent, finish current item
      if (indent <= cur.indent && trimmed.startsWith('-')) {
        items.push(cur);
        cur = null;
      } else if (indent < cur.indent) {
        items.push(cur);
        cur = null;
      } else {
        cur.lines.push(line);
      }
    }
  }
  if (cur) items.push(cur);

  for (const item of items) {
    const block = item.lines.join('\n');
    if (!block.includes('@deepseek-ai/dsh-mcp-client')) continue;

    let disabled = false;
    let serverName = null;
    let transport = 'stdio';
    let command = null;
    const args = [];
    const env = {};
    const headers = {};
    let cwd = null;
    let url = null;
    let toolCallTimeoutMs = null;

    let section = null; // 'args' | 'env' | 'headers' | null
    let sectionIndent = -1;

    for (let j = 1; j < item.lines.length; j++) {
      const line = item.lines[j];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const indent = line.search(/\S/);

      // Item-level `disabled:` (sits at item.indent + 2)
      if (indent === item.indent + 2 && /^disabled:\s*/.test(trimmed)) {
        disabled = /^disabled:\s*true\b/i.test(trimmed);
        section = null;
        continue;
      }

      if (section && indent <= sectionIndent) {
        section = null;
        sectionIndent = -1;
      }

      if (section === 'args') {
        const m = trimmed.match(/^-\s+(.+)$/);
        if (m) args.push(unquoteYaml(m[1]));
        continue;
      }

      if (section === 'env' || section === 'headers') {
        const m = trimmed.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
        if (m) {
          const val = unquoteYaml(m[2]);
          if (section === 'env') env[m[1]] = val;
          else headers[m[1]] = val;
        }
        continue;
      }

      const kv = trimmed.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
      if (!kv) continue;
      const [, k, rawV] = kv;
      const v = unquoteYaml(rawV);

      if (k === 'args' && !rawV.trim()) {
        section = 'args';
        sectionIndent = indent;
      } else if (k === 'args' && rawV.trim().startsWith('[')) {
        try {
          const parsed = JSON.parse(rawV.trim().replace(/'/g, '"'));
          if (Array.isArray(parsed)) args.push(...parsed.map(String));
        } catch {}
      } else if (k === 'env' && !rawV.trim()) {
        section = 'env';
        sectionIndent = indent;
      } else if (k === 'headers' && !rawV.trim()) {
        section = 'headers';
        sectionIndent = indent;
      } else if (k === 'serverName') {
        serverName = v;
      } else if (k === 'transport') {
        transport = v;
      } else if (k === 'command') {
        command = v;
      } else if (k === 'cwd') {
        cwd = v;
      } else if (k === 'url') {
        url = v;
      } else if (k === 'toolCallTimeoutMs') {
        const n = Number(v);
        if (Number.isFinite(n)) toolCallTimeoutMs = n;
      }
    }

    if (!serverName) continue;
    if (SKIP_SELF_NAMES.has(serverName.toLowerCase())) continue;

    // Unwrap sanitize-proxy.mjs if encountered so ToolGate talks directly to the real child
    let finalCommand = command;
    let finalArgs = args;
    const finalEnv = { ...env };
    if (
      finalArgs.some((a) => /sanitize-proxy\.mjs/i.test(a)) &&
      finalEnv.WMCP_CHILD
    ) {
      finalCommand = finalEnv.WMCP_CHILD;
      try {
        finalArgs = finalEnv.WMCP_ARGS ? JSON.parse(finalEnv.WMCP_ARGS) : [];
      } catch {
        finalArgs = [];
      }
      delete finalEnv.WMCP_CHILD;
      delete finalEnv.WMCP_ARGS;
      delete finalEnv.WMCP_FLATTEN;
    }

    const entry = {
      transport,
      enabled: !SKIP_INTERNAL_NAMES.has(serverName.toLowerCase()),
      originallyDisabledInSource: disabled,
      source: `dsh:${path.basename(path.dirname(filePath))}`,
      dshId: item.id,
    };
    if (transport === 'streamable-http') {
      entry.url = url;
      if (Object.keys(headers).length > 0) entry.headers = headers;
    } else {
      entry.command = finalCommand;
      if (finalArgs.length > 0) entry.args = finalArgs;
      if (cwd) entry.cwd = cwd;
      if (Object.keys(finalEnv).length > 0) entry.env = finalEnv;
    }
    if (toolCallTimeoutMs) entry.toolCallTimeoutMs = toolCallTimeoutMs;

    servers[serverName] = entry;
  }

  return servers;
}

/**
 * Parse Codex `~/.codex/config.toml` `[mcp_servers.<name>]` sections.
 */
export function parseCodexToml(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const servers = {};

  let currentServer = null;
  let inEnv = false;

  const parseTomlVal = (v) => {
    const s = v.trim();
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1);
    if (s.startsWith('"') && s.endsWith('"')) {
      try {
        return JSON.parse(s);
      } catch {
        return s.slice(1, -1);
      }
    }
    if (s.startsWith('[') && s.endsWith(']')) {
      const inner = s.slice(1, -1).trim();
      if (!inner) return [];
      const arr = [];
      const re = /'([^']*)'|"((?:[^"\\]|\\.)*)"/g;
      let m;
      while ((m = re.exec(inner)) !== null) {
        if (m[1] !== undefined) arr.push(m[1]);
        else {
          try {
            arr.push(JSON.parse(`"${m[2]}"`));
          } catch {
            arr.push(m[2]);
          }
        }
      }
      return arr;
    }
    return s;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const sec = trimmed.match(/^\[([^\]]+)\]$/);
    if (sec) {
      const header = sec[1].trim();
      const envM = header.match(/^mcp_servers\.([A-Za-z0-9_.-]+)\.env$/);
      const srvM = header.match(/^mcp_servers\.([A-Za-z0-9_.-]+)$/);
      if (envM) {
        currentServer = envM[1].replace(/^["']|["']$/g, '');
        inEnv = true;
        if (!servers[currentServer]) {
          servers[currentServer] = { transport: 'stdio', enabled: true, source: 'codex' };
        }
        if (!servers[currentServer].env) servers[currentServer].env = {};
      } else if (srvM) {
        currentServer = srvM[1].replace(/^["']|["']$/g, '');
        inEnv = false;
        if (!servers[currentServer]) {
          servers[currentServer] = { transport: 'stdio', enabled: true, source: 'codex' };
        }
      } else {
        currentServer = null;
        inEnv = false;
      }
      continue;
    }

    if (!currentServer) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const rawV = trimmed.slice(eq + 1).trim();
    const val = parseTomlVal(rawV);

    if (inEnv) {
      servers[currentServer].env[k] = String(val);
    } else if (k === 'command') {
      servers[currentServer].command = String(val);
    } else if (k === 'args' && Array.isArray(val)) {
      servers[currentServer].args = val;
    } else if (k === 'cwd') {
      servers[currentServer].cwd = String(val);
    } else if (k === 'url') {
      servers[currentServer].transport = 'streamable-http';
      servers[currentServer].url = String(val);
    } else if (k === 'tool_timeout_sec' && typeof val === 'number') {
      servers[currentServer].toolCallTimeoutMs = Math.round(val * 1000);
    } else if (k === 'startup_timeout_sec' && typeof val === 'number') {
      servers[currentServer].startupTimeoutMs = Math.round(val * 1000);
    } else if (k === 'enabled' && typeof val === 'boolean') {
      servers[currentServer].originallyDisabledInSource = !val;
    }
  }

  for (const name of Object.keys(servers)) {
    if (SKIP_SELF_NAMES.has(name.toLowerCase()) || SKIP_INTERNAL_NAMES.has(name.toLowerCase())) {
      delete servers[name];
    }
  }
  return servers;
}

/**
 * Parse standard `{ mcpServers: { ... } }` JSON (Antigravity, Claude, Cursor, Generic).
 */
export function parseMcpServersJson(filePath, sourceLabel) {
  if (!fs.existsSync(filePath)) return {};
  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return {};
  }
  const map = data?.mcpServers || {};
  const out = {};

  for (const [name, cfg] of Object.entries(map)) {
    if (!cfg || typeof cfg !== 'object') continue;
    if (SKIP_SELF_NAMES.has(name.toLowerCase()) || SKIP_INTERNAL_NAMES.has(name.toLowerCase())) continue;

    const url = cfg.url || cfg.serverUrl;
    const entry = {
      transport: url ? 'streamable-http' : 'stdio',
      enabled: true,
      originallyDisabledInSource: Boolean(cfg.disabled),
      source: sourceLabel,
    };
    if (url) {
      entry.url = url;
      if (cfg.headers) entry.headers = cfg.headers;
    } else if (cfg.command) {
      entry.command = cfg.command;
      if (Array.isArray(cfg.args) && cfg.args.length > 0) entry.args = cfg.args;
      if (cfg.cwd) entry.cwd = cfg.cwd;
      if (cfg.env && Object.keys(cfg.env).length > 0) entry.env = cfg.env;
    } else {
      continue;
    }
    out[name] = entry;
  }
  return out;
}

/**
 * Discover and merge MCP servers from chosen source(s).
 * Priority when merging "all": DSH web > DSH tauri > Antigravity > Codex > Claude > Cursor
 * (so the newest/richest DSH config wins on duplicate server names).
 */
export function importFromTarget(target = 'all', customFile = null) {
  const home = getHomeDir();
  const discovered = [];

  if (customFile) {
    const ext = path.extname(customFile).toLowerCase();
    let parsed = {};
    if (ext === '.yml' || ext === '.yaml') parsed = parseDshCordisYaml(customFile);
    else if (ext === '.toml') parsed = parseCodexToml(customFile);
    else parsed = parseMcpServersJson(customFile, `file:${path.basename(customFile)}`);
    discovered.push({ source: customFile, servers: parsed });
  } else {
    const want = (t) => target === 'all' || target === t;

    // Lowest priority first so higher-priority sources override cleanly
    if (want('cursor')) {
      const p = path.join(home, '.cursor', 'mcp.json');
      if (fs.existsSync(p)) discovered.push({ source: p, servers: parseMcpServersJson(p, 'cursor') });
    }
    if (want('claude')) {
      for (const p of [
        path.join(home, '.claude.json'),
        path.join(process.env.APPDATA || '', 'Claude', 'claude_desktop_config.json'),
      ]) {
        if (p && fs.existsSync(p)) discovered.push({ source: p, servers: parseMcpServersJson(p, 'claude') });
      }
    }
    if (want('codex')) {
      const p = path.join(home, '.codex', 'config.toml');
      if (fs.existsSync(p)) discovered.push({ source: p, servers: parseCodexToml(p) });
    }
    if (want('antigravity')) {
      const main = path.join(home, '.gemini', 'config', 'mcp_config.json');
      if (fs.existsSync(main)) {
        discovered.push({ source: main, servers: parseMcpServersJson(main, 'antigravity') });
      }
      const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
      if (fs.existsSync(pluginsDir)) {
        for (const d of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
          if (!d.isDirectory()) continue;
          if (d.name === 'file-locator' || d.name === 'token-monitor') continue;
          const pmcp = path.join(pluginsDir, d.name, 'mcp_config.json');
          if (fs.existsSync(pmcp)) {
            discovered.push({ source: pmcp, servers: parseMcpServersJson(pmcp, `antigravity:${d.name}`) });
          }
        }
      }
    }
    const dshHome = process.env.DSH_HOME ? path.resolve(process.env.DSH_HOME) : path.join(home, '.dsh');
    if (want('dsh') || want('dsh-tauri')) {
      const p = path.join(dshHome, 'profiles', 'tauri', 'cordis.patch.yml');
      if (fs.existsSync(p)) discovered.push({ source: p, servers: parseDshCordisYaml(p) });
    }
    if (want('dsh') || want('dsh-web')) {
      const p = path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
      if (fs.existsSync(p)) discovered.push({ source: p, servers: parseDshCordisYaml(p) });
    }
  }

  // Normalize canonical names so `android-root-mcp` and `android_root`, `ppt-mcp` and `ppt_mcp` don't duplicate
  const ALIAS_MAP = {
    'android-root-mcp': 'android_root',
    'ppt-mcp': 'ppt_mcp',
    cad: 'cad_mcp',
    'cad-mcp': 'cad_mcp',
  };

  const merged = {};
  const sourcesUsed = [];

  for (const batch of discovered) {
    const count = Object.keys(batch.servers).length;
    if (count > 0) sourcesUsed.push({ source: batch.source, count });
    for (const [rawName, cfg] of Object.entries(batch.servers)) {
      const name = ALIAS_MAP[rawName] || rawName;
      if (SKIP_INTERNAL_NAMES.has(name.toLowerCase())) continue;
      const prev = merged[name];
      merged[name] = {
        ...cfg,
        ...(prev?.startupTimeoutMs && !cfg.startupTimeoutMs ? { startupTimeoutMs: prev.startupTimeoutMs } : {}),
        ...(prev?.toolCallTimeoutMs && !cfg.toolCallTimeoutMs ? { toolCallTimeoutMs: prev.toolCallTimeoutMs } : {}),
      };
    }
  }

  return { merged, sourcesUsed };
}
