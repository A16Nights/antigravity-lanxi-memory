import { traceFields } from "../lib/memory-trace.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";
import { VALID_LAYERS } from "../lib/engine-utils.mjs";

const S = (description, extra = {}) => ({ type: "string", description, ...extra });
const B = (description) => ({ type: "boolean", description });
const N = (description) => ({ type: "number", description });
const I = (description) => ({ type: "integer", description });
const STR_ARR = (description) => ({ type: "array", items: { type: "string" }, description });
const VERIFICATION = S("验证状态（doubted 会在召回时触发核实提醒）", { enum: ["verified", "unverified", "doubted"] });
const LAYER = S("分层", { enum: VALID_LAYERS });
const LAYERS_ARR = { type: "array", items: { type: "string", enum: VALID_LAYERS }, description: "可选：限定层级" };

// 与 mcp-server.mjs 的 TOOLS 定义保持语义一致（纯 JSON Schema，零依赖）
export const TOOL_DEFS = [
  {
    name: "cg_write",
    description: "写入长期记忆节点到 Markdown 认知图（默认落 episodic 情景层；重要长期结论请显式指定 knowledge/structural；importance >= 0.7 或 anchor/self 层可开启硬保护）。",
    inputSchema: {
      type: "object",
      required: ["content"],
      properties: {
        content: S("记忆正文，支持 Markdown 与 [[目标ID]] 双向链接"),
        title: S("可选标题（不填则自动从正文首行提取）"),
        abstract: S("可选 L0 一句话索引摘要（<=120 字；不填则确定性从正文首段提取）"),
        layer: S("分层：anchor（永久锚点）、self（自我认知）、structural（架构/规律）、knowledge（通用知识）、episodic（情景事件，默认）、goals（目标）、unresolved（待解决问题）、intimate（本地零外发亲密/私密层）", { enum: VALID_LAYERS }),
        importance: N("重要度 0~1，默认 0.5；>= 0.7 可开启硬保护"),
        importanceSource: S("重要度来源：'hint'（AI 自评，未确认不自动硬锁）或 'confirmed'（已确认）", { enum: ["hint", "confirmed"] }),
        confirmedBy: S("确认人（如 'user'），传入后自动视为 confirmed"),
        project: S("所属项目或工作区名（自动追加 项目:<name> 标签并提升同项目召回权重）"),
        rejection_reason: S("可选：被否决/弃用方案的原因说明"),
        tags: STR_ARR("标签数组"),
        aliases: STR_ARR("别名数组"),
        evidence_files: STR_ARR("可选：关联的本地证据文件路径数组（自动记录当前 mtime/size，后续文件变更或删除时召回自动预警）"),
        derived_from: STR_ARR("可选：来源/前身记忆节点 ID 数组"),
        verification_state: VERIFICATION,
        valid_from: { type: "number", description: "可选生效时间（Unix 秒）。未来记忆到时生效，提前安排替换请明确提供 supersedes" },
        supersedes: { type: "array", items: { type: "string" }, description: "可选，被替换的旧记忆 ID 列表。未来替换要求在同一项目内" },
        valid_until: N("可选过期 Unix 秒时间戳"),
        protected: B("是否强制启用防衰减硬保护"),
      },
    },
  },
  {
    name: "cg_recall",
    description: "按关键词、分层、项目和有效期召回记忆，强化返回的本地节点。默认使用 FTS5 和可选向量。查命令或报错原文可用 literal，明确知道别名时可改用 alternatives。",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: S("中文或英文检索关键词"),
        phoneticNames: { type: "boolean", description: "默认关闭。仅在用户需要按拼音姓名查中文记录时开启，需同时有话题且普通查询为空。同音只作弱线索，请核对原文和身份，建议同时传 includeEvidence: true" },
        assist: { type: "boolean", description: "默认开启本地偏好线索和中英词表。recallHint 仅供回看原文。传 false 可关闭，literal 和手动 alternatives 自动优先" },
        alternatives: { type: "array", items: { type: "string", minLength: 2, maxLength: 96 }, maxItems: 2, description: "本次查询可补充 1–2 个别名或译法，如 dry run。只做本地检索，不写入记忆，不能与 literal 同用" },
        literal: { type: "boolean", description: "按原文精确查找 1–128 个字符，区分大小写并保留内部空格。扫描完整正文、标题、别名、标签及外部切片。跳过图谱扩展和向量" },
        layers: LAYERS_ARR,
        project: S("优先匹配的项目名称。只查此项目时同时指定 strictProject"),
        strictProject: B("只查指定项目的记忆和外部切片，需要 project。默认 false"),
        limit: I("返回条数，默认 8"),
        includeExpired: B("是否包含已过期记忆，默认 false"),
        includeHistorical: B("是否包含已被新记忆取代的历史节点（superseded_by 非空），默认 false"),
        asOf: N("可选双时态时间旅行时间戳（Unix 秒），仅返回该时间点有效的记忆，跳过无版本外部切片。指定时间、含历史或含过期时不强化访问计数"),
        detailLevel: S("渐进加载粒度：l0（仅索引摘要）、l1（结构概览+1-hop关联，默认）、l2（含完整正文）", { enum: ["l0", "l1", "l2"] }),
        coverageMode: S("覆盖策略：默认 auto 自动判断，diverse 优先跨源覆盖，relevance 按相关性排序", { enum: ["auto", "diverse", "relevance"] }),
        maxChars: { type: "integer", minimum: 512, maximum: 32000, description: "可选精简模式，限制结果 JSON 字符数，返回 memories、omitted 及可选外部切片和证据。按 id 用 cg_read 展开。与 debug、l2 互斥" },
        includeEvidence: B("是否返回四级证据充分度概览，默认 false"),
        debug: B("可选：返回各 RRF 检索通道名次与分值诊断信息"),
      },
    },
  },
  {
    name: "cg_read",
    description: "按 ID 读全文，或传 trace 只读核对用户选择和改口（decision）、版本有效期和来源（sources）。可另用 range 和 ifHash 核实引文。",
    inputSchema: { type: "object", required: ["id"], properties: {
      id: S("记忆节点 ID"),
      range: { type: "array", items: { type: "integer", minimum: 0 }, minItems: 2, maxItems: 2, description: "仅取正文 [起点,终点) UTF-16 偏移，最多 4096，可直接传 previewRange，或用 userRange 核对完整用户段" },
      padding: { type: "integer", minimum: 0, maximum: 1024, description: "可选，按 range 读取时前后各多取的字符数，正文合计最多 4096" },
      ifHash: { type: "string", description: "可传召回的 contentHash，对照索引和磁盘核实原文，正文已变更时拒绝按旧位置读取" },
      ...traceFields,
      userTrail: { type: "string", enum: ["before", "after"], description: "仅在核对用户说过什么时传。配合 neighborWindow 1–3，邻接上下文仅列指定方向内的用户片段，可能不完整。中心记录照常读取。请复查主语、后续改口与有效期" },
      neighborWindow: { type: "integer", minimum: 0, maximum: 3, description: "可选，前后各取 0–3 条同会话同项目的有效摘要，不展开私密内容，默认 0" },
    } },
  },
  {
    name: "cg_update",
    description: "更新记忆节点内容、层级、标签、别名或重要度（若节点受硬保护，降低重要度、从受保护层迁出或解除保护需传 override: true）。",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: S("记忆节点 ID"),
        title: S("标题"),
        abstract: S("可选 L0 一句话索引摘要（<=120 字）"),
        content: S("正文"),
        layer: LAYER,
        importance: N("重要度 0~1"),
        importanceSource: S("重要度来源", { enum: ["hint", "confirmed"] }),
        confirmedBy: S("确认人"),
        project: S("项目名"),
        rejection_reason: S("弃用原因"),
        tags: STR_ARR("标签数组"),
        aliases: STR_ARR("完整替换别名列表"),
        addAliases: STR_ARR("追加别名并去重，适合补充用户确认的简称或不同语言的叫法"),
        evidence_files: STR_ARR("关联的本地证据文件路径数组（传空数组清除）"),
        derived_from: STR_ARR("替换来源 ID 列表，未保留的 derived_from 关系也会删除，空数组清除所有来源关系"),
        verification_state: VERIFICATION,
        protected: B("是否硬保护"),
        override: B("解除/降低硬保护或降级受保护层时必须为 true"),
      },
    },
  },
  {
    name: "cg_forget",
    description: "显式遗忘/归档记忆节点（绝不静默物理删除，仅移入 vault/archive/；硬保护节点需传 override: true）。",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: S("记忆节点 ID"),
        reason: S("归档原因"),
        override: B("对硬保护节点生效需为 true"),
      },
    },
  },
  {
    name: "cg_link",
    description: "在两个记忆节点之间建立有向语义关系（同时写入 SQLite 边表与源文件 frontmatter）。",
    inputSchema: {
      type: "object",
      required: ["sourceId", "targetId"],
      properties: {
        sourceId: S("源节点 ID"),
        targetId: S("目标节点 ID"),
        relation: S("关系类型，如 related_to、supports、derived_from、depends_on、contradicts（冲突标注，召回时预警）、supersedes（仅标记关系，需用 cg_write 的 supersedes 才会终止旧有效期）"),
        weight: N("边权重，默认 1.0"),
      },
    },
  },
  {
    name: "cg_graph",
    description: "获取记忆关系子图（以某节点为中心或按层级返回关联度最高的节点和边）。",
    inputSchema: {
      type: "object",
      properties: {
        centerId: S("可选中心节点 ID"),
        layers: LAYERS_ARR,
        limit: I("最大节点数，默认 50"),
      },
    },
  },
  {
    name: "cg_goal",
    description: "列出或创建/更新长期目标与待办（存储在 goals 层，默认硬保护）。",
    inputSchema: {
      type: "object",
      properties: {
        op: S("操作：list（默认）或 upsert", { enum: ["list", "upsert"] }),
        id: S("upsert 更新已有目标时传入"),
        title: S("目标标题"),
        content: S("目标详情"),
        status: S("状态", { enum: ["active", "paused", "done"] }),
        priority: S("优先级", { enum: ["high", "medium", "low"] }),
        progress: N("进度 0~100"),
      },
    },
  },
  {
    name: "cg_atlas",
    description: "本机自有项目与常用资源活地图（Local Atlas）：查看扫描结果（get），手动重扫（scan），添加/移除扫描根目录（add_root / remove_root），设置项目备注（set_note），登记/移除本机常用资源（add_resource / remove_resource），新增/删除自定义资源分类（add_category / remove_category），隐藏/取消隐藏扫描条目（ignore / unignore）。",
    inputSchema: {
      type: "object",
      properties: {
        action: S("操作，默认 get", { enum: ["get", "scan", "add_root", "remove_root", "set_note", "add_resource", "remove_resource", "add_category", "remove_category", "ignore", "unignore"] }),
        path: S("add_root / remove_root / add_resource 时传入目录绝对路径"),
        id: S("set_note / remove_resource / remove_category / ignore / unignore 时的条目、资源或分类 ID"),
        label: S("add_category 时传入新自定义分类的显示名称（1~24 字）"),
        note: S("set_note 时的自定义备注"),
        name: S("add_resource 时的资源名称"),
        kind: S("add_resource 时的资源分类，默认 resource", { enum: ["resource", "service", "repo", "plugin"] }),
        url: S("add_resource 时可选的访问地址"),
        description: S("add_resource 时的用途说明"),
        keyFiles: STR_ARR("add_resource 时的关键文件列表"),
        tags: STR_ARR("add_resource 时的标签列表"),
      },
    },
  },
  {
    name: "cg_reflect",
    description: "记录元认知反思或待解决问题（写入 self 或 unresolved 层，并关联 derived_from 依据节点）。",
    inputSchema: {
      type: "object",
      required: ["content"],
      properties: {
        title: S("标题"),
        content: S("反思结论或待解决疑问"),
        layer: S("默认 self", { enum: ["self", "unresolved"] }),
        basedOnIds: STR_ARR("关联依据节点 ID 列表"),
        importance: N("默认 0.75"),
        tags: STR_ARR("标签数组"),
      },
    },
  },
  {
    name: "cg_maintain",
    description: "潮汐维护：查看维护队列（queue）、待生效清单（upcoming），预览或撤销未来排期（cancel_scheduled），晋升情景（promote），强化访问（touch），恢复归档（restore），永久删除（delete），清空已归档（purge_archived），批量修改/确认重要度（set_importance），手动或 AI 智能凝结（consolidate / ai_consolidate），批量智能整理情景（organize），知识库过时与去重体检（audit_knowledge），补全向量（backfill_embeddings），生成项目活地图（briefing），回滚节点快照（rollback），增量同步外部知识目录（sync_sources），或重建索引（rebuild）。",
    inputSchema: {
      type: "object",
      properties: {
        op: S("默认 queue", { enum: ["queue", "upcoming", "cancel_scheduled", "promote", "touch", "restore", "delete", "purge_archived", "set_importance", "consolidate", "ai_consolidate", "organize", "audit_knowledge", "backfill_embeddings", "briefing", "rollback", "sync_sources", "rebuild"] }),
        id: S("cancel_scheduled/promote/touch/restore/delete/set_importance/rollback 时的目标节点 ID"),
        backupFile: S("rollback 时可选指定 .bak.md 快照文件名，默认回滚最新一份"),
        project: S("upcoming/briefing/organize/audit_knowledge 时可选指定的项目名"),
        sourceId: S("sync_sources 时可选指定单个外部源 ID"),
        force: B("sync_sources 时是否强制全量重切"),
        ids: STR_ARR("set_importance 或 purge_archived 的批量目标节点 ID 列表"),
        importance: N("set_importance 要设置的重要度 0~1"),
        confirm: B("set_importance 时是否同时确认保护（将 hint 转为 confirmed）"),
        confirmedBy: S("确认来源标识，默认 'user'"),
        override: B("更改硬保护节点时需 true，包括 cancel_scheduled、set_importance 降低重要度和 delete 活跃节点"),
        targetLayer: S("promote/consolidate 目标层", { enum: ["knowledge", "structural", "self", "anchor"] }),
        sourceIds: STR_ARR("consolidate / ai_consolidate 的源节点 ID 列表"),
        title: S("consolidate 新节点标题"),
        summary: S("consolidate 提炼后的摘要正文"),
        commit: B("ai_consolidate 时是否直接写入落盘，默认 false 仅预览草稿"),
        archiveSources: B("凝结/整理后是否归档源情景节点，默认 true"),
        dryRun: B("是否仅预览。cancel_scheduled 和 audit_knowledge 默认 true，显式传 false 才执行。organize 默认 false"),
        maxNodes: I("organize 每次最大处理条数，默认 24，0 表示全部"),
        maxClusters: I("audit_knowledge 最大体检相似组数，默认 12"),
        offset: { type: "integer", minimum: 0, description: "upcoming 跳过的条数，默认 0" },
        planHash: { type: "string", description: "cancel_scheduled 可传预览返回的 planHash 来避免应用已变更的排期" },
        limit: I("backfill_embeddings 批量上限，默认 50。upcoming 默认 20，最多 50"),
      },
    },
  },
  {
    name: "cg_stats",
    description: "获取蓝汐（Lanxi）认知图谱运行概览、潮汐水位分布、各层节点统计、磁盘真源新鲜度检测（dataStale）与配置（密钥已脱敏）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "cg_import_vault",
    description: "以严格只读方式从外部 Markdown 目录（兼容标准 Frontmatter 与 Obsidian Vault）导入历史笔记到蓝汐认知图谱。",
    inputSchema: {
      type: "object",
      required: ["sourceDir"],
      properties: { sourceDir: S("待导入目录的绝对路径") },
    },
  },
  {
    name: "cg_rollback",
    description: "查看最近破坏性整理/归档/取代操作的事务日志批次，或按 batchId 原子回滚恢复 Markdown 与 SQLite 状态。",
    inputSchema: {
      type: "object",
      properties: {
        action: S("list=列出可回滚批次，rollback=按 batchId 执行回滚", { enum: ["list", "rollback"] }),
        batchId: S("action=rollback 时必填的批次 ID"),
        limit: N("action=list 时最多返回的批次数（默认 20）"),
      },
    },
  },
  {
    name: "cg_resolve_conflict",
    description: "裁决两条冲突记忆：supersede（保留 keepId 并取代 targetId，写入可回滚快照）或 dismiss（解除双方冲突标记）。",
    inputSchema: {
      type: "object",
      required: ["keepId", "targetId"],
      properties: {
        keepId: S("保留生效的节点 ID"),
        targetId: S("被取代或解除冲突的目标节点 ID"),
        action: S("裁决动作，默认 supersede", { enum: ["supersede", "dismiss"] }),
        reason: S("裁决说明"),
      },
    },
  },
  {
    name: "open_lanxi_memory_ui",
    description: "启动或复用独立的星空 2.0（Starfield）网页管理界面，并返回访问地址。数据目录与 Antigravity 宿主物理隔离。",
    inputSchema: { type: "object", properties: {} },
  },
];

