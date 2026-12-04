/**
 * Bilingual (Chinese + English) Hybrid BM25 + Domain Synonym Tool Search Engine.
 *
 * Runs completely offline over the cached catalog in < 5ms for 1,000+ tools.
 * Expands Chinese / English engineering, reverse-engineering, mobile, web,
 * security, desktop automation, and office intents into domain keywords so
 * agents find the exact right tools on the first try.
 */

import { DEFAULT_PREREQUISITE_RULES } from './defaults.mjs';
import { formatParamSignature, makeToolKey, truncate } from './utils.mjs';

/**
 * Bilingual concept/synonym expansion table.
 * Each entry maps trigger terms (CN or EN) -> boost concepts.
 */
const CONCEPT_EXPANSIONS = [
  // Reverse engineering / static native binary
  { triggers: ['反编译', '伪代码', '反汇编', '二进制', 'so', 'elf', 'pe', 'exe', 'dll', 'macho', 'binary', 'decompile', 'disasm', 'pseudocode', 'ghidra', 'ida'], expand: ['decompile', 'pseudo', 'pseudocode', 'disasm', 'assembly', 'procedure', 'binary', 'open_binary', 'ida', 'ghidra'] },
  { triggers: ['逆向', 'reverse'], expand: ['decompile', 'inspect', 'analyze', 'xref', 'search'] },
  { triggers: ['交叉引用', '调用链', '调用图', '引用', 'xref', 'caller', 'callee', 'callgraph'], expand: ['xref', 'xrefs', 'reference', 'caller', 'callee', 'call_graph', 'callgraph', 'call_path', 'trace'] },
  { triggers: ['字符串', '常量', '搜索代码', '定位', 'string', 'const', 'keyword'], expand: ['string', 'strings', 'search', 'find', 'regex', 'bytes', 'dexkit', 'dexsql'] },
  { triggers: ['函数', '方法', '类', '符号', '结构体', 'function', 'method', 'class', 'struct', 'symbol'], expand: ['function', 'func', 'procedure', 'method', 'class', 'struct', 'type', 'rename', 'symbol'] },
  { triggers: ['补丁', '修改指令', '破解', 'patch', 'nop', 'hook'], expand: ['patch', 'asm', 'assemble', 'write_memory', 'hook', 'frida', 'script'] },
  { triggers: ['固件', 'firmware', 'binwalk', 'flash', 'embedded', 'iot'], expand: ['firmware', 'extract', 'partition', 'region', 'binary'] },
  { triggers: ['wasm', 'webassembly', 'go', 'golang', 'rust', 'dotnet', 'c#', 'csharp', 'ilspy', 'unity', 'flutter', 'dart'], expand: ['wasm', 'go_binary', 'rust_binary', 'managed', 'flutter', 'dart', 'aot', 'pe'] },

  // Android / APK / Mobile
  { triggers: ['安卓', '手机', 'apk', 'dex', 'smali', 'manifest', 'android', 'mobile'], expand: ['android', 'apk', 'dex', 'jadx', 'dexkit', 'dexsql', 'smali', 'manifest', 'class', 'method'] },
  { triggers: ['jadx', '反编译apk', '查类', '搜类', '查方法', '混淆'], expand: ['jadx', 'dexkit', 'dexsql', 'class', 'classes', 'method', 'field', 'smali', 'xref', 'search_classes', 'find_class', 'find_method'] },
  { triggers: ['sql', 'dexsql', '查表', '数据库', 'sqlite'], expand: ['dexsql', 'sql', 'query', 'table', 'sqlite', 'database', 'open_dataset'] },
  { triggers: ['adb', '真机', '设备', 'logcat', '日志', '崩溃', 'root', 'lsposed', 'xposed', '安装apk'], expand: ['adb', 'device', 'logcat', 'root', 'shell', 'lsposed', 'install', 'pull', 'push', 'activity', 'package', 'android_root'] },
  { triggers: ['点击', '滑动', '截图', '屏幕', '控件', '界面', 'ui', '按钮', '输入', '自动化'], expand: ['tap', 'click', 'swipe', 'screen', 'screenshot', 'ui', 'tree', 'snapshot', 'element', 'input', 'text', 'key', 'window', 'desktop', 'android_root', 'agent_desktop'] },

  // Dynamic debugging & hooking
  { triggers: ['frida', '动态', '注入', '抓参', '追踪', 'hook', '插桩', 'attach', 'spawn'], expand: ['frida', 'hook', 'attach', 'spawn', 'script', 'session', 'instrument', 'process', 'trace', 'jshook'] },
  { triggers: ['调试', '断点', '寄存器', '堆栈', '单步', 'x64dbg', 'gdb', 'rizin', 'debug', 'breakpoint'], expand: ['debug', 'debugger', 'breakpoint', 'step', 'register', 'stack', 'memory', 'x64dbg', 'gdb', 'rizin', 'trace'] },
  { triggers: ['内存', '扫描', '基址', '指针链', '修改器', 'ce', 'cheat', 'aob', '特征码', 'memory', 'scan'], expand: ['memory', 'scan', 'aob', 'pointer', 'read', 'write', 'freeze', 'cheat_engine', 'ce_attach', 'module'] },

  // Web / JS / Electron / Network / Pentest
  { triggers: ['网页', '前端', 'js', 'javascript', '签名', '加密', '混淆', 'sourcemap', 'bundle', 'electron', '浏览器', 'cdp', 'jshook'], expand: ['web', 'browser', 'javascript', 'js', 'jshook', 'sourcemap', 'bundle', 'electron', 'network', 'debugger', 'hook', 'search_tools'] },
  { triggers: ['抓包', '流量', '请求', '重放', '代理', 'burp', 'pcap', 'http', 'websocket', 'api', 'jwt', 'cookie'], expand: ['burp', 'proxy', 'history', 'repeater', 'intruder', 'request', 'pcap', 'packet', 'websocket', 'jwt', 'cookie', 'network', 'scan'] },
  { triggers: ['渗透', '漏洞', '扫描端口', 'nmap', 'nuclei', 'sqlmap', '目录爆破', '域渗透', 'kerberos', 'ad', 'pentest'], expand: ['pentest', 'nmap', 'nuclei', 'sqlmap', 'gobuster', 'subfinder', 'curl', 'ad_', 'scan', 'burp', 'pentestswarm'] },

  // Desktop / Office / PPT / CAD / Files / Terminal / Python
  { triggers: ['ppt', '幻灯片', '演示文稿', 'powerpoint', '排版', 'slide', 'deck'], expand: ['ppt', 'powerpoint', 'slide', 'presentation', 'shape', 'text', 'chart', 'table', 'layout', 'ppt_mcp'] },
  { triggers: ['桌面', 'windows', '窗口', '鼠标', '键盘', 'desktop', 'uia', 'gui'], expand: ['desktop', 'agent_desktop', 'window', 'click', 'type', 'snapshot', 'app', 'mouse', 'key'] },
  { triggers: ['cad', '图纸', 'dxf', 'dwg', '画图', 'autocad'], expand: ['cad', 'draw', 'line', 'circle', 'layer', 'dimension', 'dxf'] },
  { triggers: ['python', '脚本', '解密', '计算', 'z3', 'eval', '执行代码'], expand: ['python', 'run_python', 'python_toolchain', 'execute', 'script'] },
  { triggers: ['终端', '命令行', 'shell', 'bash', 'powershell', 'cmd', 'terminal'], expand: ['terminal', 'shell', 'exec', 'run', 'command'] },
  { triggers: ['文件', '目录', '读写', 'file', 'filesystem', 'read', 'write'], expand: ['file', 'filesystem', 'read', 'write', 'directory', 'search_files'] },
  { triggers: ['对比', '差分', 'diff', '版本变化', 'bindiff', 'compare'], expand: ['compare', 'diff', 'changed', 'version', 'evidence'] },
];

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'and', 'or', 'is', 'are', 'be', 'this', 'that', 'it', 'as', 'use', 'using', 'can', 'will',
  '的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '一个', '上', '也', '很', '到', '说', '要', '去', '你', '会', '着', '没有', '看', '好', '自己', '这', '帮', '请', '当前', '任务', '需要', '工具', '打开', '关闭',
]);

