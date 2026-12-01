---
name: lanxi-memory
description: >-
  Local-first cognitive graph memory system combining a 5-layer Markdown vault
  (anchor/self/structural/knowledge/episodic/goals/unresolved) with tidal
  forgetting curves, bitemporal conflict evolution, transactional rollback
  journal, optional AI semantic recall, and the Starfield 2.0 visual governance
  UI. Use when storing, recalling, linking, reflecting, resolving conflicts,
  rolling back batches, maintaining, or importing long-term memories.
---

# 蓝汐 · 潮汐认知图谱（Lanxi Memory）

- **可视化工作台**：仅在用户明确要求打开记忆星图/维护台/治理工作台时输出 `[蓝汐 · 潮汐星海](sidecar://lanxi-memory/starfield/)`（Antigravity 2.35.1+ 回复含该链接会自动在侧栏展开，按需输出；也可通过工作台右上角在浏览器全屏查看）。
- **潮汐星海 2.0 治理面板**：导航栏集成「⚖ 冲突裁决台」「🕒 批次事务时光机」「🔬 4 路 RRF 召回透视镜（支持 `asOf` 双时态切片，只读 `touch: false`）」。
- **真源存储**：`~/.gemini/lanxi-memory/vault/`（纯 Markdown + Frontmatter，Obsidian 兼容），检索索引位于 `~/.gemini/lanxi-memory/index.sqlite`（SQLite Schema v4 + CJK FTS5 + 4 路 RRF + 可选向量索引）。

## 五层认知与潮汐保护规则
- `anchor`（永久锚点）、`self`（自我认知）、`goals`（长期目标）：定海锚点层，永久硬保护（`retention = 1.0`），不参与潮汐衰减；`cg_update` 降出需传 `override: true`。
- `structural`（架构/规律）、`knowledge`（通用知识）：长期知识层；写入时 `importance >= 0.7` 可开启硬保护（支持 `writeGate` 防 AI 自评误锁，需 `confirmedBy` 或 `cg_maintain(op="set_importance", confirm=true)` 确认）。
- `episodic`（情景事件，默认落层）：默认按幂律/指数潮汐遗忘曲线随时间衰减，被召回或 `touch` 时触发访问强化（涨潮）；高频或高价值节点可在维护台晋升或由可选 AI 智能凝结为 `knowledge`。
- `unresolved`（待解决问题）：持续追踪的未决疑点或待办。

## 14 个 MCP 工具
- `cg_write`（支持 `project`、`importanceSource`、`rejection_reason`、`supersedes` 与双时态冲突检测） / `cg_recall`（支持 `project` 优先加权、`detailLevel` L0/L1/L2、`asOf` 时间切片、`includeHistorical` 与 `rrfDebug`） / `cg_read` / `cg_update` / `cg_forget`
- `cg_link` / `cg_graph`
- `cg_goal` / `cg_reflect`
- `cg_rollback`（按 `batchId` 原子回滚归档/取代/合并/删除批次） / `cg_resolve_conflict`（冲突裁决：`supersede` / `dismiss`）
- `cg_maintain`（`queue` / `promote` / `touch` / `set_importance` / `consolidate` / `ai_consolidate` / `backfill_embeddings` / `rebuild`）
- `cg_stats`（含磁盘真源 `dataStale` 检测） / `cg_import_vault`
