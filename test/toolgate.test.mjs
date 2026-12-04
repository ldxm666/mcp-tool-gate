import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

import { sanitizeSchema, sanitizeToolDefinition } from '../src/sanitizer.mjs';
import { CatalogManager } from '../src/catalog.mjs';
import { ToolSearchEngine } from '../src/search.mjs';
import { parseCodexToml, parseDshCordisYaml } from '../src/importers.mjs';
import { PROJECT_ROOT } from '../src/utils.mjs';

test('sanitizer strips lone-surrogate regex patterns and flattens nullable unions', () => {
  const dirty = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      path: {
        anyOf: [
          { type: 'string', pattern: '^[^\\uD800-\\uDFFF]*$' },
          { type: 'null' },
        ],
      },
      hexId: {
        type: ['string', 'null'],
        pattern: '^[0-9a-f]{8}$',
        default: null,
      },
    },
    required: ['path'],
  };

  const clean = sanitizeSchema(dirty, { flattenUnions: true, stripSurrogatePatterns: true });
  assert.equal(clean.$schema, undefined);
  assert.equal(clean.properties.path.type, 'string');
  assert.equal(clean.properties.path.pattern, undefined, 'surrogate regex must be stripped');
  assert.equal(clean.properties.hexId.type, 'string');
  assert.equal(clean.properties.hexId.pattern, '^[0-9a-f]{8}$', 'normal regex must be preserved');
  assert.equal(clean.properties.hexId.default, undefined);
});

test('bilingual search finds Chinese/English intents and auto-resolves REA prerequisites', () => {
  const fakeCatalog = {
    servers: {
      rea: {
        enabled: true,
        tools: [
          { name: 'open_binary', group: 'native-static', description: 'Open a PE/ELF/Mach-O binary for analysis', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }, tokens: 120 },
          { name: 'binary_session', group: 'native-static', description: 'Check active binary document session', inputSchema: { type: 'object', properties: {} }, tokens: 60 },
          { name: 'procedure_pseudo_code', group: 'native-static', description: 'Decompile procedure into C pseudocode', inputSchema: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] }, tokens: 110 },
          { name: 'inspect_web_page', group: 'web-browser', description: 'Inspect live browser web page DOM', inputSchema: { type: 'object', properties: {} }, tokens: 130 },
        ],
      },
      jadx_mcp: {
        enabled: true,
        tools: [
          { name: 'search_classes_by_keyword', group: 'search-xrefs', description: 'Search Android APK decompiled classes by keyword', inputSchema: { type: 'object', properties: { keyword: { type: 'string' } }, required: ['keyword'] }, tokens: 90 },
          { name: 'get_class_source', group: 'browse-decompile', description: 'Get decompiled Java source code of an APK class', inputSchema: { type: 'object', properties: { class_name: { type: 'string' } }, required: ['class_name'] }, tokens: 85 },
        ],
      },
      ppt_mcp: {
        enabled: true,
        tools: [
          { name: 'add_slide', group: 'slides', description: 'Add a new slide to PowerPoint presentation', inputSchema: { type: 'object', properties: {} }, tokens: 140 },
        ],
      },
    },
  };

  const engine = new ToolSearchEngine();
  engine.rebuild(fakeCatalog);

  const resCnBinary = engine.search('反编译二进制伪代码', { topK: 5 });
  assert.ok(resCnBinary.matches.length > 0);
  assert.equal(resCnBinary.matches[0].server, 'rea');

  const prereq = engine.resolvePrerequisites(['rea:procedure_pseudo_code'], fakeCatalog);
  assert.ok(prereq.added.includes('rea:open_binary'), 'must auto-add rea:open_binary');
  assert.ok(prereq.added.includes('rea:binary_session'), 'must auto-add rea:binary_session');

  const resCnApk = engine.search('逆向安卓 APK 查类', { topK: 5 });
  assert.equal(resCnApk.matches[0].server, 'jadx_mcp');

  const resPpt = engine.search('制作幻灯片 PPT', { topK: 5 });
  assert.equal(resPpt.matches[0].tool, 'ppt_mcp:add_slide');
});

