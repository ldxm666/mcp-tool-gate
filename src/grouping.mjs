/**
 * Semantic auto-grouping & capability taxonomy for MCP servers.
 *
 * Breaks giant 50-200+ tool MCP servers (REA, ppt_mcp, burpsuite, ida, x64dbg,
 * android_root, agent_desktop, cheat_engine, etc.) into small, coherent
 * capability groups (5-20 tools each) so agents can inspect/open only the
 * slice they need. Also auto-clusters arbitrary unknown servers cleanly.
 */

const SERVER_TAXONOMY = {
  rea: [
    { group: 'adb-device', desc: 'Android ADB device, logcat, package pull/install, screen, shell', test: /(^|_)adb(_|$)/i },
    { group: 'android-static', desc: 'APK/DEX/JADX/JEB/Apktool/Flutter Android static analysis', test: /(android|jeb|apktool|flutter|dart_aot|harmony)/i },
    { group: 'frida-dynamic', desc: 'Frida device/process instrumentation & runtime scripts', test: /frida/i },
    { group: 'web-browser', desc: 'Browser targets, web page inspection, bundles, sourcemaps, screenshots, webmcp', test: /(^|_)(web|browser|webmcp)/i },
    { group: 'electron-js', desc: 'Electron fuses/targets & JavaScript runtime/application analysis', test: /(electron|javascript)/i },
    { group: 'debug-native', desc: 'GDB, Rizin, Cutter dynamic & CLI binary debugging', test: /(gdb|rizin|cutter|objdump)/i },
    { group: 'apple-objc-swift', desc: 'Mach-O, Objective-C, Swift, plist, Apple UI/dylib/assets', test: /(macho|objc|swift|plist|apple|dylib|interface_builder|keyed_archive|asset_catalog|signature)/i },
    { group: 'managed-dotnet', desc: '.NET / managed assembly inspection & native boundary analysis', test: /managed/i },
    { group: 'binary-formats', desc: 'PE, Go, Rust, WASM, EVM, SQLite, firmware, crash dumps', test: /(pe_resources|go_binary|rust_binary|wasm|evm|sqlite|firmware|recorded_crash|artifact|binary_layout|analysis_view)/i },
    { group: 'pcap-signal', desc: 'PCAP packet capture & signal decoding', test: /(packet|pcap|signal)/i },
    { group: 'diff-evidence', desc: 'Version comparison, bundle/function diff, evidence & reconstruction ledgers', test: /(compare_|changed_behavior|evidence_bundle|reconstruction|correlate_|unknown|process_scenario|process_captures)/i },
    { group: 'native-annotate', desc: 'Rename addresses, comments, bookmarks, navigation in native DB', test: /(comment|bookmark|set_address|address_name|goto_address|next_address|prev_address|current_|navigation_context|annotate_native)/i },
    { group: 'native-static', desc: 'Open binary, procedures, decompile/pseudocode, disasm, strings, xrefs, call graph', test: /(open_binary|close_binary|binary_|procedure|decompile|xref|call_graph|call_path|string|segment|bytes|native_|list_names|list_documents|inspect_address|trace_feature|trace_call)/i },
  ],
  ida: [
    { group: 'session-survey', desc: 'Open/list IDBs, server health, binary survey, function listing & queries', test: /(idb_|server_health|survey_binary|list_funcs|func_query|lookup_funcs|list_globals|entity_query|imports)/i },
    { group: 'decompile-analysis', desc: 'Decompile, disassemble, callgraph, xrefs, data-flow & component analysis', test: /(decompile|disasm|xref|callee|callgraph|analyze_|func_profile|trace_data_flow|basic_blocks|insn_query|export_funcs)/i },
    { group: 'search-memory', desc: 'Search strings/bytes/regex, read bytes/ints/globals, signatures', test: /(find|search_|get_bytes|get_int|get_string|get_global|signature)/i },
    { group: 'types-annotate', desc: 'Structs, enums, types, stack frames, rename, comments, bookmarks, patching', test: /(type|struct|enum|stack|rename|comment|bookmark|patch|put_int|define_|undefine|make_data|set_op|force_recompile)/i },
  ],
  burpsuite: [
    { group: 'proxy-history', desc: 'Proxy history, search, detail, match/replace, intercept, listeners', test: /proxy|intercept|search_history|highlight|annotate/i },
    { group: 'repeater-send', desc: 'Send HTTP/parallel requests, Repeater, convert/export/compare', test: /repeater|send_request|convert_request|export_request|compare|extract_from/i },
    { group: 'intruder-fuzz', desc: 'Intruder attacks, inline fuzzer, race conditions, injection/access probes', test: /intruder|fuzzer|race_condition|access_control|injection_probe|payload/i },
    { group: 'scanner-crawl', desc: 'Active/passive scan, crawl, issues, sitemap, scope, collaborator', test: /scan|crawl|sitemap|scope|collaborator|issue|passive_intel|target_info/i },
    { group: 'auth-jwt-session', desc: 'JWT decode/attack, cookies, session rules, token analysis, sequencer, CSRF', test: /jwt|cookie|session|token|sequencer|csrf/i },
    { group: 'websocket', desc: 'WebSocket connections, send/list/close frames', test: /websocket/i },
    { group: 'config-ext', desc: 'Config, upstream proxy, DNS, HTTP/2, cert, handlers, extensions, logs', test: /config|upstream|dns|http2|cert|handler|extension|log|privacy|version|save_project|encode|decode/i },
  ],
  x64dbg: [
    { group: 'session-control', desc: 'Start/connect/list debugger sessions, go, pause, step, trace', test: /(session|connect|disconnect|status|go|pause|step_|skip_|run_to_return|trace_)/i },
    { group: 'memory-registers', desc: 'Read/write/allocate memory, memory map, get/set registers, eval', test: /(memory|register|eval_expression)/i },
    { group: 'breakpoints-asm', desc: 'Breakpoints, disassemble, assemble, labels, comments, symbols', test: /(breakpoint|disassemble|assemble|label|comment|symbol)/i },
    { group: 'threads-events', desc: 'Threads, debugger events, commands, settings, GUI log', test: /(thread|event|command|setting|log|gui)/i },
  ],
  cheat_engine: [
    { group: 'process-modules', desc: 'CE status/launch/attach, process & module enumeration, memory regions', test: /(status|capabilities|ping|install|launch|relaunch|agent_info|process|attach|detach|module|memory_regions)/i },
    { group: 'memory-rw', desc: 'Read/write values, bytes, strings, pointer chains, address resolution', test: /(ce_read|ce_write|pointer_chain|resolve)/i },
    { group: 'scanner', desc: 'Value scans, next scan, AOB pattern scans', test: /scan/i },
    { group: 'table-freeze', desc: 'Address list, set/freeze values, save/load Cheat Engine tables', test: /(address|set_value|freeze|table)/i },
    { group: 'asm-lua', desc: 'Disassemble, assemble, Auto-Assembler scripts, Lua eval, speedhack', test: /(disassemble|assemble|lua|speedhack)/i },
  ],
  android_root: [
    { group: 'ui-interact', desc: 'UI tree/snapshot, annotated screenshots, tap, swipe, input, keys, workflows', test: /(ui|screen|tap|input|swipe|key|element|action|workflow|gesture|webview)/i },
    { group: 'device-shell', desc: 'Device status, root shell, batch shell, file transfer, port forward, jobs', test: /(device|shell|file|transfer|forward|job|optimize|system_provider|setting)/i },
    { group: 'app-debug', desc: 'Manage apps, start activity, app data, SQLite, logcat, LSPosed, APK deploy', test: /(app|activity|logcat|lsposed|apk|sqlite|database|proc|mem)/i },
  ],
  'android-root-mcp': null, // aliased to android_root below
  ppt_mcp: [
    { group: 'deck-session', desc: 'Connect PowerPoint, open/create/save/export presentations', test: /(connect|presentation|deck|open|save|close|export|pdf|theme|master|info|status)/i },
    { group: 'slides', desc: 'Add, duplicate, reorder, delete, layout, background, notes for slides', test: /slide|layout|background|note|transition/i },
    { group: 'text-shapes', desc: 'Shapes, textboxes, typography, formatting, alignment, grouping', test: /(text|shape|font|paragraph|bullet|align|group|bbox|box|line|arrow|icon|color|fill)/i },
    { group: 'media-charts-tables', desc: 'Images, tables, charts, SmartArt, videos, audio', test: /(image|picture|table|chart|graph|media|video|audio|smartart|diagram)/i },
    { group: 'animation-review', desc: 'Animations, screenshots, inspect, render, audit', test: /(anim|screenshot|render|inspect|audit|check|list|get)/i },
  ],
  'ppt-mcp': null, // aliased to ppt_mcp
  agent_desktop: [
    { group: 'inspect-snapshot', desc: 'Desktop status, app/window list, UIA accessibility tree snapshot & query', test: /(status|snapshot|list|get|find|inspect|query|tree|window|app|screen|screenshot)/i },
    { group: 'input-interact', desc: 'Click, type, keys, scroll, drag, focus, invoke UI elements by ref', test: /(click|press|type|text|key|scroll|drag|hover|focus|select|check|toggle|invoke|set_|action|mouse)/i },
  ],
  jadx_mcp: [
    { group: 'browse-decompile', desc: 'Classes, methods, fields, source, smali, manifest, resources, strings', test: /(class|method|field|smali|manifest|string|resource|package|selected|current|main_)/i },
    { group: 'search-xrefs', desc: 'Search classes/methods, cross-references (xrefs)', test: /(search_|xref)/i },
    { group: 'refactor-debug', desc: 'Rename symbols, cache management, live JADX debugger', test: /(rename_|debug_|cache)/i },
  ],
  jadx_headless: [
    { group: 'session-manifest', desc: 'Load/unload APK, app info, manifest, main activity, resources, strings', test: /(status|load_apk|unload_apk|app_info|manifest|main_|resource|string)/i },
    { group: 'code-search', desc: 'List/search/resolve classes & methods, source, smali, fields, xrefs', test: /(class|method|field|smali|search|xref|resolve)/i },
  ],
  pentestmcp: [
    { group: 'recon-web', desc: 'Nmap, Subfinder, Nuclei, Gobuster, Dig, Whois, Arjun, SQLMap, Curl, GoFang', test: /(nmap|subfinder|nuclei|gobuster|dig|whois|arjun|sqlmap|curl|gofang|harvester|searchsploit|fetch_)/i },
    { group: 'active-directory', desc: 'AD user/share/LDAP enum, Kerberoast, ASREPRoast, Relay, Coerce, Certipy, DCSync', test: /^ad_/i },
  ],
};
SERVER_TAXONOMY['android-root-mcp'] = SERVER_TAXONOMY.android_root;
SERVER_TAXONOMY['ppt-mcp'] = SERVER_TAXONOMY.ppt_mcp;

