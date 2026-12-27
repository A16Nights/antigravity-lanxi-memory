import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { redactSecrets } from "./ai-client.mjs";
import { memoryProject, nowSec as clock } from "./engine-utils.mjs";
import { detectIntimateContent, isIntimateProtectedRow } from "./intimate-guard.mjs";
import { detectPollution, isSessionQuarantined, matchesIgnoreTemplate, sanitizeIngestSnippet } from "./pollution-guard.mjs";
import { sanitizeUntrustedContext } from "./kv-inject.mjs";

const HEADER = "【近期其他会话动态（切窗速览，仅作只读背景；如需详情请调 cg_recall）】";
const filePath = dir => path.join(dir, "cross-session-pulse.json");
const asStr = value => (typeof value === "string" ? value : "");
const cleanId = value => {
  const raw = asStr(value);
  const well = typeof raw.toWellFormed === "function" ? raw.toWellFormed() : raw;
  return well.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 160);
};
const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
};
const safeClip = (text, n) => {
  const raw = asStr(text);
  const s = typeof raw.toWellFormed === "function" ? raw.toWellFormed() : raw;
  const limit = Math.max(0, Math.floor(Number(n) || 0));
  if (s.length <= limit) return s;
  return s
    .slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/, "")
    .replace(/&(?:[a-z]+|#\d+|#x[0-9a-f]+)?$/i, "");
};
const clean = (text, n) => safeClip(redactSecrets(asStr(text)).replace(/\s+/g, " ").trim(), n);

function readState(dir) {
  try {
    const state = JSON.parse(fs.readFileSync(filePath(dir), "utf8"));
    if (state && state.version === 1 && Array.isArray(state.sessions)) return state;
  } catch {}
  return { version: 1, lastActiveConvId: "", lastActiveAt: 0, sessions: [] };
}

function mergeStates(disk, next) {
  const byId = new Map();
  for (const s of [...(disk.sessions || []), ...(next.sessions || [])]) {
    if (!s || typeof s.convId !== "string" || !s.convId) continue;
    const prev = byId.get(s.convId);
    if (!prev || Number(s.updatedAt || 0) >= Number(prev.updatedAt || 0)) {
      byId.set(s.convId, s);
    }
  }
  const sessions = [...byId.values()]
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
    .slice(0, 12);
  const useNextCursor =
    Boolean(next.lastActiveConvId) &&
    Number(next.lastActiveAt || 0) >= Number(disk.lastActiveAt || 0);
  return {
    version: 1,
    lastActiveConvId: useNextCursor ? next.lastActiveConvId : (disk.lastActiveConvId || next.lastActiveConvId || ""),
    lastActiveAt: useNextCursor ? Number(next.lastActiveAt || 0) : Number(disk.lastActiveAt || next.lastActiveAt || 0),
    sessions,
  };
}

function saveState(dir, nextState) {
  const file = filePath(dir);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const merged = mergeStates(readState(dir), nextState);
    const payload = JSON.stringify(merged);
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    let renamed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmp, file);
        renamed = true;
        break;
      } catch (err) {
        if (!["EPERM", "EBUSY", "EACCES"].includes(err?.code)) break;
      }
    }
    if (!renamed) {
      fs.writeFileSync(file, payload, { mode: 0o600 });
      try { fs.unlinkSync(tmp); } catch {}
    }
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

export function hasCrossSessionReference(userText) {
  return /(?:刚才在?)?(?:另|其他|别的|上)(?:一个|一|个)?(?:会话|窗口|聊天|那边)|前[面边]那个(?:会话|窗口)|刚[才刚].{0,8}[聊说提].{0,10}(?:方案|思路|办法|东西|机制|配置|代码|功能|bug)|搬到这边|用到这边|移植过来|\b(?:other|another|previous)\s+(?:session|chat|window)\b/i.test(asStr(userText));
}

function blocked(cfg, id, ...parts) {
  const safeCfg = cfg && typeof cfg === "object" ? cfg : {};
  if (!id || id === "default" || isSessionQuarantined(id, safeCfg.quarantinedSessions)) return true;
  // Cross-session pulse enforces non-bypassable intimate isolation whenever intimate patterns exist,
  // plus template and pollution guards.
  return parts.some(raw => {
    const text = asStr(raw);
    if (!text) return false;
    if (safeCfg.intimateFeatureEnabled === true && detectIntimateContent(text, safeCfg.intimatePatterns).matched) {
      return true;
    }
    if (safeCfg.ingestTemplateFilterEnabled !== false && matchesIgnoreTemplate(text, safeCfg.ingestIgnoreTemplates).matched) {
      return true;
    }
    if (safeCfg.pollutionGuardEnabled !== false && detectPollution(text).polluted) {
      return true;
    }
    return false;
  });
}