/**
 * Split camelCase / snake_case / paths / CJK into normalized search tokens.
 */
export function tokenize(text) {
  if (!text) return [];
  const raw = String(text);
  const tokens = new Set();

  // Extract ASCII identifiers and split camelCase / snake_case / kebab-case
  const asciiMatches = raw.match(/[A-Za-z0-9][A-Za-z0-9_./:-]*/g) || [];
  for (const m of asciiMatches) {
    const lower = m.toLowerCase();
    if (lower.length >= 2 && !STOP_WORDS.has(lower)) tokens.add(lower);
    const parts = m
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/[_\-./:\s]+/);
    for (const p of parts) {
      const lp = p.toLowerCase();
      if (lp.length >= 2 && !STOP_WORDS.has(lp)) tokens.add(lp);
    }
  }

  // Extract CJK chunks and bigrams
  const cjkChunks = raw.match(/[\u4e00-\u9fff]+/g) || [];
  for (const chunk of cjkChunks) {
    if (chunk.length >= 2) tokens.add(chunk);
    for (let i = 0; i < chunk.length - 1; i++) {
      const bg = chunk.slice(i, i + 2);
      if (!STOP_WORDS.has(bg)) tokens.add(bg);
    }
  }

  return [...tokens];
}

/**
 * Expand bilingual query into weighted query terms: Map<token, weight>.
 */
