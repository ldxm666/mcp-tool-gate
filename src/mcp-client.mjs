/**
 * Pure Node.js MCP Client supporting both Stdio and Streamable HTTP transports.
 * Zero external dependencies — handles JSON-RPC 2.0, pagination, SSE responses,
 * graceful teardown, and clean Windows process spawning.
 */

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROTOCOL_VERSION = '2025-03-26';

export class StdioMcpClient extends EventEmitter {
  constructor(serverName, config, options = {}) {
    super();
    this.serverName = serverName;
    this.config = config;
    this.debug = Boolean(options.debug);
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.connected = false;
    this.closed = false;
    this.serverInfo = null;
    this.capabilities = null;
    this.instructions = '';
    this.stderrTail = [];
  }

  async connect(timeoutMs = 30_000) {
    if (this.connected) return;
    const { command, args = [], env = {}, cwd } = this.config;
    if (!command) throw new Error(`Server "${this.serverName}" missing "command"`);

    const mergedEnv = { ...process.env, ...env };
    // Avoid Windows native-DLL lock collisions (e.g. dexkit-mcp extracting libdexkit.dll to shared %TEMP%)
    if (
      process.platform === 'win32' &&
      !env.TEMP &&
      !env.TMP &&
      (/dexkit/i.test(this.serverName) || args.some((a) => /dexkit/i.test(a)))
    ) {
      const isoTmp = path.join(os.tmpdir(), `toolgate-${this.serverName}-${process.pid}`);
      try {
        fs.mkdirSync(isoTmp, { recursive: true });
        mergedEnv.TEMP = isoTmp;
        mergedEnv.TMP = isoTmp;
      } catch {}
    }
    const spawnOpts = {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: mergedEnv,
      windowsHide: true,
    };
    if (cwd) spawnOpts.cwd = cwd;

    this.child = spawn(command, args, spawnOpts);
    this.closed = false;

    const spawnErrPromise = new Promise((_, reject) => {
      this.child.once('error', (err) => {
        reject(new Error(`Failed to spawn "${this.serverName}" (${command}): ${err.message}`));
      });
    });

    this.child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        this.stderrTail.push(line);
        if (this.stderrTail.length > 30) this.stderrTail.shift();
        if (this.debug) {
          process.stderr.write(`[toolgate:${this.serverName}:stderr] ${line}\n`);
        }
      }
    });

    this.child.stdout.on('data', (chunk) => {
      this._onStdoutData(chunk.toString('utf8'));
    });

    this.child.on('close', (code, signal) => {
      this.connected = false;
      this.closed = true;
      const tail = this.stderrTail.slice(-5).join(' | ');
      const err = new Error(
        `Backend MCP "${this.serverName}" exited (code=${code}, signal=${signal})${tail ? `: ${tail}` : ''}`,
      );
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      this.emit('close', { code, signal });
    });

    const initResult = await Promise.race([
      this.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'mcp-tool-gate', version: '1.0.0' },
        },
        timeoutMs,
      ),
      spawnErrPromise,
    ]);

    this.serverInfo = initResult?.serverInfo || null;
    this.capabilities = initResult?.capabilities || {};
    this.instructions = typeof initResult?.instructions === 'string' ? initResult.instructions : '';
    this.notify('notifications/initialized', {});
    this.connected = true;
  }

  _onStdoutData(chunk) {
    this.buffer += chunk;
    while (this.buffer.length > 0) {
      // Support optional Content-Length framing if a server emits it
      if (this.buffer.startsWith('Content-Length:')) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) break;
        const header = this.buffer.slice(0, headerEnd);
        const m = header.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          this.buffer = this.buffer.slice(headerEnd + 4);
          continue;
        }
        const len = Number(m[1]);
        const bodyStart = headerEnd + 4;
        const byteBuf = Buffer.from(this.buffer.slice(bodyStart), 'utf8');
        if (byteBuf.length < len) break;
        const body = byteBuf.subarray(0, len).toString('utf8');
        this.buffer = byteBuf.subarray(len).toString('utf8');
        this._handleJsonLine(body);
        continue;
      }

      const nlIdx = this.buffer.indexOf('\n');
      if (nlIdx === -1) break;
      const line = this.buffer.slice(0, nlIdx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(nlIdx + 1);
      if (!line.trim()) continue;
      this._handleJsonLine(line);
    }
  }

  _handleJsonLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      if (this.debug) {
        process.stderr.write(`[toolgate:${this.serverName}:non-json] ${line.slice(0, 200)}\n`);
      }
      return;
    }

    // Response to our request
    if (msg.id !== undefined && msg.id !== null && (Object.hasOwn(msg, 'result') || Object.hasOwn(msg, 'error'))) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || JSON.stringify(msg.error));
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Server notification
    if (msg.method && msg.id === undefined) {
      this.emit('notification', msg);
      if (msg.method === 'notifications/tools/list_changed') {
        this.emit('tools_list_changed');
      }
      return;
    }

    // Server-initiated request (e.g. ping, roots/list) — reply minimally so backend never hangs
    if (msg.method && msg.id !== undefined) {
      if (msg.method === 'ping') {
        this._writeRaw({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'roots/list') {
        this._writeRaw({ jsonrpc: '2.0', id: msg.id, result: { roots: [] } });
      } else {
        this._writeRaw({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Method not supported by gateway client: ${msg.method}` },
        });
      }
    }
  }

  _writeRaw(payload) {
    if (!this.child || !this.child.stdin || !this.child.stdin.writable) {
      throw new Error(`Backend MCP "${this.serverName}" stdin is not writable`);
    }
    this.child.stdin.write(JSON.stringify(payload) + '\n');
  }

  notify(method, params) {
    try {
      this._writeRaw(params !== undefined ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', method });
    } catch {
      // ignore if closing
    }
  }

  request(method, params, timeoutMs = 60_000) {
    if (this.closed) {
      return Promise.reject(new Error(`Backend MCP "${this.serverName}" is closed`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Backend MCP "${this.serverName}" timed out on ${method} after ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this._writeRaw(
          params !== undefined ? { jsonrpc: '2.0', id, method, params } : { jsonrpc: '2.0', id, method },
        );
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async listTools(timeoutMs = 30_000) {
    const tools = [];
    let cursor = undefined;
    const seenCursors = new Set();
    for (let page = 0; page < 50; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : {}, timeoutMs);
      if (Array.isArray(res?.tools)) tools.push(...res.tools);
      if (!res?.nextCursor || seenCursors.has(res.nextCursor)) break;
      seenCursors.add(res.nextCursor);
      cursor = res.nextCursor;
    }
    return tools;
  }

  async callTool(name, args = {}, timeoutMs = 300_000) {
    return this.request('tools/call', { name, arguments: args || {} }, timeoutMs);
  }

  async close() {
    this.closed = true;
    this.connected = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`Backend MCP "${this.serverName}" closed`));
    }
    this.pending.clear();
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    try {
      child.stdin?.end();
    } catch {}
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once('close', finish);
      const t = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {}
        setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {}
          finish();
        }, 400).unref();
      }, 1200);
      if (typeof t.unref === 'function') t.unref();
    });
  }
}

export class HttpMcpClient extends EventEmitter {
  constructor(serverName, config, options = {}) {
    super();
    this.serverName = serverName;
    this.config = config;
    this.debug = Boolean(options.debug);
    this.nextId = 1;
    this.sessionId = null;
    this.connected = false;
    this.closed = false;
    this.serverInfo = null;
    this.capabilities = null;
    this.instructions = '';
  }

  async connect(timeoutMs = 20_000) {
    if (this.connected) return;
    const res = await this.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'mcp-tool-gate', version: '1.0.0' },
      },
      timeoutMs,
    );
    this.serverInfo = res?.serverInfo || null;
    this.capabilities = res?.capabilities || {};
    this.instructions = typeof res?.instructions === 'string' ? res.instructions : '';
    await this.notify('notifications/initialized', {});
    this.connected = true;
  }

  _headers() {
    const h = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.config.headers || {}),
    };
    if (this.sessionId) h['mcp-session-id'] = this.sessionId;
    return h;
  }

  async notify(method, params) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        await fetch(this.config.url, {
          method: 'POST',
          headers: this._headers(),
          body: JSON.stringify(params !== undefined ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', method }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // notifications are best-effort
    }
  }

  async request(method, params, timeoutMs = 60_000) {
    const id = this.nextId++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const resp = await fetch(this.config.url, {
        method: 'POST',
        headers: this._headers(),
        body: JSON.stringify(
          params !== undefined ? { jsonrpc: '2.0', id, method, params } : { jsonrpc: '2.0', id, method },
        ),
        signal: controller.signal,
      });

      const sid = resp.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;

      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`HTTP ${resp.status} from "${this.serverName}": ${body.slice(0, 300)}`);
      }

      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('text/event-stream')) {
        const raw = await resp.text();
        const messages = [];
        for (const block of raw.split(/\r?\n\r?\n/)) {
          const dataLines = block
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim());
          if (dataLines.length === 0) continue;
          const payload = dataLines.join('\n');
          if (!payload || payload === '[DONE]') continue;
          try {
            messages.push(JSON.parse(payload));
          } catch {}
        }
        const match = messages.find((m) => m.id === id) || messages[messages.length - 1];
        if (!match) throw new Error(`Empty SSE response from "${this.serverName}" on ${method}`);
        if (match.error) throw new Error(match.error.message || JSON.stringify(match.error));
        return match.result;
      }

      const json = await resp.json();
      if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async listTools(timeoutMs = 25_000) {
    const tools = [];
    let cursor = undefined;
    const seenCursors = new Set();
    for (let page = 0; page < 50; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : {}, timeoutMs);
      if (Array.isArray(res?.tools)) tools.push(...res.tools);
      if (!res?.nextCursor || seenCursors.has(res.nextCursor)) break;
      seenCursors.add(res.nextCursor);
      cursor = res.nextCursor;
    }
    return tools;
  }

  async callTool(name, args = {}, timeoutMs = 300_000) {
    return this.request('tools/call', { name, arguments: args || {} }, timeoutMs);
  }

  async close() {
    this.closed = true;
    this.connected = false;
  }
}

export function createBackendClient(serverName, config, options = {}) {
  const transport = config.transport || (config.url ? 'streamable-http' : 'stdio');
  if (transport === 'streamable-http' || transport === 'http') {
    return new HttpMcpClient(serverName, config, options);
  }
  return new StdioMcpClient(serverName, config, options);
}