export function recordSessionPulse(dataDir, cfg, { convId, project, userText, assistantText, nowSec = clock() } = {}) {
  try {
    const safeCfg = cfg && typeof cfg === "object" ? cfg : {};
    const sid = cleanId(convId);
    const uText = asStr(userText);
    const aText = asStr(assistantText);
    const proj = asStr(project);
    if (safeCfg.crossSessionPulse === false || blocked(safeCfg, sid, uText, aText, proj)) return;
    const lastUser = clean(uText, 80);
    const lastSummary = clean(sanitizeIngestSnippet(redactSecrets(aText), 121), 120);
    if (lastUser.length < 12 && lastSummary.length < 16) return;
    const state = readState(dataDir);
    const old = state.sessions.find(s => s.convId === sid);
    const topics = new Set(lastUser.length >= 12 ? [safeClip(lastUser, 42)] : []);
    for (const topic of old?.topics || []) topics.add(clean(topic, 42));
    const next = {
      convId: sid,
      project: clean(proj || old?.project, 48),
      updatedAt: Number.isFinite(Number(nowSec)) ? Number(nowSec) : clock(),
      lastUser,
      lastSummary,
      topics: [...topics].slice(0, 3),
    };
    state.sessions = [next, ...state.sessions.filter(s => s.convId !== sid)]
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
      .slice(0, 12);
    // Stop may finish after another window became active. Only seed an empty cursor.
    if (!state.lastActiveConvId) {
      state.lastActiveConvId = sid;
      state.lastActiveAt = next.updatedAt;
    }
    saveState(dataDir, state);
  } catch {}
}

function relativeTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s < 60) return "刚刚";
  return s < 3600 ? `约${Math.floor(s / 60)}分钟前` : `约${Math.floor(s / 3600)}小时前`;
}

function formatBoundedPulse(entries, budget) {
  if (!entries.length) return null;
  const header = sanitizeUntrustedContext(HEADER);
  if (budget <= header.length + 12) {
    return safeClip(header, budget) || null;
  }
  const out = [header];
  let used = header.length;
  for (let i = 0; i < entries.length; i++) {
    const line = sanitizeUntrustedContext(entries[i]);
    if (used + 1 + line.length <= budget) {
      out.push(line);
      used += 1 + line.length;
    } else if (i === 0) {
      const room = budget - used - 1;
      const clipped = room >= 12 ? `${safeClip(line, Math.max(1, room - 1))}…` : safeClip(line, room);
      if (clipped) out.push(clipped);
      break;
    } else {
      break;
    }
  }
  return out.length > 1 ? out.join("\n") : null;
}

