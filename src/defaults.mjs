/**
 * Default ToolGate settings, prerequisite rules, and server auto-grouping rules.
 */

export const DEFAULT_SETTINGS = {
  /**
   * Operating mode:
   * - "dynamic": Meta-tools + currently opened backend tools appear in `tools/list`;
   *              emits `notifications/tools/list_changed` on open/close AND also
   *              supports `tool_call` fallback. Best for DSH / Claude Code / Cursor.
   * - "proxy":   `tools/list` ALWAYS exposes only the 6 meta-tools (~900 tokens).
   *              Zero KV-cache invalidation even on addition-only models; opened
   *              tools are invoked via `tool_call`.
   */
  mode: 'dynamic',
  /** Soft cap on simultaneously open backend tools to guard context budget. */
  maxActiveTools: 40,
  /** Automatically pull prerequisite session-opener tools (e.g. rea:open_binary). */
  autoPrerequisites: true,
  /** If true, tool_call rejects tools that were not explicitly opened via tool_open. */
  strictOpen: false,
  /** Automatically sanitize backend tool JSON schemas for DeepSeek/OpenAI/Gemini. */
  sanitizeSchemas: true,
  /** Collapse anyOf/oneOf nullable unions when sanitizing schemas. */
  flattenUnions: true,
  /** Optional description cap (chars) when exposing backend tools; 0 = preserve full description (recommended). */
  maxDescriptionChars: 0,
  /** Optional list of canonical tool keys (e.g. ["android_root:get_ui_tree"]) to pre-open at startup. */
  defaultOpenTools: [],
  /** Brief settle delay (ms) after emitting notifications/tools/list_changed before returning tool_open/close. */
  listChangedSettleMs: 65,
  /** Idle timeout (ms) before shutting down unused backend child processes (0 = never). */
  idleTimeoutMs: 600_000,
  /** Default call timeout (ms) forwarded to backend MCP servers. */
  defaultCallTimeoutMs: 300_000,
  /** Sync probe timeout per backend MCP server (ms). */
  syncTimeoutMs: 25_000,
  /** Max tool results returned by tool_search by default. */
  defaultSearchTopK: 15,
};

/**
 * Built-in workflow prerequisite rules.
 * Solves classic blind-call loops (such as REA's "no document" loop where a model
 * calls `procedure_pseudo_code` before `open_binary`).
 */
export const DEFAULT_PREREQUISITE_RULES = [
  {
    id: 'rea-binary-doc',
    server: 'rea',
    matchGroups: ['native-static', 'native-annotate', 'apple-objc-swift'],
    requireTools: ['open_binary', 'binary_session'],
    hint: 'REA static binary analysis tools require opening a target via `open_binary` first.',
  },
  {
    id: 'rea-frida',
    server: 'rea',
    matchGroups: ['frida-dynamic'],
    requireTools: ['list_frida_devices', 'start_frida_session'],
    hint: 'REA Frida tools require starting a session via `start_frida_session` first.',
  },
  {
    id: 'dexkit-session',
    server: 'dexkit',
    matchNameRegex: '^(dexkit_find_|dexkit_batch_|dexkit_get_|dexkit_export_)',
    requireTools: ['dexkit_open'],
    hint: 'DexKit queries require calling `dexkit_open` with the APK/DEX path first.',
  },
  {
    id: 'dexsql-dataset',
    server: 'dexsql',
    matchNameRegex: '^(query|describe_table|list_tables|get_manifest|read_resource|decode)',
    requireTools: ['open_dataset'],
    hint: 'DexSQL queries require calling `open_dataset` first.',
  },
  {
    id: 'jadx-headless-load',
    server: 'jadx_headless',
    matchNameRegex: '^(get_|list_|search_|resolve_)',
    requireTools: ['load_apk'],
    hint: 'jadx_headless requires calling `load_apk` first.',
  },
  {
    id: 'ida-open-idb',
    server: 'ida',
    matchNameRegex: '^(decompile|disasm|list_funcs|func_|xrefs|callees|analyze_|survey_binary|get_string|find_)',
    requireTools: ['idb_open', 'idb_list'],
    hint: 'Headless IDA requires opening an IDB/binary via `idb_open` (or checking `idb_list`) first.',
  },
  {
    id: 'cheat-engine-attach',
    server: 'cheat_engine',
    matchNameRegex: '^ce_(read|write|scan|aob|disassemble|assemble|modules|memory_regions|address_list)',
    requireTools: ['ce_list_processes', 'ce_attach'],
    hint: 'Cheat Engine memory tools require attaching to a process via `ce_attach` first.',
  },
  {
    id: 'x64dbg-session',
    server: 'x64dbg',
    matchNameRegex: '^(go|pause|step_|read_memory|write_memory|set_breakpoint|disassemble|get_register|get_all_registers)',
    requireTools: ['list_sessions', 'start_session', 'connect_to_session'],
    hint: 'x64dbg debugging requires an active session via `start_session` or `connect_to_session`.',
  },
  {
    id: 'ghidra-instance',
    server: 'ghidra',
    matchNameRegex: '^(debugger_|load_tool_group)',
    requireTools: ['list_instances', 'connect_instance'],
    hint: 'Ghidra MCP requires connecting to a running Ghidra instance first.',
  },
  {
    id: 'android-root-ui-perceive',
    server: 'android_root',
    matchNameRegex: '^(tap_element|element_action|input_text|swipe_screen|batch_ui_actions)$',
    requireTools: ['get_ui_tree', 'find_elements', 'screenshot_annotated'],
    hint: 'Always inspect UI with `get_ui_tree` / `find_elements` / `screenshot_annotated` before tapping — never guess raw adb coordinates.',
  },
];
