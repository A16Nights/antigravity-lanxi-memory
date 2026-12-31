// A follow-up is not an edit, a fact, or an instruction. It only connects
// two independently attributable snippets in the same short conversation.
import { parseNodeExtra, memoryProject } from "./engine-utils.mjs";
import { trailEligible, hasDecisionGap } from "./user-trail.mjs";
import { decisionSignal } from "./decision-signals.mjs";
import { differentKinds, changedValue } from "./decision-alternatives.mjs";
import { menuOption, contextReference, changeReply, changesProposal } from "./decision-reference.mjs";
import { detectPollution, matchesIgnoreTemplate, isSessionQuarantined } from "./pollution-guard.mjs";
import { redactSecrets } from "./ai-client.mjs";

// Retained assistant text can be 60k characters even when the user decision
// is a few words. Apply a second, small budget *inside* each existing set of
// IDs. Never return a sliced body: a hidden tail could change eligibility.
const maxTurnLength = 62000;
export const turnWhere = `(length(body)<=4096 OR
  (role='user' AND source='auto-ingest' AND length(body)<=${maxTurnLength}))`;

export function fitsTurn(row, shortLimit = 4096) {
  return (
    typeof row?.body === "string" &&
    (row.body.length <= shortLimit ||
      (row.source === "auto-ingest" && row.role === "user" && row.body.length <= maxTurnLength))
  );
}

export function transcriptRows(db, keys, at, { byId = false, userOnly = false, shortLimit = 4096, large = 3 } = {}) {
  if (!keys.length) return [];
  const lookup = byId ? "n.id" : "n.rowid";
  const slots = keys.map((_, i) => `(?,${i})`).join(",");
  const query = `WITH wanted(k,pos) AS (VALUES ${slots}),
    lengths AS MATERIALIZED (
      SELECT n.rowid AS k, w.pos, length(n.body) AS size, n.role, n.source
      FROM wanted w CROSS JOIN nodes n ON ${lookup}=w.k
      WHERE n.layer='episodic' AND n.lifecycle_state='active'
      AND n.created_at<=? ${userOnly ? "AND n.role='user'" : ""}),
    full AS (SELECT k,pos FROM lengths WHERE size>? AND size<=?
      AND role='user' AND source='auto-ingest' ORDER BY pos LIMIT ?),
    kept AS (SELECT k,pos FROM lengths WHERE size<=? UNION ALL SELECT k,pos FROM full)
    SELECT n.* FROM kept w CROSS JOIN nodes n ON n.rowid=w.k ORDER BY w.pos`;
  return db.prepare(query).all(...keys, at, shortLimit, maxTurnLength, large, shortLimit);
}

// Local noun/activity probes share a hard posting and transcript ceiling.
// Undefined means that uniqueness cannot be checked. The caller must still
// verify each full envelope, owner, project, clock and current visibility.
export function boundedTurns(db, words, { at, session = "", scope = { sql: "", args: [] }, limit = 24, marker, model }) {
  if (!words.length || words.length > 16 || words.some((w) => !/^[\u3400-\u9fff]{2,12}$/u.test(w))) return;
  const match = [...new Set(words)]
    .map((w) => "(" + [...new Set([w.slice(0, 2), w.slice(-2)])].map((t) => '"' + t + '"').join(" AND ") + ")")
    .join(" OR ");
  let expr = match;
  if (/^[\u3400-\u9fff]{2}$/u.test(marker)) expr = `(${match}) AND "${marker}"`;
  // The tokenizer splits punctuation and may split camel-case identifiers.
  // Prefixes limit only the posting scan. Recheck the entire model + suffix.
  const parts = /^([a-z]{1,6})(\d{1,4})[a-z\d]{0,16}$/u.exec(model);
  if (parts) {
    const [, stem, digits] = parts;
    expr = `(${match}) AND ("${stem}${digits}"* OR ("${stem}" AND "${digits}"*))`;
  }
  const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(32, limit) : 24;
  const keys = db
    .prepare(
      `WITH p AS MATERIALIZED (
    SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? LIMIT 129)
    SELECT n.rowid AS k, (SELECT count(*) FROM p) AS scanned FROM p CROSS JOIN nodes n ON n.id=p.id
    WHERE n.layer='episodic' AND n.source='auto-ingest' AND n.role='user' AND n.lifecycle_state='active'
      AND n.session_id NOT IN ('','default',?) AND n.created_at<=? AND n.updated_at<=?${scope.sql} LIMIT ?`
    )
    .all(expr, session, at, at, ...scope.args, cap + 1);
  if (keys.length > cap || keys[0]?.scanned > 128) return;
  const pool = transcriptRows(
    db,
    keys.map((r) => r.k),
    at,
    { userOnly: true, shortLimit: 4800, large: 2 }
  );
  if (pool.length === keys.length) return pool;
}

