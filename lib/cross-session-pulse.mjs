import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { redactSecrets } from "./ai-client.mjs";
import { memoryProject, nowSec as clock, parseNodeExtra } from "./engine-utils.mjs";
import { detectIntimateContent } from "./intimate-guard.mjs";
import { checkedIngestEnvelope, resolveOwnerLabel, userEdited } from "./user-trail.mjs";
import { currentBackground, observedAt, restrictedAccount } from "./recall-visibility.mjs";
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

// v2 stores pointers only. Never reserialize a v1 topic, assistant reply,
// project label or unknown field, even when another window updates the file.
function readState(dir) {
  const safe = { version: 2, lastActiveConvId: "", lastActiveAt: 0, sessions: [] };
  try {
    const file = filePath(dir);
    if (fs.statSync(file).size > 128 * 1024) return safe;
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    if (![1, 2].includes(state?.version)) return safe;
    safe.lastActiveConvId = cleanId(state.lastActiveConvId);
    if (Number.isFinite(state.lastActiveAt)) safe.lastActiveAt = state.lastActiveAt;
    if (state.version === 2 && Array.isArray(state.sessions)) {
      for (const s of state.sessions.slice(0, 12)) {
        const convId = cleanId(s?.convId), nodeId = asStr(s?.nodeId);
        if (convId && convId === s.convId && nodeId && nodeId.length <= 160 && Number.isFinite(s.updatedAt))
          safe.sessions.push({ convId, nodeId, updatedAt: s.updatedAt });
      }
    }
  } catch {}
  return safe;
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
    version: 2,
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

// The committed node is the turn identity. A skipped or deduplicated turn
// must not assign a newer time to previous text.
export function recordSessionPulse(engine, cfg, { convId, written, project, userText, assistantText } = {}) {
  try {
    const sid = cleanId(convId);
    if (!written?.committed || written.deduplicated || !written.id || sid !== convId ||
      cfg.crossSessionPulse === false || blocked(cfg, sid, userText, assistantText, project)) return;
    const row = engine.db.prepare("SELECT created_at FROM nodes WHERE id=? AND session_id=?").get(written.id, sid);
    if (!Number.isFinite(row?.created_at)) return;
    const next = { convId: sid, nodeId: written.id, updatedAt: row.created_at };
    const state = readState(engine.dataDir);
    const old = state.sessions.find(s => s.convId === sid);
    if (old && old.updatedAt > next.updatedAt) return;
    state.sessions = [next, ...state.sessions.filter(s => s.convId !== sid)].slice(0, 12);
    if (!state.lastActiveConvId) {
      state.lastActiveConvId = sid;
      state.lastActiveAt = next.updatedAt;
    }
    saveState(engine.dataDir, state);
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
  // In "do you remember when ... about X", use X for topic scoring.
  // Keep the full request for explicit project names and exclusions.
  const about = /\babout\s+([^?!;]{3,96})[?!.\s]*$/u.exec(positive);
  const topic = about?.[1].replace(filler, " ");
  const key = topic && /[a-z]{3}/u.test(topic) ? topic : positive.replace(filler, " ");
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
  let rows = Array.from(lines.values()).filter(r => !r.exclude).sort((a, b) => b.ts - a.ts);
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
    // Only live, current nodes may supply text. One row supplies both sides
    // of a turn. A short user-only note has no implicit assistant reply.
    if (!engine.db || engine.sqliteStore?.schemaVersionMismatch || !Number.isFinite(now)) return null;
    function add(row, ref) {
      const id = cleanId(row.session_id);
      if (!id || id !== row.session_id || id === sid || lines.has(id) ||
          (ref && (id !== ref.convId || row.created_at !== ref.updatedAt)) ||
          !currentBackground(row, safeCfg, now)) return;
      const extra = parseNodeExtra(row);
      if (restrictedAccount(row, safeCfg)) return;
      const project = memoryProject(row);
      if (blocked(safeCfg, id, row.title, row.abstract, row.body, project)) return;
      const parts = [];
      let ts = row.created_at;
      if (row.source === "auto-ingest" && row.role === "user") {
        const turn = checkedIngestEnvelope(row.body);
        const edited = userEdited(row);
        ts = observedAt(extra?.turn_times?.user, ts);
        if (ts < since) return;
        if (turn) {
          parts.push((edited ? "已编辑：" : `${resolveOwnerLabel(safeCfg)}：`) + clean(turn.userPart, 80));
          if (!edited && turn.kind === "asked" && !extra?.turn_times?.assistant_unbound) {
            const reply = row.body.slice(turn.sepIdx).replace(/^\*\*回应摘要\*\*[：:]\s*/u, "");
            const at = observedAt(extra?.turn_times?.assistant, row.created_at);
            const snippet = clean(sanitizeIngestSnippet(redactSecrets(reply), 121), 120);
            const time = at - ts >= 60 ? `（${relativeTime(now - at)}）` : "";
            if (snippet && at >= ts) parts.push(`回应摘要${time}：${snippet}`);
          }
        } else if (edited && !/\*\*回应摘要\*\*/u.test(row.body)) {
          parts.push("已编辑：" + clean(row.body, 80));
        } else return;
      } else {
        // Manual notes and earlier schemas may have no verified dialogue
        // boundary. Their summary is background, never a user quotation.
        const note = [...new Set([clean(row.title, 80), clean(row.abstract, 120)].filter(Boolean))].join(" · ");
        if (note) parts.push("记录：" + note);
      }
      if (!parts.length || ts < since || ts > now) return;
      const core = parts.join(" → ");
      const name = clean(project, 48);
      const label = name ? ` | 项目:${name}` : "";
      const line = `- [${relativeTime(now - ts)}${label}] ${core}`;
      lines.set(id, { line, ts, ...(focus && focus.rank(name, core)) });
    }
    const fields = "id, session_id, created_at, layer, title, abstract, tags_json, extra_json, role, source, " +
      "content_hash, lifecycle_state, verification_state, valid_from, valid_until, superseded_by, body";
    const current = `lifecycle_state = 'active' AND layer <> 'intimate' AND verification_state <> 'doubted'
      AND created_at BETWEEN $since AND $now AND (valid_from IS NULL OR valid_from <= $now)
      AND (superseded_by IS NULL OR valid_until > $now) AND (valid_until IS NULL OR valid_until > $now)`;
    const params = { $since: since, $now: now };
    const refs = state.sessions.filter(s => s.convId !== sid && s.updatedAt >= since && s.updatedAt <= now);
    if (refs.length) {
      const placeholders = refs.map(() => "?").join(",");
      // Keep the primary-key lookup free of other predicates: on a large
      // active vault SQLite can otherwise prefer the validity index for IN.
      // add() checks both validity and the stored creation time for each ID.
      const rows = engine.db.prepare(`SELECT ${fields} FROM nodes WHERE id IN (${placeholders})`)
        .all(...refs.map(s => s.nodeId));
      const live = new Map(rows.map(r => [r.id, r]));
      for (const ref of refs) if (live.has(ref.nodeId)) add(live.get(ref.nodeId), ref);
    }
    const searchOlder = focus && ![...lines.values()].some(r => !r.exclude && r.score);
    if (lines.size < limit || searchOlder) {
      // Bound both examined keys and fetched bodies, even when the only
      // active conversation is the one being excluded. No whole-vault sort.
      const rows = engine.db.prepare(`WITH recent AS MATERIALIZED (
        SELECT rowid AS k FROM nodes INDEXED BY idx_nodes_created
        WHERE created_at BETWEEN $since AND $now ORDER BY created_at DESC LIMIT 192
      ), eligible AS MATERIALIZED (
        SELECT k,created_at AS t FROM recent CROSS JOIN nodes ON nodes.rowid=recent.k
        WHERE ${current} AND session_id IS NOT NULL AND session_id <> '' AND session_id <> $sid
        ORDER BY t DESC,k DESC LIMIT 96)
        SELECT ${fields} FROM eligible CROSS JOIN nodes ON nodes.rowid=eligible.k ORDER BY t DESC,k DESC`);
      for (const row of rows.iterate({ ...params, $sid: sid })) {
        add(row);
        if (!focus && lines.size >= limit) break;
      }
    }
    return formatBoundedPulse(selectPulse(lines, limit, focus), budget);
  } catch { return null; }
}
