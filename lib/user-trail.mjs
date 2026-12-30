// Optional cg_read context projection. No preference inference and no writes.
// Keep only information attributable to a user-labelled portion of a record.
// The anchor is still handled by the normal full/range read and hash checks.
import { memoryProject, nowSec, parseNodeExtra, sha256Short } from "./engine-utils.mjs";
import { decisionSignal } from "./decision-signals.mjs";
import { changeReply, contextReference, menuOption, choicePrompt } from "./decision-reference.mjs";
import { redactSecrets } from "./ai-client.mjs";
import { sanitizeUntrustedContext } from "./kv-inject.mjs";
import { isIntimateProtectedRow, detectIntimateContent } from "./intimate-guard.mjs";
import { detectPollution, matchesIgnoreTemplate, isSessionQuarantined } from "./pollution-guard.mjs";

// The existing marker is copied verbatim by older rebuilds, which drop
// unknown metadata keys. Only interrupted conversations have a prefix.
// b: gap before this user, a: omitted proposal afterwards, x: both.
// Older readers conservatively skip flagged quotes. Ordinary checks retain
// exactly their previous bytes. The prefix itself is covered by the check.
function gapPrefix(mark) {
  return typeof mark === "string" && mark.length === 18 && /^[abx]:[0-9a-f]{16}$/u.test(mark) ? mark.slice(0,2) : "";
}

export function hasDecisionGap(row, side) {
  const flag = gapPrefix(parseNodeExtra(row)?.user_mark);
  return flag === "x:" || flag === (side === "before" ? "b:" : "a:");
}

// This detects drift after a Markdown edit or cg_update, not authenticity.
export function attributionMark(row, decisionGap) {
  const extra = parseNodeExtra(row);
  const origins = Array.isArray(extra?.derived_from) ? extra.derived_from.slice(0, 32).sort() : [];
  const flag = decisionGap === "before" ? "b:" : decisionGap === "after" ? "a:" :
    decisionGap === "both" ? "x:" : gapPrefix(extra?.user_mark);
  const fields = [row.id, row.content_hash, row.role, row.source, row.session_id,
    extra?.source_ref ?? null, memoryProject(row), origins];
  if (flag) fields.push(flag);
  return flag + sha256Short(JSON.stringify(fields));
}

export function userEdited(row) {
  const extra = parseNodeExtra(row);
  return !!extra?.user_edited || (extra?.user_mark != null && extra.user_mark !== attributionMark(row));
}

export function trailEligible(row, cfg, at) {
  return row.layer === "episodic" && row.lifecycle_state === "active" && !userEdited(row) &&
    row.verification_state !== "doubted" && (!row.superseded_by || row.valid_until > at) &&
    (row.valid_from == null || row.valid_from <= at) &&
    (row.valid_until == null || row.valid_until > at) &&
    Number.isFinite(row.created_at) && row.created_at <= at &&
    !isIntimateProtectedRow(row, { ...cfg, intimateGuardEnabled: true });
}

export function resolveOwnerLabel(cfg) {
  const raw = typeof cfg?.ownerLabel === "string" ? cfg.ownerLabel : "";
  const cleaned = raw.replace(/[\x00-\x1f\x7f*:：\r\n]+/g, "").trim().slice(0, 24);
  return cleaned || "用户";
}

export function parseAutoIngestEnvelope(body) {
  if (typeof body !== "string" || !body) return null;
  const m = /^\*\*([^\r\n*:：]{1,24})(问题|记录)\*\*[：:]/.exec(body);
  if (!m) return null;
  const kind = m[2] === "记录" ? "note" : "asked";
  const sepIdx = body.indexOf("**回应摘要**");
  if (kind === "asked" && sepIdx < 0) return null;
  const headLen = m[0].length;
  const userPart = body.slice(headLen, sepIdx < 0 ? body.length : sepIdx).trim();
  return {
    owner: m[1],
    kind,
    headLen,
    sepIdx,
    userPart,
  };
}

// The envelope is an attribution boundary. A second header, a partial
// summary, or a clipped user line must not become a decision quotation.
export function checkedIngestEnvelope(body) {
  const env = parseAutoIngestEnvelope(body);
  if (
    !env?.userPart ||
    (env.userPart.endsWith("…") && env.userPart.length >= 190) ||
    /\*\*(?:[^\r\n*:：]{1,24}(?:问题|记录)|回应摘要)\*\*[：:]/u.test(env.userPart)
  )
    return;
  if (env.kind === "note") return env.sepIdx < 0 ? env : undefined;
  if (
    !/\r?\n\r?\n$/u.test(body.slice(0, env.sepIdx)) ||
    !/^\*\*回应摘要\*\*[：:]\s*\S/u.test(body.slice(env.sepIdx)) ||
    body.indexOf("**回应摘要**", env.sepIdx + 1) >= 0
  )
    return;
  return env;
}

export function userText(row) {
  if (row.role !== "user" || typeof row.body !== "string" || row.source === "verbatim-ingest") return "";
  const body = row.body;
  // Avoid treating partial or malformed envelopes as ordinary user statements.
  if (row.source === "auto-ingest") {
    const env = parseAutoIngestEnvelope(body);
    return env ? env.userPart : "";
  }
  if (/\*\*(?:[^\r\n*:：]{1,24}(?:问题|记录)|回应摘要|回应原话[^*]{0,20})\*\*|(?:^|\n)\s*(?:助手|助理|assistant|system)\s*[:：]/i.test(body)) return "";
  return body.trim();
}

