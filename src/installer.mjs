/**
 * Universal Agent Integrator, Snippet Generator, Safe Installer/Restorer,
 * and Portable Skill/Rules Generator.
 *
 * Works across ANY MCP-capable agent:
 *   DSH (web & tauri), Antigravity, Codex, Claude Code, Cursor, Cline, Generic.
 */

import fs from 'node:fs';
import path from 'node:path';
import { getHomeDir, PROJECT_ROOT, timestampSlug } from './utils.mjs';

export function getLauncherSpec(options = {}) {
  const nodeExe = process.execPath;
  const cliScript = path.join(PROJECT_ROOT, 'bin', 'toolgate.mjs');
  const mode = options.mode || 'dynamic';
  const args = [cliScript, 'serve', '--mode', mode];
  if (options.dataDir) args.push('--data-dir', path.resolve(options.dataDir));
  if (options.wrapServer) args.push('--wrap', options.wrapServer);
  return { nodeExe, cliScript, args, mode };
}

/**
 * Generate ready-to-paste configuration snippets for every popular agent.
 */
export function generateSnippets(options = {}) {
  const { nodeExe, args, mode } = getLauncherSpec(options);
  const serverName = options.serverName || 'toolgate';

  const dshYaml = [
    '# ===== ToolGate Universal Dynamic MCP Router =====',
    '- insert:',
    `    - id: mcp-${serverName}`,
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    `        serverName: ${serverName}`,
    '        transport: stdio',
    `        command: ${JSON.stringify(nodeExe)}`,
    '        args:',
    ...args.map((a) => `          - ${JSON.stringify(a)}`),
    `        cwd: ${JSON.stringify(PROJECT_ROOT)}`,
    '        env:',
    `          TOOLGATE_MODE: ${JSON.stringify(mode)}`,
    '        toolCallTimeoutMs: 600000',
    '        failOnStartupError: false',
  ].join('\n');

  const jsonObj = {
    mcpServers: {
      [serverName]: {
        command: nodeExe,
        args,
        cwd: PROJECT_ROOT,
        env: { TOOLGATE_MODE: mode },
      },
    },
  };

  const codexToml = [
    `[mcp_servers.${serverName}]`,
    `command = '${nodeExe}'`,
    `args = [${args.map((a) => `'${a}'`).join(', ')}]`,
    `cwd = '${PROJECT_ROOT}'`,
    'startup_timeout_sec = 30.0',
    'tool_timeout_sec = 600.0',
    'enabled = true',
    '',
    `[mcp_servers.${serverName}.env]`,
    `TOOLGATE_MODE = '${mode}'`,
  ].join('\n');

  const claudeCli = `claude mcp add ${serverName} -e TOOLGATE_MODE=${mode} -- "${nodeExe}" ${args.map((a) => `"${a}"`).join(' ')}`;

  const agentsRule = [
    '## ToolGate 按需工具路由规范（全局省 Token）',
    '',
    '当本环境挂载了 `toolgate`（动态 MCP 工具网关）时，执行任何涉及外部工具的任务必须严格遵守以下闭环：',
    '1. **任务启动先检索再开工具**：在调用业务工具之前，先调用 `tool_search`（支持中英文意图与关键词）或 `tool_catalog` 检索工具目录，分析当前任务真正需要的最小工具集合，然后调用 `tool_open(tools=[...], replace=true)` 只打开本次所需工具，其余工具全部保持关闭。',
    '2. **禁止整包盲开大型工具**：对 `rea`、`ppt_mcp`、`burpsuite`、`agent_desktop` 等大型 MCP，优先只开具体工具或单个能力分组（如 `rea/native-static`），切勿一次全开。',
    '3. **进度卡住/方向切换时二次检索**：当当前工具无结果、报错、陷入死胡同或发现新的分析层面（例如从 Java 层深入到 Native/SO、从静态转动态 Hook、从代码转抓包）时，再次调用 `tool_search` 检索对应能力，并用 `tool_open(tools=[...], replace=false)` 增量打开新工具。',
    '4. **任务结束/换题及时关闭**：切换到无关任务时，调用 `tool_open(..., replace=true)` 替换，或 `tool_close(all=true)` 归零。',
  ].join('\n');

  return {
    dsh: dshYaml,
    antigravity: JSON.stringify(jsonObj, null, 2),
    cursor: JSON.stringify(jsonObj, null, 2),
    claudeJson: JSON.stringify(jsonObj, null, 2),
    claudeCli,
    codex: codexToml,
    agentsRule,
  };
}

