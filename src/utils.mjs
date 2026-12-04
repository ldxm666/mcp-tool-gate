/**
 * Core path resolution, JSON I/O, token estimation, and shared utilities.
 * Zero external dependencies — pure Node.js ESM (>=18).
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');

export function resolveDataDir(customDir) {
  const dir = customDir || process.env.TOOLGATE_HOME || path.join(PROJECT_ROOT, 'data');
  return path.resolve(dir);
}

export function getPaths(dataDir) {
  const root = resolveDataDir(dataDir);
  return {
    root,
    configDir: path.join(root, 'config'),
    stateDir: path.join(root, 'state'),
    backupDir: path.join(root, 'backups'),
    serversFile: path.join(root, 'config', 'servers.json'),
    settingsFile: path.join(root, 'config', 'settings.json'),
    rulesFile: path.join(root, 'config', 'rules.json'),
    catalogFile: path.join(root, 'state', 'catalog.json'),
    liveSessionFile: path.join(root, 'state', 'live-session.json'),
    logFile: path.join(root, 'state', 'toolgate.log'),
  };
}

export function ensureDirs(paths) {
  for (const d of [paths.root, paths.configDir, paths.stateDir, paths.backupDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

export function readJson(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * Estimate token count for JSON schema / prompt text.
 * Empirically, JSON schemas tokenize at ~3.6-4.0 UTF-8 bytes per token across
 * DeepSeek, Claude, GPT, and Gemini tokenizers.
 */
export function estimateTokens(input) {
  if (!input) return 0;
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const bytes = Buffer.byteLength(text, 'utf8');
  return Math.max(1, Math.ceil(bytes / 3.8));
}

export function estimateToolTokens(tool) {
  const payload = {
    name: tool.name,
    description: tool.description || '',
    inputSchema: tool.inputSchema || { type: 'object', properties: {} },
  };
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  return { bytes, tokens: Math.max(1, Math.ceil(bytes / 3.8)) };
}

/**
 * Deterministic, provider-safe exposed MCP tool name for (server, rawToolName).
 *
 * DeepSeek / OpenAI enforce <= 64 chars and `[A-Za-z0-9_-]` on function names.
 * Because host clients like DSH prefix `mcp__<gatewayName>__` (up to ~16 chars),
 * we keep ToolGate's own exposed tool name <= 46 chars so `mcp__toolgate__<name>`
 * stays <= 62 chars without triggering ugly host-side hash truncation!
 */
const MAX_EXPOSED_NAME = 46;
const SAFE_CHARS = /[^A-Za-z0-9_-]/g;

export function makeExposedName(serverName, rawName, maxLen = MAX_EXPOSED_NAME) {
  const s = String(serverName).replace(SAFE_CHARS, '_');
  const r = String(rawName).replace(SAFE_CHARS, '_');
  // Avoid redundant prefix like dexkit__dexkit_find_class -> still use server__raw
  // unless strictly too long, so parsing / readability stays predictable.
  const joined = `${s}__${r}`;
  if (joined.length <= maxLen) return joined;
  // Try stripping redundant server prefix from rawName first (e.g. dexkit__dexkit_find_class -> dexkit__find_class)
  const lowerS = s.toLowerCase();
  const lowerR = r.toLowerCase();
  if (lowerR.startsWith(`${lowerS}_`)) {
    const compact = `${s}__${r.slice(s.length + 1)}`;
    if (compact.length <= maxLen) return compact;
  }
  const hash = crypto.createHash('sha256').update(`${serverName}\0${rawName}`).digest('hex').slice(0, 8);
  return `${joined.slice(0, maxLen - 9)}_${hash}`;
}

/**
 * Canonical tool key: "<server>:<rawName>"
 */
export function makeToolKey(serverName, rawName) {
  return `${serverName}:${rawName}`;
}

export function parseToolKey(key) {
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (!trimmed) return null;
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0) {
    return { server: trimmed.slice(0, colonIdx), name: trimmed.slice(colonIdx + 1) };
  }
  const dunderIdx = trimmed.indexOf('__');
  if (dunderIdx > 0) {
    return { server: trimmed.slice(0, dunderIdx), name: trimmed.slice(dunderIdx + 2) };
  }
  return { server: null, name: trimmed };
}

/**
 * Normalize string/array inputs (some MCP clients serialize arrays as JSON strings).
 */
export function coerceStringArray(val) {
  if (Array.isArray(val)) {
    return val.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return [];
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim()).filter(Boolean);
      } catch {
        // fall through to comma split
      }
    }
    return s.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Compact 1-line parameter signature for quick model consumption.
 * Example: "(path*: string, provider_id?: string, force?: boolean)"
 */
export function formatParamSignature(inputSchema, maxParams = 8) {
  const props = inputSchema?.properties;
  if (!props || typeof props !== 'object') return '()';
  const req = new Set(Array.isArray(inputSchema.required) ? inputSchema.required : []);
  const entries = Object.entries(props);
  if (entries.length === 0) return '()';
  // Required parameters first
  entries.sort(([a], [b]) => {
    const ra = req.has(a) ? 0 : 1;
    const rb = req.has(b) ? 0 : 1;
    return ra - rb;
  });
  const shown = entries.slice(0, maxParams).map(([k, v]) => {
    const t = Array.isArray(v?.type) ? v.type.filter((x) => x !== 'null')[0] || 'any' : (v?.type || (v?.enum ? 'enum' : 'any'));
    return `${k}${req.has(k) ? '*' : '?'}:${t}`;
  });
  const more = entries.length > maxParams ? `, +${entries.length - maxParams} more` : '';
  return `(${shown.join(', ')}${more})`;
}

export function truncate(str, maxLen = 140) {
  if (!str) return '';
  const single = String(str).replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) return single;
  return single.slice(0, maxLen - 1) + '…';
}

export function getHomeDir() {
  return os.homedir();
}

export function timestampSlug() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
