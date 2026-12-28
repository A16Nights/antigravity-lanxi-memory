<div align="center">

<p>🌐 &nbsp; <a href="README.md">简体中文</a> &nbsp;·&nbsp; <strong>English</strong></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-en-dark.svg">
  <img src="assets/readme/hero-en-light.svg" alt="Lanxi Memory — Cognitive Graph Memory" width="100%">
</picture>

<p>
  <a href="https://github.com/A16Nights/antigravity-lanxi-memory/releases"><img src="https://img.shields.io/github/v/release/A16Nights/antigravity-lanxi-memory?style=flat-square&label=Release&color=a855f7&labelColor=1e293b" alt="Release"></a>
  <a href="https://github.com/A16Nights/antigravity-lanxi-memory/stargazers"><img src="https://img.shields.io/github/stars/A16Nights/antigravity-lanxi-memory?style=flat-square&label=Stars&color=f59e0b&labelColor=1e293b" alt="Stars"></a>
  <img src="https://img.shields.io/badge/Google_Antigravity-Native_Plugin-a855f7?style=flat-square&labelColor=1e293b" alt="Antigravity">
  <img src="https://img.shields.io/badge/DeepSeek_Harness_(DSH)-Dedicated_Support-38bdf8?style=flat-square&labelColor=1e293b" alt="DSH Support">
  <img src="https://img.shields.io/badge/Node.js-22.16.x%2B%20%7C%2024%2B-10b981?style=flat-square&labelColor=1e293b" alt="Node.js">
  <img src="https://img.shields.io/badge/Dependencies-Zero-06b6d4?style=flat-square&labelColor=1e293b" alt="Zero Deps">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-6366f1?style=flat-square&labelColor=1e293b" alt="License"></a>
</p>

<p>
  <strong>Lanxi Memory — Cognitive Graph Memory · Local-first 5-layer Markdown truth vault + CJK FTS5 + tidal forgetting curves + interactive Starfield UI with zero dependencies</strong>
</p>

<p>
  <a href="#features">✨ Features</a> &nbsp;·&nbsp; <a href="#architecture">🧩 Architecture</a> &nbsp;·&nbsp; <a href="#installation">🚀 Quick Start</a> &nbsp;·&nbsp; <a href="#mcp-tools">🧰 MCP Tools</a> &nbsp;·&nbsp; <a href="#storage">📂 Storage</a> &nbsp;·&nbsp; <a href="#azure-suite">🌌 Azure Suite</a>
</p>

</div>

**Lanxi Memory** is a local-first long-term memory and cognitive graph plugin built primarily for **Google Antigravity**, with dedicated standalone support for **DeepSeek Harness (DSH)** (isolated data directory, per-turn auto-ingest & intimate/verbatim routing, standalone Starfield 2.0 workbench, and native left/right sidebar entries). It blends a human-readable 5-layer Markdown vault with power-law / exponential tidal forgetting curves: core anchors and long-term goals never decay, episodic events ebb naturally unless reinforced by recall, and every archive keeps full Markdown files—**never silently deleting memories**.

> [!TIP]
> **What's New in v2.12.0 · Everyday Cross-Language Recall, Implicit Personal Context & Lightweight Association Table**
> - **Everyday English–Chinese & Simplified/Traditional lookup**: Try `Where is my umbrella?` in `cg_recall` to surface Chinese notes (`雨伞` / `雨傘`), or query English notes in Chinese—covering inflections, quantities/units, script variants, and negation/action polarity while filtering English function-word noise. Pass `assist: false` to opt out per call. [Examples and limits](docs/recall-assist.md) · [Local data sources and licenses](docs/language-data.md)
> - **Implicit preferences, user choices & optional 197 KiB association table**: Asking about shoes can surface past experiences with blisters, and multi-turn follow-up choices are distinguished from assistant options, drafts, and third-party stories. Ships with an on-demand 197 KiB offline English association table (omit `lib/recall-links.txt` to fall back cleanly); always verify original wording with `cg_read` for `context`, `translation`, and `via: "draft"` hints.
> - **Exact recall, ranged verification & scheduled rules**: Use `literal: true` for exact commands and paths, `project` + `strictProject: true` for single-project scope, `maxChars: 1600` with `cg_read(range, ifHash)` for verified excerpts, and Starfield's Upcoming / Cancel Scheduled preview. Still pure Markdown + SQLite FTS5 with zero extra runtime packages. [v2.10.0 upgrade notes (Chinese)](docs/pre-release.md) · [First evaluation](docs/lightweight-recall.md)

