#!/usr/bin/env node
/**
 * MCP ToolGate CLI
 *
 * Commands:
 *   serve      Start the universal MCP stdio gateway server
 *   import     Auto-import MCP servers from DSH, Antigravity, Codex, Claude, Cursor
 *   sync       Probe backend MCP servers and build/update local catalog.json
 *   stats      Show token budget breakdown across all servers & groups
 *   search     Test bilingual search from the terminal
 *   install    Print config snippets or safely install into an agent (+ portable Skill)
 *   restore    Restore a host config from a backup created by `install --apply`
 *   ui         Launch the local Web Dashboard (default http://127.0.0.1:18923)
 *   doctor     Check config health, catalog freshness, and savings summary
 */

import fs from 'node:fs';
import path from 'node:path';
import { CatalogManager } from '../src/catalog.mjs';
import { ToolGateServer } from '../src/gateway-server.mjs';
import { importFromTarget } from '../src/importers.mjs';
import {
  applyInstallAntigravity,
  applyInstallCodex,
  applyInstallDsh,
  generateSnippets,
  installPortableSkill,
} from '../src/installer.mjs';
import { ToolSearchEngine } from '../src/search.mjs';
import { startUiServer } from '../src/ui-server.mjs';

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[a.slice(2)] = next;
          i++;
        } else {
          flags[a.slice(2)] = true;
        }
      }
    } else {
      pos.push(a);
    }
  }
  return { cmd: pos[0] || 'help', args: pos.slice(1), flags };
}

function printHelp() {
  console.log(`
MCP ToolGate — Universal Dynamic MCP Tool Router (Any Agent)

Usage:
  node bin/toolgate.mjs <command> [options]

Commands:
  serve [--mode dynamic|proxy] [--wrap <server>] [--strict] [--debug]
        Run the MCP stdio gateway server (registered in DSH / Antigravity / Codex / Claude / Cursor).

  import [all|dsh|dsh-web|dsh-tauri|antigravity|codex|claude|cursor] [--file <path>]
        Read-only auto-discovery of MCP servers from installed agents into data/config/servers.json.

  sync [--server <name>] [--timeout <ms>] [--concurrency <n>] [--include-disabled]
        Probe backend MCP servers, sanitize schemas, auto-group tools, and save data/state/catalog.json.

  stats [--server <name>]
        Display server tool counts, schema KB, token cost, and ToolGate context savings.

  search <query...> [--server <name>] [--top <k>]
        Test bilingual (CN+EN) tool retrieval and prerequisite resolution offline.

  install [--agent dsh-web|dsh-tauri|antigravity|codex|claude|cursor|all]
          [--mode dynamic|proxy] [--apply] [--solo] [--skill]
        Print ready-to-use agent configs, or apply safely with automatic backup.
        Use --solo with --apply to disable raw heavy MCP servers in that agent.
        Use --skill to install the universal toolgate-router/SKILL.md.

  restore <backup-file> <target-file>
        Restore a backed-up host configuration file.

  ui [--port 18923]
        Open the local Web Dashboard for visual browsing, search testing, and live session monitoring.

  doctor
        Validate servers, catalog freshness, and calculate token reduction.
`);
}

