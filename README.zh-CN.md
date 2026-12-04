<div align="center">

<img src="./assets/banner.svg" alt="MCP ToolGate Banner" width="100%" />

<br/>

[![Release](https://img.shields.io/badge/release-v1.0.0-2dd4bf?style=flat-square&logo=github)](https://github.com/ldxm666/mcp-tool-gate/releases/tag/v1.0.0)
[![Node](https://img.shields.io/badge/node-%3E%3D18.0-38bdf8?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/零外部依赖-0_deps-34d399?style=flat-square)](#)
[![License: MIT](https://img.shields.io/badge/license-MIT-818cf8?style=flat-square)](./LICENSE)

[English](./README.md) · **简体中文**

</div>

---

## 为什么需要 MCP ToolGate？

在 DSH（DeepSeek Harness）、Claude Code、Codex、Antigravity、Cursor、Cline 等 AI Agent 中，一旦挂载 `rea`（207 工具 ≈ 45K token）、`ppt-mcp`（156 工具）、`agent-desktop`（75 工具）、`ida`（65 工具）、`android-root-mcp`（57 工具）等大型 MCP，**每一轮对话都会把 10 万～25 万 token 的工具 Schema 全量塞进上下文**，并在启动时拉起一堆重型 JVM / Python / Node 进程——尽管 98% 的工具在当前任务里根本用不上。

**MCP ToolGate** 是面向**任意 Agent** 的通用动态 MCP 工具路由网关，把所有后端 MCP 收口到一个极简入口：

| 指标（本机 22 台真实 MCP 实测） | 原生直连全部 MCP | 通过 MCP ToolGate 接入 |
| :--- | :---: | :---: |
| 启动注入工具数 | **828 个工具** | **6 个元工具** |
| 启动上下文占用 | **~134,744 tokens**（498 KB） | **~1,145 tokens（节省 99.1%）** |
| 启动时拉起的后端进程 | 全部常驻 | **0 个**（按需懒加载 + 空闲回收） |
| 任务中开启 1–4 个工具 | 134,744 tokens | **~1.2K–1.8K tokens（节省 98.6%）** |

---

## 核心工作流

```mermaid
flowchart LR
  A[任务启动] --> B[tool_search / tool_catalog<br/>离线中英文 BM25 &lt;5ms]
  B --> C[分析当前任务最小工具集]
  C --> D["tool_open(replace=true)<br/>只开所需工具，其余全关"]
  D --> E[直接调用已开原生工具<br/>或 tool_call 兜底]
  E -->|进度卡住 / 切新层面| F[tool_search 检索卡点关键词]
  F --> G["tool_open(replace=false)<br/>增量补开新工具"]
  G --> E
  E -->|任务结束 / 换题| H["tool_close(all=true)<br/>回收上下文与后端内存"]
```

### 核心特性

- **任意 Agent 通用 · 零外部依赖**：纯 Node.js ESM（`>= 18`）标准 MCP Stdio 网关，后端同时支持 **Stdio** 与 **Streamable HTTP**，兼容 DSH、Claude Code、Codex、Antigravity、Cursor、Cline 等一切 MCP 客户端。
- **双模式自适应（`dynamic` + `proxy`）**：
  - `dynamic` *（默认，推荐 DSH / Claude Code / Cursor / Cline）*：打开/关闭工具时实时发送 `notifications/tools/list_changed` 热替换客户端工具列表，同时保留 `tool_call` 兜底。
  - `proxy` *（推荐锁 KV Cache / Antigravity / Codex）*：`tools/list` 永远固定为 6 个元工具（**100% KV Cache 命中率**），已开工具通过 `tool_call` 调用。
- **自动语义分组 + 中英文离线检索**：将 `rea`、`ida`、`burpsuite`、`android_root`、`agent_desktop`、`x64dbg` 等巨型 MCP 自动拆分为 5–20 工具的细分能力组（如 `rea/native-static`、`rea/android-static`、`rea/frida-dynamic`），离线 BM25 + 中英文同义词检索耗时 `< 5ms`。
- **前置依赖自动补齐**：根治模型在无会话上下文时的空转循环——打开 `rea` 静态分析工具自动带上 `rea:open_binary` + `rea:binary_session`，`dexkit` 自动带 `dexkit_open`，`dexsql` 自动带 `open_dataset`，`ida` 自动带 `idb_open`。
- **内置 Schema 清洗器**：自动剥离 `rea` 触发 DeepSeek API `400 Invalid Schema` 的孤立代理正则（`^[^\uD800-\uDFFF]*$`）及 FastMCP/Pydantic 的 nullable `anyOf`/`oneOf` 联合类型。
- **一键导入 · 安全备份回滚 · 本地可视化控制台**：自动只读导入本机各 Agent 已配 MCP；内置零依赖 Web 控制台（`toolgate ui`）直观查看节省的 Token、在线测试检索与实时观测活跃会话。

---

## 6 个极简元工具

| 元工具 | 职责 |
| :--- | :--- |
| `tool_catalog` | 浏览后端服务器、能力分组、工具数量、Token 占比与当前已开工具。 |
| `tool_search` | 中英文双语离线 BM25 检索，返回匹配工具、推荐分组与前置依赖提示。 |
| `tool_open` | 按 `tools` / `groups` / `servers` 开启工具；`replace=true` 关闭其余全部，`replace=false` 卡住时增量补开。 |
| `tool_close` | 关闭指定工具/分组/服务器，或 `all=true` 一键归零（可加 `stop_servers=true` 释放后端内存）。 |
| `tool_inspect` | 按需查看指定工具的完整 JSON Schema 与前置依赖，无需整包开启。 |
| `tool_call` | 通用直调代理（`server:tool_name`），`proxy` 模式主入口 & `dynamic` 模式通用兜底。 |

---

## 快速开始

```bash
git clone https://github.com/ldxm666/mcp-tool-gate.git
cd mcp-tool-gate

# 1. 自动只读导入本机 DSH / Antigravity / Codex / Claude / Cursor 的 MCP 配置
node bin/toolgate.mjs import all

# 2. 离线探测并索引全部工具目录（生成 data/state/catalog.json）
node bin/toolgate.mjs sync
node bin/toolgate.mjs stats

# 3. 命令行测试中英文检索
node bin/toolgate.mjs search "反编译二进制伪代码 交叉引用"
node bin/toolgate.mjs search "逆向安卓 APK 查类"

# 4. 打开本地可视化控制台（http://127.0.0.1:18923）
node bin/toolgate.mjs ui
```

> 也可以参考 [`examples/servers.example.json`](./examples/servers.example.json) 手动编写 `data/config/servers.json`。

---

## 接入任意 Agent

打印所有 Agent 的接入片段（含通用 `AGENTS.md` / `CLAUDE.md` 规则）：

```bash
node bin/toolgate.mjs install --agent all
```

安装通用 Skill（`toolgate-router/SKILL.md`），让模型自动养成「先检索 → 最小开启 → 卡住再搜」习惯：

```bash
node bin/toolgate.mjs install --skill
```

一键写入配置（自动在 `data/backups/` 备份原文件，可随时 `restore` 回滚）：

```bash
# DSH（DeepSeek Harness）— --solo 会将其他直连 MCP 设为 disabled: true，立省 99% 上下文
node bin/toolgate.mjs install --agent dsh-web --apply --solo --skill

# Antigravity / Codex（推荐 --mode proxy 锁定 100% KV Cache）
node bin/toolgate.mjs install --agent antigravity --apply --solo --mode proxy
node bin/toolgate.mjs install --agent codex --apply --mode proxy
```

**单服务器包装模式**（只想给 `rea` 等单个巨型 MCP 套一层按需路由）：

```bash
node bin/toolgate.mjs serve --wrap rea
```

---

## CLI 命令一览

| 命令 | 说明 |
| :--- | :--- |
| `serve [--mode dynamic\|proxy] [--wrap <name>] [--strict]` | 启动 MCP Stdio 路由网关。 |
| `import [all\|dsh\|antigravity\|codex\|claude\|cursor] [--file <path>]` | 导入各 Agent 已配置的后端 MCP 到 `data/config/servers.json`。 |
| `sync [--server <name>] [--concurrency 4] [--timeout 25000]` | 探测后端 MCP、清洗 Schema、自动分组并写入 `catalog.json`。 |
| `stats [--server <name>]` | 展示各服务器工具数、Schema 体积、Token 消耗与节省比例。 |
| `search <query> [--server <name>] [--top 15]` | 在终端测试中英文检索与前置依赖补齐。 |
| `install [--agent ...] [--mode ...] [--apply] [--solo] [--skill]` | 打印或一键写入 Agent 配置并安装通用 Skill。 |
| `restore <backup-file> <target-file>` | 从 `data/backups/` 一键还原宿主配置。 |
| `ui [--port 18923]` | 启动本地交互式 Web 控制台。 |
| `doctor` | 检查运行时、目录健康度与 Token 节省概况。 |

---

## 测试

```bash
npm test
```

## 开源协议

[MIT](./LICENSE) © 2026 [ldxm666](https://github.com/ldxm666)
