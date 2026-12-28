// Local, zero-dependency date stamp formatting and natural temporal cue recall.
// Helps surface memories by "yesterday / last week / Dec 20" even when those
// relative words never appeared verbatim in the stored Markdown note.
import { isProjectMatch, nowSec as clock } from "./engine-utils.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { detectPollution, isSessionQuarantined, matchesIgnoreTemplate } from "./pollution-guard.mjs";
import { extractQueryTerms, recallMatcher, recallTerms } from "./tokenizer.mjs";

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
  return new Date(cal.y, cal.m - 1, cal.d, 23, 59, 59, 999).getTime() / 1000;
}

function parseSmallInt(raw) {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw in CN_DIGITS) return CN_DIGITS[raw];
  if (raw.length === 2 && raw[0] === "十" && raw[1] in CN_DIGITS) return 10 + CN_DIGITS[raw[1]];
  if (raw.length === 2 && raw[1] === "十" && raw[0] in CN_DIGITS) return CN_DIGITS[raw[0]] * 10;
  return NaN;
}

// Strip complete English words. Single letters such as "i" or "a" must
// never disappear from inside a name, a product or a technical identifier.
const CN_CHAT = /(?:我们|咱们|你们|跟你|跟我|对你|对我|刚才|之前|以前|那天|当时|那个|这个|事情|件事|事儿|东西|记忆|记录|内容|讨论过?|聊天记录|对话记录|聊[过了的到]|说[过了的]|提[过了的到]|谈[过了的]|写[过了]|干了|做了|改了|定下|定的|发生|什么|哪些|怎么|一下|帮我|给我|看看|查查|找找|回忆|想起|记得|还记得|是不是|有没有|有关|关于|来着|聊些什么|说些什么)/gu;
const EN_CHAT = /\b(?:what|which|when|where|how|can|could|please|do|did|was|were|had|have|we|our|my|us|me|i|you|talk(?:ed)?|chat(?:ted)?|discuss(?:ed)?|mention(?:ed)?|tell|told|spoke|concerning|regarding|say|said|about|remember|recall|from|on|in|the|a|an|of|to|for|with|that|this|anything|something|happen(?:ed)?)\b/giu;
// Bind the date to the act of speaking or recording. A note about an
// exhibition on May 15 may have been written weeks later. Third-party events,
// ordinary dated prose, and questions about the event stay searchable.
function asksForRecords(text, stamp, residual) {
  // A plan may have been written long before the day it concerns.
  // English function words can leave an empty residual even for a task.
  if (
    /\b(?:what|which|when|how)\b.{0,32}\b(?:do|will|must|should|can|could|would)\s+(?:i|we)\s+(?:(?:still|actually|really)\s+)?(?:have|need|want|do|go|plan|prepare|bring|finish)\b/iu.test(
      text
    ) &&
    !/\b(?:mention|say|tell|discuss|talk|chat|conversation|notes?|records?)\b/iu.test(text)
  )
    return false;
  if (!residual) return true;
  const pos = text.indexOf(stamp);
  const left = text.slice(0, pos).trim();
  const right = text.slice(pos + stamp.length).trim();
  // In "I mentioned that I moved two weeks ago" the date can modify
  // the move. Keep the date soft unless it modifies the act of mentioning.
  if (
    /\b(?:mentioned|told (?:you|me)|talked about|said|wrote about|discussed)\s+(?:that\b|[a-z]+ing\b|(?:my |our )?.{8,})/iu.test(
      left
    ) &&
    !/^(?:what|when|which|where|how|did|do|could|can|please)\b/iu.test(text) &&
    !/\b(?:conversation|notes?|chat history|discussion)\s+(?:from|on)\s*$/iu.test(left)
  )
    return false;
  if (
    /(?:我|你|我们|咱们)(?:提过|说过|写过|提到|说了)(?:我|你|我们|他|她|有|在|要|将|那个|的是)|(?:说过|提到|谈到|聊过).{2,16}(?:在|是)$/u.test(
      left
    )
  )
    return false;
  if (
    /\b(?:i|we|you)\s+(?:(?:just|last|previously|originally|had|ever)\s+)?(?:discuss(?:ed)?|say|said|tell|told|spoke|mention(?:ed)?|write|wrote|talk(?:ed)?|chat(?:ted)?|decide[ds]?)\b|\b(?:(?:our|my|your) (?:notes?|conversation|discussion)|chat history|look up (?:my )?notes?)\b/iu.test(
      text
    )
  )
    return true;
  if (
    /(?:聊天记录|对话记录|咱们|我们|我|你)(?:当时|之前|还|也|都|一起|有|跟你|和你|跟我|和我){0,3}(?:聊|说过|说了|说的|提过|提到|谈过|讨论|讲过|写过|定的|决定了)/u.test(
      text
    )
  )
    return true;
  // Only treat a subject omitted next to the date as "us" if it is
  // genuinely omitted. Do not interpret a different person's report as ours.
  // A date adjacent to "I chose" can anchor the act of choosing. Leave
  // dates attached to the object ("the trip on Friday") as event hints.
  if (/(?:哪一?[个款项件种]|第几|什么|改口|改主意)|\b(?:which|what|did i change)\b/iu.test(text)) {
    if (
      (!left || /(?:^|记得|回忆|问|看看|想想)(?:我|我们|咱们)(?:在)?$/u.test(left)) &&
      /^(?:[，,:：]\s*)?(?:我|我们|咱们)?(?:当时|最后|最终|到底|后来){0,2}(?:选择?[了的过]|挑[了的]|改选|改成|换成|改主意|改口)/u.test(
        right
      )
    )
      return true;
    if (
      /^(?:(?:what|which)\b.{0,60}\bdid (?:i|we) (?:finally )?(?:pick|choose|select|switch to|settle on|go with)\b|did i change my mind\b)/iu.test(
        left
      ) &&
      !/\b(?:(?:for|about|during|at)\s*|(?:trip|flight|event|visit|meeting|wedding|concert|game|show|appointment|party)\s+(?:on|in|of))\s*$/iu.test(
        left
      ) &&
      !right.replace(/[?.!,\s]/g, "")
    )
      return true;
    if (
      !left &&
      /^[, ]*(?:which|what)\b.{0,60}\bdid (?:i|we) (?:finally )?(?:pick|choose|select|switch to|go with)\b/iu.test(right)
    )
      return true;
  }
  if (!left || /(?:我们|咱们|你|我|查一下|找一下|帮我查|回顾|记得|看看|找找|查查)(?:在|关于)?$/u.test(left)) {
    if (
      /^(?:[，,:：]\s*)?(?:的|关于.{1,28}的|我|你|咱们|我们|还|有|都|一起|跟我|跟你){0,4}(?:聊(?:天|过|了|的|到)|说[过了的]|提[过了到的]|谈[过了的]|讨论|回顾|笔记|记录|对话|讲过|写过|定[的了]|决定了)/u.test(
        right
      )
    )
      return true;
    if (/(?:查一下|找一下|帮我查|回顾|看看|找找|查查)$/u.test(left)) return true;
  }
  if (/(?:我们|咱们|你|我)(?:之前|还|都|有|一起)?(?:聊过|讨论过|提过|提到|说过|记下)(?:在|的)?$/u.test(left)) return true;
  // Compact lookups such as "上周的配置" or "2026-04-01 packing list".
  return (
    !left &&
    /^(?:的|[ :：])/.test(text.slice(stamp.length)) &&
    right.length <= 40 &&
    !/[。！，,?.？]|(?:什么|哪些|哪[个天]|谁|如何|怎么|了|是否|多少|吗|几[个次天])|\b(?:the|was|were|to|my|for|had|at|i|we|he|she|they|an?|is|in|of|on|has|have|that|did|this|it)\b/iu.test(
      right
    ) &&
    right.split(/\s+/).length <= 4
  );
}

