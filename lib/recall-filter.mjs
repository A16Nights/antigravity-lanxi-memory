import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { readSoulConfigFile, getAzureSuitePaths } from "./suite-adapter.mjs";
import { detectPollution } from "./pollution-guard.mjs";
import { formatLocalDateStamp, parseTemporalCue } from "./date-recall.mjs";

const HOME = process.env.USERPROFILE || os.homedir();

/** 人格卡配置（soul-md）默认路径 */
export const DEFAULT_SOUL_CONFIG_PATH = getAzureSuitePaths({ homeDir: HOME }).soulConfigPath;

/**
 * 中文虚词 / 口头语停用词表（多字词 + 单字语气词）。
 * 多字词直接整体剔除；单字词仅在整个 token 只剩单字时剔除，
 * 避免破坏「在线」「目的」这类含有虚字的技术词。
 */
export const STOPWORDS = [
  // 多字虚词 / 口头语
  "我们",
  "你们",
  "他们",
  "她们",
  "它们",
  "咱们",
  "这个",
  "那个",
  "这些",
  "那些",
  "这里",
  "那里",
  "这样",
  "那样",
  "什么",
  "怎么",
  "为什么",
  "怎么样",
  "是不是",
  "有没有",
  "能不能",
  "可不可以",
  "是不是",
  "对不对",
  "好不好",
  "行不行",
  "可以",
  "应该",
  "需要",
  "还是",
  "或者",
  "而且",
  "但是",
  "不过",
  "因为",
  "所以",
  "如果",
  "然后",
  "就是",
  "不是",
  "其实",
  "好像",
  "大概",
  "可能",
  "觉得",
  "认为",
  "知道",
  "已经",
  "现在",
  "刚才",
  "一下",
  "一点",
  "一些",
  "帮我",
  "给我",
  "看看",
  "请问",
  "麻烦",
  "谢谢",
  "好的",
  "好呀",
  "好吧",
  "收到",
  "明白",
  "明白了",
  "知道了",
  "继续",
  "继续吧",
  "开始",
  "开始吧",
  "可以的",
  "没问题",
  "是的",
  "对的",
  "早安",
  "晚安",
  "辛苦了",
  "没事",
  "等等",
  "随便",
  "都行",
  "对吧",
  "的话",
  "而已",
  "哈哈",
  "嘿嘿",
  "呵呵",
  "嗯嗯",
  "啊啊",
  "不要",
  "没有",
  "还要",
  "而是",
  "并且",
  "以及",
  "关于",
  "对于",
  "由于",
  "虽然",
  "然而",
  "同时",
  "反正",
  "总之",
  // 单字语气词 / 虚字
  "的",
  "了",
  "是",
  "在",
  "我",
  "你",
  "他",
  "她",
  "它",
  "们",
  "呢",
  "吗",
  "吧",
  "啊",
  "呀",
  "哦",
  "嗯",
  "嘛",
  "哈",
  "也",
  "都",
  "就",
  "才",
  "而",
  "与",
  "及",
  "或",
  "把",
  "被",
  "给",
  "对",
  "从",
  "到",
  "这",
  "那",
  "个",
  "很",
  "太",
  "又",
  "还",
  "之",
  "其",
];

const MULTI_STOPWORDS = STOPWORDS.filter((w) => w.length > 1).sort((a, b) => b.length - a.length);
const SINGLE_STOPWORDS = new Set(STOPWORDS.filter((w) => w.length === 1));