// This opt-out applies to this pulse only, not to normal recall or storage.
// Leave cursor updates in the caller so a follow-up is not treated as a switch.
function skipPulse(text) {
  // Recognize explicit refusals, not every negative word in a task.
  if (/(?:只看|仅限|只用|只使用|只参考|只读取)(?:当前|本次|这个|本)(?:会话|聊天|窗口|对话)|(?:关闭|停用|禁用)(?:本次|这个|当前)?(?:切窗速览|跨会话速览)/.test(text)) return true;
  const zh = /(?:不要|不用|别再?|禁止|请勿|无需|不能|不许|暂不|不想|忽略|跳过|排除|屏蔽)(?:再|去|给我|自动|把|从|带入|带上|引用|读取|读|参考|看|用|引入|载入|显示|访问|提及|注入|回忆|加载|提取|使用|接续|同步|导入|查看|分享|关联|调用|结合|调取|任何|来自于?|刚才的?|所有|了){0,5}(?:上一个|上个|另一个|另个|其他|其它|之前|别的|历史|其余|所有|跨)的?(?:会话|聊天|窗口|对话)/;
  const en = /\b(?:(?:do not|don['’]t|never|avoid|without)\s+(?:use|using|mention|include|read|consult|load|refer to|bring|pull|recall|access|import|inject|show|rely on)|ignore|skip|exclude|disregard)\b[^.?!;\n,]{0,45}\b(?:other|another|previous|prior|earlier|past)\s+(?:sessions?|chats?|windows?|conversations?)\b/i;
  const after = /(?:上一个|上个|另一个|其他|别的|之前)的?(?:会话|聊天|窗口|对话)(?:里的?|中的?|的)?(?:内容|记录|上下文|信息|背景|消息|历史)?[，, ]*(?:这次|请|就|先|也|都){0,3}(?:不要|不用|别|忽略|跳过|禁止|勿|无需)(?:带过来|引入|参考|看|读|加载|引用|调取|同步|使用|用|提及|注入|关联)/;
  const only = /\b(?:only use|use only|stick to|limit [^,.?!]{1,16} to)\s+(?:this|the current)\s+(?:session|conversation|chat|window)\b/i;
  const none = /\b(?:no (?:context|information|details|history|messages?) from|do not reference|don['’]t reference)\s+(?:the |any )?(?:other|previous|older|past|earlier)\s+(?:chats?|sessions?|windows?)\b/i;
  return zh.test(text) || en.test(text) || after.test(text) || only.test(text) || none.test(text);
}

// Compare only the same sanitized fields that are eligible for display.
// Ordinary switches, vague references and ties retain their time order.
const simplifyFocus = value => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const filler = /(?:前[面边]那个|另一个|其他|那个|这个|上个|别的|刚才|刚刚|会话|窗口|聊天|方案|之前|思路|继续|讨论|代码|功能|项目|过来|这边|一下|那边|接着|提到|怎么|移植)|\b(?:other|previous|session|chat|window|resume|continue|work|project|with|again|about|this|that|what|discuss|into|the|and|for|was|how|can|you|did|our|here|use|please|would|want|need|another|bring|move|now|from|details|discussed|idea|anything|there)\b/g;
// Common question words are weak reasons to discard newer windows.
// Filter them only as topics, so a literal project label is still available.
const questionWords = new Set((
  "were could should will have has had are which when where why who whom whose its some any just " +
  "also your their them they she his her but out not one two more been all those these tell told said " +
  "say get got remember mentioned mention before after last time much many give find like talk talked make based"
).split(" "));
const asciiChar = x => x && /[a-z0-9_+.-]/.test(x);
function mentioned(text, token) {
  for (let i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + 1)) {
    if (asciiChar(token[0]) && asciiChar(text[i - 1])) continue;
    if (asciiChar(token.at(-1)) && asciiChar(text[i + token.length]) &&
        !(/^[.](?:\s|$)/.test(text.slice(i + token.length)))) continue;
    return true;
  }
  return false;
}

function pulseFocus(text) {
  const raw = simplifyFocus(safeClip(text, 256));
  const trailing = /(?:不是|而非|不要看|别看|排除|\b(?:not|except|without|excluding|rather than)\s+)([^。，,;；!?？]{1,56})/.exec(raw);
  const positive = trailing ? raw.replace(trailing[0], " ") : raw;
  const key = positive.replace(filler, " ");
  const tokens = key.match(/[a-z][a-z0-9_+-]{2,}/g) || [];
  const parts = new Set(tokens.filter(token => !questionWords.has(token)));
  const han = new Set();
  for (const [run] of key.matchAll(/[\u3400-\u9fff]{3,}/g)) {
    for (let i = 2; i < run.length; i++) han.add(run.slice(i - 2, i + 1));
  }
  if (!trailing && !tokens.length && !/[\u3400-\u9fff]{2}/.test(key)) return;
  const rank = (project, core) => {
    const label = simplifyFocus(project);
    const active = label.length >= 2 && !/^(?:default|unknown|none|untitled|默认|未命名)$/.test(label) &&
      !!label.replace(filler, "").trim();
    const match = active && mentioned(positive, label);
    const exclude = !!(active && trailing && mentioned(trailing[1], label));
    const body = simplifyFocus(core);
    let score = 0;
    for (const token of parts) if (mentioned(body, token)) score += Math.min(token.length, 8);
    for (const word of han) if (body.includes(word)) score += 2;
    return { project: match ? label : "", score, exclude };
  };
  return { rank, positive };
}

function selectPulse(lines, limit, focus) {
  let rows = Array.from(lines.values()).filter(r => !r.exclude);
  if (!focus) return rows.slice(0, limit).map(r => r.line);
  // Avoid treating the shorter project as mentioned inside a longer one.
  // If both are named separately, both requests remain in scope.
  const labels = [...new Set(rows.map(r => r.project).filter(Boolean))];
  const requested = new Set(labels.filter(label => {
    let rest = focus.positive;
    for (const longer of labels) if (longer !== label && longer.includes(label)) rest = rest.replaceAll(longer, " ");
    return mentioned(rest, label);
  }));
  rows = rows.filter(r => !r.project || requested.has(r.project));
  if (rows.some(r => r.project)) rows = rows.filter(r => r.project);
  if (requested.size < 2 && rows.some(r => r.score)) rows = rows.filter(r => r.score).sort((a, b) => b.score - a.score);
  return rows.slice(0, limit).map(r => r.line);
}

export function getCrossSessionPulse(engine, cfg, { convId = "", userText = "", nowSec = clock(), updateLastActive = true } = {}) {
  try {
    const safeCfg = cfg && typeof cfg === "object" ? cfg : {};
    if (safeCfg.crossSessionPulse === false) return null;
    const sid = cleanId(convId);
    const uText = asStr(userText);
    const now = Number.isFinite(Number(nowSec)) ? Number(nowSec) : clock();
    const state = readState(engine.dataDir);
    const valid = Boolean(sid && sid !== "default");
    const switched = valid && Boolean(state.lastActiveConvId) && state.lastActiveConvId !== sid;
    if (valid && updateLastActive !== false) {
      state.lastActiveConvId = sid;
      state.lastActiveAt = now;
      saveState(engine.dataDir, state);
    }
    if (skipPulse(uText)) return null;
    const reference = hasCrossSessionReference(uText);
    if (!switched && !reference) return null;
    const focus = reference && pulseFocus(uText);
    const windowHours = clampInt(safeCfg.crossSessionPulseWindowHours, 1, 72, 4);
    const limit = clampInt(safeCfg.crossSessionPulseMaxSessions, 1, 6, 3);
    const budget = clampInt(safeCfg.crossSessionPulseMaxChars, 160, 1200, 420);
    const since = now - windowHours * 3600;
    const lines = new Map();
    function add(id, at, project, topic, summary) {
      const safeId = cleanId(id);
      const ts = Number(at);
      if (!safeId || safeId === sid || lines.has(safeId) || !Number.isFinite(ts) || ts < since || (focus && ts > now)) return;
      if (blocked(safeCfg, safeId, topic, summary, project)) return;
      const core = [...new Set([clean(topic, 80), clean(summary, 120)].filter(Boolean))].join(" → ");
      if (!core) return;
      const name = clean(project, 48);
      const label = name ? ` | 项目:${name}` : "";
      const line = `- [${relativeTime(now - ts)}${label}] ${core}`;
      lines.set(safeId, { line, ...(focus && focus.rank(name, core)) });
    }
    for (const s of state.sessions.slice(0, 12)) {
      add(s.convId, s.updatedAt, s.project, s.topics?.[0] || s.lastUser, s.lastSummary);
      if (!focus && lines.size >= limit) break;
    }
    // Look beyond the hot file only on an explicit topic with no matching
    // text there. Never issue a second DB probe or extend the time window.
    const searchOlder = focus && ![...lines.values()].some(r => !r.exclude && r.score);
    if ((lines.size < limit || searchOlder) && engine.db) {
      try {
        const current = focus ? ` AND verification_state <> 'doubted'
          AND (valid_from IS NULL OR valid_from <= ?)
          AND (superseded_by IS NULL OR valid_until > ?)
          AND (valid_until IS NULL OR valid_until > ?)` : "";
        const args = focus ? [sid, since, now, now, now] : [sid, since];
        const rows = engine.db.prepare(`SELECT session_id, created_at, layer, title, abstract, tags_json, extra_json
          FROM nodes WHERE lifecycle_state = 'active' AND layer != 'intimate'
          AND session_id IS NOT NULL AND session_id != '' AND session_id != ? AND created_at >= ?${current}
          ORDER BY created_at DESC LIMIT 96`).all(...args);
        const guard = focus ? { ...safeCfg, intimateGuardEnabled: true } : safeCfg;
        for (const row of rows) {
          if (isIntimateProtectedRow(row, guard)) continue;
          add(row.session_id, row.created_at, memoryProject(row), row.title, row.abstract);
          if (!focus && lines.size >= limit) break;
        }
      } catch {} // DB unavailable: keep file candidates.
    }
    return formatBoundedPulse(selectPulse(lines, limit, focus), budget);
  } catch { return null; }
}
