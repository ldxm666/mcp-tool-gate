# Changelog

All notable changes to **MCP ToolGate** are documented here.

## [1.0.0] - 2026-12-04

### Added
- **Universal Dynamic MCP Gateway (`src/gateway-server.mjs`)**: Pure Node.js (`>= 18`) zero-dependency MCP stdio router exposing only 6 meta-tools (`tool_catalog`, `tool_search`, `tool_open`, `tool_close`, `tool_inspect`, `tool_call`) at startup (~1.1K tokens vs 130K+ raw schemas).
- **Dual Operating Modes**:
  - `dynamic`: Emits `notifications/tools/list_changed` on `tool_open` / `tool_close` for live hot-swap in DSH, Claude Code, Cursor, and Cline, with `tool_call` fallback.
  - `proxy`: Static 6-tool `tools/list` for 100% KV-cache stability in Antigravity, Codex, and long-horizon sessions.
  - Single-server `--wrap <server>` mode for wrapping individual heavy MCP servers.
- **Lazy Backend Pool & Dual Transport Client (`src/mcp-client.mjs`, `src/backend-pool.mjs`)**: Supports both Stdio and Streamable HTTP backends, zero cold-boot spawning, concurrent spawn deduplication, crash recovery, idle process reaping, and Windows DLL temp-dir lock isolation for `dexkit`.
- **Offline Bilingual Search & Auto-Grouping (`src/search.mjs`, `src/grouping.mjs`)**: Fast (`<5ms`) Chinese + English BM25 search with domain synonym expansion, semantic capability clustering for large servers (`rea`, `ida`, `burpsuite`, `android_root`, `agent_desktop`, `x64dbg`, `cheat_engine`, `ppt_mcp`, etc.), and automatic prerequisite tool injection.
- **Cross-Provider Schema Sanitizer (`src/sanitizer.mjs`)**: Strips lone-surrogate regex patterns (fixing DeepSeek API 400 errors) and flattens nullable `anyOf`/`oneOf` unions.
- **Multi-Agent Importer, Safe Installer & Portable Skill (`src/importers.mjs`, `src/installer.mjs`)**: Read-only auto-import from DSH, Antigravity, Codex, Claude, and Cursor; snippet generator, timestamped-backup installer (`--apply --solo`), rollback (`restore`), and portable `toolgate-router/SKILL.md`.
- **Local Web Dashboard (`src/ui-server.mjs`)**: Zero-dependency interactive dashboard (`toolgate ui`) for token telemetry, live bilingual search simulation, server syncing, live session monitoring, and one-click config copy.
- **Automated Test Suite (`test/toolgate.test.mjs`)**: Unit and live end-to-end MCP stdio protocol tests.
