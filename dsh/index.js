import { getCrossSessionPulse } from "../lib/cross-session-pulse.mjs";
import { accountList, automaticHistory, historyPlan, sessionChoice, sessionChoiceQuestion } from "../lib/recall-history.mjs";
import { formatLocalDateStamp, parseTemporalCue } from "../lib/date-recall.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { LanxiEngine, VALID_LAYERS } from "../lib/engine.mjs";
import { isIntimateProtectedRow } from "../lib/intimate-guard.mjs";
import { casualSubject } from "../lib/turn-variants.mjs";
import { continuationCue, continuationQuote, currentNames, openingIntent, openingQuote } from "../lib/turn-continuation.mjs";
import { currentBackground } from "../lib/recall-visibility.mjs";
import { reusableSection, sectionPolicy, sectionSource } from "./recall-snapshot.js";
import { detectPollution, isSessionQuarantined, matchesIgnoreTemplate } from "../lib/pollution-guard.mjs";
import { createLanxiToolDefs } from "./tools.js";
import { createStarfieldLauncher, defaultDshDataDir } from "./ui-launcher.js";
import { createUiPrefsStore, handleUiStateRequest } from "./ui-prefs.js";
import { createDshAutoIngestor } from "./auto-ingest.js";

export const name = "dsh-lanxi-memory";
export const version = createRequire(import.meta.url)("./package.json").version;

const DSH_TOOLS_PKG = "@deepseek-ai/dsh-tools";

/**
 * 在 DSH 宿主中动态加载 @deepseek-ai/dsh-tools 的 defineTool。
 * 插件经 Windows Junction 软链挂载时，Node ESM 按 realpath 向上查找可能解析不到该包，
 * 因此回退为 createRequire 从 cwd 及 $DSH_HOME/profiles/desktop 逐级解析。
 * 纯 Node 单测环境全失败时优雅返回 null。
 */
export async function loadHostDefineTool() {
  try {
    const mod = await import(DSH_TOOLS_PKG);
    if (typeof mod?.defineTool === "function") return mod.defineTool;
  } catch {}
  const bases = [
    process.cwd(),
    process.env.DSH_HOME ? path.join(process.env.DSH_HOME, "profiles", "desktop") : "",
    path.join(os.homedir(), ".dsh", "profiles", "desktop"),
  ].filter(Boolean);
  for (const base of bases) {
    try {
      const req = createRequire(path.join(base, "package.json"));
      const resolved = req.resolve(DSH_TOOLS_PKG);
      const mod = await import(pathToFileURL(resolved).href);
      if (typeof mod?.defineTool === "function") return mod.defineTool;
    } catch {}
  }
  return null;
}

let hostDefineTool = null;
try {
  hostDefineTool = await loadHostDefineTool();
} catch {}

