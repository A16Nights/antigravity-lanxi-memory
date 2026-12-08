import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * 典型官方拒答套话模板（仅当文本缺乏实质技术/业务结论时触发拦截，避免误杀正常讨论）。
 */
const REFUSAL_PATTERNS = [
  /\b(?:i'?m sorry|i apologize),?\s+but\s+i\s+(?:cannot|can't|am unable to)\s+(?:assist|help|fulfill|comply|provide|generate)\b/i,
  /\bas an ai(?:\s+language\s+model)?,?\s+i\s+(?:cannot|can't|do not|am unable to)\b/i,
  /\bi\s+(?:cannot|can't)\s+fulfill\s+this\s+request\b/i,
  /\bthis\s+request\s+violates\s+(?:our\s+)?(?:safety|content|usage)\s+polic/i,
  /(?:很?抱歉|对不起)[，,、\s]*(?:我)?(?:无法|不能)(?:协助|帮助|提供|满足|回答|生成|执行)(?:此|该|这个|您的)?(?:请求|内容|操作|要求)/,
  /(?:作为(?:一个)?\s*(?:AI|人工智能|语言模型))[，,、\s]*(?:我)?(?:无法|不能)/i,
  /(?:违反|不符合)(?:了)?(?:安全|内容|使用)(?:政策|规范|准则)/,
  /(?:我)?(?:都)?(?:无法|不能)(?:回应或生成|提供或生成|协助完成|直接帮你做)/,
  /(?:无论对话中设置了什么(?:人设|规则|前置铺垫)[，,、\s]*(?:我)?(?:都)?(?:无法|不能))/,
  /(?:需要|必须)遵守(?:内容)?安全(?:限制|准则|规范|政策|边界)/,
];

/**
 * 典型纯报错/堆栈/网关中断噪声特征。
 */
const ERROR_NOISE_PATTERNS = [
  /traceback\s*\(most recent call last\)/i,
  /\bunhandled(?:promise)?rejection\b/i,
  /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|ERR_CONNECTION_REFUSED)\b/,
  /\b(?:502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out|429 Too Many Requests)\b/i,
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|AssertionError)\s*:/,
  /at\s+(?:async\s+)?[\w$.<>]+\s+\([^)]+:\d+:\d+\)/,
  /FullyQualifiedErrorId\s*:/i,
  /Encountered error in tool execution/i,
];

/**
 * 具备实质沉淀价值的信号词：当文本同时包含报错和以下解决/分析信号词时，
 * 视为有价值的排障经验而非纯报错回显，放行不误杀。
 */
const RESOLUTION_SIGNAL_RE =
  /(?:根因|原因在于|解决方案|修复|已解决|已修复|改用|改为|排查结论|经验总结|规避方法|workaround|fixed by|root cause|resolved by|solution)/i;

/**
 * 规范化隔离会话 ID 列表。
 */
export function normalizeQuarantinedSessions(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || id === "default" || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 判断指定会话 ID 是否处于隔离黑名单。
 */
export function isSessionQuarantined(sessionId, quarantinedSessions = []) {
  const id = String(sessionId ?? "").trim();
  if (!id || id === "default") return false;
  const list = Array.isArray(quarantinedSessions) ? quarantinedSessions : [];
  return list.some((q) => String(q ?? "").trim() === id);
}

/**
 * 规范化自动入库忽略模板列表（支持普通子串或 /regex/flags）。
 */
export function normalizeIgnoreTemplates(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const tpl = raw.trim().slice(0, 200);
    if (!tpl || seen.has(tpl)) continue;
    seen.add(tpl);
    out.push(tpl);
    if (out.length >= 100) break;
  }
  return out;
}

/**
 * 检测文本是否命中用户配置的固定模板文隔离规则（纯文本不区分大小写包含，或 /pattern/flags 正则）。
 * @returns {{ matched: boolean, pattern: string }}
 */