const GENERIC_RULES = [
  { group: 'session', test: /^(open|close|init|connect|disconnect|attach|detach|start|stop|spawn|load|unload|status|health|ping|list_sessions|list_instances)/i },
  { group: 'search-query', test: /(search|find|query|grep|scan|lookup|discover|list_|enum|resolve)/i },
  { group: 'read-inspect', test: /(read|get_|inspect|view|fetch|dump|show|describe|decompile|disasm|decode|extract|parse|analyze|snapshot|screenshot)/i },
  { group: 'write-mutate', test: /(write|edit|set_|put_|update|patch|create|add_|insert|delete|remove|rename|modify|save|export|install|push|deploy)/i },
  { group: 'execute-control', test: /(exec|run|call|send|eval|step|go|pause|resume|trace|hook|tap|click|swipe|input|press|type|script|workflow)/i },
];

export function classifyToolGroup(serverName, toolName, description = '') {
  const sKey = String(serverName || '').toLowerCase();
  const specific = SERVER_TAXONOMY[sKey] || SERVER_TAXONOMY[serverName];
  if (Array.isArray(specific)) {
    for (const rule of specific) {
      if (rule.test.test(toolName)) {
        return { group: rule.group, groupDescription: rule.desc };
      }
    }
    return { group: 'misc', groupDescription: 'Other tools in this server' };
  }

  for (const rule of GENERIC_RULES) {
    if (rule.test.test(toolName)) {
      return { group: rule.group, groupDescription: '' };
    }
  }
  // Fall back to checking description
  const text = `${toolName} ${description}`;
  for (const rule of GENERIC_RULES) {
    if (rule.test.test(text)) {
      return { group: rule.group, groupDescription: '' };
    }
  }
  return { group: 'general', groupDescription: '' };
}

/**
 * Summarize groups for a server's tool list.
 */
export function buildServerGroups(serverName, tools) {
  const map = new Map();
  for (const t of tools) {
    const g = t.group || 'general';
    if (!map.has(g)) {
      map.set(g, {
        group: g,
        id: `${serverName}/${g}`,
        description: t.groupDescription || '',
        count: 0,
        tokens: 0,
        sampleTools: [],
      });
    }
    const entry = map.get(g);
    entry.count += 1;
    entry.tokens += t.tokens || 0;
    if (entry.sampleTools.length < 5) entry.sampleTools.push(t.name);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}