export function conflictCheck(db, at) {
  const stmt = db.prepare(`SELECT 1 FROM edges WHERE source_id=? AND relation='contradicts' AND created_at<=?
    UNION ALL SELECT 1 FROM edges WHERE target_id=? AND relation='contradicts' AND created_at<=? LIMIT 1`);
  return (row) => Boolean(parseNodeExtra(row)?.pending_conflict || stmt.get(row.id, at, row.id, at));
}

export function soundTurn(row, cfg, { at, project, conflict }) {
  if (
    !row ||
    memoryProject(row) !== project ||
    row.updated_at > at ||
    !fitsTurn(row) ||
    row.source === "verbatim-ingest" ||
    /import/i.test(row.source) ||
    isSessionQuarantined(row.session_id, cfg.quarantinedSessions) ||
    !trailEligible(row, cfg, at) ||
    conflict(row)
  )
    return false;
  const extra = parseNodeExtra(row);
  return (
    !extra?.imported_from &&
    !extra?.derived_from?.length &&
    !extra?.verbatim &&
    !detectPollution(row.body, { title: row.title, strict: true }).polluted &&
    !matchesIgnoreTemplate(row.body, cfg.ingestIgnoreTemplates).matched &&
    row.body === redactSecrets(row.body)
  );
}

// Reuse an actual, immediately preceding list. Read unfiltered neighbours
// first: a hidden, stale or tied turn must break the chain, not disappear.
export function priorOptions(db, selected, cfg, ctx, readQuote) {
  const sid = selected?.session_id;
  if (
    !sid ||
    sid === "default" ||
    !ctx.project ||
    hasDecisionGap(selected, "before") ||
    !soundTurn(selected, cfg, ctx) ||
    !readQuote(selected)
  )
    return;
  const rows = db
    .prepare(
      `SELECT id, created_at FROM nodes
    WHERE session_id=? AND session_id NOT IN ('', 'default') AND created_at BETWEEN ? AND ? ORDER BY created_at DESC, rowid DESC LIMIT 3`
    )
    .all(sid, selected.created_at - 1800, selected.created_at);
  if (
    rows[0]?.id !== selected.id ||
    !rows[1] ||
    rows[1].created_at === selected.created_at ||
    rows[1].created_at === rows[2]?.created_at
  )
    return;
  const prior = db.prepare(`SELECT * FROM nodes WHERE id=? AND ${turnWhere}`).get(rows[1].id);
  if (!soundTurn(prior, cfg, ctx) || hasDecisionGap(prior, "after") || (prior.role !== "assistant" && !readQuote(prior)))
    return;
  const option = (ref) => menuOption(prior, ref, cfg.autoIngestMaxChars);
  const first = option({ index: 1 }) || option({ index: 1, pair: true });
  if (!first?.total || first.total < 2 || first.total > 6) return;
  const all = [first];
  for (let i = 2; i <= first.total; i++) {
    const item = option({ index: i }) || (first.total === 2 && option({ index: i, pair: true }));
    if (!item || item.total !== first.total) return;
    all.push(item);
  }
  if (all.every((item) => /^[\p{L}\p{N}][\p{L}\p{N} -]{1,37}$/u.test(item.excerpt))) return all;
}