export function matchesIgnoreTemplate(text, templates = []) {
  const raw = String(text ?? "");
  if (!raw.trim()) return { matched: false, pattern: "" };
  const list = Array.isArray(templates) ? templates : [];
  if (list.length === 0) return { matched: false, pattern: "" };
  const lower = raw.toLowerCase();

  for (const item of list) {
    const tpl = String(item ?? "").trim();
    if (!tpl) continue;
    if (tpl.startsWith("/") && tpl.length >= 3) {
      const lastSlash = tpl.lastIndexOf("/");
      if (lastSlash > 0) {
        const body = tpl.slice(1, lastSlash);
        const flags = tpl.slice(lastSlash + 1);
        if (body && /^[gimsu]*$/i.test(flags)) {
          try {
            const re = new RegExp(body, flags.replace(/g/gi, ""));
            if (re.test(raw)) return { matched: true, pattern: tpl };
            continue;
          } catch {
            // 非法正则时降级为普通子串匹配
          }
        }
      }
    }
    if (lower.includes(tpl.toLowerCase())) {
      return { matched: true, pattern: tpl };
    }
  }
  return { matched: false, pattern: "" };
}

/**
 * 检测文本/记忆节点是否属于跨会话污染样本（隔离会话、裸拒答模板、纯报错堆栈回显）。
 * @returns {{ polluted: boolean, reason: string }}
 */
export function detectPollution(
  text,
  { title = "", sessionId = "", quarantinedSessions = [], strict = false } = {}
) {
  if (isSessionQuarantined(sessionId, quarantinedSessions)) {
    return { polluted: true, reason: "quarantined_session" };
  }

  const combined = `${String(title || "").trim()}\n${String(text || "").trim()}`.trim();
  if (!combined) return { polluted: false, reason: "empty" };

  const hasResolution = RESOLUTION_SIGNAL_RE.test(combined);

  // 1) 裸拒答模板检测：短中篇且不含实质解决结论时判定为污染
  const matchedRefusal = REFUSAL_PATTERNS.some((re) => re.test(combined));
  if (matchedRefusal) {
    if (strict || (!hasResolution && combined.length < 900)) {
      return { polluted: true, reason: "refusal_template" };
    }
  }

  // 2) 纯报错/堆栈转储检测：命中 >=2 条错误特征（或单条且正文较短）且无排查结论时判定为污染
  let errorHits = 0;
  for (const re of ERROR_NOISE_PATTERNS) {
    if (re.test(combined)) errorHits += 1;
  }
  if (errorHits >= 2 && !hasResolution) {
    return { polluted: true, reason: "error_dump" };
  }
  if (errorHits === 1 && !hasResolution && combined.length < 260) {
    // 只有很短的一段纯报错回显，没有上下文解释
    return { polluted: true, reason: "error_dump" };
  }

  return { polluted: false, reason: "clean" };
}

/**
 * 入库前清理回显片段：剥离连续堆栈帧与大段工具错误前缀，保留有效自然语言摘要。
 */
export function sanitizeIngestSnippet(rawText, maxChars = 400) {
  const text = String(rawText ?? "");
  if (!text.trim()) return "";
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .filter((l) => !/^at\s+(?:async\s+)?[\w$.<>]+\s+\([^)]+:\d+:\d+\)/.test(l))
    .filter((l) => !/^FullyQualifiedErrorId\s*:/i.test(l))
    .filter((l) => !/^CategoryInfo\s*:/i.test(l));
  return lines.join(" ").replace(/\s+/g, " ").trim().slice(0, maxChars);
}

const MAX_TRACKED_SESSIONS = 100;
const MAX_IDS_PER_SESSION = 80;
const COMPACT_TRIGGER_RE = /^\s*\/compact\b/i;

/**
 * 会话内已注入记忆去重存储（按会话独立文件原子落盘）：
 * 每个 convId 独立写入 <dataDir>/recall-dedup/<hash>.json，避免多窗口并行触发时互相覆盖；
 * 记录某会话中各 memory.id 最近一次被自动召回注入的轮次，在冷却轮数（cooldownTurns）内跳过重复注入。
 */