export function expandQuery(query) {
  const weights = new Map();
  const qLower = String(query || '').toLowerCase();

  // Direct query tokens: ASCII technical identifiers get weight 2.2;
  // CJK tokens get moderate weight 0.85 so rare Chinese descriptions don't
  // dominate an overwhelmingly English MCP tool corpus via extreme IDF.
  for (const tok of tokenize(query)) {
    const isCjk = /[\u4e00-\u9fff]/.test(tok);
    const w = isCjk ? (tok.length >= 3 ? 1.15 : 0.7) : 2.2;
    weights.set(tok, Math.max(weights.get(tok) || 0, w));
  }

  // Concept expansion for CN & EN intents (normalized so large expansion lists don't drown direct terms)
  const matchedConcepts = [];
  for (const entry of CONCEPT_EXPANSIONS) {
    let hit = false;
    for (const trig of entry.triggers) {
      if (qLower.includes(trig.toLowerCase())) {
        hit = true;
        break;
      }
    }
    if (hit) {
      matchedConcepts.push(entry.triggers[0]);
      const perTermWeight = Math.min(0.95, 4.5 / Math.max(4, entry.expand.length));
      for (const exp of entry.expand) {
        const key = exp.toLowerCase();
        weights.set(key, Math.max(weights.get(key) || 0, perTermWeight));
      }
    }
  }

  return { weights, matchedConcepts, rawLower: qLower };
}

export class ToolSearchEngine {
  constructor(customRules = []) {
    this.docs = [];
    this.df = new Map();
    this.avgDocLen = 1;
    this.rules = [...DEFAULT_PREREQUISITE_RULES, ...(Array.isArray(customRules) ? customRules : [])];
  }

  rebuild(catalog) {
    this.docs = [];
    this.df = new Map();
    let totalLen = 0;

    const servers = catalog?.servers || {};
    for (const [serverName, sData] of Object.entries(servers)) {
      if (sData.enabled === false) continue;
      const tools = Array.isArray(sData.tools) ? sData.tools : [];
      for (const tool of tools) {
        const nameTokens = tokenize(tool.name);
        const serverTokens = tokenize(`${serverName} ${tool.group || ''} ${tool.groupDescription || ''}`);
        const descTokens = tokenize(tool.description || '');
        const propNames = Object.keys(tool.inputSchema?.properties || {});
        const paramTokens = tokenize(propNames.join(' '));

        const allTokens = new Set([...nameTokens, ...serverTokens, ...descTokens, ...paramTokens]);
        for (const t of allTokens) {
          this.df.set(t, (this.df.get(t) || 0) + 1);
        }

        const docLen = nameTokens.length * 3 + serverTokens.length * 2 + descTokens.length + paramTokens.length;
        totalLen += docLen;

        this.docs.push({
          key: makeToolKey(serverName, tool.name),
          server: serverName,
          group: tool.group || 'general',
          groupId: `${serverName}/${tool.group || 'general'}`,
          tool,
          nameLower: tool.name.toLowerCase(),
          serverLower: serverName.toLowerCase(),
          groupLower: (tool.group || '').toLowerCase(),
          descLower: (tool.description || '').toLowerCase(),
          nameSet: new Set(nameTokens),
          serverSet: new Set(serverTokens),
          descSet: new Set(descTokens),
          paramSet: new Set(paramTokens),
          docLen: Math.max(1, docLen),
        });
      }
    }

    this.avgDocLen = this.docs.length > 0 ? totalLen / this.docs.length : 1;
  }