export const TOOL_NAMES = TOOL_DEFS.map((t) => t.name);

/**
 * 生成符合 DSH agent.ctx.tools.register() 的工具定义数组。
 * @param {object} engine LanxiEngine 实例
 * @param {{ ensureRunning: () => Promise<object> }} uiLauncher 星空启动器
 * @param {{ autoOpenBrowser?: boolean } & Record<string, any>} [options]
 */
export function createLanxiToolDefs(engine, uiLauncher, options = {}) {
  return TOOL_DEFS.map((def) => {
    if (def.name === "open_lanxi_memory_ui") {
      return {
        ...def,
        execute: async () => {
          const info = await uiLauncher.ensureRunning();
          if (options.autoOpenBrowser !== false && uiLauncher.openInBrowser) {
            try {
              await uiLauncher.openInBrowser();
            } catch {}
          }
          return { ok: true, url: info.url, port: info.port, dataDir: info.dataDir, opened: info.opened ?? true };
        },
      };
    }
    return { ...def, execute: (args = {}) => executeLanxiTool(engine, def.name, args) };
  });
}

/** 与 mcp-server.mjs dispatchTool 语义一致的工具执行器。 */
export async function executeLanxiTool(engine, name, args = {}) {
  engine.config = engine.loadConfig();
  switch (name) {
    case "cg_write":
      return engine.writeMemory(args);
    case "cg_recall":
      return runRecallTool(engine, args);
    case "cg_read": {
      const node = engine.readMemory(args.id, args);
      if (!node) throw new Error(`未找到记忆节点: ${args.id}`);
      return node;
    }
    case "cg_update":
      return engine.updateMemory(args.id, args);
    case "cg_forget":
      return engine.forgetMemory(args.id, { reason: args.reason || "", override: Boolean(args.override) });
    case "cg_link":
      return engine.linkMemories(args.sourceId, args.targetId, args.relation || "related_to", args.weight ?? 1.0);
    case "cg_graph":
      return engine.getGraph({ centerId: args.centerId, limit: args.limit ?? 50, layers: args.layers });
    case "cg_goal":
      return args.op === "upsert" || args.title || args.content ? engine.upsertGoal(args) : engine.listGoals();
    case "cg_reflect":
      return engine.reflect(args);
    case "cg_stats":
      return engine.getOverview();
    case "cg_import_vault":
      return engine.importFromVault(args.sourceDir);
    case "cg_rollback": {
      const action = String(args.action || (args.batchId ? "rollback" : "list")).trim();
      if (action === "list") return { batches: engine.listJournalBatches(args.limit ?? 20) };
      if (action === "rollback") return engine.rollbackBatch(args.batchId);
      throw new Error(`未知 cg_rollback 动作: ${action}`);
    }
    case "cg_resolve_conflict":
      return engine.resolveConflict(args.keepId, args.targetId, { action: args.action || "supersede", reason: args.reason || "" });
    case "cg_atlas":
      return executeAtlas(engine, args);
    case "cg_maintain":
      return executeMaintain(engine, args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function executeMaintain(engine, args) {
  const { runOrganizeSession, runKnowledgeAuditSession } = await import("../lib/organizer.mjs");
  const op = args.op || "queue";
  if (op === "queue") return engine.getMaintenanceQueue();
  if (op === "upcoming") return engine.listUpcoming(args);
  if (op === "cancel_scheduled") return engine.cancelScheduled(args);
  if (op === "promote") return engine.promoteMemory(args.id, args.targetLayer || "knowledge");
  if (op === "touch") return engine.touchMemory(args.id);
  if (op === "restore") return engine.restoreMemory(args.id);
  if (op === "delete") return engine.deleteMemory(args.id, { override: Boolean(args.override) });
  if (op === "purge_archived") return engine.purgeArchived({ ids: Array.isArray(args.ids) ? args.ids : null });
  if (op === "set_importance") return engine.setImportanceBatch(args);
  if (op === "consolidate") return engine.consolidateCluster(args);
  if (op === "ai_consolidate") return await engine.aiConsolidateCluster(args);
  if (op === "organize") {
    return await runOrganizeSession(engine, {
      mode: "manual",
      maxNodes: args.maxNodes ?? 24,
      project: args.project || "",
      archiveSources: args.archiveSources !== false,
      dryRun: Boolean(args.dryRun),
      sourceIds: Array.isArray(args.sourceIds) ? args.sourceIds : null,
    });
  }
  if (op === "audit_knowledge") {
    return await runKnowledgeAuditSession(engine, {
      mode: "manual",
      maxClusters: args.maxClusters ?? 12,
      project: args.project || "",
      dryRun: args.dryRun !== false,
    });
  }
  if (op === "backfill_embeddings") return await engine.backfillEmbeddings(args.limit ?? 50);
  if (op === "briefing") return engine.buildProjectBriefing(args.project || "", { maxChars: args.maxChars || 900 });
  if (op === "rollback") return engine.rollbackMemory(args.id, args.backupFile || null);
  if (op === "sync_sources") return await engine.syncExternalSources({ sourceId: args.sourceId || null, force: Boolean(args.force) });
  if (op === "rebuild") return engine.rebuildIndex();
  throw new Error(`未知 cg_maintain 操作: ${op}`);
}

function executeAtlas(engine, args) {
  const action = String(args.action || "get").trim();
  if (action === "get") return engine.getProjectAtlas();
  if (action === "scan") return engine.refreshProjectAtlas();
  if (action === "add_root") return engine.addAtlasRoot(String(args.path || ""));
  if (action === "remove_root") return engine.removeAtlasRoot(String(args.path || ""));
  if (action === "set_note") return engine.setAtlasEntryNote(String(args.id || ""), String(args.note ?? ""));
  if (action === "add_resource") {
    return engine.upsertAtlasResource({
      id: args.id ? String(args.id) : undefined,
      name: args.name, kind: args.kind, path: args.path, url: args.url,
      description: args.description, keyFiles: args.keyFiles, tags: args.tags, note: args.note,
    });
  }
  if (action === "add_category") return engine.addAtlasCategory(String(args.label || ""));
  if (action === "remove_category") return engine.removeAtlasCategory(String(args.id || ""));
  if (action === "remove_resource") return engine.removeAtlasResource(String(args.id || ""));
  if (action === "ignore") return engine.ignoreAtlasEntry(String(args.id || ""));
  if (action === "unignore") return engine.unignoreAtlasEntry(String(args.id || ""));
  throw new Error(`未知 cg_atlas 动作: ${action}`);
}
