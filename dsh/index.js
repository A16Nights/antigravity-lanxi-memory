import fs from "node:fs";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import { createLanxiToolDefs } from "./tools.js";
import { createStarfieldLauncher, defaultDshDataDir } from "./ui-launcher.js";

export const name = "dsh-lanxi-memory";
export const version = "2.6.0";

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
  const cands = [
    payload.message?.content, payload.message?.text, payload.message,
    payload.userMessage?.content, payload.userMessage, payload.input, payload.prompt, payload.text,
    payload.message?.parts, payload.parts, payload.sections,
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
const SECTION_TITLE = "蓝汐长期记忆参考（只读，来自 DSH 独立数据目录）";

function buildRecallSectionText(items, maxChars) {
  const lines = [];
  let used = 0;
  for (const it of items) {
    const id = it.id || "";
    const layer = it.layer ? `[${it.layer}]` : "";
    const title = it.title ? `${it.title} — ` : "";
    const abs = String(it.abstract || it.preview || "").replace(/\s+/g, " ").trim();
    const line = `- ${layer}${title}${abs}${id ? ` (#${id})` : ""}`.trim();
    if (used + line.length > maxChars) {
      // 极小预算下仍至少给出首条（硬截断），避免有结果却无输出
      if (lines.length === 0) lines.push(line.slice(0, Math.max(1, maxChars)));
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

/** 纯函数：根据召回结果生成只读参考段落（无结果返回 null）。 */
export function buildAutoRecallSection(recallResult, { maxChars = 1400 } = {}) {
  let items = Array.isArray(recallResult) ? recallResult : recallResult?.memories;
  if (!Array.isArray(items)) items = [];
  if (items.length === 0) return null;
  const body = buildRecallSectionText(items, maxChars);
  if (!body) return null;
  return { id: SECTION_ID, title: SECTION_TITLE, text: body, order: -100, readOnly: true };
}

/** 把参考段落附加到 assembly，不破坏原有 sections 结构；返回同一 assembly 对象。 */
export function attachRecallToAssembly(assembly, section) {
  if (!section) return assembly;
  if (!assembly || typeof assembly !== "object") return assembly;
  if (!Array.isArray(assembly.sections)) assembly.sections = [];
  assembly.sections = assembly.sections.filter((s) => s?.id !== SECTION_ID);
  assembly.sections.push(section);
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
  const autoRecall = config.autoRecall !== false;
  const autoRecallLimit = config.autoRecallLimit || 5;
  const autoRecallMaxChars = config.autoRecallMaxChars || 1400;

  const tools = createLanxiToolDefs(engine, launcher, { autoOpenBrowser: config.autoOpenBrowser !== false });

  async function callTool(toolName, args = {}) {
    const tool = tools.find((t) => t.name === toolName);
    if (!tool) throw new Error(`Unknown tool: ${toolName}`);
    return tool.execute(args);
  }

  /** 每轮自动静默召回：全程 fail-open，任何异常都返回原 assembly。 */
  async function autoRecallHook(payload) {
    if (!autoRecall) return payload;
    try {
      const query = extractUserText(payload);
      if (!query) return payload;
      const result = await engine.recall({ query, limit: autoRecallLimit, detailLevel: "l0", touch: false });
      const section = buildAutoRecallSection(result, { maxChars: autoRecallMaxChars });
      if (!section) return payload;
      if (payload && typeof payload === "object" && payload.assembly && typeof payload.assembly === "object") {
        attachRecallToAssembly(payload.assembly, section);
        return payload;
      }
      if (payload && typeof payload === "object" && Array.isArray(payload.sections)) {
        attachRecallToAssembly(payload, section);
        return payload;
      }
      if (payload && typeof payload === "object" && typeof payload.assembly === "undefined") {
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

  async function dispose() {
    try { engine.close(); } catch {}
    // 彻底回收 Starfield 2.0 独立子进程，避免孤儿进程与 SQLite 锁残留
    try { await launcher?.stop?.(); } catch {}
  }

  return { dataDir, engine, launcher, tools, callTool, autoRecallHook, config: { autoRecall, autoRecallLimit }, dispose };
}

function tryRegisterTools(agent, runtime) {
  try {
    const tools = agent?.ctx?.tools || agent?.tools;
    if (tools && typeof tools.register === "function") {
      tools.register(runtime.tools);
      return true;
    }
  } catch {}
  return false;
}

/** Cordis / DSH 插件入口。 */
export function apply(ctx, config = {}) {
  const runtime = createDshLanxiRuntime(config);
  const logger = ctx?.logger ?? console;

  // 重要：ctx.effect 需返回“清理函数”，绝不能写成 ctx.effect(() => dispose())
  if (ctx && typeof ctx.effect === "function") {
    ctx.effect(() => () => { try { runtime.dispose(); } catch {} });
  }

  // 工具注册：优先在 agent/created 时向 agent.ctx.tools 注册；若 ctx 自身已有 tools 则直接注册
  try {
    if (!tryRegisterTools({ ctx }, runtime) && typeof ctx.on === "function") {
      ctx.on("agent/created", (agent) => tryRegisterTools(agent, runtime));
      ctx.on("agent-created", (agent) => tryRegisterTools(agent, runtime));
    }
  } catch (e) {
    logger.warn?.("[dsh-lanxi-memory] 工具注册失败（已忽略）:", e?.message || e);
  }

  // 每轮自动静默召回：监听常见提示词组装/会话钩子，fail-open
  if (runtime.config.autoRecall && typeof ctx.on === "function") {
    for (const evt of ["prompt/assemble", "prompt-assemble", "chat/before", "message/before", "session/message"]) {
      try {
        ctx.on(evt, (payload) => runtime.autoRecallHook(payload));
      } catch {}
    }
  }

  ctx.provide?.("lanxiMemory", runtime);
  return runtime;
}

export default { name, version, apply, createDshLanxiRuntime };