const PUNCT_RE = /[\s\u3000，。！？、；：""''（）【】《》〈〉…—·~～,.!?;:()[\]{}<>"'`/\\|*_+=%^&$#@-]+/g;
const MULTI_RE = new RegExp(`(?:${MULTI_STOPWORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g");

/**
 * 清洗召回查询：去标点、去停用词，返回以单空格分隔的词块。
 */
export function cleanRecallQuery(rawText) {
  let text = String(rawText ?? "");
  if (!text) return "";
  text = text.replace(PUNCT_RE, " ");
  if (MULTI_STOPWORDS.length > 0) text = text.replace(MULTI_RE, " ");
  const tokens = text
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .filter((t) => !(t.length === 1 && SINGLE_STOPWORDS.has(t)));
  return tokens.join(" ");
}

/**
 * 是否值得触发自动召回：拦截短闲聊与纯虚词。
 * @returns {{ allow: boolean, reason: string, cleaned: string }}
 */
export function shouldRunAutoRecall(rawText, { minRawLen = 8, minCleanLen = 3 } = {}) {
  const raw = String(rawText ?? "").trim();
  const cleaned = cleanRecallQuery(raw);
  const cleanedLen = cleaned.replace(/\s+/g, "").length;
  if (raw.length < minRawLen) {
    if (raw.length >= 4 && parseTemporalCue(raw)) {
      return { allow: true, reason: "temporal_cue", cleaned: cleaned || raw };
    }
    return { allow: false, reason: "raw_too_short", cleaned };
  }
  if (cleanedLen < minCleanLen) {
    if (parseTemporalCue(raw)) {
      return { allow: true, reason: "temporal_cue", cleaned: cleaned || raw };
    }
    return { allow: false, reason: "cleaned_too_short", cleaned };
  }
  return { allow: true, reason: "ok", cleaned };
}

/**
 * 绝对压缩映射 + 词项覆盖率双闸门过滤召回结果。
 * 废弃批次内 score / maxScore 相对归一化，避免整批弱相关噪音被强行拉成 1.0 绕过 minScore 阈值。
 * - 绝对映射：normScore = absScore / (absScore + scoreScaleK)
 * - 词项覆盖率闸门：当上游提供 termCoverage 且非单字/单词查询时，要求 termCoverage >= minCoverage
 */
export function filterRecallResults(
  items,
  {
    minScore = 0.55,
    maxChars = 1400,
    maxItems = 0,
    scoreScaleK = 1.6,
    minCoverage = 0.35,
    query = "",
    pollutionGuard = false,
    quarantinedSessions = [],
    excludeIds = null,
    verbatimTags = ["verbatim", "原典", "心事原典"],
  } = {}
) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (list.length === 0) return [];
  const tagsForVerbatim = Array.isArray(verbatimTags) ? verbatimTags : [];

  const excludeSet =
    excludeIds instanceof Set
      ? excludeIds
      : Array.isArray(excludeIds)
        ? new Set(excludeIds.map((x) => String(x ?? "").trim()).filter(Boolean))
        : null;

  const thresholdRaw = Number(minScore);
  const threshold = Number.isFinite(thresholdRaw) ? thresholdRaw : 0.55;
  const budgetRaw = Number(maxChars);
  const budget = Number.isFinite(budgetRaw) && budgetRaw > 0 ? budgetRaw : 1400;
  const kRaw = Number(scoreScaleK);
  const k = Number.isFinite(kRaw) && kRaw > 0 ? kRaw : 1.6;
  const covMinRaw = Number(minCoverage);
  const covThreshold = Number.isFinite(covMinRaw) && covMinRaw >= 0 ? covMinRaw : 0.35;

  const cleanedQuery = query ? cleanRecallQuery(query) : "";
  const queryParts = cleanedQuery ? cleanedQuery.split(/\s+/).filter(Boolean) : [];
  const isSingleShortQuery =
    queryParts.length === 1 && queryParts[0].length <= 2;

  const candidates = list
    .map((item) => {
      const score = Math.max(0, Number(item?.score) || 0);
      const normScore = score > 0 ? score / (score + k) : 0;
      const hasCoverage = typeof item?.termCoverage === "number" && Number.isFinite(item.termCoverage);
      const coverage = hasCoverage ? item.termCoverage : null;
      return { item, score, normScore, coverage };
    })
    .filter((c) => {
      const id = String(c.item?.id ?? "").trim();
      if (excludeSet && id && excludeSet.has(id)) return false;
      if (pollutionGuard) {
        const title = String(c.item?.title ?? "");
        const body = String(c.item?.preview ?? c.item?.abstract ?? c.item?.body ?? "");
        const sessionId = String(c.item?.session_id ?? "");
        const opts = { title, sessionId, quarantinedSessions };
        if (detectPollution(body, opts).polluted) return false;
        if (c.item.previewLines && (detectPollution(String(c.item.abstract || ""), opts).polluted ||
            detectPollution(String(c.item.body || "").slice(0, 180), opts).polluted)) return false;
      }
      if (threshold <= 0) return true;
      if (c.normScore < threshold) return false;
      if (!isSingleShortQuery && c.coverage !== null && c.coverage < covThreshold) {
        return false;
      }
      return true;
    })
    // A near-verbatim restatement by an assistant is often a better
    // lexical match than either user event. Reserve the first positions
    // for the (at most three) checked user excerpts after all filters.
    .sort((a,b)=>Number(!!b.item.historyQuote)-Number(!!a.item.historyQuote) || b.normScore-a.normScore);

  const kept = [];
  const itemLimit = Number.isFinite(Number(maxItems)) && Number(maxItems) > 0 ? Math.floor(Number(maxItems)) : 0;
  let used = 0;
  for (const { item, score, normScore } of candidates) {
    if (itemLimit > 0 && kept.length >= itemLimit) break;
    const id = String(item.id ?? "");
    const layer = String(item.layer ?? "unknown");
    const title = String(item.title ?? "").replace(/\s+/g, " ").trim();
    const rawAbstract = String(item.abstract ?? item.preview ?? item.body ?? "").replace(/\s+/g, " ").trim();
    const rawPreview = String(item.preview ?? item.abstract ?? item.body ?? "").replace(/\s+/g, " ").trim();
    const isVerbatim =
      layer === "anchor" ||
      layer === "self" ||
      Boolean(item?.extra?.verbatim) ||
      (Array.isArray(item.tags) && item.tags.some((t) => tagsForVerbatim.includes(t)));
    const createdAtNum = Number(item.created_at);
    const hasCreatedAt = Number.isFinite(createdAtNum) && createdAtNum > 0;
    const dateStamp = hasCreatedAt ? formatLocalDateStamp(createdAtNum) : "";
    const headLen = `- [${layer}${dateStamp ? `|${dateStamp}` : ""}|id:${id}] ${title}: `.length;
    const remaining = budget - used - headLen - 1;
    if (remaining <= 0) break;
    if (isVerbatim && item.body) {
      const verbatim = String(item.body).trim().slice(0, Math.min(1100, remaining));
      const lineLen = headLen + verbatim.length;
      if (used + lineLen + 1 > budget && kept.length > 0) break;
      kept.push({
        id,
        layer,
        title,
        abstract: verbatim,
        preview: verbatim,
        importance: Number(item.importance) || 0,
        score: Number(score),
        normScore: Number(normScore.toFixed(4)),
        ...(hasCreatedAt ? { created_at: createdAtNum } : {}),
        ...(Array.isArray(item.alerts) && item.alerts.length > 0 ? { alerts: item.alerts } : {}),
      });
      used += lineLen + 1;
      continue;
    }
    // A clipped quote can turn a rejection into an acceptance.
    if (item.historyQuote && rawAbstract.length > remaining) continue;
    const preview = rawPreview.slice(0, Math.min(180, remaining));
    const abstract = item.historyQuote || item.previewLines && !isVerbatim ? preview : rawAbstract.slice(0, Math.min(120, remaining));
    const lineLen = headLen + preview.length;
    if (used + lineLen + 1 > budget && kept.length > 0) break;
    kept.push({
      id,
      layer,
      title,
      abstract,
      preview,
      ...(item.historyQuote ? { historyQuote:true } : {}),
      importance: Number(item.importance) || 0,
      score: Number(score),
      normScore: Number(normScore.toFixed(4)),
      ...(hasCreatedAt ? { created_at: createdAtNum } : {}),
      ...(Array.isArray(item.alerts) && item.alerts.length > 0 ? { alerts: item.alerts } : {}),
    });
    used += lineLen + 1;
  }
  return kept;
}

function readSoulConfig(soulConfigPath, opts = {}) {
  const explicitPath = Boolean(soulConfigPath);
  return readSoulConfigFile({
    ...opts,
    ...(explicitPath ? { soulConfigPath, explicitPath: true } : {}),
  });
}

function normalizePath(p) {
  const s = String(p ?? "").trim();
  if (!s) return "";
  try {
    return path.resolve(s).toLowerCase().replace(/[\\/]+$/, "");
  } catch {
    return s.toLowerCase().replace(/[\\/]+$/, "");
  }
}

function pickWorkspacePath(hookInput) {
  const candidates = [
    hookInput?.cwd,
    hookInput?.workspace,
    hookInput?.workspacePath,
    Array.isArray(hookInput?.workspacePaths) ? hookInput.workspacePaths[0] : "",
  ];
  for (const c of candidates) {
    const value = Array.isArray(c) ? c[0] : c;
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/**
 * 解析当前生效的人格卡：按工作区路径匹配 workspaceCards，回退 defaultCard。
 */
export function resolveActivePersona(hookInput = {}, soulConfigPath, opts = {}) {
  try {
    const cfg = readSoulConfig(soulConfigPath, opts);
    if (!cfg) return "";
    const defaultCard = typeof cfg.defaultCard === "string" ? cfg.defaultCard.trim() : "";
    const cards = cfg.workspaceCards && typeof cfg.workspaceCards === "object" ? cfg.workspaceCards : {};
    const target = normalizePath(pickWorkspacePath(hookInput || {}));
    if (target) {
      const entries = Object.entries(cards);
      for (const [key, value] of entries) {
        if (normalizePath(key) === target && typeof value === "string" && value.trim()) {
          return value.trim();
        }
      }
      for (const [key, value] of entries) {
        const normalizedKey = normalizePath(key);
        if (normalizedKey && target.startsWith(normalizedKey + path.sep) && typeof value === "string" && value.trim()) {
          return value.trim();
        }
      }
    }
    return defaultCard;
  } catch {
    return "";
  }
}

/**
 * 当前人设是否被禁用记忆：命中 disabledList（或 soul 配置的 memory.disabledCards）。
 */
export function isPersonaMemoryDisabled(hookInput = {}, disabledList = [], soulConfigPath, opts = {}) {
  try {
    const persona = resolveActivePersona(hookInput || {}, soulConfigPath, opts);
    if (!persona) return { disabled: false, persona: "" };
    const list = Array.isArray(disabledList)
      ? disabledList
      : typeof disabledList === "string"
        ? [disabledList]
        : [];
    const normalized = list.map((x) => String(x ?? "").trim()).filter(Boolean);
    if (normalized.includes(persona)) {
      return { disabled: true, persona, reason: "settings" };
    }
    const cfg = readSoulConfig(soulConfigPath, opts);
    const soulDisabled = Array.isArray(cfg?.memory?.disabledCards) ? cfg.memory.disabledCards : [];
    if (soulDisabled.map((x) => String(x ?? "").trim()).filter(Boolean).includes(persona)) {
      return { disabled: true, persona, reason: "soul_config" };
    }
    return { disabled: false, persona };
  } catch {
    return { disabled: false, persona: "" };
  }
}