  /**
   * Resolve prerequisite tool keys for a list of tool keys.
   */
  resolvePrerequisites(toolKeys, catalog) {
    const existing = new Set(toolKeys);
    const added = [];
    const hints = new Set();

    const byKey = new Map(this.docs.map((d) => [d.key, d]));

    for (const key of toolKeys) {
      const doc = byKey.get(key);
      if (!doc) continue;
      for (const rule of this.rules) {
        if (rule.server && rule.server !== doc.server) continue;
        let matched = false;
        if (Array.isArray(rule.matchGroups) && rule.matchGroups.includes(doc.group)) {
          matched = true;
        }
        if (!matched && rule.matchNameRegex) {
          try {
            if (new RegExp(rule.matchNameRegex, 'i').test(doc.tool.name)) matched = true;
          } catch {}
        }
        if (!matched) continue;

        const serverTools = catalog?.servers?.[doc.server]?.tools || [];
        const availableNames = new Set(serverTools.map((t) => t.name));
        for (const reqName of rule.requireTools || []) {
          if (!availableNames.has(reqName)) continue;
          const reqKey = makeToolKey(doc.server, reqName);
          if (!existing.has(reqKey)) {
            existing.add(reqKey);
            added.push(reqKey);
          }
        }
        if (rule.hint) hints.add(rule.hint);
      }
    }

    return { added, hints: [...hints] };
  }

  search(query, options = {}) {
    const topK = Math.min(50, Math.max(1, Number(options.topK || 15)));
    const serverFilter = options.server ? String(options.server).toLowerCase() : null;
    const groupFilter = options.group ? String(options.group).toLowerCase() : null;
    const activeSet = options.activeSet instanceof Set ? options.activeSet : new Set();

    const { weights, matchedConcepts, rawLower } = expandQuery(query);
    const N = Math.max(1, this.docs.length);
    const k1 = 1.2;
    const b = 0.6;

    const scored = [];

    for (const doc of this.docs) {
      if (serverFilter && doc.serverLower !== serverFilter) continue;
      if (groupFilter && doc.groupLower !== groupFilter && doc.groupId.toLowerCase() !== groupFilter) continue;

      let score = 0;

      // Exact / substring bonuses on name & key
      if (rawLower && rawLower.length >= 2) {
        if (doc.nameLower === rawLower || doc.key.toLowerCase() === rawLower) score += 28;
        else if (doc.nameLower.includes(rawLower)) score += 12;
        else if (doc.serverLower === rawLower) score += 9;
        else if (doc.groupLower === rawLower || doc.groupId.toLowerCase() === rawLower) score += 8;
        else if (doc.descLower.includes(rawLower)) score += 4;
      }

      // Field-weighted BM25-like scoring
      for (const [term, qWeight] of weights) {
        let tf = 0;
        if (doc.nameSet.has(term)) tf += 5.0;
        else if (doc.nameLower.includes(term) && term.length >= 3) tf += 2.6;

        if (doc.serverSet.has(term)) tf += 3.2;
        if (doc.descSet.has(term)) tf += 1.8;
        if (doc.paramSet.has(term)) tf += 1.2;

        if (tf <= 0) continue;
        const df = this.df.get(term) || 1;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const denom = tf + k1 * (1 - b + b * (doc.docLen / this.avgDocLen));
        score += qWeight * idf * ((tf * (k1 + 1)) / denom);
      }

      if (score > 0 || (!rawLower && (serverFilter || groupFilter))) {
        scored.push({ doc, score });
      }
    }

    scored.sort((a, b) => b.score - a.score || a.doc.key.localeCompare(b.doc.key));
    const sliced = scored.slice(0, topK);

    // Group recommendations (which groups have highest aggregate relevance)
    const groupScores = new Map();
    for (const item of scored.slice(0, 40)) {
      const gid = item.doc.groupId;
      const prev = groupScores.get(gid) || { group: gid, hits: 0, score: 0 };
      prev.hits += 1;
      prev.score += item.score;
      groupScores.set(gid, prev);
    }
    const recommendedGroups = [...groupScores.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((g) => ({ group: g.group, matchedTools: g.hits }));

    const matches = sliced.map(({ doc, score }) => ({
      tool: doc.key,
      server: doc.server,
      group: doc.groupId,
      open: activeSet.has(doc.key),
      tokens: doc.tool.tokens || 0,
      params: formatParamSignature(doc.tool.inputSchema),
      summary: truncate(doc.tool.description || '(no description)', 130),
      score: Number(score.toFixed(2)),
    }));

    const totalOpenTokens = matches.reduce((sum, m) => sum + m.tokens, 0);

    return {
      query,
      totalMatches: scored.length,
      returned: matches.length,
      matchedConcepts,
      estimatedTokensForShown: totalOpenTokens,
      recommendedGroups,
      matches,
    };
  }
}