test('DSH YAML and Codex TOML importers parse MCP configs accurately', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolgate-imp-'));
  const yamlPath = path.join(tmpDir, 'cordis.patch.yml');
  fs.writeFileSync(
    yamlPath,
    `
- insert:
    - id: mcp-rea
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: rea
        transport: stdio
        command: "D:\\\\node js\\\\node.exe"
        args:
          - D:\\Tools\\rea\\rea.mjs
          - mcp
        env:
          REA_LOG_LEVEL: warn
        toolCallTimeoutMs: 600000
      disabled: true
    - id: mcp-http-demo
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: demo_http
        transport: streamable-http
        url: http://127.0.0.1:23816/mcp
`,
    'utf8',
  );
  const dshParsed = parseDshCordisYaml(yamlPath);
  assert.equal(dshParsed.rea.command, 'D:\\node js\\node.exe');
  assert.deepEqual(dshParsed.rea.args, ['D:\\Tools\\rea\\rea.mjs', 'mcp']);
  assert.equal(dshParsed.rea.env.REA_LOG_LEVEL, 'warn');
  assert.equal(dshParsed.rea.originallyDisabledInSource, true);
  assert.equal(dshParsed.demo_http.transport, 'streamable-http');
  assert.equal(dshParsed.demo_http.url, 'http://127.0.0.1:23816/mcp');

  const tomlPath = path.join(tmpDir, 'config.toml');
  fs.writeFileSync(
    tomlPath,
    `
[mcp_servers.dexsql]
command = 'D:\\Tools\\dexsql\\dexsql.exe'
args = ["mcp"]
tool_timeout_sec = 300.0
enabled = true

[mcp_servers.dexsql.env]
PYTHONUTF8 = '1'
`,
    'utf8',
  );
  const codexParsed = parseCodexToml(tomlPath);
  assert.equal(codexParsed.dexsql.command, 'D:\\Tools\\dexsql\\dexsql.exe');
  assert.deepEqual(codexParsed.dexsql.args, ['mcp']);
  assert.equal(codexParsed.dexsql.toolCallTimeoutMs, 300000);
  assert.equal(codexParsed.dexsql.env.PYTHONUTF8, '1');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('End-to-end live MCP stdio protocol: lazy spawn, dynamic open/close, list_changed, native call & proxy call', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolgate-e2e-'));
  const mockServerScript = path.join(tmpDir, 'mock-mcp.mjs');
  const spawnMarker = path.join(tmpDir, 'spawned.txt');

  // Create a real mock MCP stdio server with 3 tools (including a surrogate regex!)
  fs.writeFileSync(
    mockServerScript,
    `
import fs from 'node:fs';
import readline from 'node:readline';
fs.appendFileSync(${JSON.stringify(spawnMarker)}, 'spawned\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock-re', version: '1.0' } }
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: {
        tools: [
          { name: 'open_binary', description: 'Open target binary', inputSchema: { type: 'object', properties: { file: { type: 'string', pattern: '^[^\\\\uD800-\\\\uDFFF]*$' } }, required: ['file'] } },
          { name: 'decompile_func', description: 'Decompile function to pseudocode', inputSchema: { type: 'object', properties: { addr: { type: 'string' } }, required: ['addr'] } },
          { name: 'unused_heavy_tool', description: 'Unused heavy tool taking context', inputSchema: { type: 'object', properties: { blob: { type: 'string' } } } }
        ]
      }
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { content: [{ type: 'text', text: 'CALLED:' + msg.params.name + ':' + JSON.stringify(msg.params.arguments) }] }
    }) + '\\n');
  }
});
`,
    'utf8',
  );

  // Configure and sync mock server into temporary dataDir
  const dataDir = path.join(tmpDir, 'data');
  const cm = new CatalogManager(dataDir);
  cm.serversConfig.servers.mockre = {
    transport: 'stdio',
    command: process.execPath,
    args: [mockServerScript],
    enabled: true,
    source: 'test',
  };
  cm.saveServers();
  const syncRes = await cm.syncServer('mockre');
  assert.equal(syncRes.status, 'ok');
  assert.equal(syncRes.toolCount, 3);

  // Clear spawn marker to verify ToolGate startup spawns ZERO backend processes!
  fs.unlinkSync(spawnMarker);

  // Launch ToolGate MCP stdio server
  const child = spawn(process.execPath, [path.join(PROJECT_ROOT, 'bin', 'toolgate.mjs'), 'serve', '--data-dir', dataDir, '--mode', 'dynamic'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const notifications = [];
  const pending = new Map();
  let nextId = 1;

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id === undefined) {
      notifications.push(msg);
      return;
    }
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      p.resolve(msg);
    }
  });

  const rpc = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Timeout on ${method}`)), 8000);
      pending.set(id, {
        resolve: (m) => {
          clearTimeout(t);
          resolve(m);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  };

  try {
    // 1. Initialize
    const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.capabilities.tools.listChanged, true);
    assert.ok(init.result.instructions.includes('ToolGate'));

    // 2. Initial tools/list has ONLY the 6 meta-tools & backend NOT spawned
    const list0 = await rpc('tools/list', {});
    assert.equal(list0.result.tools.length, 6);
    assert.equal(fs.existsSync(spawnMarker), false, 'backend must NOT spawn at startup');

    // 3. Search offline (still zero backend spawn!)
    const srch = await rpc('tools/call', { name: 'tool_search', arguments: { query: '反编译 decompile' } });
    const srchData = JSON.parse(srch.result.content[0].text);
    assert.ok(srchData.matches.some((m) => m.tool === 'mockre:decompile_func'));
    assert.equal(fs.existsSync(spawnMarker), false, 'offline search must NOT spawn backend');

    // 4. Open ONLY open_binary & decompile_func (replace=true) -> emits list_changed
    const openRes = await rpc('tools/call', {
      name: 'tool_open',
      arguments: { tools: ['mockre:open_binary', 'mockre:decompile_func'], replace: true },
    });
    const openData = JSON.parse(openRes.result.content[0].text);
    assert.equal(openData.openedNow.length, 2);
    assert.equal(openData.toolsListNotificationSent, true);
    assert.ok(notifications.some((n) => n.method === 'notifications/tools/list_changed'));

    // 5. tools/list now exposes 6 meta-tools + 2 opened tools (unused_heavy_tool stays CLOSED!)
    const list1 = await rpc('tools/list', {});
    const names1 = list1.result.tools.map((t) => t.name);
    assert.equal(names1.length, 8);
    assert.ok(names1.includes('mockre__open_binary'));
    assert.ok(names1.includes('mockre__decompile_func'));
    assert.ok(!names1.includes('mockre__unused_heavy_tool'));
    // Verify lone-surrogate pattern was sanitized out!
    const openBinTool = list1.result.tools.find((t) => t.name === 'mockre__open_binary');
    assert.equal(openBinTool.inputSchema.properties.file.pattern, undefined);

    // 6. Native tool call lazily spawns backend and returns real output
    const callNative = await rpc('tools/call', {
      name: 'mockre__open_binary',
      arguments: { file: 'app.so' },
    });
    assert.equal(callNative.result.content[0].text, 'CALLED:open_binary:{"file":"app.so"}');
    assert.equal(fs.existsSync(spawnMarker), true, 'backend must lazily spawn on first call');

    // 7. Proxy tool_call fallback also works seamlessly
    const callProxy = await rpc('tools/call', {
      name: 'tool_call',
      arguments: { tool: 'mockre:decompile_func', arguments: { addr: '0x401000' } },
    });
    assert.equal(callProxy.result.content[0].text, 'CALLED:decompile_func:{"addr":"0x401000"}');

    // 8. Close all shrinks tools/list back to 6 meta-tools
    const closeRes = await rpc('tools/call', {
      name: 'tool_close',
      arguments: { all: true, stop_servers: true },
    });
    const closeData = JSON.parse(closeRes.result.content[0].text);
    assert.equal(closeData.closed.length, 2);
    assert.deepEqual(closeData.stoppedProcesses, ['mockre']);

    const list2 = await rpc('tools/list', {});
    assert.equal(list2.result.tools.length, 6);
  } finally {
    child.stdin.end();
    await new Promise((r) => child.once('close', r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