> [!NOTE]
> **Before You Start (Configuration & Autonomous Maintenance)**
> Lanxi Memory is not a zero-configuration, hands-off plugin—you may want to tailor a few settings to your workflow (such as recall strictness `strict / balanced / loose`). While we have worked hard to minimize onboarding friction without sacrificing depth or customizability, **fully autonomous background memory management** requires enabling **Optional AI Enhancement** with an external OpenAI-compatible model and turning on auto-organize / auto-knowledge-audit toggles. Because Antigravity does not expose its internal models to standalone plugin background processes, internal models cannot run autonomous background maintenance; however, you can still manually ask Antigravity's internal model inside your chat to organize memories for you (the audit modal includes a one-click copy button to hand off offline-clustered groups to your active conversation).

<table>
<tr>
<td width="50%" valign="top">
<h4>🏛️ 5-Layer Graph & Hard Protection</h4>
Permanent anchors (<code>anchor</code>/<code>self</code>/<code>goals</code>) stay at <code>retention = 1.0</code>; high-importance nodes (<code>>= 0.7</code>) trigger hard protection against accidental archival or demotion.
</td>
<td width="50%" valign="top">
<h4>🌊 Markdown Truth & CJK FTS5</h4>
Built on <code>node:sqlite</code> WAL with CJK bigram FTS5. Edit <code>vault/*.md</code> directly in VS Code or Obsidian with live <code>dataStale</code> detection and one-click reindexing.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h4>🌌 Interactive Tidal Starfield UI</h4>
Concentric orbital Canvas graph (anchors → knowledge → episodic) with pan/zoom, edge highlighting, visual linking, and a Tidal Maintenance console.
</td>
<td width="50%" valign="top">
<h4>✨ 100% Offline + Optional AI Boost</h4>
Works completely offline with zero API keys; optionally connect any OpenAI-compatible endpoint for hybrid FTS5 + cosine vector search and AI episodic distillation.
</td>
</tr>
</table>

> [!IMPORTANT]
> **v2.9.0 Highlights (Retrieval Precision & Evidence Chain Upgrade · Zero Schema Change & 100% Backward-Compatible)**
> - **🧠 Local Query Planning & Multi-Subquery RRF**: `cg_recall` now decomposes compound multi-topic queries locally with zero LLM latency (up to two subqueries by default, or three for explicit Chinese comparisons of a shared attribute) and fuses them via RRF; pure 1-hop graph-only neighbors receive gentle recency damping so unanchored high-importance neighbors never outrank direct hits.
> - **📄 External Chunk Clustering, ±1 Neighbor Window & Cross-Source Coverage**: `external-sources` merges adjacent hits within the same document, expands `±1` neighbor chunks on active `cg_recall` (keeping `neighborWindow: 0` on `PreInvocation` for zero extra token overhead), and activates `diverse` cross-document/cross-project coverage on overview/comparison queries or explicit `coverageMode: "diverse"`.
> - **🔍 Channel Provenance, 4-Level Evidence Assessment & 20s MCP Dedup Cache**: Adds `matchedChannels` provenance, optional `includeEvidence: true` (`NONE / WEAK / PARTIAL / SUFFICIENT` with automatic alert downgrade), and an in-process 20-second recall dedup cache that invalidates immediately on any write mutation. DSH adapter (`dsh/tools.js`) updated in lockstep.
> - **v2.5–v2.8 Foundations Retained**: Local Atlas (`cg_atlas`), dedicated DSH dual-sidebar & KV-Safe snapshot lock, optional private verbatim layer (`intimate`), and pollution guard.

<h2 id="features">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-features-en-dark.svg">
  <img src="assets/readme/sec-features-en-light.svg" alt="Feature Overview" width="100%">
</picture>
</h2>

### 1. Five-Layer Cognitive Structure & Hard Protection
- **Permanent Anchor Layers (`retention = 1.0`)**:
  - `anchor`: Inviolable global boundaries and cross-project rules;
  - `self`: Long-term collaboration preferences and metacognitive reflections;
  - `goals`: Persistent multi-session milestones and objectives.
- **High-Value Knowledge Layers (`importance >= 0.7` Hard Protection)**:
  - `structural`: Architecture decisions, module boundaries, and engineering contracts;
  - `knowledge`: Reusable technical solutions, debugging findings, and configuration notes;
  - **Anti-Amnesia Hard Protection**: Archiving or demoting nodes with `importance >= 0.7` requires explicit confirmation (`override: true` or in-panel modal); optional `writeGate` prevents unconfirmed auto-locks.
- **Tidal Flow Layers**:
  - `episodic` (**default safe layer**): Follows tidal forgetting curves, rises on access reinforcement, and can be promoted to `knowledge` / `structural` in one click;
  - `unresolved`: Tracks open technical mysteries and pending follow-ups.

### 2. Disk-as-Truth (`dataStale`) & CJK FTS5 Engine
- **Native SQLite WAL + CJK FTS5**: Powered solely by Node.js (`^22.16.0 || >=24.0.0`) built-in `node:sqlite` with CJK bigram tokenization, English stemming, and code identifier matching.
- **External Edit Awareness**: Edit `vault/*.md` freely in Obsidian or VS Code; the top bar automatically detects file changes and prompts a one-click index rebuild.

### 3. Smart Lifecycle Hooks & Persona Memory Gate
- **`SessionStart`**: Automatically wakes permanent anchors, active goals, and top project memories.
- **`PreInvocation`**: On-demand recall with `strict / balanced / loose` noise-suppression thresholds, periodic long-session archival reminders, and automatic synchronization with **[Soul.md](https://github.com/A16Nights/antigravity-soul-md)** per-persona memory toggles.

### 4. Tidal Starfield Visual Workbench (Sidecar + Web UI)
- **Balanced Two-Row Header**: Clean title, status badges, and Azure Suite toolbar on row 1; 5 centered workspace tabs on row 2.
- **🌌 Tidal Starfield**: Interactive concentric orbital Canvas graph with drag-pan, wheel-zoom, hover edge highlights, and visual linking.
- **📜 Memory Stream, 🎯 Anchors & Goals, ⚙ Tidal Maintenance**: Filter by layer/project/retention, promote or condense candidates, batch-confirm importance (`set_importance`), and import external Markdown / Obsidian vaults read-only.
- **🗺️ Local Atlas (v2.5.0)**: Unified workspace map for your own repos, Antigravity plugins (with version drift detection), frequently used local directories, and local services—complete with custom categories, path health dots, hide/restore, and auto-sync to `structural` memory.
- **🛡️ Starfield 2.0 Visual Governance Workbench (v2.1.0, Zero-Dep Native ESM)**:
  - **⚖ Bidirectional Conflict Resolution Workbench**: Topbar conflict badge linked with pulsing rose `contradicts` edges on the Starfield canvas; side-by-side safe plain-text comparison of body, tags, temporal bounds, and multi-conflict counts, with one-click Keep Left / Keep Right (`supersede`), Dismiss (`dismiss`), and a 9-second Quick-Undo toast.
  - **🕒 Batch Transaction Journal Time-Machine**: Inspects `archive / supersede / merge / delete` batches with action filters, global unrolled counter, expandable pre-mutation snapshot previews, inline 6-second double-confirm rollback, and idempotent `409` handling.
  - **🔬 4-Way RRF Recall Inspector & `asOf` Bitemporal Slicer**: Read-only (`touch: false`) debugger displaying stacked 4-channel RRF bars (Lexical BM25 / Graph 1-Hop / Recency / Vector), per-channel ranks, `sqlite-vec` degradation status, `asOf` time-travel slicing, ghosted historical/superseded nodes, and one-click Starfield node focusing.

### 5. Optional AI Semantic Enhancement (Off by Default)
- Runs 100% locally offline without any API key.
- **ENV-First Credentials & Redaction (v2.0.0)**: Resolves keys in strict order (`ai.apiKeyEnv` > `LANXI_LLM_API_KEY` / `LANXI_EMBEDDING_API_KEY` > `LANXI_API_KEY` > `OPENAI_API_KEY` for OpenAI endpoints only > disk `config.json`); auto-tightens existing POSIX `config.json` permissions to `0600` on startup and scrubs secrets across all responses and error paths via `redactConfig` / `redactSecrets`.
- **v2.0.0 Bitemporal Evolution, Rollback Journal & Pluggable VectorBackend**:
  - **Zero-Data-Loss Schema v4 Migration**: Preserves numeric Unix-second `REAL` timestamps while adding `superseded_by` and `mutation_journal`; older versions opening a v4 DB automatically drop into `PRAGMA query_only = ON` read-only protection.
  - **Bitemporal Conflict Evolution**: Zero-LLM candidate screening classifies `supersedes`, `contradicts`, and `refines`; superseded facts drop out of default recall while `cg_recall` supports `includeHistorical` and `asOf` time-travel queries plus structured `rrfDebug` diagnostics.
  - **Transactional Rollback & Conflict Resolution**: Destructive operations (`archive`, `supersede`, `delete`, `merge`) record pre-mutation snapshots; MCP provides `cg_rollback` and `cg_resolve_conflict`, paired with the Starfield 2.0 visual governance workbench in `v2.1.0`.
  - **Zero-Dependency `VectorBackend`**: Defaults to zero-dep `js-rerank` (Top-200 candidate pool + `hasVectors()` cold-start pre-check); supports explicit opt-in `vectorBackend: "sqlite-vec"` with automatic degradation back to `js-rerank`.
  - **Pluggable Azure Suite Adapter (`adapters.azureSuite.mode`)**: Supports `"auto" | "on" | "off"` (default `"auto"`, overridable via `LANXI_AZURE_SUITE`) for clean zero-error standalone startup on empty `HOME` and seamless suite integration when present.
- **Core Retrieval & Optional AI Boost**: Built-in zero-dep CJK + code-identifier tokenizer (`Intl.Segmenter("zh")` + 2-gram), 4-channel RRF fusion, L0/L1/L2 progressive disclosure, and KV-Safe deterministic injection; connect any OpenAI-compatible endpoint for candidate-set vector reranking and AI episodic distillation (`episodic` → `knowledge`).
- **Upgrading from v1.6 to v2.0**: Drop-in upgrade; first startup atomically migrates Schema v3 → v4 in place without touching Markdown truth files (back up `~/.gemini/lanxi-memory/index.sqlite` beforehand). **Breaking**: Sidecar HTTP APIs no longer accept `?token=` query auth—external callers must send `x-sidecar-token` / `x-codeium-sidecar-token` headers and same-origin `Origin` on writes; environment variables now take precedence over disk `config.json` keys.

### 6. External Knowledge Sync, Project Briefing, Provenance Rollback & Cross-Tool MCP Share
- **📚 External Knowledge Directory Incremental Sync**: Bind local Markdown/text note directories read-only; incrementally chunks and indexes modified files into FTS5 by mtime & hash without touching source files, and surfaces matches automatically during recall.
- **🗺️ Project Briefing (Living Map)**: Aggregates per-project structural rules, active goals, open mysteries, and key lessons into a compact `SessionStart` briefing with live preview and one-click copy in the workbench.
- **🔗 Conversation Provenance & `.bak` Auto-Rollback**: Records `conversationId#stepIndex` on auto-ingested nodes (one-click session ID copy) and automatically saves up to 5 `vault/.backups/*.bak.md` snapshots before overwriting, with one-click rollback in UI or MCP.
- **🛡️ 2.35.1+ Resume Dedup & Single-Truth Deduplication**: Prevents duplicate auto-ingest on Antigravity 2.35.1+ session resume; automatically prunes cross-folder duplicate files into `vault/.backups/` during archive/layer transitions and index rebuilds so disk files always match SQLite counts.
- **🔌 One-Click Cross-Tool MCP Sharing**: Generates ready-to-paste `mcpServers` JSON and Claude Code CLI commands in the panel so Claude Code, Cursor, and Codex can share the exact same Lanxi Memory vault.

### 7. Unified Azure Suite UI
- **Neko Glass UI & Shared Theme Center**: Light/dark themes, custom glass dropdowns & modals, 6 official presets + custom dual pickers + 4 shared slots, sidebar toggle, fullscreen `Web UI`, and GitHub Release update checks.

### 8. Optional Private Verbatim Layer (`intimate`) Guide (v2.4.0, Off by Default)
If you want to isolate personal reflections, private notes, or conversations that should never be sent to third-party organizer models, you can opt in to the `intimate` layer in Tidal Maintenance (disabled by default with **zero hardcoded wordlists** in the open-source codebase):

- **Enable / Disable Safely**:
  1. Open Starfield UI → go to **⚙ Tidal Maintenance**;
  2. Toggle **Enable `intimate` layer** (`intimateFeatureEnabled`) on, and keep **Auto-routing & recall shield** (`intimateGuardEnabled`) enabled;
  3. You can turn it off anytime—disabling only hides the UI/nebula and stops auto-routing; **all local files in `vault/intimate/` remain intact and are never deleted**.
- **How to Enter Multiple Keywords (3 Ways)**:
  1. **Batch input multiple keywords at once (Recommended)**: Separate multiple words with commas (`,` or `，`), Chinese enumeration commas (`、`), or semicolons (`;` or `；`) in the rule input box, then press Enter or click `+ Add`. They are automatically split into individual rule pills and deduplicated. Example:
     ```text
     private diary, personal note, secret memo
     ```
  2. **One by one**: Type a single keyword and press Enter (case-insensitive substring match); click `×` on any pill to remove it.
  3. **Single regex matching multiple terms (Advanced)**: Wrapping a pattern in `/.../flags` (e.g. `/.../i`) keeps the entire regex intact without splitting on commas—ideal for grouping many terms into one rule. Example:
     ```text
     /(private diary|personal note|secret memo)/i
     ```
  > You can also edit the `intimatePatterns` array directly in your local data directory's `config.json`; it lives strictly on your machine and never enters the plugin source tree.
- **Privacy & Reading Experience**:
  - **Never Sent to External Models**: Every `autoOrganize` and `Knowledge Audit` pipeline unconditionally skips `layer === "intimate"`;
  - **On-Demand Recall Only**: Normal work/coding sessions automatically mask the `intimate` layer; it is only recalled when the current prompt matches your custom rules;
  - **Topbar Privacy Shield**: A standalone topbar toggle (`✦ 亲密可见` / `🛡 亲密已隐藏`) instantly hides the sakura nebula and all `intimate` items from the stream;
  - **Wide Rich-Text Reader**: Clicking any memory opens an expanded detail modal defaulting to read-only Markdown rendering (`📖 Read`, selectable text) with a one-click switch to raw source editing (`✏️ Edit`).


### First-Run Interactive Onboarding (`? Guide`)
- **5-Step Walkthrough & Live UI Spotlighting**: Opens automatically on first launch to walk through the Starfield graph, Memory Stream, Anchors & Goals, Tidal Maintenance, and the **Starfield 2.0 Governance Workbench**, with one-click spotlight buttons that pulse-highlight real controls plus a floating return bar.
- **Persisted Across Restarts**: Completion state is stored in `~/.gemini/azure-onboarding.json` (survives sidecar port changes), and can be reopened anytime from the topbar **`? Guide`** button.

<h2 id="architecture">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-arch-en-dark.svg">
  <img src="assets/readme/sec-arch-en-light.svg" alt="How It Works" width="100%">
</picture>
</h2>

```mermaid
flowchart TD
  V["Markdown Truth Vault<br/>vault/*.md (Obsidian-Ready)"] <-->|"Live dataStale Detection"| IDX["SQLite WAL + CJK FTS5<br/>(+ Optional Embeddings)"]
  IDX -->|"Tidal Retention Ranking"| REC["cg_recall / PreInvocation<br/>Noise Gate + Persona Toggle"]
  REC -->|"Access Reinforcement"| LAY["5-Layer Cognitive Graph<br/>anchor/self/goals · structural/knowledge · episodic/unresolved"]
  LAY -->|"importance >= 0.7 Guard"| UI["Tidal Starfield Canvas UI<br/>Graph / Stream / Maintenance"]
```

<h2 id="installation">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-install-en-dark.svg">
  <img src="assets/readme/sec-install-en-light.svg" alt="Installation & Setup" width="100%">
</picture>
</h2>

> **Runtime** — Use an official Node.js 24+ build or Node.js 22.x starting at 22.16.0. Lanxi needs SQLite with FTS5 enabled. Run `node lib/sqlite-runtime.mjs` in the plugin directory and check that your host uses the same Node.js binary. No extra runtime packages are required.

### Option 1 · Let Antigravity Install It for You (Recommended)

Copy and send the following prompt directly to Antigravity:

> Please clone `https://github.com/A16Nights/antigravity-lanxi-memory.git` into my Antigravity global plugins directory as `lanxi-memory`, verify the directory structure, and tell me once it is ready so I can press `Ctrl+R` to reload.

### Option 2 · Manual Git Clone

```powershell
# Windows (PowerShell)
git clone https://github.com/A16Nights/antigravity-lanxi-memory.git "$env:USERPROFILE\.gemini\config\plugins\lanxi-memory"

# macOS / Linux
git clone https://github.com/A16Nights/antigravity-lanxi-memory.git ~/.gemini/config/plugins/lanxi-memory
```

Restart or reload Antigravity (`Ctrl+R`), enable **Lanxi Memory** in **Plugins**, and open it from the left sidebar or right-hand panel.

<h2 id="dsh">🛰️ DeepSeek Harness (DSH) Installation & Usage Guide</h2>

> [!NOTE]
> **One Engine, Two Hosts · Physical Isolation**: The DSH adapter shares the exact same Lanxi cognitive graph engine (5-layer Markdown truth vault + CJK FTS5 + power-law tidal forgetting curves) and the standalone Starfield 2.0 governance UI with Antigravity, but uses a **fully physically isolated data directory by default** — DSH defaults to `~/.dsh/lanxi-memory`, customizable via the `dataDir` config option or the `LANXI_DSH_DATA_DIR` environment variable. It never mixes data with Antigravity's `~/.gemini/lanxi-memory`, and is fully decoupled — no dependency on other Azure Suite UI plugins.

### Option 1 · Standalone DSH Plugin (Recommended · Per-turn Silent Auto-Recall + Standalone Starfield 2.0 Web UI)

1. Clone this repository to any local directory (referred to as `<repo-path>` below).
2. Add a local link dependency to `dependencies` in `~/.dsh/profiles/desktop/package.json`, then run `pnpm install` (or symlink the `dsh/` directory following your DSH plugin directory convention):

   ```json
   {
     "dependencies": {
       "dsh-lanxi-memory": "link:<repo-path>/dsh"
     }
   }
   ```

3. Configure the plugin in `~/.dsh/profiles/desktop/cordis.patch.yml`, and **pair it with the standard MCP client** (recommended — guarantees all 15 `cg_*` tools are reliably exposed in the tool surface and `tool_search` across all DSH versions):

   ```yaml
   - id: dsh-lanxi-memory
     name: dsh-lanxi-memory
     disabled: false
     config:
       dataDir: ~/.dsh/lanxi-memory   # Isolated data dir; also settable via LANXI_DSH_DATA_DIR env var
       uiPort: 39772                  # Starting port for the Starfield 2.0 UI; auto-increments on conflict
       autoRecall: true               # Silent auto-recall (KV-Safe session snapshot lock enabled by default)
       autoRecallLimit: 5             # Max memories injected per auto-recall
       autoOpenBrowser: true          # Auto-launch the system browser when opening the Starfield UI

   # Recommended: mount all 15 cg_* tools via DSH's native MCP client (point LANXI_DATA_DIR to the same dataDir)
   - insert:
       - id: mcp-lanxi-memory
         name: '@deepseek-ai/dsh-mcp-client'
         config:
           serverName: lanxi-memory
           transport: stdio
           command: 'node'
           args:
             - '<repo-path>/mcp-server.mjs'
           env:
             LANXI_DATA_DIR: '<same isolated data dir as dataDir above>'
           toolCallTimeoutMs: 60000
   ```

4. **Built-in dual-sidebar entries, auto-ingest & KV-Safe recall**: The plugin ships its own DSH web client (`dsh/client.js`) with zero external dependencies, opening the standalone **Starfield 2.0** governance page (fully embedded, decoupled from Canglan Glass):
   - **Left sidebar entry & right sidebar tab**: click the star icon in the left sidebar, or pin the "Lanxi Memory" tab in the right sidebar (`+`) alongside your chat;
   - **Instant visibility toggles**: toggle left/right sidebar visibility in either the top bar or plugin config page — takes effect **instantly without restarting DSH** and persists to `<dataDir>/dsh-ui-prefs.json`;
   - **Per-turn auto-ingest + KV-Safe auto-recall**: automatically ingests episodic turns and routes sensitive/intimate memories into local zero-exfiltration storage; auto-recall locks a byte-identical snapshot per session by default to preserve 99% prompt KV-cache hit rates.

### Option 2 · Generic Pure MCP Integration (DSH / Claude Desktop / Cursor / OpenCode)

Add a standard stdio MCP server to your client's MCP configuration (point `LANXI_DATA_DIR` at a dedicated data directory to avoid sharing data with other hosts):

```json
{
  "mcpServers": {
    "lanxi-memory": {
      "command": "node",
      "args": ["<repo-path>/mcp-server.mjs"],
      "env": {
        "LANXI_DATA_DIR": "<your-isolated-data-dir>"
      }
    }
  }
}
```

To open the Starfield 2.0 governance web UI separately, run the standalone server directly (macOS / Linux):

```bash
LANXI_STANDALONE=1 LANXI_DATA_DIR=<dir> PORT=39772 node <repo-path>/sidecars/starfield/server.mjs
```

Windows PowerShell equivalent:

```powershell
$env:LANXI_STANDALONE="1"; $env:LANXI_DATA_DIR="<dir>"; $env:PORT="39772"; node <repo-path>/sidecars/starfield/server.mjs
```

Then visit `http://127.0.0.1:39772/` for the full Starfield 2.0 governance workbench.

<h2 id="mcp-tools">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-tools-en-dark.svg">
  <img src="assets/readme/sec-tools-en-light.svg" alt="MCP Tools Reference" width="100%">
</picture>
</h2>

| Tool | Description |
| --- | --- |
| `cg_write` | Store a memory. Schedule a change with `valid_from` and `supersedes` |
| `cg_recall` | Search by project, text or time with optional `strictProject`, `assist`, `literal`, `alternatives`, `maxChars`, `coverageMode` and `includeEvidence` |
| `cg_read` | Read a node or verify a passage with `range`, `padding` and `ifHash`. Use `neighborWindow` with [`userTrail`](docs/user-trail.md) for adjacent user passages. A separate [`trace` request](docs/decision-trace.md) shows decision cues or version intervals and sources |
| `cg_update` | Edit a node. Use `addAliases` to append aliases or `aliases` to replace them |
| `cg_forget` | Explicitly archive a node into `vault/archive/` (preserves full files, never hard-deletes) |
| `cg_link` | Create a directed semantic link between two nodes (synced to Markdown frontmatter) |
| `cg_graph` | Fetch the full cognitive graph or a local subgraph around a focal node |
| `cg_atlas` | Manage the local index of projects and resources |
| `cg_rollback` | List journal batches or restore a batch snapshot |
| `cg_resolve_conflict` | Choose which memory takes precedence or dismiss a conflict |
| `cg_goal` | Query, create, or update long-term `goals` milestones |
| `cg_reflect` | Record metacognitive reflections (`self`) or open mysteries (`unresolved`) |
| `cg_maintain` | List upcoming memories (`upcoming`), preview or cancel a schedule (`cancel_scheduled`), review candidate queues, promotion, reinforcement, `set_importance`, condense, embeddings, `briefing`, `rollback`, `sync_sources`, reindex |
| `cg_stats` | Inspect layer counts, retention distribution, `dataStale` status, and masked configuration |
| `cg_import_vault` | Strictly read-only import from external Markdown folders, or Obsidian Vaults |

<h2 id="storage">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-storage-en-dark.svg">
  <img src="assets/readme/sec-storage-en-light.svg" alt="Data & Configuration" width="100%">
</picture>
</h2>

<details open>
<summary><strong>Click to inspect local data paths & shared Azure Suite configs</strong></summary>

<br>

- **Markdown Truth Vault**: `~/.gemini/lanxi-memory/vault/`
- **Local FTS5 & Vector Index**: `~/.gemini/lanxi-memory/index.sqlite`
- **Plugin & Optional AI Config**: `~/.gemini/lanxi-memory/config.json`
- **Shared Azure Suite Theme & Sidebar Config**: `~/.gemini/azure-theme.json`, `~/.gemini/azure-sidebar-nav.json`

</details>

<h2 id="azure-suite">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-suite-en-dark.svg">
  <img src="assets/readme/sec-suite-en-light.svg" alt="Azure Suite Ecosystem" width="100%">
</picture>
</h2>

All **10 Azure Suite plugins** share a unified **Neko Glass UI**, synchronized **Azure Theme Center** (`~/.gemini/azure-theme.json`), and customizable **Sidebar Navigation Hub** (`~/.gemini/azure-sidebar-nav.json`):

| Plugin | Repository | Core Capability |
| --- | --- | --- |
| ✦ **External Orchestrator — Multi-Model Worker Router** | [antigravity-external-orchestrator](https://github.com/A16Nights/antigravity-external-orchestrator) | Multi-provider external worker routing, custom profiles, circuit breaker, live monitor & onboarding guide |
| 🪐 **Azure Orbit — Native Custom Model Mount** | [antigravity-azure-orbit](https://github.com/A16Nights/antigravity-azure-orbit) | Mount external LLM APIs directly into Antigravity's native bottom-left model selector |
| 🧭 **Azure Compass — Agent Presets & Context Monitor** | [antigravity-azure-compass](https://github.com/A16Nights/antigravity-azure-compass) | Agent mode presets, live context telemetry with auto /compact & Azure Suite sidebar hub |
| 🏛️ **Azure Corridor — Conversation & Workspace Manager** | [antigravity-azure-corridor](https://github.com/A16Nights/antigravity-azure-corridor) | Pure-native conversation & workspace sync, FTS5 search, custom quick tags, cross-workspace transfer & onboarding |
| 🌌 **Lanxi Memory — Cognitive Graph Memory** &nbsp;`✦ This Repo` | [antigravity-lanxi-memory](https://github.com/A16Nights/antigravity-lanxi-memory) | 5-layer Markdown cognitive graph, CJK FTS5, tidal forgetting curves & starfield UI |
| 💎 **Soul.md Studio — Persona Cards & Memory** | [antigravity-soul-md](https://github.com/A16Nights/antigravity-soul-md) | Hot-swappable persona cards, workspace binding, external-model anchor & layered memory |
| 💭 **ThinkLang (思语) — Multi-Language Reasoning Switcher** | [antigravity-think-zh](https://github.com/A16Nights/antigravity-think-zh) | Simplified Chinese / Japanese / English reasoning switcher with optional native-model toggle & anti-drift hooks |
| 🪄 **Azure Wand — Windows Desktop & Web Automation** | [antigravity-azure-wand](https://github.com/A16Nights/antigravity-azure-wand) | Low-intrusion Windows desktop & web automation with 15-state independent AI cursor, pack gallery & importer |
| 🍃 **Azure Drop — Drag-Drop Files & Screenshot Helper** | [antigravity-azure-drop](https://github.com/A16Nights/antigravity-azure-drop) | Zero-`app.asar` drag/paste native mention pills, lossless PNG capture, image thumbnails/lightbox & breadcrumb context menu |
| 🔭 **Azure Lens — Multi-Account Gemini Sidekick** &nbsp;`Beta` | [antigravity-azure-lens](https://github.com/A16Nights/antigravity-azure-lens) | 1:1 native dual-state Gemini sidebar, dual-tab isolation, multi-account auto-detect, in-app modals & MCP research/review |

---

### 💡 Acknowledgements

Independently designed and built on the native Antigravity plugin protocol, inspired by:
- [dsh-memory](https://github.com/FuRongJun-1999/dsh-memory) — 5-layer Markdown cognitive vault, hard protection, and deterministic rules
- [CortexGraph](https://github.com/prefrontal-systems/cortexgraph) — Power-law forgetting curves and access reinforcement

---

<div align="center">

📄 Released under the <a href="./LICENSE"><strong>MIT License</strong></a> · Crafted for <strong>Google Antigravity</strong>

</div>
