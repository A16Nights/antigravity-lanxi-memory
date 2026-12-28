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

## 按需召回
- 主动 `cg_recall` 默认提供本地偏好线索和中英词表辅助。`recallHint.kind` 区分偏好或限制（`preference`）、背景（`context`）和词表匹配（`translation`）。有 `via`、`related`、`translated`、`partial` 或 `caution` 时要核对说话人、原文和时点。不要把助手建议、他人选择、过往喜好或忌口推成当前偏好。只需原有排序时传 `assist: false`。
- 初查可用 `cg_recall` 的 `maxChars: 1600` 控制上下文。`omitted` 非零表示省略了候选，关键结论请按 ID 查原文。`cg_read` 的 `neighborWindow: 1` 可补充前后各一条同会话、同项目的摘要。
- `project` 默认加权。明确限定项目时加 `strictProject: true`。比较两项或三项的同一属性时启用 `includeEvidence`，若有 `missingSubQueries` 则单独补查。`PARTIAL`、`WEAK` 或 `NONE` 表示证据仍有缺口，`SUFFICIENT` 也需要核对原文。
- 精确查命令、路径或报错时用 `literal: true`，区分大小写和内部空格。已知译法或别名可另用 `alternatives` 传至多两项，不能与 `literal` 同用。若结果含 `previewRange`、`contentHash`，按该 ID 用 `cg_read` 传 `range`、`ifHash` 和可选 `padding: 320` 核实正文。
- 只看相邻用户片段可在 `cg_read` 加 `userTrail: "before"` 或 `"after"` 并传 `neighborWindow: 1` 至 `3`。追查改口可另调 `cg_read` 传 `trace: "decision"`。默认在会话附近查，传 `topics` 就按原话主题查，明确项目内可跨会话。先核对主语、暂用范围及后续否定。`priorTurn` 只定位上文，`possibleChanges` 可能无关，`lastSignalId` 仅代表最后一条识别线索。均不能当作授权。
- 用 `trace: "sources"` 看版本、来源和警告，可加 `asOf`（Unix 秒）。`validIds` 仅代表有效期。不能用补录、后改或存疑的材料证明当时的原话。对关键引文另按 `id`、`range` 和 `ifHash: contentHash` 回读。`cg_update` 传 `derived_from` 将替换来源列表并撤掉未保留的来源关系。
- 查看未来记忆用 `cg_maintain(op="upcoming")`。撤销前按未来 ID 调用 `cancel_scheduled` 预览。核对影响后用同一次的 `planHash` 和 `dryRun: false` 执行，受保护内容需用户确认并传 `override: true`。不要直接删除待生效的替换节点。
- 用户确认别称后，用 `cg_update` 的 `addAliases` 追加。明确未来切换时间和旧记录时，用 `cg_write` 的 `valid_from`（Unix 秒）和 `supersedes`（旧 ID 数组）。不确定的替换关系留待核实。

## 15 个 MCP 工具
- `cg_write`（支持 `project`、`importanceSource`、`rejection_reason`、`supersedes` 与双时态冲突检测） / `cg_recall`（支持 `project` 优先加权、`detailLevel` L0/L1/L2、`asOf` 时间切片、`includeHistorical` 与 `rrfDebug`） / `cg_read` / `cg_update` / `cg_forget`
- `cg_link` / `cg_graph`
- `cg_goal` / `cg_reflect` / `cg_atlas`
- `cg_rollback`（按 `batchId` 原子回滚归档/取代/合并/删除批次） / `cg_resolve_conflict`（冲突裁决：`supersede` / `dismiss`）
- `cg_maintain`（`queue` / `promote` / `touch` / `set_importance` / `consolidate` / `ai_consolidate` / `backfill_embeddings` / `rebuild` / `upcoming` / `cancel_scheduled`）
- `cg_stats`（含磁盘真源 `dataStale` 检测） / `cg_import_vault`