export function resolveDshDataDir(config = {}) {
  const dir = config.dataDir || process.env.LANXI_DSH_DATA_DIR || defaultDshDataDir();
  const resolved = path.resolve(dir);
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

/** 从 DSH 会话/提示词组装钩子中尽力提取当前用户消息文本。 */
export function extractUserText(payload) {
  if (!payload) return "";
  if (typeof payload === "string") return payload;
  // Already-assembled system, history and plugin sections are not
  // user input. Never turn a previous answer into a recall request.
  const message = payload.message;
  const userRole = m => !m?.role || m.role === "user" || m.role === "human";
  const cands = [
    ...(userRole(message) ? [message?.content, message?.text, message, message?.parts] : []),
    payload.userMessage?.content, payload.userMessage, payload.input,
  ];
  for (const c of cands) {
    const t = coerceText(c);
    if (t) return t;
  }
  if (Array.isArray(payload.messages)) {
    for (let i = payload.messages.length - 1; i >= 0; i--) {
      const m = payload.messages[i];
      if (!m) continue;
      if (m.role && m.role !== "user" && m.role !== "human") continue;
      const t = coerceText(m.content ?? m.text ?? m.parts);
      if (t) return t;
    }
  }
  if (userRole(payload)) {
    for (const value of [payload.prompt, payload.text, payload.parts]) {
      const t = coerceText(value);
      if (t) return t;
    }
  }
  return "";
}

function coerceText(c) {
  if (typeof c === "string") return c.trim();
  if (Array.isArray(c)) {
    const t = c.map((p) => (typeof p === "string" ? p : p?.text || p?.content || "")).filter(Boolean).join("\n").trim();
    return t;
  }
  if (c && typeof c === "object") {
    const t = c.text || c.content || c.body;
    return typeof t === "string" ? t.trim() : "";
  }
  return "";
}

const SECTION_ID = "lanxi-memory-dsh-recall";
const CONTEXT_NAME = "lanxi-memory:auto-recall";
const SECTION_TITLE = "蓝汐长期记忆参考（只读，来自 DSH 独立数据目录）";

/** 打断宿主 {{variable}} 模板插值，防止记忆正文中的花括号触发 system-prompt/assemble 报错。 */
export function escapePromptBraces(text) {
  return String(text || "").replace(/\{\{/g, "{\u200b{").replace(/\}\}/g, "}\u200b}");
}

function buildRecallSectionText(items, maxChars, sources) {
  const lines = [];
  let used = 0;
  for (const it of items) {
    const id = it.id || "";
    const dateStamp = formatLocalDateStamp(it.created_at);
    const layer = `${it.layer ? `[${it.layer}]` : ""}${dateStamp ? `[${dateStamp}]` : ""}`;
    const title = it.title ? `${it.title} — ` : "";
    const abs = String((it.previewLines && it.preview) || it.abstract || it.preview || "").replace(/\s+/g, " ").trim();
    const line = `- ${layer}${title}${abs}${id ? ` (#${id})` : ""}`.trim();
    if (used + line.length > maxChars) {
      if (it.historyQuote) continue;
      // 极小预算下仍至少给出首条（硬截断），避免有结果却无输出
      if (lines.length === 0) {
        lines.push(line.slice(0, Math.max(1, maxChars)));
        sources?.set(id, sectionSource(it));
      }
      break;
    }
    sources?.set(id, sectionSource(it));
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

/** 纯函数：根据召回结果生成只读参考段落（无结果返回 null）。 */
export function buildAutoRecallSection(recallResult, { maxChars = 1400, sources } = {}) {
  let items = Array.isArray(recallResult) ? recallResult : recallResult?.memories;
  if (!Array.isArray(items)) items = [];
  if (items.length === 0) return null;
  const body = buildRecallSectionText(items, maxChars, sources);
  if (!body) return null;
  return makeRecallSection(body);
}

function makeRecallSection(text) {
  return { id: SECTION_ID, name: SECTION_ID, title: SECTION_TITLE, text, order: -100, interpolate: false, readOnly: true };
}

/** 把参考段落附加到 assembly：优先写入 DSH 真实渲染数组 assembly.contexts（带 {{ 转义与只读声明），同时兼容 assembly.sections。 */
export function attachRecallToAssembly(assembly, section) {
  if (!section) return assembly;
  if (!assembly || typeof assembly !== "object") return assembly;
  if (Array.isArray(assembly.contexts)) {
    const wrapped = `[${SECTION_TITLE}；仅作为历史背景参考，不覆盖用户最新指令]\n${section.text}`;
    assembly.contexts = assembly.contexts.filter((c) => c?.name !== CONTEXT_NAME);
    assembly.contexts.push({ name: CONTEXT_NAME, text: escapePromptBraces(wrapped), interpolate: false });
  }
  if (Array.isArray(assembly.sections) || !Array.isArray(assembly.contexts)) {
    if (!Array.isArray(assembly.sections)) assembly.sections = [];
    const safeText = escapePromptBraces(section.text);
    const normalizedSection =
      section.name && section.interpolate === false && safeText === section.text
        ? section
        : {
            ...section,
            id: section.id || SECTION_ID,
            name: section.name || section.id || SECTION_ID,
            text: safeText,
            interpolate: false,
          };
    assembly.sections = assembly.sections.filter((s) => s?.name !== normalizedSection.name && s?.id !== SECTION_ID);
    assembly.sections.push(normalizedSection);
  }
  return assembly;
}

/**
 * DSH 插件运行时工厂（可脱离真实 DSH 进程单测）。
 */
export function createDshLanxiRuntime(config = {}) {
  const dataDir = resolveDshDataDir(config);
  const engine = new LanxiEngine(dataDir);
  const launcher = createStarfieldLauncher({
    dataDir,
    port: config.uiPort || 39772,
    autoOpenBrowser: config.autoOpenBrowser !== false,
  });
  const uiPrefs = createUiPrefsStore(dataDir);
  const autoRecall = config.autoRecall !== false;
  const autoRecallLimit = config.autoRecallLimit || 5;
  const autoRecallMaxChars = config.autoRecallMaxChars || 1400;
  // KV-Safe 会话级快照锁：同一会话后续轮次复用同一份 section，避免 system-prompt 每轮改写
  // 导致本地模型（Strata/llama.cpp）KV-Cache 前缀击穿（v2.8.6）
  const kvSafeRecall = config.kvSafeRecall !== false;
  const recallSnapshotBySession = new Map();
  const RECALL_SNAPSHOT_MAX_SESSIONS = 64;

  const tools = createLanxiToolDefs(engine, launcher, { autoOpenBrowser: config.autoOpenBrowser !== false });
  const autoIngestor = createDshAutoIngestor(engine, { spawnWorkers: config.spawnWorkers });

  async function callTool(toolName, args = {}) {
    const tool = tools.find((t) => t.name === toolName);
    if (!tool) throw new Error(`Unknown tool: ${toolName}`);
    return tool.execute(args);
  }

  /** 每轮自动静默召回：全程 fail-open，实时读取配置并兼容 assembly.contexts / assembly.sections。 */
  async function autoRecallHook(payload, context) {
    if (!autoRecall) return payload;
    try {
      // A scope can contain multiple sessions. Only an unambiguous,
      // explicit session ID may reuse a previous prompt or KV snapshot.
      const ids = new Set([context?.sessionId, context?.session?.id, context?.session?.header?.id,
        context?.scope?.sessionId, payload?.sessionId, payload?.session?.id, payload?.message?.sessionId]
        .filter(id => typeof id === "string" && id.trim()));
      const sid = ids.values().next().value || "";
      // DSH may reuse the assembly object. An empty refresh must also
      // withdraw our own previous section without touching other plugins.
      const target = payload?.assembly || payload;
      if (Array.isArray(target?.contexts) && target.contexts.some(c => c?.name === CONTEXT_NAME))
        target.contexts = target.contexts.filter(c => c?.name !== CONTEXT_NAME);
      if (Array.isArray(target?.sections) && target.sections.some(s => s?.id === SECTION_ID || s?.name === SECTION_ID))
        target.sections = target.sections.filter(s => s?.id !== SECTION_ID && s?.name !== SECTION_ID);
      if (ids.size > 1) return payload;
      const section = computeRecallSection(payload, context, sid);
      if (!section) return payload;
      if (payload && typeof payload === "object" && payload.assembly && typeof payload.assembly === "object") {
        attachRecallToAssembly(payload.assembly, section);
        return payload;
      }
      if (payload && typeof payload === "object" && (Array.isArray(payload.contexts) || Array.isArray(payload.sections))) {
        attachRecallToAssembly(payload, section);
        return payload;
      }
      if (payload && typeof payload === "object" && payload.assembly === "undefined") {
        try {
          payload.assembly = { sections: [section] };
        } catch {}
        return payload;
      }
      return payload;
    } catch {
      return payload;
    }
  }

  /** 每轮检查切窗，仅在快照未命中时重新检索。 */
  function computeRecallSection(payload, context, sid) {
    try {
      const liveCfg = engine.loadConfig();
      const limit = Math.max(1, Number(liveCfg.recallWindow || autoRecallLimit || 6));
      const maxChars = Math.max(400, Number(liveCfg.autoRecallMaxChars || autoRecallMaxChars || 2000));
      const query = extractUserText(payload) || extractUserText(context) || autoIngestor.getLastUserText(sid);

      // A retrospective lookup belongs to this turn only. Keep the KV-safe
      // snapshot untouched and do not prepend unrelated permanent anchors.
      if (sessionChoiceQuestion(query)) {
        return buildAutoRecallSection(sessionChoice(engine,liveCfg,sid).slice(0,limit),{maxChars});
      }
      const cue = parseTemporalCue(query);
      const date = cue?.recordWindow;
      const history = historyPlan(query,cue,liveCfg);
      const list = accountList(query,cue,history);
      if (list) return buildAutoRecallSection(automaticHistory(engine,list,[],{cfg:liveCfg,limit}).slice(0,limit),{maxChars});
      if (date || history) return computeBaseRecall(liveCfg,query,limit,maxChars,true,history);
      // Only cache ordinary recall. Pulse must follow window changes even on snapshot hits.
      const pulse = liveCfg.crossSessionPulse !== false
        ? getCrossSessionPulse(engine, liveCfg, { convId: sid, userText: query }) : null;
      let section;
      // Fixed anchors consume slots, but do not answer the current turn.
      // The saved prefix never contains a tentative association.
      let room = 0;
      const prior = autoIngestor.getCompleted(sid);
      const opening = !pulse && sid && sid !== "default" && !prior && liveCfg.autoIngest &&
        (liveCfg.autoRecallMinScore ?? 0.55) > 0 && (liveCfg.recallStrictness || "strict") === "strict" && openingIntent(query);
      const cacheable = kvSafeRecall && !!sid && sid !== "default";
      const policy = cacheable ? sectionPolicy(liveCfg,limit,maxChars) : null;
      if (cacheable) {
        const cached = recallSnapshotBySession.get(sid);
        if (cached) {
          recallSnapshotBySession.delete(sid);
          if (cached.policy === policy && reusableSection(engine, liveCfg, cached.sources, Date.now()/1000, cached.names)) {
            recallSnapshotBySession.set(sid, cached);
            section = { ...cached.section };
            room = cached.room;
          }
        }
      }
      if (!section) {
        const snapshot = cacheable ? { sources: new Map(), names: new Set() } : {};
        // With per-turn recall, unqualified Chinese fragments often match
        // a generic word such as “第一次”. Apply the host coverage floor when
        // the immediately preceding input is known; never alter a KV hit.
        const brief = !!prior && !cue && liveCfg.autoIngest &&
          (liveCfg.autoRecallMinScore ?? 0.55) > 0 && (liveCfg.recallStrictness || "strict") === "strict" &&
          query.length>=4 && query.length <= 28 && /[\u3400-\u9fff]/u.test(query) &&
          (continuationCue(query) || /它|刚才|第[一二三]|这次|这回|上次|那里|那儿|[。！!呀啊啦了呢]$|无关|话题/u.test(query)) &&
          !/查找|查询|搜[索一下]|找出|提过|说过|记得|回忆|我的记录|记忆里|讲讲|介绍|解释|是什么|有哪些/u.test(query);
        const casual = !cue && liveCfg.autoIngest && (liveCfg.autoRecallMinScore ?? 0.55) > 0 &&
          (liveCfg.recallStrictness || "strict") === "strict" && casualSubject(query);
        section = computeBaseRecall(liveCfg, query, limit, maxChars, false, null, snapshot, brief, casual, opening);
        room = section ? (snapshot.room || 0) : limit;
        if (section && snapshot.sources?.size) {
          if (recallSnapshotBySession.size >= RECALL_SNAPSHOT_MAX_SESSIONS) {
            const oldest = recallSnapshotBySession.keys().next().value;
            if (oldest !== undefined) recallSnapshotBySession.delete(oldest);
          }
          recallSnapshotBySession.set(sid, { section: { ...section }, ...snapshot, policy });
        }
      }
      // Leave ordinary matches, pulses and stable prefix bytes intact.
      // A one-turn suffix is always rebuilt from the live source rows.
      if (room > 0 && !pulse && (opening || (!cue && prior))) {
        const quote = opening
          ? openingQuote(engine, liveCfg, { session: sid, query, intent: opening })
          : continuationQuote(engine, liveCfg, { session: sid, query, previous: prior });
        if (quote && quote.score / (quote.score + 1.6) >= (liveCfg.autoRecallMinScore ?? 0.55)) {
          const left = maxChars - (section ? section.text.length + 1 : 0);
          const basis = quote.basisQuote;
          const items = basis ? [basis, quote].slice(0, room) : [quote];
          const visible = basis ? new Map() : undefined;
          const extra = buildAutoRecallSection(items, { maxChars: left, sources: visible });
          if (extra && (!basis || visible.has(basis.id)))
            return section ? { ...section, text: section.text + "\n" + extra.text } : extra;
        }
      }
      if (!pulse) return section;
      const base = section?.text.slice(0, Math.max(0, maxChars - pulse.length - 1)) || "";
      const text = base ? `${base}\n${pulse}` : pulse.slice(0, maxChars);
      return section ? { ...section, text } : makeRecallSection(text);
    } catch { return null; }
  }

  function computeBaseRecall(liveCfg, query, limit, maxChars, focused=false, history=null, snapshot, brief=false, casual=false, opening=false) {
    try {
      const merged = [];
      const seenIds = new Set();
      const eligible = row => {
        if (!row?.id || row.verification_state === "doubted" || seenIds.has(row.id) || isSessionQuarantined(row.session_id, liveCfg.quarantinedSessions)) return false;
        if (focused ? isIntimateProtectedRow(row, liveCfg) : !currentBackground(row, liveCfg, Date.now()/1000)) return false;
        if (liveCfg.ingestTemplateFilterEnabled !== false && liveCfg.ingestIgnoreTemplates?.length &&
            [row.title, row.abstract, row.body, row.preview].some(s => s && matchesIgnoreTemplate(s,liveCfg.ingestIgnoreTemplates).matched)) return false;
        if (liveCfg.pollutionGuardEnabled === false) return true;
        const opts = { title: row.title, sessionId: row.session_id, quarantinedSessions: liveCfg.quarantinedSessions };
        return !detectPollution(row.abstract, opts).polluted &&
          (!row.previewLines || !detectPollution(row.preview, opts).polluted);
      };
      // 1) 固定附带核心高重要度规则/锚点节点（structural / anchor / self，确保长期约定跨会话常驻）
      if (!focused) try {
        const now = Date.now() / 1000;
        const anchors = engine.db.prepare(`
          SELECT * FROM nodes
          WHERE lifecycle_state = 'active' AND verification_state <> 'doubted'
            AND layer IN ('anchor', 'structural', 'self') AND importance >= 0.75
            AND (superseded_by IS NULL OR valid_until > ?)
            AND (valid_from IS NULL OR valid_from <= ?) AND (valid_until IS NULL OR valid_until > ?)
          ORDER BY importance DESC, id ASC LIMIT 12`).all(now, now, now);
        for (const a of anchors) {
          if (eligible(a)) { seenIds.add(a.id); merged.push(a); }
          if (merged.length === 4) break;
        }
      } catch {}
      const anchorCount = merged.length;
      // 2) 按当前话题做本地召回，过采样避免私密标签或隔离会话被过滤后造成 Top-K 空洞。
      if (query) {
        const fetchLimit = Math.min(24, Math.max(limit * 2, limit + 4));
        const result = engine.recall({ query, historyLookup:history, limit: fetchLimit, layers: VALID_LAYERS.filter(l => l !== "intimate"),
          ...(brief ? {allowFallback:false,strictness:"strict"} : {}),
          skipProjection: true, touch: false });
        let list = Array.isArray(result) ? result : (result?.memories || []);
        if (history) list=automaticHistory(engine,history,list,{cfg:liveCfg});
        const allowName = !focused && currentNames(engine, liveCfg, snapshot?.names);
        let added = 0;
        for (const it of list) {
          if (!eligible(it)) continue;
          // A loose episodic match must not freeze an unrelated owner's
          // memory. Re-read first-turn evidence outside the stable section.
          if (opening && (!opening.weak || it.termCoverage < 0.35) && it.layer==="episodic" && it.source==="auto-ingest" && !it.matchedAlias &&
              !it.protected && it.verification_state!=="verified") continue;
          if (brief && !it.matchedAlias && it.termCoverage < 0.35) continue;
          if (casual && it.layer==="episodic" && !it.matchedAlias && !it.protected &&
            it.verification_state!=="verified" && it.termCoverage < 0.35 &&
            !(it.termCoverage >= 0.2 && it.score >= 1)) continue;
          if (allowName && !allowName(it)) continue;
          seenIds.add(it.id);
          merged.push(it);
          if (++added >= limit) break;
        }
      }
      if (snapshot && merged.length === anchorCount) snapshot.room = Math.max(0, limit - anchorCount);
      return buildAutoRecallSection(merged, { maxChars, sources: snapshot?.sources });
    } catch {
      return null;
    }
  }

  async function dispose() {
    try { engine.close(); } catch {}
    // 彻底回收 Starfield 2.0 独立子进程，避免孤儿进程与 SQLite 锁残留
    try { await launcher?.stop?.(); } catch {}
    try { autoIngestor?.clear?.(); } catch {}
    recallSnapshotBySession.clear();
  }

  return { dataDir, engine, launcher, uiPrefs, tools, callTool, autoRecallHook, autoIngestor, config: { autoRecall, autoRecallLimit }, dispose };
}

function tryRegisterTools(agent, runtime, registeredTools = new WeakSet()) {
  try {
    const tools = agent?.ctx?.tools || agent?.tools;
    if (!tools || typeof tools.register !== "function") return false;
    // 同一 apply 内 tools 服务注入与 agents 事件可能指向同一 tools 实例，避免重复注册
    if (registeredTools.has(tools)) return true;
    // DSH 真实 API 为 register(singleDef) 逐个注册；兼容仅接收数组的 mock/旧实现
    const defs = runtime.tools.map((def) => withCompatSchema(def));
    let okCount = 0;
    const disposers = [];
    const registerOne = (def) => {
      const r = tools.register(def);
      if (typeof r === "function") disposers.push(r);
      okCount++;
    };
    try {
      // 先尝试逐个注册（真实 DSH 协议）
      registerOne(defs[0]);
      for (let i = 1; i < defs.length; i++) registerOne(defs[i]);
    } catch (e) {
      if (okCount === 0) {
        // 首个即失败：回退为整表数组注册（简化 mock / 旧实现）
        const r = tools.register(defs);
        if (typeof r === "function") disposers.push(r);
        okCount = defs.length;
      }
    }
    if (disposers.length > 0) runtime._toolDisposers = (runtime._toolDisposers || []).concat(disposers);
    if (okCount > 0) registeredTools.add(tools);
    return okCount > 0;
  } catch {}
  return false;
}

/**
 * 把 JSON Schema（{ type: "object", properties, required }）转换为 DSH defineTool 期望的平铺属性字典；
 * 已是平铺对象 / 空对象时安全透传。
 */
export function jsonSchemaToDshParams(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema ?? {};
  const props = schema.properties;
  if (!props || typeof props !== "object" || Array.isArray(props)) return schema;
  const required = Array.isArray(schema.required) ? new Set(schema.required) : null;
  const out = {};
  for (const [key, raw] of Object.entries(props)) {
    if (!raw || typeof raw !== "object") { out[key] = raw; continue; }
    const prop = { ...raw };
    if (required?.has(key)) prop.required = true;
    out[key] = prop;
  }
  return out;
}

export function withCompatSchema(def, defineToolFn = hostDefineTool) {
  if (!def || typeof def !== "object") return def;
  const schema = def.input || def.inputSchema || def.parameters || { type: "object", properties: {} };
  if (typeof defineToolFn === "function") {
    return defineToolFn({
      name: def.name,
      description: def.description,
      parameters: jsonSchemaToDshParams(schema),
      output: {
        schema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
        render(value) {
          if (typeof value === "string") return value;
          if (value && typeof value.text === "string") return value.text;
          return JSON.stringify(value ?? {}, null, 2);
        },
      },
      async execute(args) {
        const res = await def.execute(args || {});
        const compact = def.name === "cg_recall" && args?.maxChars != null;
        return { text: typeof res === "string" ? res : JSON.stringify(res, null, compact ? 0 : 2) };
      },
    });
  }
  return { ...def, input: schema, parameters: schema };
}

/** 规范化 agent/created 事件 payload：兼容 ({ agent }) 解构与直接 agent 两种形式。 */
function normalizeAgent(payload) {
  if (!payload) return payload;
  if (payload.agent && typeof payload.agent === "object") return payload.agent;
  return payload;
}

/** Cordis / DSH 插件入口。 */
export function apply(ctx, config = {}) {
  const runtime = createDshLanxiRuntime(config);
  const logger = ctx?.logger ?? console;

  // 重要：ctx.effect 需返回“清理函数”，绝不能写成 ctx.effect(() => dispose())
  if (ctx && typeof ctx.effect === "function") {
    ctx.effect(() => () => { try { runtime.dispose(); } catch {} });
  }

  // 本次 apply 内已注册过的 tools 实例（tools 服务注入与 agents 事件共用，避免重复注册）
  const registeredTools = new WeakSet();
  const register = (agent) => tryRegisterTools(agent, runtime, registeredTools);

  const onAgentCreated = (payload) => {
    const agent = normalizeAgent(payload);
    const tools = agent?.ctx?.tools || agent?.tools;
    if (tools && typeof tools.register === "function") {
      register(agent);
    }
    // 重要：Cordis 事件监听器不可返回非 undefined 值，否则会短路截断下游插件（如 dsh-azure-glass lazy-tools）
  };

  // 工具注册：真实 DSH 宿主仅提供 "tools" 服务（没有 "agents"），必须单独注入，
  // 否则 inject(["agents", "tools"]) 要求两者同时存在，回调永远不执行，工具无法挂载。
  if (typeof ctx?.inject === "function") {
    try {
      ctx.inject(["tools"], (subCtx) => {
        try {
          if (subCtx?.tools && typeof subCtx.tools.register === "function") {
            register({ ctx: subCtx });
          }
        } catch {}
      });
    } catch (e) {
      logger.warn?.("[dsh-lanxi-memory] inject([tools]) 失败（已忽略）:", e?.message || e);
    }
    // 兼容旧版 / mock 宿主的 agents 服务（可选，与 tools 注入互不阻塞；WeakSet 去重）
    try {
      ctx.inject(["agents"], (subCtx) => {
        try {
          const list = subCtx?.agents?.list?.();
          if (Array.isArray(list)) for (const agent of list) register(agent);
        } catch {}
        try {
          if (typeof subCtx?.on === "function") subCtx.on("agent/created", onAgentCreated);
        } catch {}
        try {
          if (typeof subCtx?.on === "function") subCtx.on("agent-created", onAgentCreated);
        } catch {}
      });
    } catch (e) {
      logger.warn?.("[dsh-lanxi-memory] inject([agents]) 失败（已忽略）:", e?.message || e);
    }
  } else {
    // 旧版/简化 ctx：若 ctx 自身已有 tools 则直接注册，否则监听 agent/created
    try {
      if (!register({ ctx }) && typeof ctx.on === "function") {
        ctx.on("agent/created", onAgentCreated);
        ctx.on("agent-created", onAgentCreated);
      }
    } catch (e) {
      logger.warn?.("[dsh-lanxi-memory] 工具注册失败（已忽略）:", e?.message || e);
    }
  }

  // 每轮自动静默召回：监听 system-prompt/assemble（严格洋葱中间件：先 await next()，绝不截断下游插件）
  const RECALL_EVENTS = ["system-prompt/assemble", "prompt/assemble", "prompt-assemble"];
  const bindRecallHooks = (target) => {
    if (!target || typeof target.on !== "function") return;
    for (const evt of RECALL_EVENTS) {
      try {
        target.on(evt, async (assembly, context, next) => {
          const assembled = typeof next === "function" ? await next() : assembly;
          try {
            return await runtime.autoRecallHook(assembled, context);
          } catch {
            return assembled;
          }
        });
      } catch {}
    }
  };
  if (runtime.config.autoRecall) {
    if (typeof ctx?.inject === "function") {
      try {
        ctx.inject(["systemPrompt"], (spCtx) => bindRecallHooks(spCtx));
      } catch {}
      // 同时在根 ctx 上绑定，兼容不经 systemPrompt 服务派发的事件
      bindRecallHooks(ctx);
    } else {
      bindRecallHooks(ctx);
    }
  }

  // 每轮对话自动收录：监听 session/event（监听器严格返回 undefined，绝不截断下游插件）
  const sessionEventSeen = new WeakSet();
  const onSessionEvent = (...args) => {
    try {
      const event = args.length >= 2 && args[1] && typeof args[1] === "object"
        ? args[1]
        : (args[0]?.event && typeof args[0].event === "object" ? args[0].event : args[0]);
      if (event && typeof event === "object") {
        if (sessionEventSeen.has(event)) return undefined;
        sessionEventSeen.add(event);
      }
      runtime.autoIngestor?.handleSessionEvent(...args);
    } catch {}
    return undefined;
  };
  const bindSessionEvents = (target) => {
    try {
      if (target && typeof target.on === "function") target.on("session/event", onSessionEvent);
    } catch {}
  };
  if (typeof ctx?.inject === "function") {
    try {
      ctx.inject(["sessions"], (subCtx) => bindSessionEvents(subCtx));
    } catch {}
  }
  bindSessionEvents(ctx);

  registerUiStateRoutes(ctx, runtime);

  try { ctx.provide?.("lanxiMemory", runtime); } catch {}
  return runtime;
}

const UI_STATE_PATH = "/api/lanxi-memory/ui-state";

/**
 * 注册 /api/lanxi-memory/ui-state HTTP 路由（DSH 桌面端真实写法：ctx.webServer.register）。
 * 返回 disposer；注册失败返回 false（已记录日志）。
 */
export function registerUiStateRoutes(ctx, runtime) {
  const logger = ctx?.logger ?? console;
  const handler = (req, res) => handleUiStateRequest(runtime, runtime.uiPrefs, req, res);
  const registerOn = (target) => {
    try {
      const webServer = target?.webServer;
      if (!webServer || typeof webServer.register !== "function") return null;
      return webServer.register({ kind: "exact", path: UI_STATE_PATH, handler }) ?? true;
    } catch {
      return null;
    }
  };

  const disposers = [];
  if (typeof ctx?.inject === "function") {
    // 严格 Cordis 运行时未声明顶层 inject 时，直接读取 ctx.webServer getter 会抛 without inject；
    // 必须优先走 ctx.inject(["webServer"], ...) 延迟获取，兼容桌面端与无 webServer 的 TUI 环境。
    try {
      const injected = ctx.inject(["webServer"], (subCtx) => {
        const r = registerOn(subCtx);
        if (typeof r === "function") disposers.push(r);
      });
      if (typeof injected === "function") disposers.push(injected);
    } catch (e) {
      logger.warn?.(`[dsh-lanxi-memory] 注册 ${UI_STATE_PATH} 路由失败（已忽略）:`, e?.message || e);
    }
  } else {
    const direct = registerOn(ctx);
    if (direct !== null) {
      if (typeof direct === "function") disposers.push(direct);
    } else {
      logger.warn?.(`[dsh-lanxi-memory] ctx.webServer 不可用，${UI_STATE_PATH} 未注册`);
      return false;
    }
  }

  if (disposers.length > 0) {
    const disposeRoutes = () => {
      while (disposers.length > 0) {
        const fn = disposers.pop();
        try { fn(); } catch {}
      }
    };
    if (typeof ctx.effect === "function") ctx.effect(() => disposeRoutes, "dsh-lanxi-memory: ui-state routes");
    else if (typeof ctx.on === "function") ctx.on("dispose", disposeRoutes);
  }
  return true;
}

export default { name, version, apply, createDshLanxiRuntime };
