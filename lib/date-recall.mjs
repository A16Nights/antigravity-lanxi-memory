// Local, zero-dependency date stamp formatting and natural temporal cue recall.
// Helps surface memories by "yesterday / last week / Dec 20" even when those
// relative words never appeared verbatim in the stored Markdown note.
import { isProjectMatch, nowSec as clock } from "./engine-utils.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { isSessionQuarantined } from "./pollution-guard.mjs";
import { extractQueryTerms } from "./tokenizer.mjs";

const CN_DIGITS = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const CN_WEEKDAYS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

/**
 * Format a Unix timestamp (seconds) into a deterministic local calendar YYYY-MM-DD stamp.
 * Returns "" for missing/invalid timestamps so callers can omit the stamp without breaking tests.
 */
export function formatLocalDateStamp(tsSec) {
  const n = Number(tsSec);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function daysInMonth(year, month1) {
  return new Date(year, month1, 0).getDate();
}

function validCalendarDate(year, month1, day) {
  if (!Number.isInteger(year) || year < 1970 || year > 2100) return false;
  if (!Number.isInteger(month1) || month1 < 1 || month1 > 12) return false;
  if (!Number.isInteger(day) || day < 1 || day > daysInMonth(year, month1)) return false;
  return true;
}

/** Shift a local calendar (year, month1, day) by deltaDays using local Date arithmetic (DST-safe). */
function shiftLocalDate(year, month1, day, deltaDays) {
  const d = new Date(year, month1 - 1, day + deltaDays, 12, 0, 0, 0);
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
}

function cmpLocalDate(a, b) {
  if (a.y !== b.y) return a.y - b.y;
  if (a.m !== b.m) return a.m - b.m;
  return a.d - b.d;
}

function startOfLocalDay(cal) {
  return Math.floor(new Date(cal.y, cal.m - 1, cal.d, 0, 0, 0, 0).getTime() / 1000);
}

function endOfLocalDay(cal) {
  return Math.floor(new Date(cal.y, cal.m - 1, cal.d, 23, 59, 59, 999).getTime() / 1000);
}

function parseSmallInt(raw) {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw in CN_DIGITS) return CN_DIGITS[raw];
  if (raw.length === 2 && raw[0] === "十" && raw[1] in CN_DIGITS) return 10 + CN_DIGITS[raw[1]];
  if (raw.length === 2 && raw[1] === "十" && raw[0] in CN_DIGITS) return CN_DIGITS[raw[0]] * 10;
  return NaN;
}

const GENERIC_RECALL_FILLER = /(?:我们|咱们|你们|刚才|之前|以前|那天|当时|那个|这个|事情|件事|事儿|东西|记忆|记录|内容|聊过|聊了|聊的|说过|说了|说的|提过|提了|提的|谈过|谈了|写过|写了|干了|做了|改了|定下|定的|发生|什么|啥|哪些|怎么|吗|呢|啊|呀|吧|的|了|里|中|上|在|有|是|和|跟|与|被|把|给|还|都|也|就|过|一下|帮我|给我|看看|查查|找找|回忆|想起|记得|what|did|we|i|you|talk|talked|say|said|about|remember|from|on|in|the|a|an|of|to|for|with|was|were|that|this|anything|something|happen|happened)/gi;

// High-frequency "今天 / today" requires an explicit retrospective or lookup cue
// so casual chat like "今天天气不错" never pulls unrelated same-day notes.
const TODAY_RETRO_CUE = /(?:聊过|聊了|聊的|说过|说了|说的|提过|提了|提的|谈过|谈了|写过|写了|干了|做了|改了|定下|定的|发生|记得|想起|回忆|查一下|查查|找找|之前|刚才|什么|啥|哪些|那个|方案|配置|规则|决定|\b(?:what|did|talk|talked|discuss|discussed|say|said|remember|earlier|recall)\b)/i;

