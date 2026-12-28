import { matchesIgnoreTemplate } from "./pollution-guard.mjs";

export const DEFAULT_INTIMATE_TAGS = ["intimate", "私密原典", "no-organize"];

function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

const MAX_DETECT_TEXT_CHARS = 4000;
const MAX_PATTERN_LENGTH = 500;
const NESTED_QUANTIFIER_RE = /\([^()]*[+*][^()]*\)\s*(?:[+*]|\{\d+,)/;

function filterSafePatterns(patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return [];
  const safe = [];
  for (const item of patterns) {
    if (typeof item !== "string") continue;
    const p = item.trim();
    if (!p || p.length > MAX_PATTERN_LENGTH) continue;
    if (p.startsWith("/") && NESTED_QUANTIFIER_RE.test(p)) continue;
    safe.push(p);
  }
  return safe;
}

/**
 * 通用配置驱动的亲密/私密内容检测引擎（零硬编码词表）。
 * 仅当用户在本地 config.json 或星图设置面板配置了 intimatePatterns
 * （子串或 /regex/）时才会命中，开源默认规则为空，绝不外发任何内置词表。
 * 内置文本长度上限与嵌套量词正则过滤，避免 ReDoS 阻塞 Hook。
 * @param {string} text
 * @param {string[]} customPatterns
 * @returns {{ matched: boolean, reason: string }}
 */
export function detectIntimateContent(text, customPatterns = []) {
  const raw = String(text ?? "").trim();
  if (!raw) return { matched: false, reason: "" };

  const safePatterns = filterSafePatterns(customPatterns);
  if (safePatterns.length > 0) {
    // Keep the original per-regexp input cap, including for long retained
    // conversations. Overlap by the largest allowed literal pattern. The
    // common no-pattern case never scans the windows.
    const step = MAX_DETECT_TEXT_CHARS - MAX_PATTERN_LENGTH;
    for (let at = 0; at < raw.length; at += step) {
      const chunk = raw.slice(at, at + MAX_DETECT_TEXT_CHARS);
      const customHit = matchesIgnoreTemplate(chunk, safePatterns);
      if (customHit.matched) return { matched: true, reason: `custom:${customHit.pattern}` };
      if (at + MAX_DETECT_TEXT_CHARS >= raw.length) break;
    }
  }

  return { matched: false, reason: "" };
}

/**
 * 判断一行记忆节点是否受「亲密内容本地保护守卫」保护。
 * - intimate 层节点天生零外发，无条件受保护；
 * - 其余层仅在 intimateGuardEnabled !== false 时，依据标记 / 标签 / 自定义规则判断。
 * 受保护节点绝不发送给外部 LLM 做自动凝结整理或知识体检。
 */
export function isIntimateProtectedRow(row, cfg = {}) {
  if (!row) return false;
  if (row.layer === "intimate") return true;
  if (cfg && cfg.intimateGuardEnabled === false) return false;

  const extra =
    row.extra && typeof row.extra === "object"
      ? row.extra
      : safeJsonParse(row.extra_json, {});
  if (extra?.intimate === true || extra?.noOrganize === true) {
    return true;
  }

  const tags = Array.isArray(row.tags)
    ? row.tags
    : safeJsonParse(row.tags_json, []);
  const customTags = Array.isArray(cfg?.intimateTags) ? cfg.intimateTags : [];
  const tagSet = new Set([...DEFAULT_INTIMATE_TAGS, ...customTags].map((t) => String(t).toLowerCase()));
  if (Array.isArray(tags) && tags.some((t) => tagSet.has(String(t || "").toLowerCase()))) {
    return true;
  }

  const combined = `${row.title || ""}\n${row.body || ""}\n${row.preview || ""}\n${row.abstract || ""}`;
  return detectIntimateContent(combined, cfg?.intimatePatterns).matched;
}