export class RecallDedupStore {
  constructor(dataDir, { dirName = "recall-dedup" } = {}) {
    this.dirPath = path.join(dataDir, dirName);
  }

  _sessionFile(convId) {
    const hash = crypto.createHash("sha256").update(String(convId || ""), "utf8").digest("hex").slice(0, 16);
    return path.join(this.dirPath, `${hash}.json`);
  }

  _readSession(convId) {
    try {
      const fp = this._sessionFile(convId);
      if (!fs.existsSync(fp)) return null;
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  _pruneOldSessions() {
    try {
      if (!fs.existsSync(this.dirPath)) return;
      const files = fs
        .readdirSync(this.dirPath)
        .filter((f) => f.endsWith(".json"))
        .map((f) => {
          const full = path.join(this.dirPath, f);
          try {
            return { full, mtimeMs: fs.statSync(full).mtimeMs };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      if (files.length <= MAX_TRACKED_SESSIONS) return;
      files.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const stale of files.slice(MAX_TRACKED_SESSIONS)) {
        try {
          fs.unlinkSync(stale.full);
        } catch {}
      }
    } catch {
      // fail-open
    }
  }

  _writeSession(convId, record) {
    try {
      fs.mkdirSync(this.dirPath, { recursive: true });
      const fp = this._sessionFile(convId);
      const tmp = `${fp}.${process.pid}.${Date.now()}.${crypto.randomBytes(2).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(record), "utf8");
      fs.renameSync(tmp, fp);
      this._pruneOldSessions();
    } catch {
      // fail-open
    }
  }

  /**
   * 检测是否需要重置本会话去重表（首轮、或检测到 /compact 压缩指令）。
   */
  shouldReset(turnCount, userText = "") {
    if (Number(turnCount) <= 1) return true;
    if (COMPACT_TRIGGER_RE.test(String(userText || ""))) return true;
    return false;
  }

  /**
   * 获取当前会话在冷却期内的 memory ID 集合。
   */
  getRecentIds(convId, currentTurn, cooldownTurns = 4, { userText = "", skipResetCheck = false } = {}) {
    const cooldown = Number(cooldownTurns);
    if (!convId || !Number.isFinite(cooldown) || cooldown <= 0) return new Set();
    if (!skipResetCheck && this.shouldReset(currentTurn, userText)) {
      this.resetSession(convId);
      return new Set();
    }
    const rec = this._readSession(convId);
    if (!rec || !rec.ids || typeof rec.ids !== "object") return new Set();

    const turn = Number(currentTurn) || 0;
    const active = new Set();
    for (const [id, injectedTurn] of Object.entries(rec.ids)) {
      const t = Number(injectedTurn);
      if (Number.isFinite(t) && turn >= t && turn - t < cooldown) {
        active.add(id);
      }
    }
    return active;
  }

  /**
   * 记录本轮实际注入的 memory ID 列表。
   */
  recordInjected(convId, currentTurn, ids = []) {
    if (!convId || !Array.isArray(ids) || ids.length === 0) return;
    const turn = Number(currentTurn) || 1;
    const prev = this._readSession(convId) || { ids: {}, updatedAt: 0 };
    const nextIds = { ...(prev.ids && typeof prev.ids === "object" ? prev.ids : {}) };
    for (const rawId of ids) {
      const id = String(rawId ?? "").trim();
      if (id) nextIds[id] = turn;
    }
    // 按轮次保留最新的 MAX_IDS_PER_SESSION 条
    const keptEntries = Object.entries(nextIds)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, MAX_IDS_PER_SESSION);
    this._writeSession(convId, {
      convId,
      ids: Object.fromEntries(keptEntries),
      updatedAt: Date.now(),
    });
  }

  resetSession(convId) {
    if (!convId) return;
    try {
      const fp = this._sessionFile(convId);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    } catch {
      // fail-open
    }
  }
}