function buildResidualQuery(fullText, matchedSpan) {
  const withoutSpan = fullText.replace(matchedSpan, " ");
  const stripped = withoutSpan
    .replace(GENERIC_RECALL_FILLER, " ")
    .replace(/[\s\u3000，。！？、；：""''（）【】《》,.!?;:()[\]{}<>"'`~～-]+/g, " ")
    .trim();
  const terms = extractQueryTerms(stripped).filter((t) => t.length >= 2);
  return terms.join(" ");
}

/**
 * Parse a retrospective natural temporal expression from a Chinese or English query.
 * Deliberately ignores future/recurring phrases ("明天", "下周", "每天", "next week")
 * and strictly rejects local dates after today.
 * Returns { startSec, endSec, label, matched, residualQuery } or null.
 */
export function parseTemporalCue(query, nowSec = clock()) {
  const raw = String(query ?? "").trim();
  if (!raw || raw.length > 512) return null;
  const now = Number.isFinite(Number(nowSec)) ? Number(nowSec) : clock();
  const nowDate = new Date(now * 1000);
  if (Number.isNaN(nowDate.getTime())) return null;

  const today = { y: nowDate.getFullYear(), m: nowDate.getMonth() + 1, d: nowDate.getDate() };

  // Ignore recurring/habitual phrases that aren't asking for a past date bucket.
  if (/(?:每天|每日|每周|每星期|每月|每年|\bevery\s+(?:day|week|month|year)\b)/i.test(raw)) {
    return null;
  }

  const makeHit = (startCal, endCal, label, matched) => {
    if (!startCal || !endCal) return null;
    if (cmpLocalDate(startCal, endCal) > 0) return null;
    // Strictly reject any window that starts after today's local calendar date.
    if (cmpLocalDate(startCal, today) > 0) return null;
    const clampedEnd = cmpLocalDate(endCal, today) > 0 ? today : endCal;
    const startSec = startOfLocalDay(startCal);
    const rawEndSec = endOfLocalDay(clampedEnd);
    const endSec = cmpLocalDate(clampedEnd, today) === 0 ? Math.min(rawEndSec, Math.floor(now)) : rawEndSec;
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec > endSec) return null;
    return {
      startSec,
      endSec,
      label,
      matched,
      residualQuery: buildResidualQuery(raw, matched),
    };
  };

  // 1. Explicit full date: YYYY-MM-DD / YYYY/MM/DD / YYYY年MM月DD日(号)
  // Avoid matching timestamps (YYYY-MM-DDT...), versions (v2026-...), or file identifiers.
  let m1 = /(?:^|[^\dA-Za-z._/-])((?:19|20)\d{2})[-/年](\d{1,2})[-/月](\d{1,2})[日号]?(?=$|[^\dA-Za-z._/T-])/.exec(raw);
  if (m1) {
    const yy = Number(m1[1]), mm = Number(m1[2]), dd = Number(m1[3]);
    if (validCalendarDate(yy, mm, dd)) {
      const span = m1[0].replace(/^[^\d]+/, "");
      const cal = { y: yy, m: mm, d: dd };
      return makeHit(cal, cal, `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`, span);
    }
    return null;
  }

  // 2. Explicit month + day without year: M月D日 / M月D号
  m1 = /(\d{1,2})月(\d{1,2})[日号]/.exec(raw);
  if (m1) {
    const mm = Number(m1[1]), dd = Number(m1[2]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      let targetYear = today.y;
      if (validCalendarDate(targetYear, mm, dd)) {
        const candidate = { y: targetYear, m: mm, d: dd };
        const horizon = shiftLocalDate(today.y, today.m, today.d, 30);
        // If >30 days in the future this year, interpret as last year; if 1..30 days in future, reject as upcoming date.
        if (cmpLocalDate(candidate, horizon) > 0) {
          targetYear -= 1;
        } else if (cmpLocalDate(candidate, today) > 0) {
          return null;
        }
      } else {
        targetYear -= 1;
      }
      if (validCalendarDate(targetYear, mm, dd)) {
        const cal = { y: targetYear, m: mm, d: dd };
        return makeHit(cal, cal, `${targetYear}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`, m1[0]);
      }
    }
    return null;
  }

  // 3. Explicit year-month or month early/mid/late: 2026年12月 / 12月初 / 12月中旬 / 12月底
  m1 = /(?:((?:19|20)\d{2})年)?(\d{1,2})月(初|上旬|中旬|底|末|下旬)?/.exec(raw);
  if (m1 && (m1[1] || m1[3])) {
    const mm = Number(m1[2]);
    if (mm >= 1 && mm <= 12) {
      let targetYear = m1[1] ? Number(m1[1]) : today.y;
      const lastDay = daysInMonth(targetYear, mm);
      let d1 = 1, d2 = lastDay;
      if (m1[3] === "初" || m1[3] === "上旬") { d1 = 1; d2 = 10; }
      else if (m1[3] === "中旬") { d1 = 11; d2 = 20; }
      else if (m1[3] === "底" || m1[3] === "末" || m1[3] === "下旬") { d1 = 21; d2 = lastDay; }
      const startCal = { y: targetYear, m: mm, d: d1 };
      if (!m1[1] && cmpLocalDate(startCal, shiftLocalDate(today.y, today.m, today.d, 30)) > 0) {
        targetYear -= 1;
      }
      const adjLast = daysInMonth(targetYear, mm);
      const adjD2 = Math.min(d2, adjLast);
      return makeHit({ y: targetYear, m: mm, d: d1 }, { y: targetYear, m: mm, d: adjD2 }, m1[0], m1[0]);
    }
    return null;
  }

  // 4. Relative Chinese/English day, week, month cues (all via DST-safe local calendar arithmetic)
  if ((m1 = /(?:大前天)/.exec(raw))) {
    const cal = shiftLocalDate(today.y, today.m, today.d, -3);
    return makeHit(cal, cal, "大前天", m1[0]);
  }
  if ((m1 = /(?:前天|前日|\bday before yesterday\b)/i.exec(raw))) {
    const cal = shiftLocalDate(today.y, today.m, today.d, -2);
    return makeHit(cal, cal, "前天", m1[0]);
  }
  if ((m1 = /(?:昨天|昨日|昨晚|昨夜|\byesterday\b|\blast night\b)/i.exec(raw))) {
    const cal = shiftLocalDate(today.y, today.m, today.d, -1);
    return makeHit(cal, cal, "昨天", m1[0]);
  }
  if ((m1 = /(?:今天|今日|今早|今晚|\btoday\b)/i.exec(raw))) {
    if (!TODAY_RETRO_CUE.test(raw)) return null;
    return makeHit(today, today, "今天", m1[0]);
  }
  if ((m1 = /(?:最近|近|这)(\d{1,2}|[一二两三四五六七八九十]{1,2})天/.exec(raw)) ||
      (m1 = /\b(?:past|last)\s+(\d{1,2})\s+days?\b/i.exec(raw))) {
    const n = parseSmallInt(m1[1]);
    if (Number.isInteger(n) && n >= 1 && n <= 90) {
      return makeHit(shiftLocalDate(today.y, today.m, today.d, -(n - 1)), today, `最近${n}天`, m1[0]);
    }
  }
  if ((m1 = /(\d{1,2}|[一二两三四五六七八九十]{1,2})天前/.exec(raw)) ||
      (m1 = /\b(\d{1,2})\s+days?\s+ago\b/i.exec(raw))) {
    const n = parseSmallInt(m1[1]);
    if (Number.isInteger(n) && n >= 1 && n <= 90) {
      // ±1 local day buffer around N days ago so midnight drift does not miss the memory.
      const startCal = shiftLocalDate(today.y, today.m, today.d, -(n + 1));
      const endCal = shiftLocalDate(today.y, today.m, today.d, -Math.max(0, n - 1));
      return makeHit(startCal, endCal, `${n}天前`, m1[0]);
    }
  }
  if ((m1 = /(?:前几天|这几天|近几天|\b(?:few|couple of)\s+days?\s+ago\b)/i.exec(raw))) {
    return makeHit(shiftLocalDate(today.y, today.m, today.d, -5), today, "前几天", m1[0]);
  }

  // Monday-based weekday index (1=Mon .. 7=Sun)
  const weekday = nowDate.getDay() === 0 ? 7 : nowDate.getDay();
  const thisMon = shiftLocalDate(today.y, today.m, today.d, -(weekday - 1));

  if ((m1 = /(?:上周|上个?星期|上礼拜)([一二三四五六日天])/.exec(raw))) {
    const targetWd = CN_WEEKDAYS[m1[1]];
    if (targetWd) {
      const targetCal = shiftLocalDate(thisMon.y, thisMon.m, thisMon.d, -(8 - targetWd));
      return makeHit(targetCal, targetCal, m1[0], m1[0]);
    }
  }
  if ((m1 = /(?:上周|上个?星期|上礼拜|\blast week\b)/i.exec(raw))) {
    const lastMon = shiftLocalDate(thisMon.y, thisMon.m, thisMon.d, -7);
    const lastSun = shiftLocalDate(thisMon.y, thisMon.m, thisMon.d, -1);
    return makeHit(lastMon, lastSun, "上周", m1[0]);
  }
  if ((m1 = /(?:本周|这周|这个?星期|这礼拜|\bthis week\b)/i.exec(raw))) {
    return makeHit(thisMon, today, "本周", m1[0]);
  }
  if ((m1 = /(?:上个月|上月|\blast month\b)/i.exec(raw))) {
    const prevY = today.m === 1 ? today.y - 1 : today.y;
    const prevM = today.m === 1 ? 12 : today.m - 1;
    return makeHit({ y: prevY, m: prevM, d: 1 }, { y: prevY, m: prevM, d: daysInMonth(prevY, prevM) }, "上个月", m1[0]);
  }
  if ((m1 = /(?:本月|这个月|\bthis month\b)/i.exec(raw))) {
    return makeHit({ y: today.y, m: today.m, d: 1 }, today, "本月", m1[0]);
  }

  return null;
}

/**
 * Unconditionally verify that a row is safe for retrospective date-bucket recall:
 * - active lifecycle & non-intimate (cannot be bypassed by intimateGuardEnabled: false)
 * - not quarantined
 * - honors validity/supersedes boundaries even if a caller passes a minimal scope
 */
export function isDateRecallSafeRow(row, cfg, { ts = clock(), includeExpired = false, includeHistorical = false, includeSuperseded = false } = {}) {
  if (!row || row.lifecycle_state !== "active") return false;
  if (row.layer === "intimate") return false;
  const safeCfg = cfg && typeof cfg === "object" ? cfg : {};
  const quarantined = Array.isArray(safeCfg.quarantinedSessions) ? safeCfg.quarantinedSessions : [];
  if (isSessionQuarantined(row.session_id, quarantined)) return false;
  // Non-bypassable intimate check (patterns, tags, extra.intimate) regardless of intimateGuardEnabled.
  if (isIntimateProtectedRow(row, { ...safeCfg, intimateGuardEnabled: true })) return false;
  if (!includeHistorical) {
    if (row.valid_from != null && Number.isFinite(Number(row.valid_from)) && Number(row.valid_from) > ts) return false;
    if (!includeExpired && row.valid_until != null && Number.isFinite(Number(row.valid_until)) && Number(row.valid_until) <= ts) {
      return false;
    }
    if (!includeSuperseded && row.superseded_by && (row.valid_until == null || Number(row.valid_until) <= ts)) {
      return false;
    }
  }
  return true;
}

/**
 * Retrieve active memories whose created_at falls within a parsed temporal window.
 * Enforces non-bypassable privacy/validity guards and locks to project when project is provided.
 */
export function recallByTimeWindow(
  retrieval,
  cue,
  {
    scope,
    project = "",
    strictProject = false,
    limit = 16,
    ts = clock(),
    cfg = {},
    includeExpired = false,
    includeHistorical = false,
    includeSuperseded = false,
  } = {}
) {
  if (!cue || !retrieval?.db) return [];
  const cap = Math.max(1, Math.min(32, Number(limit) || 16));
  const safeCfg = cfg && typeof cfg === "object" ? cfg : {};
  const projectName = typeof project === "string" ? project.trim() : "";
  const residualTerms = cue.residualQuery ? extractQueryTerms(cue.residualQuery) : [];
  const scopeSql = typeof scope?.sql === "string" ? scope.sql : "";
  const scopeArgs = Array.isArray(scope?.args) ? scope.args : [];

  const sql = `
    SELECT n.* FROM nodes n
    WHERE n.lifecycle_state = 'active'
      AND n.layer != 'intimate'
      AND n.created_at >= ? AND n.created_at <= ?${scopeSql}
    ORDER BY n.importance DESC, n.created_at DESC
    LIMIT ?
  `;
  let rows = [];
  try {
    rows = retrieval.db.prepare(sql).all(cue.startSec, cue.endSec, ...scopeArgs, Math.min(96, cap * 4));
  } catch {
    return [];
  }

  const out = [];
  for (const row of rows) {
    // Enforce project isolation whenever a project context is supplied,
    // preventing pure-date queries from leaking records across projects.
    if ((projectName || strictProject) && projectName && !isProjectMatch(row, projectName)) continue;
    if (!isDateRecallSafeRow(row, safeCfg, { ts, includeExpired, includeHistorical, includeSuperseded })) continue;

    const hay = `${row.title || ""}\n${row.abstract || ""}\n${row.body || ""}`.toLowerCase();
    let matchedCount = 0;
    for (const term of residualTerms) {
      if (hay.includes(term.toLowerCase())) matchedCount += 1;
    }
    // When the user supplied specific topic terms (e.g. "昨天聊的战地配置"),
    // require at least one topic match so unrelated same-day notes aren't injected.
    if (residualTerms.length > 0 && matchedCount === 0) continue;

    const termCoverage = residualTerms.length > 0 ? matchedCount / residualTerms.length : 1;
    const projMatch = Boolean(projectName && isProjectMatch(row, projectName));
    const importance = Number(row.importance || 0.5);
    const spanLen = Math.max(1, cue.endSec - cue.startSec);
    const recencyInWindow = Math.max(0, Math.min(1, (Number(row.created_at || 0) - cue.startSec) / spanLen));
    const baseScore = residualTerms.length > 0 ? 2.4 + 2.0 * termCoverage : 2.35;
    const score = Number(
      (baseScore * (0.7 + 0.45 * importance) * (projMatch ? 1.25 : 1.0) * (0.92 + 0.12 * recencyInWindow)).toFixed(4)
    );

    const summary = retrieval.formatNodeSummary(row, ts);
    out.push({
      ...summary,
      body: row.body,
      projectMatch: projMatch,
      termCoverage,
      score,
      temporalMatch: {
        label: cue.label,
        date: formatLocalDateStamp(row.created_at),
      },
    });
  }

  out.sort((a, b) => b.score - a.score || (b.created_at || 0) - (a.created_at || 0));
  return out.slice(0, cap);
}