const ASK_LOG =
  /(?:聊(?:[过了的到]|天记录)|说过|说了|说的|提过|提到|谈过|讨论|回顾|回忆|复盘|笔记|记录|对话|讲过|记得|记下|查一下|找一下|写过|定的|决定了)|\b(?:we|you|i)\b.{0,30}\b(?:discuss(?:ed)?|say|said|tell|told|spoke|mention(?:ed)?|write|wrote|talk(?:ed)?|chat(?:ted)?|decide[ds]?)\b|\b(?:notes?|conversation|discussion|chat history)\s+(?:on|from|about)\b/iu;

// High-frequency "今天 / today" requires an explicit retrospective or lookup cue
// so casual chat like "今天天气不错" never pulls unrelated same-day notes.
const TODAY_RETRO_CUE =
  /(?:聊过|聊了|聊的|说过|说了|说的|提过|提了|提的|谈过|谈了|写过|写了|干了|做了|改了|定下|定的|发生|记得|想起|回忆|查一下|查查|找找|之前|刚才|什么|啥|哪些|那个|方案|配置|规则|决定|\b(?:what|did|talk|talked|discuss|discussed|say|said|remember|earlier|recall)\b)/i;

function buildResidualQuery(fullText, matchedSpan) {
  return fullText
    .replace(matchedSpan, " ")
    .replace(CN_CHAT, " ")
    .replace(EN_CHAT, " ")
    .replace(/[\s\u3000，。！？、；：""''（）【】《》,.!?;:()[\]{}<>"'`~～-]+/g, " ")
    .split(" ")
    .map((x) => x.replace(/^[的了啥吗呢呀啊吧你我都在还有请和与]+|[的了啥吗呢呀啊吧]+$/gu, ""))
    .filter((x) => x && !/^(?:聊|说|事|提|谈|过|你|我|里|谁|哪天|哪些|几个|是|查|下)$/u.test(x))
    .join(" ");
}

// "Which one did I choose for the lamp we discussed yesterday?" The
// choice itself may be stored one turn later and contain no word for lamp.
function choiceSubject(text) {
  if (!/(?:选|决定|定了|买了|挑了|改成|换成|改主意|改口)|\b(?:pick|choos|chose|decid|select|switch|chang)/iu.test(text))
    return;
  const subject = text
    .replace(
      /(?:和你|跟你|跟我|给你|咱们|后来|最后|最终|到底|其中|我|还|当时|来着|怎么|选[了的择过]?|决定|定了|买了|挑了|改成|换成|改主意|改口|那[个款件]|哪一?[个款项种件]|第几[个项种款]|话题|情况|分别|有没有|了吗|如何)/gu,
      " "
    )
    .replace(
      /\b(?:pick(?:ed|ing)?|my|which|choos(?:e|ing)|chose|decide[ds]?|decision|choice|select(?:ed)?|switch(?:ed)?|change[ds]?|end(?:ed)? up|settle[ds]?|conversation|discussion|options?|one|last|eventually|ultimately|finally|mind|go with|went with)\b/giu,
      " "
    )
    .split(/\s+/u)
    .map((t) => t.replace(/^[的了就还是哪]{1,4}|[的了还是吗呢]+$/gu, ""))
    .filter(Boolean)
    .join(" ");
  if (subject.length >= 2) return subject;
}

const PARTS = [
  [/^(凌晨|dawn\b)/iu, 0, 5],
  [/^(早晨|上午|早上|清晨|今早|昨早|morning\b)/iu, 5, 12],
  [/^(中午|午间|noon\b)/iu, 11, 14],
  [/^(下午|午后|afternoon\b)/iu, 12, 18],
  [/^(傍晚|晚上|晚间|昨晚|昨夜|今晚|evening\b|night\b|last night\b)/iu, 18, 24],
];
function localPart(raw, matched) {
  const after = raw.slice(raw.indexOf(matched) + matched.length).replace(/^\s*(?:的|in the )?\s*/i, "");
  for (const [pat, start, end] of PARTS) {
    const whole = pat.exec(matched);
    const part = whole || pat.exec(after);
    if (part)
      return {
        start,
        end,
        span: whole
          ? matched
          : raw.slice(raw.indexOf(matched), raw.indexOf(part[0], raw.indexOf(matched) + matched.length) + part[0].length),
      };
  }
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
  // When the user says "Today I told you about yesterday's train",
  // today's note and the event have different dates. Bind the conversation
  // verb to its preceding date, not to whichever regex happens to run first.
  const action =
    /(?:讨论|说[过了的]|提[过了到的]|聊[了过到的]|记录[过了的]|谈[过了到的])|\b(?:we|i|you)\s+(?:mentioned|told|discussed|talked|spoke|said|wrote)\b/iu.exec(
      raw
    );
  if (action?.index) {
    const before = raw.slice(0, action.index + action[0].length);
    const after = raw.slice(before.length);
    if (
      /(?:前天|昨天|今天|昨晚|今早|本周|上周|周末|这个月|上个月|\d{1,2}[月日号]|20\d\d[-/]|(?:last |this )?(?:yesterday|today|saturday|sunday|week|month|night)|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? +\d)/iu.test(
        after
      )
    ) {
      const prefix = parseSingleCue(before, nowSec);
      if (
        prefix?.recordWindow &&
        !/(?:又|还|再次|也|另外|再|分别)(?:提|聊|谈|说|讨论)|\b(?:compare|as well|again)\b/iu.test(after)
      ) {
        const secondary = parseSingleCue(after, nowSec);
        const body = secondary && secondary.matched !== prefix.matched ? raw.replace(secondary.matched, " ") : raw;
        const residual = buildResidualQuery(body, prefix.matched);
        const subject = choiceSubject(residual);
        return { ...prefix, residualQuery: subject || residual, ...(subject ? { choice: true } : {}) };
      }
    }
  }
  return parseSingleCue(raw, nowSec);
}

function parseSingleCue(query, nowSec) {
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
    const part=cmpLocalDate(startCal,endCal)===0 ? localPart(raw,matched) : null;
    const {y,m,d}=startCal;
    const startSec = part ? new Date(y,m-1,d,part.start).getTime()/1000 : startOfLocalDay(startCal);
    const rawEndSec = part ? new Date(y,m-1,d,part.end).getTime()/1000-0.001 : endOfLocalDay(clampedEnd);
    const endSec = Math.min(rawEndSec,now);
    if(part) label=matched=part.span;
    const residualQuery=buildResidualQuery(raw,matched);
    // A date of conversation is a constraint. A date mentioned inside a
    // question about an event is only a hint: it might be recorded later.
    const recordWindow = asksForRecords(raw, matched, residualQuery);
    const subject=recordWindow && choiceSubject(residualQuery);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec > endSec) return null;
    return {
      startSec,
      endSec,
      label,
      matched,
      residualQuery:subject || residualQuery, recordWindow, ...(subject ? {choice:true} : {}),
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

  // English calendar references. Keep short month words out of prose unless
  // they occur with a day number. An explicit future year is never rolled back.
  const english=/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+((?:19|20)\d{2}))?\b/i.exec(raw);
  if (english) {
    const m=1+"jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(english[1].slice(0,3).toLowerCase());
    const cal={y:Number(english[3]||today.y),m,d:Number(english[2])};
    if (!english[3] && cmpLocalDate(cal,shiftLocalDate(today.y,today.m,today.d,30))>0) cal.y--;
    return validCalendarDate(cal.y,cal.m,cal.d) ? makeHit(cal,cal,english[0],english[0]) : null;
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
  if ((m1 = /(?:昨天|昨日|昨晚|昨夜|昨早|\byesterday\b|\blast night\b)/i.exec(raw))) {
    const cal = shiftLocalDate(today.y, today.m, today.d, -1);
    return makeHit(cal, cal, "昨天", m1[0]);
  }
  if ((m1 = /(?:今天|今日|今早|今晚|\btoday\b)/i.exec(raw))) {
    if (!TODAY_RETRO_CUE.test(raw) && !ASK_LOG.test(raw)) return null;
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
      if (ASK_LOG.test(raw)) {
        const cal=shiftLocalDate(today.y,today.m,today.d,-n);
        return makeHit(cal,cal,`${n}天前`,m1[0]);
      }
      const startCal = shiftLocalDate(today.y, today.m, today.d, -(n + 1));
      const endCal = shiftLocalDate(today.y, today.m, today.d, -Math.max(0, n - 1));
      return makeHit(startCal, endCal, `${n}天前`, m1[0]);
    }
  }
  if ((m1=/(?:^|[^\d一二三四五六七八九十])((?:\d{1,2}|[一二两三四五六七八九十]{1,2})(?:个)?(?:周|星期|月)前)/u.exec(raw)) ||
      (m1=/\b((?:\d{1,2}|one|two|three)\s+(?:weeks?|months?)\s+ago)\b/iu.exec(raw))) {
    const span=m1[1];
    const amount=span.match(/^(?:[a-z]+|\d+|[一二两三四五六七八九十]+)/iu)[0];
    const n=({one:1,two:2,three:3})[amount.toLowerCase()]||parseSmallInt(amount);
    if (n>=1 && n<=24 && ASK_LOG.test(raw)) {
      if (/月|month/iu.test(span)) {
        const d=new Date(today.y,today.m-1-n,1,12);
        const y=d.getFullYear(),m=d.getMonth()+1;
        return makeHit({y,m,d:1},{y,m,d:daysInMonth(y,m)},span,span);
      }
      const monday=shiftLocalDate(today.y,today.m,today.d,1-(nowDate.getDay()||7)-7*n);
      return makeHit(monday,shiftLocalDate(monday.y,monday.m,monday.d,6),span,span);
    }
  }
  if ((m1 = /(?:前几天|这几天|近几天|\b(?:few|couple of)\s+days?\s+ago\b)/i.exec(raw))) {
    return makeHit(shiftLocalDate(today.y, today.m, today.d, -5), today, "前几天", m1[0]);
  }

  // Monday-based weekday index (1=Mon .. 7=Sun)
  const weekday = nowDate.getDay() === 0 ? 7 : nowDate.getDay();
  const thisMon = shiftLocalDate(today.y, today.m, today.d, -(weekday - 1));

  if ((m1=/(上上?(?:个?星期|个?周|礼拜))([一二三四五六日天])|(?:本周|这周|这个?星期)([一二三四五六日天])|\b(last|this)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(raw))) {
    const wd=CN_WEEKDAYS[m1[2]||m1[3]]||"monday tuesday wednesday thursday friday saturday sunday".split(" ").indexOf(m1[5].toLowerCase())+1;
    const weeks=m1[1]?.startsWith("上上")?2:m1[2]||m1[4]?.toLowerCase()==="last"?1:0;
    const cal=shiftLocalDate(thisMon.y,thisMon.m,thisMon.d,wd-1-7*weeks);
    return makeHit(cal,cal,m1[0],m1[0]);
  }
  if ((m1=/(上上?个?周末)|\b(?:last|past) weekend\b/i.exec(raw))) {
    const back=m1[0].startsWith("上上")?14:7;
    return makeHit(shiftLocalDate(today.y,today.m,today.d,6-weekday-back),
      shiftLocalDate(today.y,today.m,today.d,7-weekday-back),m1[0],m1[0]);
  }
  if ((m1=/上上(?:周|个?星期|礼拜)/.exec(raw))) {
    return makeHit(shiftLocalDate(thisMon.y,thisMon.m,thisMon.d,-14),shiftLocalDate(thisMon.y,thisMon.m,thisMon.d,-8),m1[0],m1[0]);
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
  const residualTerms = extractQueryTerms(cue.residualQuery, { maxTerms: 16 }).filter(
    (t) => t.length >= 2 || /^[a-z0-9]$/.test(t)
  );
  // Keep full word boundaries in English, with the normal inflection rules.
  const terms = recallTerms("what " + cue.residualQuery.toLowerCase(), residualTerms);
  if (cue.residualQuery && !terms.length) return [];
  const scopeSql = typeof scope?.sql === "string" ? scope.sql : "";
  const scopeArgs = Array.isArray(scope?.args) ? scope.args : [];

  const within = `n.lifecycle_state='active' AND n.layer!='intimate'
    AND n.created_at>=? AND n.created_at<=?${scopeSql}`;
  const args = [cue.startSec, Math.min(cue.endSec, ts), ...scopeArgs];
  // For a dense day, importance-only preselection can hide the sole topic
  // mention. Start with the postings *inside* the window. Spend at most
  // 96 candidate rows across both paths, including the time-index fallback.
  const db = retrieval.db;
  const rows = [];
  const withinTime = "created_at>=? AND created_at<=?";
  // The LIMIT on the *outer* join alone would still walk every posting
  // when the whole project or date was absent. Bound index keys separately
  // from full records. Calendar order remains authoritative after rebuild.
  const idsInTime = `SELECT rowid AS key FROM nodes
    WHERE ${withinTime} ORDER BY created_at DESC LIMIT 256`;
  const calendar = db.prepare(`WITH recent AS MATERIALIZED (${idsInTime})
    SELECT n.rowid AS k FROM recent r CROSS JOIN nodes n ON n.rowid=r.key
    WHERE ${within} LIMIT 96`);
  const first = calendar.all(...args.slice(0, 2), ...args);
  if (!first.length && !db.prepare("SELECT 1 FROM nodes WHERE " + withinTime + " LIMIT 1").get(...args.slice(0, 2)))
    return [];
  if (terms.length) {
    const fts = terms.slice(0, 12).map((x) => x.fts);
    const postings = db.prepare(`WITH matches AS MATERIALIZED
        (SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid DESC LIMIT 256)
      SELECT n.* FROM matches m CROSS JOIN nodes n ON n.id=m.id
      WHERE ${within} LIMIT 64`);
    try {
      // Prefer specific terms; keep the OR query for partial matches.
      if (fts.length > 1) rows.push(...postings.all(fts.join(" AND "), ...args));
      if (!rows.length) rows.push(...postings.all(fts.join(" OR "), ...args));
    } catch {
      /* The date index still works when postings are unavailable. */
    }
  }
  const keys = first.slice(0, 96 - rows.length).map((r) => r.k);
  if (keys.length) {
    const latest = db
      .prepare(
        `WITH wanted(k) AS (VALUES ${keys.map(() => "(?)").join(",")})
      SELECT n.* FROM wanted w CROSS JOIN nodes n ON n.rowid=w.k
      WHERE ${within} ORDER BY n.created_at DESC`
      )
      .all(...keys, ...args);
    const seen = new Set(rows.map((x) => x.id));
    for (const item of latest) if (!seen.has(item.id)) rows.push(item);
  }

  const out = [];
  for (const row of rows) {
    // Enforce project isolation whenever a project context is supplied,
    // preventing pure-date queries from leaking records across projects.
    if ((projectName || strictProject) && projectName && !isProjectMatch(row, projectName)) continue;
    if (!isDateRecallSafeRow(row, safeCfg, { ts, includeExpired, includeHistorical, includeSuperseded })) continue;

    const title = row.title || "",
      body = row.body || "";
    if (
      row.verification_state === "doubted" ||
      detectPollution(body, { title }).polluted ||
      matchesIgnoreTemplate(body, safeCfg.ingestIgnoreTemplates).matched
    )
      continue;
    const hay = recallMatcher(`${title}\n${row.abstract || ""}\n${body}`);
    const hits = terms.filter((t) => hay.has(t));
    const termCoverage = terms.length ? hits.length / terms.length : 1;
    if (terms.length && !hits.length) continue;
    // A shared fragment of a specific compound is insufficient to put an
    // unrelated record back into the conversation.
    if (cue.recordWindow && termCoverage < 0.4) continue;
    const projMatch = Boolean(projectName && isProjectMatch(row, projectName));
    const importance = Number(row.importance || 0.5);
    const spanLen = Math.max(1, cue.endSec - cue.startSec);
    const recencyInWindow = Math.max(0, Math.min(1, (Number(row.created_at || 0) - cue.startSec) / spanLen));
    const baseScore = residualTerms.length > 0 ? 2.4 + 2.0 * termCoverage : 2.35;
    const score = Number(
      (baseScore * (0.7 + 0.45 * importance) * (projMatch ? 1.25 : 1.0) * (0.92 + 0.12 * recencyInWindow)).toFixed(4)
    );

    out.push({
      row,
      projectMatch: projMatch,
      termCoverage,
      score,
      temporalMatch: {
        label: cue.label,
        date: formatLocalDateStamp(row.created_at),
      },
    });
  }

  out.sort((a, b) => b.termCoverage - a.termCoverage || b.score - a.score || b.row.created_at - a.row.created_at);
  return out.slice(0, cap).map(({ row, ...info }) => ({
    ...retrieval.formatNodeSummary(row, ts),
    body: row.body,
    ...info,
  }));
}