export function citedOption(row, text, cfg, ctx) {
  const ref = contextReference(text);
  if (!ref || !soundTurn(row, cfg, ctx)) return;
  return menuOption(row, ref, cfg.autoIngestMaxChars);
}

// Do not follow a fresh noun phrase ("also change the printer"), ordinary
// approval, requests for advice, or an old statement reported in retrospect.
const redirect =
  /^(?:(?:嗯|好吧|不对|不|算了|等一下|等等|其实|刚才那个不算|我想了想|还是|那|这次|我|就|现在|最后|决定|重新|想了想|想了一下|想清楚了|仔细想想|[，,。！! ]){0,10}(?:改(?:了)?主意|改变(?:了)?主意|反悔了|改[成用为选回买订]|换[成回用]|更正|选另|不选了|不要了|不用了|我收回|收回|撤回|取消|先别|先不|暂缓|还没决定|再想想|以后再说|别改|不改了)|(?:(?:well|actually|wait|no|okay|ok|i|i['’]ve|i have|just|please|now)[,!\s]+){0,6}(?:changed my mind|had a change of heart|on second thought|scratch that|switch(?:ed)? (?:back )?to|go back to|change (?:it|that) to|(?:i['’]ll|let['’]s) (?:take|go with|use) .{1,50} instead|instead|hold off|never mind|take (?:it|that) back|cancel (?:it|that)|haven['’]t decided|let me think)\b)/iu;
const unrelated =
  /换个话题|说到另|顺便|另外|还有一|关于|说回|[?？]|(?:想改|试试|要不|如果|假设|还没想好要改|建议|转述|推荐)|\b(?:also|by the way|regarding|about|unrelated|separately|another question|meanwhile|changing the subject|if|suggest|maybe|thinking of|should|might)\b/iu;
function respondsToPrevious(text, signal) {
  if (
    !["revision", "withdrawal", "hold", "rejection"].includes(signal) ||
    text.length > 160 ||
    unrelated.test(text) ||
    !redirect.test(text)
  )
    return false;
  const later = text.replace(
    /^.*?(?:改(?:了)?主意|反悔了|changed my mind|change of heart)(?:了|recently)?[\s,，。.！!：:]*/iu,
    ""
  );
  if (
    later !== text &&
    later &&
    !/^(?:我|就|还是|那|现在|最终|最后|决定|直接|想){0,5}(?:改|换|选|要|用|订|买|不|算了|先别|更喜欢)|^(?:i(?:['’]m|['’]ll|['’]d|['’]ve)? |let['’]s |please |instead|switch |go |change |take |cancel )/iu.test(
      later
    )
  )
    return false;
  return true;
}

// Keep unavailable rows as barriers. Query positions before bodies so neither
// very long messages nor a busy conversation can expand the read budget.
export function followConversation(db, anchor, cfg, ctx, readQuote) {
  const session = anchor?.session_id;
  if (!ctx.bySession || !session || session === "default" || anchor.role !== "user" || !soundTurn(anchor, cfg, ctx))
    return [];
  const firstText = readQuote(anchor)?.excerpt;
  if (!firstText) return [];
  const moment = anchor.created_at;
  const steps = db
    .prepare(
      `SELECT id,created_at FROM nodes INDEXED BY idx_nodes_session_time
    WHERE session_id=? AND session_id NOT IN ('', 'default') AND created_at BETWEEN ? AND ?
    ORDER BY created_at, rowid LIMIT 7`
    )
    .all(session, moment, Math.min(ctx.at, moment + 1800));
  if (steps[0]?.id !== anchor.id || steps[1]?.created_at === moment) return [];
  const fetch = db.prepare(`SELECT * FROM nodes WHERE id=? AND ${turnWhere}`);
  const priorChoice = ["choice", "preference", "reference", "revision", "leaning", "tentative"].includes(
    decisionSignal(firstText)
  );
  let proposal = anchor,
    last = anchor;
  const events = [];
  for (let i = 1; i < steps.length && i <= 4 && events.length < 2; i++) {
    const point = steps[i];
    if (point.created_at === steps[i + 1]?.created_at) break;
    const row = fetch.get(point.id);
    if (!soundTurn(row, cfg, ctx) || hasDecisionGap(last, "after") || hasDecisionGap(row, "before")) break;
    if (row.role === "assistant" && last?.role === "user" && !/\*\*回应摘要\*\*/u.test(last.body)) {
      last = proposal = row;
      continue;
    }
    if (row.role !== "user") break;
    const quote = readQuote(row);
    if (!quote) break;
    const correction = (priorChoice || events[0]?.option) && changeReply(quote.excerpt);
    const signal = correction?.signal || decisionSignal(quote.excerpt);
    if (!signal) break;
    const reference = correction
      ? correction.target && contextReference(correction.target)
      : contextReference(quote.excerpt);
    const option = reference && menuOption(proposal, reference, cfg.autoIngestMaxChars);
    if (
      correction?.target &&
      !option &&
      differentKinds(events[0]?.option?.excerpt || changedValue(firstText), correction.target)
    )
      break;
    const changes = !!correction || respondsToPrevious(quote.excerpt, signal);
    if (!changes && (!option || !["reference", "choice", "leaning", "preference"].includes(signal))) break;
    if (events.length && !changes) break;
    // The proposal may be reused only for an immediate explicit correction
    // ("actually, switch to #1") with no new intervening menu.
    events.push({
      id: row.id,
      created_at: row.created_at,
      contentHash: row.content_hash,
      ...quote,
      signal,
      anchorId: anchor.id,
      via: option ? (option.total === 1 ? "single-proposal" : "ordinal") : "next-turn",
      caution: true,
      ...(option ? { option } : {}),
    });
    if (!option || changes) break;
    if (changesProposal(row)) break;
    last = row;
  }
  return events;
}

// Agent steps sometimes fill every near position before the human replies.
// Use only rows already materialized by the unfiltered session read. For
// longer gaps show a separate quote, never a selected option or final vote.
export function nextUserAfterAssistants(anchor, positions, rows, cfg, ctx, readQuote) {
  if (
    !ctx.bySession ||
    anchor.role !== "user" ||
    positions.length <= 13 ||
    positions[0].id !== anchor.id ||
    rows[0]?.id !== anchor.id
  )
    return;
  // Reject the common case (another user inside the existing window)
  // before running attribution and visibility checks.
  const i = rows.findIndex((row, k) => k > 0 && row.role !== "assistant");
  if (
    i < 13 ||
    i >= 96 ||
    rows[i].role !== "user" ||
    rows[i].created_at > anchor.created_at + 1800 ||
    rows[i].created_at === positions[i + 1]?.created_at
  )
    return;
  if (!readQuote(anchor)) return;
  for (let j = 0; j <= i; j++) {
    const row = rows[j];
    if (
      row.id !== positions[j]?.id ||
      row.session_id !== anchor.session_id ||
      (j && rows[j - 1].created_at >= row.created_at) ||
      (j && hasDecisionGap(row, "before")) ||
      (j !== i && hasDecisionGap(row, "after")) ||
      !soundTurn(row, cfg, ctx)
    )
      return;
  }
  const next = rows[i],
    quote = readQuote(next);
  const signal = quote && decisionSignal(quote.excerpt);
  if (!signal) return;
  return {
    id: next.id,
    created_at: next.created_at,
    contentHash: next.content_hash,
    ...quote,
    signal,
    anchorId: anchor.id,
    via: "after-assistants",
    caution: true,
  };
}
