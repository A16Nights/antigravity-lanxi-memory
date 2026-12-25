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
const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
};
const safeClip = (text, n) => {
  const s = asStr(text);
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
  return /(?:刚才在?)?(?:另|其他|别的|上)(?:一个|个)?(?:会话|窗口|聊天|那边)|前[面边]那个(?:会话|窗口)|刚[才刚].{0,8}[聊说提].{0,10}(?:方案|思路|办法|东西|机制|配置|代码|功能|bug)|搬到这边|用到这边|移植过来|\b(?:other|another|previous)\s+(?:session|chat|window)\b/i.test(asStr(userText));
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
    const sid = asStr(convId).trim();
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

export function getCrossSessionPulse(engine, cfg, { convId = "", userText = "", nowSec = clock(), updateLastActive = true } = {}) {
  try {
    const safeCfg = cfg && typeof cfg === "object" ? cfg : {};
    if (safeCfg.crossSessionPulse === false) return null;
    const sid = asStr(convId).trim();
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
    if (!switched && !hasCrossSessionReference(uText)) return null;
    const windowHours = clampInt(safeCfg.crossSessionPulseWindowHours, 1, 72, 4);
    const limit = clampInt(safeCfg.crossSessionPulseMaxSessions, 1, 6, 3);
    const budget = clampInt(safeCfg.crossSessionPulseMaxChars, 160, 1200, 420);
    const since = now - windowHours * 3600;
    const lines = new Map();
    function add(id, at, project, topic, summary) {
      const safeId = asStr(id).trim();
      const ts = Number(at);
      if (!safeId || safeId === sid || lines.has(safeId) || !Number.isFinite(ts) || ts < since) return;
      if (blocked(safeCfg, safeId, topic, summary, project)) return;
      const core = [...new Set([clean(topic, 80), clean(summary, 120)].filter(Boolean))].join(" → ");
      if (!core) return;
      const label = asStr(project).trim() ? ` | 项目:${clean(project, 48)}` : "";
      lines.set(safeId, `- [${relativeTime(now - ts)}${label}] ${core}`);
    }
    for (const s of state.sessions) {
      add(s.convId, s.updatedAt, s.project, s.topics?.[0] || s.lastUser, s.lastSummary);
      if (lines.size >= limit) break;
    }
    if (lines.size < limit && engine.db) {
      try {
        const rows = engine.db.prepare(`SELECT session_id, created_at, layer, title, abstract, tags_json, extra_json
          FROM nodes WHERE lifecycle_state = 'active' AND layer != 'intimate'
          AND session_id IS NOT NULL AND session_id != '' AND session_id != ? AND created_at >= ?
          ORDER BY created_at DESC LIMIT 96`).all(sid, since);
        for (const row of rows) {
          if (isIntimateProtectedRow(row, safeCfg)) continue;
          add(row.session_id, row.created_at, memoryProject(row), row.title, row.abstract);
          if (lines.size >= limit) break;
        }
      } catch {} // DB unavailable: keep file candidates.
    }
    return formatBoundedPulse([...lines.values()], budget);
  } catch { return null; }
}
