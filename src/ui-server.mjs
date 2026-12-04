/**
 * Zero-dependency local Web Dashboard for MCP ToolGate (`toolgate ui`).
 * Lets the user visually inspect token savings, browse servers/groups,
 * test bilingual tool search, monitor live active session tools, sync
 * catalogs, and copy ready-to-use configs for any agent.
 */

import http from 'node:http';
import { CatalogManager } from './catalog.mjs';
import { generateSnippets } from './installer.mjs';
import { ToolSearchEngine } from './search.mjs';
import { readJson } from './utils.mjs';

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 256_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>MCP ToolGate — 通用按需工具路由控制台</title>
<style>
  :root {
    --bg: #0b0f17; --card: #121826; --card2: #182034; --border: #24304a;
    --text: #e6edf7; --muted: #8ea0be; --accent: #5eead4; --accent2: #60a5fa;
    --warn: #fbbf24; --danger: #f87171; --ok: #34d399;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; background: radial-gradient(circle at 15% 0%, #152238 0%, var(--bg) 55%); color: var(--text); min-height: 100vh; }
  header { display: flex; align-items: center; justify-content: space-between; padding: 18px 28px; border-bottom: 1px solid var(--border); background: rgba(11,15,23,0.85); backdrop-filter: blur(10px); position: sticky; top: 0; z-index: 10; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .logo { width: 34px; height: 34px; border-radius: 10px; background: linear-gradient(135deg, #14b8a6, #3b82f6); display: grid; place-items: center; font-weight: 800; color: #051018; font-size: 16px; }
  h1 { margin: 0; font-size: 18px; letter-spacing: 0.2px; }
  .sub { font-size: 12px; color: var(--muted); }
  .tabs { display: flex; gap: 8px; }
  .tab, .btn { background: var(--card2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 7px 14px; cursor: pointer; font-size: 13px; transition: .15s; }
  .tab:hover, .btn:hover { border-color: var(--accent2); }
  .tab.active { background: rgba(94,234,212,0.14); border-color: var(--accent); color: var(--accent); }
  .btn.primary { background: linear-gradient(135deg, #0d9488, #2563eb); border: none; font-weight: 600; }
  main { max-width: 1280px; margin: 0 auto; padding: 24px 28px 60px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-bottom: 22px; }
  .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; }
  .kpi .label { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .kpi .val { font-size: 26px; font-weight: 700; font-family: var(--mono); }
  .kpi .hint { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .val.ok { color: var(--ok); }
  .val.accent { color: var(--accent); }
  .panel { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 18px 20px; margin-bottom: 18px; }
  .panel h2 { margin: 0 0 12px; font-size: 15px; display: flex; align-items: center; justify-content: space-between; }
  .search-bar { display: flex; gap: 10px; margin-bottom: 14px; }
  input[type=text] { flex: 1; background: #0c1220; border: 1px solid var(--border); color: var(--text); border-radius: 9px; padding: 10px 14px; font-size: 14px; outline: none; }
  input[type=text]:focus { border-color: var(--accent); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .chip { font-size: 12px; padding: 4px 10px; border-radius: 999px; background: var(--card2); border: 1px solid var(--border); color: var(--muted); cursor: pointer; }
  .chip:hover { color: var(--accent); border-color: var(--accent); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid rgba(36,48,74,0.65); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; font-size: 12px; }
  .mono { font-family: var(--mono); font-size: 12px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
  .badge.ok { background: rgba(52,211,153,0.16); color: var(--ok); }
  .badge.err { background: rgba(248,113,113,0.16); color: var(--danger); }
  .badge.warn { background: rgba(251,191,36,0.16); color: var(--warn); }
  .badge.muted { background: rgba(142,160,190,0.15); color: var(--muted); }
  .servers-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 14px; }
  .srv-card { background: var(--card2); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
  .srv-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
  .srv-name { font-weight: 700; font-family: var(--mono); font-size: 14px; }
  .bar-wrap { height: 6px; background: #0c1220; border-radius: 99px; overflow: hidden; margin: 8px 0; }
  .bar-fill { height: 100%; background: linear-gradient(90deg, #14b8a6, #60a5fa); }
  .groups { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
  .grp { font-size: 11px; font-family: var(--mono); background: rgba(11,15,23,0.75); border: 1px solid var(--border); padding: 2px 7px; border-radius: 6px; color: var(--muted); }
  pre { background: #090d16; border: 1px solid var(--border); border-radius: 10px; padding: 14px; overflow-x: auto; font-family: var(--mono); font-size: 12px; line-height: 1.5; color: #c7d6ee; }
  .hidden { display: none; }
  .row-actions { display: flex; gap: 6px; }
  .small-btn { font-size: 11px; padding: 4px 9px; border-radius: 6px; background: #0c1220; border: 1px solid var(--border); color: var(--text); cursor: pointer; }
  .small-btn:hover { border-color: var(--accent); color: var(--accent); }
</style>
</head>
<body>
<header>
  <div class="brand">
    <div class="logo">TG</div>
    <div>
      <h1>MCP ToolGate 控制台</h1>
      <div class="sub">通用跨 Agent 动态 MCP 工具路由 · 按需检索 / 最小开启 / 卡住再搜</div>
    </div>
  </div>
  <div class="tabs">
    <button class="tab active" onclick="showTab('overview', this)">总览与检索</button>
    <button class="tab" onclick="showTab('servers', this)">后端 MCP 目录</button>
    <button class="tab" onclick="showTab('live', this)">实时会话状态</button>
    <button class="tab" onclick="showTab('snippets', this)">各 Agent 接入配置</button>
  </div>
</header>

<main>
  <div class="kpis" id="kpis"></div>

  <section id="tab-overview">
    <div class="panel">
      <h2>中英文任务意图检索模拟器 <span class="sub">离线 BM25 + 领域同义词扩展，&lt;5ms 返回最小工具集合与前置依赖</span></h2>
      <div class="search-bar">
        <input type="text" id="q" placeholder="输入任意任务意图，例如：逆向安卓 APK 找登录签名算法 / 分析 PE 伪代码 / 制作 PPT 图表 / 抓包重放..." onkeydown="if(event.key==='Enter') runSearch()" />
        <button class="btn primary" onclick="runSearch()">检索工具</button>
      </div>
      <div class="chips">
        <span class="chip" onclick="quickQ('逆向安卓 APK 查类和交叉引用')">逆向安卓 APK</span>
        <span class="chip" onclick="quickQ('分析二进制 ELF 伪代码 反编译 字符串')">二进制反编译 (REA/IDA)</span>
        <span class="chip" onclick="quickQ('Frida 动态 Hook 进程脚本')">Frida 动态 Hook</span>
        <span class="chip" onclick="quickQ('手机真机截图 点击控件 读 logcat')">真机 UI & Logcat</span>
        <span class="chip" onclick="quickQ('制作 PowerPoint 幻灯片 图表 表格')">PowerPoint 自动化</span>
        <span class="chip" onclick="quickQ('Windows 桌面窗口控件点击')">桌面 UIA 自动化</span>
        <span class="chip" onclick="quickQ('内存扫描 AOB 特征码 指针链')">Cheat Engine 内存</span>
      </div>
      <div id="search-out"></div>
    </div>
  </section>

  <section id="tab-servers" class="hidden">
    <div class="panel">
      <h2>已纳管的后端 MCP 服务器 <div class="row-actions"><button class="btn" onclick="syncAll()">全量同步目录 (Sync All)</button></div></h2>
      <div class="servers-grid" id="servers-grid"></div>
    </div>
  </section>

  <section id="tab-live" class="hidden">
    <div class="panel">
      <h2>实时会话观测 <span class="sub">每 2 秒自动读取 live-session.json</span></h2>
      <div id="live-box"></div>
    </div>
  </section>

  <section id="tab-snippets" class="hidden">
    <div class="panel">
      <h2>各 Agent 接入配置（任意 Agent 通用）</h2>
      <div id="snippets-box"></div>
    </div>
  </section>
</main>

<script>
let statsData = null;

function fmtNum(n) { return (n || 0).toLocaleString(); }
function fmtK(n) { return n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n || 0); }

function showTab(id, el) {
  for (const s of document.querySelectorAll('main > section')) s.classList.add('hidden');
  document.getElementById('tab-' + id).classList.remove('hidden');
  for (const b of document.querySelectorAll('.tab')) b.classList.remove('active');
  el.classList.add('active');
  if (id === 'snippets') loadSnippets();
  if (id === 'live') loadLive();
}

async function loadStats() {
  const res = await fetch('/api/stats');
  statsData = await res.json();
  const baseTok = 980;
  const rawTok = statsData.totalTokens || 0;
  const savedPct = rawTok > 0 ? Math.max(0, ((rawTok - baseTok) / rawTok) * 100).toFixed(1) : '0.0';
  document.getElementById('kpis').innerHTML = \`
    <div class="kpi"><div class="label">已纳管 MCP 服务器</div><div class="val">\${statsData.syncedServers} / \${statsData.totalServers}</div><div class="hint">已索引 / 总配置数</div></div>
    <div class="kpi"><div class="label">已索引工具总数</div><div class="val accent">\${fmtNum(statsData.totalTools)}</div><div class="hint">默认全部关闭，零启动进程</div></div>
    <div class="kpi"><div class="label">原生全量上下文消耗</div><div class="val" style="color:var(--warn)">~\${fmtK(rawTok)} tok</div><div class="hint">\${(statsData.totalBytes / 1024).toFixed(1)} KB JSON Schema</div></div>
    <div class="kpi"><div class="label">ToolGate 初始上下文</div><div class="val ok">~\${fmtK(baseTok)} tok</div><div class="hint">启动即省 <b>\${savedPct}%</b> 工具上下文</div></div>
  \`;
  renderServers();
}

function renderServers() {
  const maxTok = Math.max(1, ...statsData.perServer.map(s => s.totalTokens || 0));
  document.getElementById('servers-grid').innerHTML = statsData.perServer.map(s => {
    const pct = Math.min(100, Math.round(((s.totalTokens || 0) / maxTok) * 100));
    const badge = s.syncStatus === 'ok' ? '<span class="badge ok">已索引</span>'
      : s.syncStatus === 'error' ? '<span class="badge err" title="' + (s.syncError || '').replace(/"/g, '&quot;') + '">离线/失败</span>'
      : '<span class="badge muted">未同步</span>';
    const grps = (s.groups || []).map(g => \`<span class="grp">\${g.id.split('/')[1]} (\${g.count})</span>\`).join('');
    return \`
      <div class="srv-card" style="opacity:\${s.enabled ? 1 : 0.52}">
        <div class="srv-head">
          <div><span class="srv-name">\${s.server}</span> \${badge}</div>
          <div class="row-actions">
            <button class="small-btn" onclick="syncOne('\${s.server}')">同步</button>
            <button class="small-btn" onclick="toggleSrv('\${s.server}', \${!s.enabled})">\${s.enabled ? '停用' : '启用'}</button>
          </div>
        </div>
        <div class="sub mono">\${s.toolCount} tools · ~\${fmtK(s.totalTokens)} tok (\${(s.totalBytes/1024).toFixed(1)} KB) · \${s.source}</div>
        <div class="bar-wrap"><div class="bar-fill" style="width:\${pct}%"></div></div>
        \${s.syncError ? '<div class="sub" style="color:var(--danger);margin-top:4px">' + s.syncError.slice(0, 120) + '</div>' : ''}
        <div class="groups">\${grps || '<span class="sub">暂无分组</span>'}</div>
      </div>
    \`;
  }).join('');
}

function quickQ(text) {
  document.getElementById('q').value = text;
  runSearch();
}

async function runSearch() {
  const q = document.getElementById('q').value.trim();
  if (!q) return;
  const res = await fetch('/api/search?q=' + encodeURIComponent(q));
  const data = await res.json();
  const prereqHtml = data.prerequisitesSuggested?.length
    ? \`<div class="sub" style="margin-bottom:10px;color:var(--accent)">自动补齐前置工具：\${data.prerequisitesSuggested.map(x => '<code class="mono">' + x + '</code>').join(', ')}</div>\`
    : '';
  const groupsHtml = data.recommendedGroups?.length
    ? \`<div class="sub" style="margin-bottom:10px">推荐分组：\${data.recommendedGroups.map(g => '<span class="grp">' + g.group + ' (' + g.matchedTools + ')</span>').join(' ')}</div>\`
    : '';
  const rows = (data.matches || []).map(m => \`
    <tr>
      <td class="mono" style="color:var(--accent)">\${m.tool}</td>
      <td class="mono">\${m.group}</td>
      <td class="mono">\${m.tokens}</td>
      <td class="mono" style="color:var(--muted)">\${m.params}</td>
      <td>\${m.summary}</td>
    </tr>
  \`).join('');
  document.getElementById('search-out').innerHTML = \`
    <div class="sub" style="margin-bottom:8px">命中 <b>\${data.totalMatches}</b> 个工具，展示前 <b>\${data.returned}</b> 个（若全部打开约占 <b>\${fmtNum(data.estimatedTokensForShown)} tokens</b>）</div>
    \${groupsHtml}\${prereqHtml}
    <table><thead><tr><th>Tool Key</th><th>Group</th><th>Tokens</th><th>Params</th><th>Summary</th></tr></thead><tbody>\${rows || '<tr><td colspan="5">无匹配工具</td></tr>'}</tbody></table>
  \`;
}

async function syncOne(server) {
  await fetch('/api/sync', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ server }) });
  await loadStats();
}
async function syncAll() {
  await fetch('/api/sync', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({}) });
  await loadStats();
}
async function toggleSrv(server, enabled) {
  await fetch('/api/toggle', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ server, enabled }) });
  await loadStats();
}

async function loadLive() {
  const res = await fetch('/api/live');
  const d = await res.json();
  if (!d || !d.budget) {
    document.getElementById('live-box').innerHTML = '<div class="sub">尚未检测到运行中的 ToolGate MCP 会话（Agent 启动 ToolGate 后将实时展示已开启/关闭的工具）。</div>';
    return;
  }
  const b = d.budget;
  const rows = (d.activeTools || []).map(t => \`<tr><td class="mono" style="color:var(--accent)">\${t.key}</td><td class="mono">\${t.exposedName}</td><td class="mono">\${t.group}</td><td class="mono">\${t.tokens}</td></tr>\`).join('');
  document.getElementById('live-box').innerHTML = \`
    <div class="sub" style="margin-bottom:12px">PID: <b class="mono">\${d.pid}</b> · Mode: <b class="mono">\${d.mode}</b> · 当前开启 <b>\${b.openTools}</b> / \${b.totalCatalogTools} 工具 · 实际占用 <b>\${fmtNum(b.effectiveContextTokens)} tok</b>（节省 <b style="color:var(--ok)">\${b.savedPercent}%</b>） · 搜索 \${d.stats.searches} 次 / 调用 \${d.stats.calls} 次</div>
    <table><thead><tr><th>Tool Key</th><th>Exposed Native Name</th><th>Group</th><th>Tokens</th></tr></thead><tbody>\${rows || '<tr><td colspan="4">当前没有打开任何业务工具（仅 6 个元工具常驻）</td></tr>'}</tbody></table>
  \`;
}

async function loadSnippets() {
  const res = await fetch('/api/snippets');
  const s = await res.json();
  const blocks = [
    ['DSH (cordis.patch.yml)', s.dsh],
    ['Antigravity (~/.gemini/config/mcp_config.json) / Cursor / Cline', s.antigravity],
    ['Codex (~/.codex/config.toml)', s.codex],
    ['Claude Code CLI 一键命令', s.claudeCli],
    ['全局 AGENTS.md / CLAUDE.md 规则片段', s.agentsRule],
  ];
  document.getElementById('snippets-box').innerHTML = blocks.map(([title, code]) => \`
    <div style="margin-bottom:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <b>\${title}</b>
        <button class="small-btn" onclick="copyText(this)">复制</button>
      </div>
      <pre>\${code.replace(/</g, '&lt;')}</pre>
    </div>
  \`).join('');
}

function copyText(btn) {
  const pre = btn.parentElement.nextElementSibling;
  navigator.clipboard.writeText(pre.textContent);
  btn.textContent = '已复制 ✓';
  setTimeout(() => btn.textContent = '复制', 1200);
}

loadStats();
setInterval(() => {
  if (!document.getElementById('tab-live').classList.contains('hidden')) loadLive();
}, 2000);
</script>
</body>
</html>`;

export function startUiServer(options = {}) {
  const port = Number(options.port || 18923);
  const host = options.host || '127.0.0.1';
  const catalogManager = new CatalogManager(options.dataDir);
  const searchEngine = new ToolSearchEngine(catalogManager.customRules);
  searchEngine.rebuild(catalogManager.catalog);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${host}:${port}`);

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(HTML);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/stats') {
      catalogManager.reload();
      searchEngine.rebuild(catalogManager.catalog);
      sendJson(res, 200, catalogManager.getStats());
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/search') {
      const q = url.searchParams.get('q') || '';
      const serverFilter = url.searchParams.get('server') || undefined;
      catalogManager.reload();
      searchEngine.rebuild(catalogManager.catalog);
      const out = searchEngine.search(q, { topK: 20, server: serverFilter });
      const pr = searchEngine.resolvePrerequisites(
        out.matches.map((m) => m.tool),
        catalogManager.catalog,
      );
      sendJson(res, 200, { ...out, prerequisitesSuggested: pr.added, workflowHints: pr.hints });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/live') {
      const live = readJson(catalogManager.paths.liveSessionFile, null);
      sendJson(res, 200, live || {});
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/snippets') {
      sendJson(res, 200, generateSnippets({ dataDir: options.dataDir }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sync') {
      const body = await readBody(req);
      catalogManager.reload();
      const results = body.server
        ? [await catalogManager.syncServer(body.server, { includeDisabled: true })]
        : await catalogManager.syncAll({ concurrency: 3 });
      searchEngine.rebuild(catalogManager.catalog);
      sendJson(res, 200, { results });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/toggle') {
      const body = await readBody(req);
      catalogManager.reload();
      if (body.server && catalogManager.serversConfig.servers[body.server]) {
        catalogManager.serversConfig.servers[body.server].enabled = Boolean(body.enabled);
        catalogManager.saveServers();
        if (catalogManager.catalog.servers[body.server]) {
          catalogManager.catalog.servers[body.server].enabled = Boolean(body.enabled);
          catalogManager.saveCatalog();
        }
        sendJson(res, 200, { ok: true });
      } else {
        sendJson(res, 404, { error: 'Server not found' });
      }
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(port, host, () => {
    console.log(`ToolGate Dashboard listening on http://${host}:${port}`);
  });
  return server;
}