async function main() {
  const { cmd, args, flags } = parseArgs(process.argv.slice(2));
  const dataDir = flags['data-dir'] || undefined;

  if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
    printHelp();
    return;
  }

  if (cmd === 'serve') {
    const server = new ToolGateServer({
      dataDir,
      mode: flags.mode,
      wrapServer: flags.wrap,
      strictOpen: Boolean(flags.strict),
      maxActiveTools: flags['max-active'] ? Number(flags['max-active']) : undefined,
      debug: Boolean(flags.debug),
    });
    server.startStdio();
    return;
  }

  const cm = new CatalogManager(dataDir);

  if (cmd === 'import') {
    const target = args[0] || 'all';
    const { merged, sourcesUsed } = importFromTarget(target, flags.file || null);
    let added = 0;
    let updated = 0;
    for (const [name, cfg] of Object.entries(merged)) {
      const existing = cm.serversConfig.servers[name];
      if (existing) updated++;
      else added++;
      cm.serversConfig.servers[name] = {
        ...cfg,
        ...(existing?.sticky !== undefined ? { sticky: existing.sticky } : {}),
        ...(existing?.idleTimeoutMs !== undefined ? { idleTimeoutMs: existing.idleTimeoutMs } : {}),
      };
    }
    cm.saveServers();
    console.log(`Imported ${added + updated} MCP servers (${added} new, ${updated} updated) -> ${cm.paths.serversFile}`);
    for (const s of sourcesUsed) {
      console.log(`  - ${s.source} (${s.count} servers)`);
    }
    console.log('\nNext step: run `node bin/toolgate.mjs sync` to index all tool schemas locally.');
    return;
  }

  if (cmd === 'sync') {
    const servers = flags.server ? String(flags.server).split(',').map((s) => s.trim()).filter(Boolean) : [];
    const results = await cm.syncAll({
      servers,
      timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
      concurrency: flags.concurrency ? Number(flags.concurrency) : 3,
      includeDisabled: Boolean(flags['include-disabled']),
      debug: Boolean(flags.debug),
      onProgress: (ev) => {
        if (ev.phase === 'start') {
          process.stdout.write(`  [sync] ${ev.server} ...\n`);
        } else if (ev.phase === 'done') {
          if (ev.status === 'ok') {
            console.log(
              `  [ok]   ${ev.server}: ${ev.toolCount} tools, ${ev.groups} groups, ~${ev.totalTokens} tokens (${ev.durationMs}ms)`,
            );
          } else if (ev.status === 'skipped_disabled') {
            console.log(`  [skip] ${ev.server}: disabled`);
          } else {
            console.log(`  [err]  ${ev.server}: ${ev.error} (${ev.durationMs}ms)`);
          }
        }
      },
    });
    const okCount = results.filter((r) => r.status === 'ok').length;
    const stats = cm.getStats();
    console.log(
      `\nSync complete: ${okCount}/${results.length} ok. Total indexed: ${stats.totalTools} tools (~${stats.totalTokens.toLocaleString()} tokens raw -> ~980 tokens via ToolGate).`,
    );
    return;
  }

  if (cmd === 'stats') {
    const stats = cm.getStats();
    const baseTok = 980;
    const savedPct = stats.totalTokens > 0 ? (((stats.totalTokens - baseTok) / stats.totalTokens) * 100).toFixed(1) : '0.0';
    console.log(`\nMCP ToolGate Catalog Stats (${cm.paths.catalogFile})`);
    console.log(`Updated: ${stats.updatedAt || 'never'}`);
    console.log(
      `Total: ${stats.syncedServers}/${stats.totalServers} servers synced | ${stats.totalTools} tools | ${(stats.totalBytes / 1024).toFixed(1)} KB | ~${stats.totalTokens.toLocaleString()} tokens`,
    );
    console.log(`Startup via ToolGate: 6 meta-tools (~${baseTok} tokens) => SAVES ~${savedPct}% context!\n`);

    const rows = stats.perServer
      .filter((s) => !flags.server || s.server === flags.server)
      .sort((a, b) => b.totalTokens - a.totalTokens);

    console.log(
      'Server'.padEnd(20) +
        'Status'.padEnd(10) +
        'Tools'.padStart(7) +
        'KB'.padStart(9) +
        'Tokens'.padStart(10) +
        '  Groups',
    );
    console.log('-'.repeat(92));
    for (const s of rows) {
      const grpStr = s.groups.map((g) => `${g.id.split('/')[1]}(${g.count})`).join(', ');
      console.log(
        s.server.padEnd(20) +
          (s.enabled ? s.syncStatus : 'disabled').padEnd(10) +
          String(s.toolCount).padStart(7) +
          (s.totalBytes / 1024).toFixed(1).padStart(9) +
          s.totalTokens.toLocaleString().padStart(10) +
          '  ' +
          grpStr.slice(0, 50),
      );
    }
    return;
  }

  if (cmd === 'search') {
    const query = args.join(' ').trim();
    if (!query) {
      console.error('Usage: toolgate search <query> [--server <name>] [--top <k>]');
      process.exit(1);
    }
    const engine = new ToolSearchEngine(cm.customRules);
    engine.rebuild(cm.catalog);
    const res = engine.search(query, {
      topK: flags.top ? Number(flags.top) : 15,
      server: flags.server,
      group: flags.group,
    });
    const pr = engine.resolvePrerequisites(
      res.matches.map((m) => m.tool),
      cm.catalog,
    );
    console.log(`\nQuery: "${query}" -> ${res.totalMatches} matches (showing ${res.returned}, ~${res.estimatedTokensForShown} tok)`);
    if (res.recommendedGroups.length) {
      console.log('Recommended groups:', res.recommendedGroups.map((g) => `${g.group}(${g.matchedTools})`).join(', '));
    }
    if (pr.added.length) {
      console.log('Auto prerequisites:', pr.added.join(', '));
    }
    console.log('');
    for (const m of res.matches) {
      console.log(`  [${String(m.score).padStart(5)}] ${m.tool.padEnd(42)} (${m.tokens} tok)  ${m.params}`);
      console.log(`          ${m.summary}`);
    }
    return;
  }

  if (cmd === 'install') {
    const agent = flags.agent || 'all';
    const mode = flags.mode || 'dynamic';
    const opts = { dataDir, mode, backupDir: cm.paths.backupDir, solo: Boolean(flags.solo) };

    if (flags.skill) {
      const skillTargets = flags.skill === true ? ['agents', 'dsh', 'antigravity', 'codex', 'claude'] : String(flags.skill).split(',');
      const written = installPortableSkill(skillTargets);
      console.log('Installed portable Skill `toolgate-router/SKILL.md`:');
      for (const p of written) console.log(`  - ${p}`);
    }

    if (flags.apply) {
      const results = [];
      if (agent === 'dsh-web' || agent === 'dsh') results.push(applyInstallDsh('web', opts));
      if (agent === 'dsh-tauri') results.push(applyInstallDsh('tauri', opts));
      if (agent === 'antigravity') results.push(applyInstallAntigravity(opts));
      if (agent === 'codex') results.push(applyInstallCodex(opts));
      if (results.length === 0) {
        console.error(`--apply supports --agent dsh-web | dsh-tauri | antigravity | codex`);
        process.exit(1);
      }
      for (const r of results) {
        console.log(`\nApplied to ${r.target}: ${r.filePath}`);
        console.log(`  Backup saved: ${r.backupPath}`);
        if (r.disabledIds?.length) console.log(`  Disabled raw servers (--solo): ${r.disabledIds.join(', ')}`);
      }
      return;
    }

    const snips = generateSnippets(opts);
    const sections = [];
    if (agent === 'all' || agent.startsWith('dsh')) sections.push(['DSH (cordis.patch.yml)', snips.dsh]);
    if (agent === 'all' || agent === 'antigravity') sections.push(['Antigravity (~/.gemini/config/mcp_config.json)', snips.antigravity]);
    if (agent === 'all' || agent === 'codex') sections.push(['Codex (~/.codex/config.toml)', snips.codex]);
    if (agent === 'all' || agent === 'claude') sections.push(['Claude Code CLI', snips.claudeCli]);
    if (agent === 'all' || agent === 'cursor') sections.push(['Cursor / Cline / Generic mcp.json', snips.cursor]);
    sections.push(['Universal AGENTS.md / CLAUDE.md Rule', snips.agentsRule]);

    for (const [title, body] of sections) {
      console.log(`\n================ ${title} ================\n${body}`);
    }
    return;
  }

  if (cmd === 'restore') {
    const [bak, target] = args;
    if (!bak || !target || !fs.existsSync(bak)) {
      console.error('Usage: toolgate restore <backup-file> <target-file>');
      process.exit(1);
    }
    fs.copyFileSync(bak, target);
    console.log(`Restored ${target} from ${bak}`);
    return;
  }

  if (cmd === 'ui') {
    startUiServer({ port: flags.port ? Number(flags.port) : 18923, dataDir });
    return;
  }

  if (cmd === 'doctor') {
    const stats = cm.getStats();
    console.log(`Node: ${process.version} (${process.execPath})`);
    console.log(`Data dir: ${cm.paths.root}`);
    console.log(`Servers configured: ${stats.totalServers}`);
    console.log(`Servers synced:     ${stats.syncedServers}`);
    console.log(`Indexed tools:      ${stats.totalTools}`);
    console.log(`Raw schema tokens:  ~${stats.totalTokens.toLocaleString()}`);
    console.log(`ToolGate overhead:  ~980 tokens`);
    const bad = stats.perServer.filter((s) => s.enabled && s.syncStatus !== 'ok');
    if (bad.length > 0) {
      console.log('\nNeeds attention (offline/unsynced):');
      for (const b of bad) console.log(`  - ${b.server}: ${b.syncStatus}${b.syncError ? ` (${b.syncError})` : ''}`);
    } else {
      console.log('\nAll enabled servers healthy and indexed!');
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(`[toolgate] Fatal: ${err?.stack || err}`);
  process.exit(1);
});