export function generateSkillMarkdown() {
  return `---
name: toolgate-router
description: >-
  Dynamic MCP tool router workflow via ToolGate. Always activate before starting
  multi-tool tasks when \`tool_search\` / \`tool_open\` are available: search the
  catalog first, open ONLY the minimal tools needed for the task (closing all
  others), and re-search + open additional tools whenever progress gets stuck.
---

# ToolGate — On-Demand MCP Tool Routing Protocol

You have access to **ToolGate**, a dynamic MCP gateway that keeps hundreds of heavy backend tools (\`rea\`, \`ida\`, \`jadx_mcp\`, \`android_root\`, \`ppt_mcp\`, \`agent_desktop\`, \`x64dbg\`, \`frida\`, \`cheat_engine\`, \`burpsuite\`, etc.) **closed by default** to save 95%–99% of context tokens.

## Mandatory 3-Phase Execution Loop

### Phase 1: Task Start — Search, Plan, Open Minimal Set
Before invoking domain MCP tools:
1. Distill the user's task into 2–6 keywords (Chinese or English) and call \`tool_search(query="...")\` (or \`tool_catalog()\` if you want a bird's-eye overview of servers and groups).
2. Analyze the returned candidates and choose the **smallest tool set** that solves the immediate step (typically 3–12 tools).
   - For huge servers like \`rea\` (200+ tools) or \`ppt_mcp\` (150+ tools), open specific \`tools\` or a narrow capability \`group\` (e.g. \`rea/native-static\`), NEVER the entire server.
3. Call \`tool_open(tools=[...], replace=true)\`:
   - \`replace: true\` guarantees all unrelated tools from earlier tasks are **closed immediately**.
   - Prerequisite session openers (e.g. \`rea:open_binary\`, \`dexkit:dexkit_open\`, \`dexsql:open_dataset\`, \`ida:idb_open\`) are auto-included by default.
4. Execute using the newly exposed native tools (or \`tool_call(tool="server:name", arguments={...})\` if your host client doesn't dynamically refresh tools mid-turn).

### Phase 2: When Stuck or Pivoting — Re-Search & Expand
If you hit a blocker, empty result, missing capability, or discover a new layer (e.g., APK Java calls into JNI \`.so\`, or static analysis needs Frida runtime hooking / ADB UI control):
1. Call \`tool_search(query="<blocker / new capability keywords>")\`.
2. Call \`tool_open(tools=[...], replace=false)\` to **add** only the newly needed tools while keeping your current working tools open.
3. If your open set exceeds ~20 tools and earlier tools are no longer needed, call \`tool_close(tools=[...])\` or switch cleanly with \`tool_open(tools=[...], replace=true)\`.

### Phase 3: Topic Switch / Cleanup
When starting a completely unrelated task in the same conversation, call \`tool_open(tools=[...], replace=true)\` or \`tool_close(all=true, stop_servers=true)\` to reclaim both context tokens and backend RAM.
`;
}

export function resolveDshHome() {
  return process.env.DSH_HOME ? path.resolve(process.env.DSH_HOME) : path.join(getHomeDir(), '.dsh');
}

/**
 * Install portable `toolgate-router/SKILL.md` to discovered agent skill folders.
 */
export function installPortableSkill(targets = ['agents']) {
  const home = getHomeDir();
  const dshHome = resolveDshHome();
  const dirMap = {
    agents: path.join(home, '.agents', 'skills', 'toolgate-router'),
    dsh: path.join(dshHome, 'skills', 'toolgate-router'),
    antigravity: path.join(home, '.gemini', 'config', 'skills', 'toolgate-router'),
    codex: path.join(home, '.codex', 'skills', 'toolgate-router'),
    claude: path.join(home, '.claude', 'skills', 'toolgate-router'),
  };
  const content = generateSkillMarkdown();
  const written = [];

  for (const t of targets) {
    const dir = dirMap[t];
    if (!dir) continue;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    fs.writeFileSync(file, content, 'utf8');
    written.push(file);
  }
  return written;
}