export function userExcerpt(row, cfg, at) {
  if (!trailEligible(row, cfg, at)) return;
  const text = userText(row);
  if (!text || detectPollution(text).polluted || matchesIgnoreTemplate(text, cfg.ingestIgnoreTemplates).matched) return;
  const safe = sanitizeUntrustedContext(redactSecrets(text)).trim();
  if (!safe) return;
  const excerpt = safe.length <= 240 ? safe : safe.slice(0, 240).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  if (!excerpt) return;
  return { id: row.id, created_at: row.created_at, role: "user", excerpt,
    clipped: excerpt.length < safe.length, filtered: text !== safe, verification_state: row.verification_state };
}

// Relative dates in an explicitly saved short note refer to the day of
// the statement. Keep "今天..." on two different days, not two hook retries.
export function relativeTurnDay(text, at = nowSec()) {
  if (/今天|昨天|前天|明天|后天|今晚|今早|明早|昨[晚早]|刚刚/u.test(text)) {
    const d=new Date(at*1000);
    return [d.getFullYear(),d.getMonth()+1,d.getDate()].join("-");
  }
}

// Hooks already reject retries of the last turn. A -> B -> A must not
// collapse the last choice into the first source or a different session.
export function duplicateTurn(db, duplicates, opts, body, project, at) {
  const session = opts.session_id;
  if (opts.source !== "auto-ingest" || opts.role !== "user" || !session || session === "default") return duplicates[0];
  const text = userText({ ...opts, body });
  const signal = decisionSignal(text) || changeReply(text)?.signal;
  const shortFact = Array.isArray(opts.tags) && opts.tags.includes("short-fact");
  if (!signal && !shortFact && !choicePrompt(body)) return duplicates[0];
  const dayOf = (row, written) => {
    const t = parseNodeExtra(row)?.turn_times?.user;
    return relativeTurnDay(text, Number.isFinite(t) && t > 0 && t <= written ? t : written);
  };
  const day = shortFact && dayOf(opts,at);
  const turns = duplicates.filter(r => r.role === "user" && r.source === opts.source && r.session_id === session &&
    (!day || day === dayOf(r,r.created_at)));
  const ref = typeof opts.source_ref === "string" ? opts.source_ref.trim().slice(0, 140) : "";
  if (ref.startsWith(session + "#") && /^\d+$/.test(ref.slice(session.length + 1))) {
    return turns.find(r => parseNodeExtra(r)?.source_ref === ref);
  }
  if (opts.decisionGap === "before" || opts.decisionGap === "both") return;
  const last = turns.sort((a,b) => b.created_at - a.created_at)[0];
  if (!last) return;
  const recent = db.prepare(`SELECT id, tags_json, extra_json, role, source FROM nodes
    WHERE session_id=? AND session_id NOT IN ('', 'default') AND created_at BETWEEN ? AND ?
    ORDER BY created_at DESC, rowid DESC LIMIT 64`).all(session,last.created_at,at);
  const prior = recent.find(r => r.role === "user" && r.source === opts.source && memoryProject(r) === project);
  if (prior) return turns.find(row => row.id === prior.id);
  return last;
}

// Opt in only. Never relax existing template, noise, quarantine or privacy
// filters. Inspect recent metadata first so a sparse session is cheap.
export function captureShortDecision(engine, cfg, session, project, user, reply) {
  if (cfg.captureShortDecisions !== true || !cfg.autoIngest || !session || session === "default" ||
      user.length < 3 || user.length >= 12 || isSessionQuarantined(session,cfg.quarantinedSessions)) return false;
  const correction=changeReply(user);
  const signal=correction?.signal || decisionSignal(user);
  if (!["choice","revision","rejection","withdrawal","hold","reference","tentative","leaning"].includes(signal)) return false;
  const joined=user+"\n"+String(reply||"").slice(0,3200);
  if (matchesIgnoreTemplate(user,cfg.ingestIgnoreTemplates).matched || detectPollution(joined,{strict:true}).polluted ||
      detectIntimateContent(joined,cfg.intimatePatterns).matched ||
      /[\x00-\x1f<>\u202a-\u202e\u2066-\u2069]|(?:密码|密钥|令牌|验证码)|\d{5}/u.test(user)) return false;
  const at=nowSec();
  const last=engine.db.prepare(`SELECT id FROM nodes WHERE session_id=? AND session_id NOT IN ('', 'default')
    AND created_at BETWEEN ? AND ? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(session,at-1800,at);
  if (!last) return false;
  const row=engine.sqliteStore.getNodeById(last.id);
  return row?.source==="auto-ingest" && memoryProject(row)===project && !parseNodeExtra(row)?.pending_conflict &&
    !!userExcerpt(row,cfg,at) &&
    (!correction || !!decisionSignal(user) || !!decisionSignal(userText(row))) &&
    // A weak preference such as "sounds nice" needs a specific referent.
    (signal!=="leaning" || (!engine.sqliteStore.ingestInterrupted(session) && !hasDecisionGap(row,"after") &&
        !!menuOption(row,contextReference(user),cfg.autoIngestMaxChars)));
}