/**
 * Create a timestamped backup before modifying any host agent configuration.
 */
function backupHostFile(filePath, backupDir, tag) {
  fs.mkdirSync(backupDir, { recursive: true });
  const base = path.basename(filePath);
  const bakName = `${tag}-${base}.${timestampSlug()}.bak`;
  const bakPath = path.join(backupDir, bakName);
  fs.copyFileSync(filePath, bakPath);
  return bakPath;
}

/**
 * Surgically install ToolGate into DSH `cordis.patch.yml` (preserving all
 * existing comments and `!!js` expressions!).
 *
 * When `solo: true`, sets `disabled: true` on other `@deepseek-ai/dsh-mcp-client`
 * entries (except `mcp-toolgate` and anything in `keepIds`) so ToolGate is the
 * sole MCP gateway and raw heavy schemas stop bloating context.
 */
export function applyInstallDsh(profile = 'web', options = {}) {
  const dshHome = resolveDshHome();
  const filePath = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml');
  if (!fs.existsSync(filePath)) {
    throw new Error(`DSH profile config not found: ${filePath}`);
  }
  const backupPath = backupHostFile(filePath, options.backupDir, `dsh-${profile}`);
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  const keepSet = new Set(['mcp-toolgate', 'mcp-antigravity', ...(options.keepIds || [])]);
  const disabledIds = [];

  // Optional solo mode: disable other `@deepseek-ai/dsh-mcp-client` entries
  if (options.solo) {
    // Identify item blocks with `- id: ...`
    const blocks = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      const indent = line.search(/\S/);
      const idM = line.match(/^(\s*)-\s+id:\s*(.+)$/);
      if (idM) {
        if (cur) {
          cur.end = i - 1;
          blocks.push(cur);
        }
        cur = { id: idM[2].trim().replace(/^["']|["']$/g, ''), indent: idM[1].length, start: i, end: i };
        continue;
      }
      if (cur && trimmed && !trimmed.startsWith('#') && indent <= cur.indent && trimmed.startsWith('-')) {
        cur.end = i - 1;
        blocks.push(cur);
        cur = null;
      }
    }
    if (cur) {
      cur.end = lines.length - 1;
      blocks.push(cur);
    }

    // Mutate from bottom to top so line indices stay stable
    for (let b = blocks.length - 1; b >= 0; b--) {
      const blk = blocks[b];
      if (keepSet.has(blk.id)) continue;
      const slice = lines.slice(blk.start, blk.end + 1).join('\n');
      if (!slice.includes('@deepseek-ai/dsh-mcp-client')) continue;

      // Check if item already has item-level `disabled:`
      const propIndent = ' '.repeat(blk.indent + 2);
      let foundDisabledIdx = -1;
      let alreadyTrue = false;
      for (let i = blk.start + 1; i <= blk.end; i++) {
        if (lines[i].startsWith(propIndent + 'disabled:')) {
          foundDisabledIdx = i;
          alreadyTrue = /disabled:\s*true\b/i.test(lines[i]);
          break;
        }
      }
      if (alreadyTrue) continue;
      if (foundDisabledIdx >= 0) {
        lines[foundDisabledIdx] = `${propIndent}disabled: true`;
      } else {
        // Insert right after last non-blank/non-comment line in the block
        let insertAfter = blk.end;
        while (insertAfter > blk.start && (!lines[insertAfter].trim() || lines[insertAfter].trim().startsWith('#'))) {
          insertAfter--;
        }
        lines.splice(insertAfter + 1, 0, `${propIndent}disabled: true`);
      }
      disabledIds.push(blk.id);
    }
  }

  let updated = lines.join('\n');

  // Append mcp-toolgate block if not already present
  const alreadyRegistered = /^\s*-\s+id:\s*["']?mcp-toolgate["']?\s*$/m.test(updated);
  if (!alreadyRegistered) {
    const snippet = generateSnippets(options).dsh;
    updated = `${updated.trimEnd()}\n\n${snippet}\n`;
  }

  fs.writeFileSync(filePath, updated, 'utf8');
  return {
    target: `dsh-${profile}`,
    filePath,
    backupPath,
    addedToolGate: !alreadyRegistered,
    disabledIds,
  };
}

/**
 * Install ToolGate into Antigravity `~/.gemini/config/mcp_config.json`.
 */
export function applyInstallAntigravity(options = {}) {
  const home = getHomeDir();
  const filePath = path.join(home, '.gemini', 'config', 'mcp_config.json');
  if (!fs.existsSync(filePath)) {
    throw new Error(`Antigravity mcp_config.json not found: ${filePath}`);
  }
  const backupPath = backupHostFile(filePath, options.backupDir, 'antigravity');
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!data.mcpServers) data.mcpServers = {};

  const disabledIds = [];
  if (options.solo) {
    const keepSet = new Set(['toolgate', ...(options.keepIds || [])]);
    for (const [name, cfg] of Object.entries(data.mcpServers)) {
      if (keepSet.has(name)) continue;
      if (!cfg.disabled) {
        cfg.disabled = true;
        disabledIds.push(name);
      }
    }
  }

  const { nodeExe, args, mode } = getLauncherSpec(options);
  data.mcpServers.toolgate = {
    command: nodeExe,
    args,
    cwd: PROJECT_ROOT,
    env: { TOOLGATE_MODE: mode },
  };

  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return { target: 'antigravity', filePath, backupPath, disabledIds };
}

/**
 * Install ToolGate into Codex `~/.codex/config.toml`.
 * When `solo: true`, sets `enabled = false` on other `[mcp_servers.<name>]`
 * entries (preserving Codex internal `node_repl`/`cua_repl` and `keepIds`).
 */
export function applyInstallCodex(options = {}) {
  const home = getHomeDir();
  const filePath = path.join(home, '.codex', 'config.toml');
  if (!fs.existsSync(filePath)) {
    throw new Error(`Codex config.toml not found: ${filePath}`);
  }
  const backupPath = backupHostFile(filePath, options.backupDir, 'codex');
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  const keepSet = new Set(['toolgate', 'node_repl', 'cua_repl', ...(options.keepIds || [])]);
  const disabledIds = [];

  if (options.solo) {
    // Parse `[mcp_servers.<name>]` section ranges
    const sections = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const hdr = trimmed.match(/^\[([^\]]+)\]$/);
      if (hdr) {
        if (cur) {
          cur.end = i - 1;
          sections.push(cur);
          cur = null;
        }
        const m = hdr[1].trim().match(/^mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))$/);
        if (m) {
          cur = { name: m[1] || m[2] || m[3], start: i, end: i };
        }
      }
    }
    if (cur) {
      cur.end = lines.length - 1;
      sections.push(cur);
    }

    // Mutate bottom-to-top so line numbers remain stable
    for (let s = sections.length - 1; s >= 0; s--) {
      const sec = sections[s];
      if (keepSet.has(sec.name)) continue;

      let enabledLineIdx = -1;
      let alreadyFalse = false;
      for (let i = sec.start + 1; i <= sec.end; i++) {
        if (/^\s*enabled\s*=/.test(lines[i])) {
          enabledLineIdx = i;
          alreadyFalse = /^\s*enabled\s*=\s*false\b/i.test(lines[i]);
          break;
        }
      }
      if (alreadyFalse) continue;
      if (enabledLineIdx >= 0) {
        lines[enabledLineIdx] = 'enabled = false';
      } else {
        let insertAfter = sec.end;
        while (insertAfter > sec.start && (!lines[insertAfter].trim() || lines[insertAfter].trim().startsWith('#'))) {
          insertAfter--;
        }
        lines.splice(insertAfter + 1, 0, 'enabled = false');
      }
      disabledIds.push(sec.name);
    }
  }

  let updated = lines.join('\n');
  const already = /\[mcp_servers\.toolgate\]/.test(updated);
  if (!already) {
    const snippet = generateSnippets(options).codex;
    updated = `${updated.trimEnd()}\n\n# === ToolGate Universal Dynamic MCP Router ===\n${snippet}\n`;
  }
  fs.writeFileSync(filePath, updated, 'utf8');
  return { target: 'codex', filePath, backupPath, addedToolGate: !already, disabledIds };
}
