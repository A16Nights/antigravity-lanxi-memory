// Explicit, read-only projections. Do not return full summaries, paths,
// arbitrary source_ref strings, raw session IDs or unfiltered graph endpoints.
import { memoryProject, nowSec, parseNodeExtra, sha256Short, checkUnixSeconds } from "./engine-utils.mjs";
import { replacementNeedsReview } from "./conflict-resolver.mjs";
import { extractQueryTerms } from "./tokenizer.mjs";
import { userExcerpt, userText, trailEligible, attributionMark, userEdited, checkedIngestEnvelope, hasDecisionGap } from "./user-trail.mjs";
import { alternativeKind, changedValue, allowShared, namesSubject, simpleChange, routineChange, activitySwitch, contextAgrees, explicitlyChose } from "./decision-alternatives.mjs";
import { conflictCheck, priorOptions, citedOption, followConversation, fitsTurn, transcriptRows, nextUserAfterAssistants } from "./decision-thread.mjs";
import { decisionSignal } from "./decision-signals.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { isSessionQuarantined, detectPollution, matchesIgnoreTemplate } from "./pollution-guard.mjs";

export const traceFields = {
  trace: { type: "string", enum: ["decision", "sources"],
    description: "按需只读追踪，代替全文。decision 核对用户选择、改口或暂缓的信号，sources 看版本有效期和来源。不能与邻接、片段或 ifHash 混用。线索可能不完整，不自动认定当前决定。" },
  topics: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", minLength: 2, maxLength: 48 },
    description: "仅用于 decision，提供 1–3 个原话中的主题词，匹配任一。明确项目内将跨会话查找，未分项目仅同会话。省略时仅检查中心附近同会话的用户记录。" },
  expandTopic: { type: "boolean", description: "默认关闭。只知道旧说法时可用，仅限有项目且只给出一个 topics 词组的 decision。借助共用末词或本地词义提示另列可能无关的改口，不并入决定记录。" },
  asOf: { type: "number", description: "仅用于 trace，按 Unix 秒核对索引中的有效期。不能还原当时正文，后改的正文不会作为当时引文。" },
};

function visible(row, cfg, project) {
  return row?.lifecycle_state === "active" && memoryProject(row) === project &&
    Number.isFinite(row.created_at) && !isSessionQuarantined(row.session_id, cfg.quarantinedSessions) &&
    !isIntimateProtectedRow(row, cfg);
}

export function markSources(engine, next, project, previous = {}) {
  delete next.derived_marks;
  if (!Array.isArray(next.derived_from) || !next.derived_from.length) return;
  const old = Array.isArray(previous.derived_from) ? previous.derived_from : [];
  const cfg = { ...(engine.getConfig ? engine.getConfig() : engine.config), intimateGuardEnabled:true };
  const marks = next.derived_from.slice(0,32).map(id=>{
    const i = old.indexOf(id);
    // Retaining an existing link never endorses a subsequent edit or backfills
    // a guess for a legacy record without a known hash.
    if (i >= 0) return Array.isArray(previous.derived_marks) ? previous.derived_marks[i] ?? null : null;
    if (typeof id !== "string" || !id || id.length>160) return null;
    const row = engine.sqliteStore.getNodeById(id);
    return visible(row,cfg,project) ? attributionMark(row) : null;
  });
  if (marks.some(Boolean)) next.derived_marks = marks;
}

function validity(row, at) {
  const { valid_from: from, valid_until: until } = row;
  if ((from != null && !Number.isFinite(from)) || (until != null && !Number.isFinite(until)) ||
      (row.superseded_by && until == null) || (from != null && until != null && until < from)) return "unknown";
  if (from != null && from > at) return "scheduled";
  if (until != null && until <= at) return row.superseded_by ? "ended" : "expired";
  return "valid";
}

function origin(row) {
  const extra = parseNodeExtra(row);
  if (userEdited(row)) return "edited";
  if (extra?.imported_from || /import/i.test(row.source)) return "import";
  if (Array.isArray(extra?.derived_from) && extra.derived_from.length) return "derived";
  if (row.source === "verbatim-ingest" || row.role === "both") return "mixed";
  if (row.role === "user" && row.layer === "episodic") return row.source === "auto-ingest" ? "user-part" : "user-labelled";
  return row.role === "assistant" ? "assistant-labelled" : "other";
}

function stamp(row, at) {
  const extra = parseNodeExtra(row);
  const state = validity(row, at);
  const changedLater = row.updated_at > at;
  const ref = extra?.source_ref;
  const step = row.session_id && typeof ref === "string" && ref.startsWith(row.session_id + "#")
    ? ref.slice(row.session_id.length + 1) : "";
  return { id: row.id, created_at: row.created_at, valid_from: row.valid_from, valid_until: row.valid_until,
    state, origin: origin(row), verification: row.verification_state,
    ...(changedLater ? { changedLater: true } : { contentHash: row.content_hash }),
    ...(extra?.pending_conflict ? { conflict: true } : {}),
    ...(!changedLater && /^\d{1,12}$/.test(step) ? { step: Number(step), sourceKey: sha256Short(ref) } : {}),
    ...(!changedLater && Array.isArray(extra?.evidence_files) && extra.evidence_files.length
      ? { fileCount: extra.evidence_files.length } : {}) };
}

// Return an exact, replayable span only. Redactions or clipped quotes could
// invert a negation. Normal userTrail remains available for manual inspection.
export function statement(row, cfg, at) {
  let envHeadLen = 0;
  if (row.source === "auto-ingest") {
    const env = checkedIngestEnvelope(row.body);
    if (!env) return;
    envHeadLen = env.headLen;
  }
  if (row.updated_at > at || !trailEligible(row, cfg, at) || row.role !== "user" ||
      !["user-part","user-labelled"].includes(origin(row)) || parseNodeExtra(row)?.pending_conflict) return;
  const text = userText(row);
  if (!text || text.length > 240 || /(?:\*\*(?:[^\r\n*:：]{1,24}(?:问题|记录)|回应摘要)|(?:^|\s)(?:助手|助理|assistant|system)\s*[:：]|[\u202a-\u202e\u2066-\u2069])/iu.test(text)) return;
  const view = userExcerpt(row, cfg, at);
  if (!view || view.filtered || view.clipped || view.excerpt !== text) return;
  const start = row.body.indexOf(text, row.source === "auto-ingest" ? envHeadLen : 0);
  if (start < 0) return;
  return { excerpt: text, range: [start, start + text.length],
    recordCheck: parseNodeExtra(row)?.user_mark ? "same" : "untracked" };
}

// FTS only proposes IDs. Require an actual literal match in the user portion
// and a strict project match. No generic, semantic or phonetic fallbacks.
function topicFilter(topics) {
  if (!Array.isArray(topics) || !topics.length || topics.length > 3) throw new Error("topics 需要 1 到 3 个主题词");
  const words = topics.map(word => {
    if (typeof word !== "string" || word.trim().length < 2 || word.length > 48 ||
        !/[\p{L}\p{N}]{2}/u.test(word)) throw new Error("topics 中每个主题词需有连续文字或数字，长度 2–48");
    return word.trim().toLowerCase();
  });
  const query = words.map(word => {
    const terms = extractQueryTerms(word).filter(t => t.length >= 2);
    if (!terms.length) throw new Error("topics 需要可索引的词语");
    const pairs = terms.filter(t => /^[\u3400-\u9fff]{2}$/u.test(t));
    return "(" + (pairs.length ? pairs : terms).slice(0, 4).map(t => '"' + t.replaceAll('"','""') + '"').join(" AND ") + ")";
  }).join(" OR ");
  return {query, words, matches: text => words.some(w => text.toLowerCase().includes(w))};
}

function topicRows(db, query, limit, at, warn) {
  // Index insertion order is only a scan budget. It is not the event order.
  const hits = db.prepare("SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid DESC LIMIT ?").all(query,limit+1);
  if (hits.length > limit) warn("scan_limit");
  const ids = hits.slice(0,limit).map(r => r.id);
  if (!ids.length) return [];
  // Drive by the bounded ID list. IN + layer sometimes selects the layer
  // index and walks the entire episodic layer even for 24 known IDs.
  return transcriptRows(db,ids,at,{byId:true,userOnly:true});
}

// Even an explicit "changed my mind" can refer to another subject.
// Search a fixed number of actual revisions, only on explicit expansion.
// Do not make unlinked evidence a new fact or a new lastSignalId.
const revisionQuery = [
  "改成",
  "改用",
  "换成",
  "换用",
  "改选",
  "改回",
  "改为",
  "主意",
  "反悔",
  "changed",
  "switched",
  "switch",
  "instead",
]
  .map((word) => `"${word}"`)
  .join(" OR ");

const routineQuery = [
  "现在",
  "如今",
  "近来",
  "最近",
  "以后",
  "今后",
  "这周",
  "这阵",
  "这段",
  "往后",
  "these",
  "now",
  "nowadays",
  "currently",
]
  .map((word) => `"${word}"`)
  .join(" OR ");

export function possibleChanges(db, cfg, { at, warn, project, conflict }, filter, original) {
  const label = filter.words[0];
  const subject = namesSubject(label, original.excerpt);
  const match = /^[a-z][a-z-]*(?:\s+[a-z-]+){0,2}\s+([a-z]{4,})$|^[\u3400-\u9fff]{2,10}([\u3400-\u9fff]{2})$/u.exec(
    label
  );
  const suffix = match?.[1] || match?.[2];
  const head =
    suffix &&
    !/^(?:this|that|with|about|from|plan|project|option|choice|things?|data|idea|other|方案|决定|选项|项目|计划|东西|安排|选择|设置|问题)$/.test(
      suffix
    ) &&
    suffix;
  if (!head) warn("no_shared_term");
  const rows = new Map();
  const scans = head ? [topicFilter([head]).query, revisionQuery] : [revisionQuery];
  for (const q of scans) for (const row of topicRows(db, q, 24, at, warn)) rows.set(row.id, row);
  const prior = original.id && transcriptRows(db, [original.id], at, { byId: true, userOnly: true })[0];
  const canCompare =
    prior &&
    project &&
    prior.session_id &&
    prior.session_id !== "default" &&
    ["preference", "choice"].includes(decisionSignal(original.excerpt)) &&
    !hasDecisionGap(prior, "after");
  const options =
    canCompare && explicitlyChose(original.excerpt, label)
      ? priorOptions(db, prior, cfg, { at, project, conflict }, (row) => statement(row, cfg, at))
      : null;
  const was = options?.find((x) => x.excerpt.toLowerCase() === label);
  if (was) {
    // Rare choices can be older than a whole page of unrelated changes.
    const words = options
      .filter((x) => x !== was && /[\p{L}\p{N}]{2}/u.test(x.excerpt))
      .slice(0, 3)
      .map((x) => x.excerpt);
    if (words.length) {
      const query = topicFilter(words).query;
      for (const row of topicRows(db, query, 12, at, warn)) rows.set(row.id, row);
    }
  }
  if (canCompare) for (const row of topicRows(db, routineQuery, 16, at, warn)) rows.set(row.id, row);
  const results = [];
  for (const row of rows.values()) {
    if (row.created_at <= original.created_at || !visible(row, cfg, project) || conflict(row)) continue;
    const quote = statement(row, cfg, at);
    if (!quote || filter.matches(quote.excerpt) || !contextAgrees(original.excerpt, quote.excerpt)) continue;
    const revision = decisionSignal(quote.excerpt) === "revision";
    const separate = canCompare && row.session_id && row.session_id !== "default" && row.session_id !== prior.session_id;
    const simple = revision && simpleChange(quote.excerpt);
    const routine = !simple && separate && routineChange(quote.excerpt);
    const value = simple || routine;
    const shared = revision && head && allowShared(label, simple || changedValue(quote.excerpt), head, subject);
    const now = was && separate && simple && options.find((x) => x !== was && x.excerpt.toLowerCase() === simple);
    const kind = value && !subject && alternativeKind(label, value);
    const activity = routine && !subject && activitySwitch(label, value, quote.excerpt);
    const via = now ? "options" : shared ? "shared" : routine ? (kind === "category" || activity) && "habit" : kind;
    if (via)
      results.push({
        ...stamp(row, at),
        ...quote,
        via,
        caution: true,
        ...(via === "shared" ? { shared: head } : {}),
        ...(now ? { basis: [was, now] } : {}),
      });
  }
  if (results.length) warn("unlinked");
  if (results.length > 2) warn("related_limit");
  return results
    .sort((a, b) => Number(b.via === "shared") - Number(a.via === "shared") || b.created_at - a.created_at)
    .slice(0, 2);
}

// Locate the preceding proposal before trying the stricter, separate
// option citation. No value is added to the user's own words.
function priorTurn(event, order, candidates, cfg, { at, project, conflict }) {
  const i = order.findIndex((t) => t.id === event.id);
  const prev = order[i - 1];
  if (
    !prev ||
    hasDecisionGap(candidates.get(event.id), "before") ||
    hasDecisionGap(candidates.get(prev.id), "after") ||
    prev.created_at >= event.created_at ||
    event.created_at - prev.created_at > 1800 ||
    order[i - 2]?.created_at === prev.created_at ||
    order[i + 1]?.created_at === event.created_at
  )
    return;
  const row = candidates.get(prev.id);
  if (
    !visible(row, cfg, project) ||
    !trailEligible(row, cfg, at) ||
    row.updated_at > at ||
    conflict(row) ||
    !fitsTurn(row) ||
    detectPollution(row.body).polluted ||
    matchesIgnoreTemplate(row.body, cfg.ingestIgnoreTemplates).matched
  )
    return;
  const combined =
    row.role === "user" &&
    row.source === "auto-ingest" &&
    userText(row) &&
    /\n\n\*\*回应摘要\*\*[：:]\s*\S/u.test(row.body);
  if (!combined && row.role !== "assistant") return;
  return { id: row.id, contentHash: row.content_hash, kind: combined ? "summary" : "assistant" };
}

// Don't assign an earlier rejection of something else to a topic first
// named in a later sentence. E.g. “No more meetings! I like email.”
// Keep the complete verified excerpt, including any real qualifications.
function topicSignal(text, filter) {
  const signal = decisionSignal(text);
  if (!filter || !signal) return signal;
  const parts = text
    .split(/(?<=[。！？!?])|(?<=\.)\s+|[\n；;]/u)
    .map((x) => x.trim())
    .filter(Boolean);
  const at = parts.findIndex((x) => filter.matches(x));
  // Keep independent polarities in the same record apart. An object-free
  // correction ("not that", "算了") must still qualify the prior sentence.
  if (at >= 0 && at < parts.length - 1 && !parts.slice(at + 1).some((x) => filter.matches(x))) {
    const own = decisionSignal(parts[at]);
    const after = parts.slice(at + 1).join(" ");
    if (
      (own === "rejection" || signal === "rejection") &&
      own &&
      own !== signal &&
      /^(?:I (?:also |now )?(?:no longer (?:like|prefer)|prefer|like|love) |我(?:现在|也|更)?(?:不再喜欢|不喜欢|喜欢|偏爱|更爱))/iu.test(
        after
      ) &&
      !/\b(?:that|it|them|this|those|instead|changed|but|actually)\b|这个|那个|这些|那些|它|改主意|不对|其实|算了|上面/iu.test(
        after
      )
    )
      return own;
  }
  if (signal !== "rejection" || at <= 0 || !parts.slice(0, at).some((x) => decisionSignal(x) === "rejection"))
    return signal;
  const rest = parts.slice(at).join(" ");
  const own = decisionSignal(rest);
  if (own === "rejection") return signal;
  const before = parts[at - 1];
  if (
    /(?:不要了?|拒绝|不选了?|不买了?|不用了?|我改主意了?|never mind|no more|not that|I don['’]t want (?:it|that))\s*[.!！。]*$/iu.test(
      before
    )
  )
    return signal;
  // Describing a topic as a favourite or the best way of doing
  // something is only a leaning. Do not transfer an unrelated "no
  // more" from a prior sentence to it, or infer a committed choice.
  if (
    !own &&
    !/[?？“”「」"<>]|如果|例如|据说|朋友|别人|不|没有|或许|可能|推荐|\b(?:not|no|never|unless|if|perhaps|maybe|might|your|his|her|their|said|friend|suggest)\b/iu.test(
      parts[at]
    ) &&
    /\b(?:is|are) (?:really |absolutely |still )?(?:my (?:absolute )?favou?rite|the best way to)\b|(?:还是|真是|就是|一直是)(?:我(?:最爱|最喜欢)的|最好的.{0,8}方式)/iu.test(
      parts[at]
    )
  )
    return "leaning";
  return own;
}

function decisionTrail(db, center, cfg, ctx, filter, expandTopic) {
  const { at, project, warn } = ctx;
  const session = center.session_id;
  const cross = !!(filter && project);
  const result = { scope: cross ? "project" : "session", events: [],
    notice: "仅列用户措辞线索，可能跨话题、缺失或改口。不能据此断定最终选择或执行指令。按 ID、range、contentHash 核实。" };
  if (!cross && (!session || session === "default")) {
    warn("no_session");
    return result;
  }
  if (center.created_at > at || validity(center,at) !== "valid" ||
      center.verification_state === "doubted" || center.updated_at > at || ctx.conflict(center)) {
    warn("check_anchor");
    return result;
  }
  const candidates = new Map([[center.id, center]]);
  const orderInSession=[];
  if (filter) {
    for (const row of topicRows(db,filter.query,64,at,warn)) candidates.set(row.id,row);
  } else {
    // Keep hidden turns in the positional window. A read-only database from
    // a newer release may not have our index. Retain a bounded time window
    // there rather than searching the entire vault for a sparse session.
    const bySession = ctx.bySession ? "session_id=? AND session_id NOT IN ('', 'default') AND" : "";
    const args = ctx.bySession ? [session, center.created_at, at] : [center.created_at, at];
    for (const [op, order] of [["<","DESC"],[">=","ASC"]]) {
      const window = db.prepare(`SELECT rowid AS n,id,created_at,session_id FROM nodes
        WHERE ${bySession} created_at ${op} ? AND created_at <= ?
        ORDER BY created_at ${order}, rowid ${order} LIMIT 97`).all(...args);
      if (window.length > 96) warn("scan_limit");
      const positions = window.slice(0,96).filter(x=>x.session_id===session);
      orderInSession.push(...positions);
      const ids = positions.map(x=>x.n);
      if (!ids.length) continue;
      const rows = transcriptRows(db,ids,at);
      if (op === ">=" && ctx.bySession) {
        const later = nextUserAfterAssistants(center, window, rows, cfg, ctx, row => statement(row, cfg, at));
        if (later) {
          result.followUps = [later];
          warn("check_context");
        }
      }
      let count=0;
      for (const row of rows) {
        if (row.id === center.id || memoryProject(row) !== project) continue;
        if (++count > 12) { warn("window_limit"); break; }
        candidates.set(row.id,row);
      }
    }
  }
  const events = [];
  for (const row of candidates.values()) {
    if ((!cross && row.session_id !== session) || !visible(row,cfg,project)) continue;
    const quote = statement(row,cfg,at);
    if (!quote || (filter && !filter.matches(quote.excerpt))) continue;
    const signal = topicSignal(quote.excerpt,filter);
    if (signal && ctx.conflict(row)) { warn("review"); continue; }
    if (signal) events.push({ ...stamp(row,at), ...quote, signal });
  }
  events.sort((a,b)=>a.created_at-b.created_at || (a.id < b.id ? -1 : 1));
  // Retain a change and what immediately preceded it, even after repetition.
  const keep = new Set(events.slice(-1));
  const change = events.findLastIndex(e=>["revision","rejection","withdrawal","hold","update"].includes(e.signal));
  if (change >= 0) {
    keep.add(events[change]);
    if (change) keep.add(events[change-1]);
  }
  if (events.length) keep.add(events[0]);
  for (let i=events.length-1; i>=0 && keep.size<4; i--) keep.add(events[i]);
  result.events = events.filter(e=>keep.has(e));
  if (!filter) {
    orderInSession.sort((a,b)=>a.created_at-b.created_at);
    for (const item of result.events) {
      const prior=priorTurn(item,orderInSession,candidates,cfg,ctx);
      if (prior) {
        item.priorTurn=prior;
        if (["reference","choice","preference","leaning","revision"].includes(item.signal)) {
          const option=citedOption(candidates.get(prior.id),item.excerpt,cfg,ctx);
          if (option) item.option=option;
        }
      }
    }
  }
  if (filter && ctx.bySession) {
    // Direct events keep their literal topic contract and ordering. Show
    // separately what came next, including when the anchor was a question.
    const seen=new Set(events.map(x=>x.id));
    const anchors=[...candidates.values()].filter(row=>(cross || row.session_id===session) &&
      visible(row,cfg,project) && filter.matches(statement(row,cfg,at)?.excerpt || ""));
    const replies=[];
    for (const anchor of anchors.sort((a,b)=>b.created_at-a.created_at).slice(0,6)) {
      for (const reply of followConversation(db,anchor,cfg,ctx,r=>statement(r,cfg,at))) {
        if (!seen.has(reply.id)) { replies.push(reply); seen.add(reply.id); }
      }
      if (replies.length>=3) break;
    }
    if (replies.length) {
      result.followUps=replies.sort((a,b)=>a.created_at-b.created_at).slice(-3);
      warn("check_context");
    }
  }
  if (result.followUps || result.events.some(e=>e.option)) {
    result.notice+=" 后续回复仅供核对，option 是前文给出的候选，不是用户原话。";
  }
  if (events.length > keep.size) warn("event_limit");
  if (events.some((e,i)=>i && e.created_at === events[i-1].created_at)) warn("simultaneous");
  else if (events.length) result.lastSignalId = events.at(-1).id;
  if (expandTopic && events.length && change < 0) {
    const linked=new Set(result.followUps?.map(r=>r.id));
    // Explicit trace can show a change *between* two direct mentions.
    // Preserve its chronology and the later mention. The automatic path
    // starts from the most recent direct anchor and never uses this list.
    const latest = events.at(-1);
    result.possibleChanges = result.lastSignalId
      ? possibleChanges(db,cfg,ctx,filter,events[0])
          .filter(r=>!linked.has(r.id) && !events.some(e=>e.created_at===r.created_at))
          .map(r=>r.created_at<latest.created_at
            ? {...r,intervening:true,laterMentionId:latest.id}
            :r)
      : [];
    if(result.possibleChanges.some(r=>r.intervening))
      result.notice+=" intervening 表示此后又提到过原话题。请按时间对照 laterMentionId 对应的原话。";
  }
  return result;
}

// Time and authorship are separate. A valid interval is not proof that a
// statement is correct. Follow actual replacement pointers, not lookalike edges.
function sourceTrail(db, center, cfg, { at, project, warn, conflict }) {
  const result = { versions: [], validIds: [], sources: [], links: [],
    notice: "仅按已存时间区间和来源关系核对。有效不等于属实，派生关系不等于独立证据。后改或受限的正文不作为历史引文。" };
  const get = db.prepare("SELECT * FROM nodes WHERE id=?");
  const incoming = db.prepare(`SELECT n.* FROM edges e CROSS JOIN nodes n ON n.id=e.target_id
    WHERE e.source_id=? AND e.relation='supersedes' AND n.superseded_by=e.source_id LIMIT 7`);
  const edges = db.prepare(`SELECT target_id FROM edges WHERE source_id=? AND relation='derived_from'
    AND created_at<=? ORDER BY target_id LIMIT 9`);
  const describe = row => {
    const item = stamp(row, at);
    if (conflict(row)) item.conflict = true;
    if (item.changedLater) warn("changed_later");
    if (item.origin === "edited") warn("user_edited");
    if (!item.changedLater && (row.layer === "knowledge" || row.layer === "structural") && replacementNeedsReview(row)) {
      item.replacementReview = true;
      warn("review");
    }
    if (item.conflict || item.verification === "doubted" || item.state === "unknown") warn("review");
    if (!item.conflict && item.state === "valid") Object.assign(item,statement(row,cfg,at));
    return item;
  };
  const versions = new Map([[center.id,center]]);
  const predecessors = new Map();
  for (const row of versions.values()) {
    const add = (older,newer,node) => {
      if (!visible(node,cfg,project)) { warn("incomplete"); return; }
      if (!versions.has(node.id) && versions.size >= 6) { warn("version_limit"); return; }
      versions.set(node.id,node);
      predecessors.set(older.id,newer.id);
    };
    if (row.superseded_by) {
      const next = get.get(row.superseded_by);
      add(row,next,next);
    }
    for (const prev of incoming.all(row.id)) add(prev,row,prev);
  }
  for (const row of versions.values()) {
    if (row.created_at > at) { warn("outside_time"); continue; }
    const item = describe(row);
    if (item.state === "valid") result.validIds.push(row.id);
    result.versions.push(item);
    const path = new Set();
    let key = row.id;
    while (predecessors.has(key)) {
      if (path.has(key)) { warn("cycle"); break; }
      path.add(key);
      key=predecessors.get(key);
    }
  }
  result.versions.sort((a,b)=>(a.valid_from ?? a.created_at)-(b.valid_from ?? b.created_at));
  if (result.validIds.length > 1) warn("multiple_valid");
  for (const [old,next] of predecessors) {
    if (versions.get(old).created_at <= at && versions.get(next).created_at <= at) {
      result.links.push({from:next,to:old,relation:"supersedes"});
    }
  }

  // Follow origins of the chosen version and valid alternatives, breadth first.
  // Cap inspected links (including duplicates and unavailable branches).
  const queue = [...new Set([...result.validIds,center.id])].map(id=>({row:versions.get(id),path:[id]}));
  const seen = new Set(versions.keys());
  let remaining=8;
  outer: for (const {row,path} of queue) {
    if (row.created_at > at || row.updated_at > at || validity(row,at)==="scheduled") continue;
    const extra = parseNodeExtra(row);
    const refs = extra?.derived_from;
    const ids = new Set(Array.isArray(refs) ? refs.slice(0,9) : []);
    for (const edge of edges.all(row.id,at)) ids.add(edge.target_id);
    if (path.length > 2 && ids.size) { warn("depth_limit"); continue; }
    for (const id of ids) {
      if (remaining-- <= 0) { warn("source_limit"); break outer; }
      if (path.includes(id)) { warn("cycle"); continue; }
      if (typeof id !== "string" || id.length > 160) { warn("incomplete"); continue; }
      const parent = get.get(id);
      if (!visible(parent,cfg,project) || parent.created_at > at) { warn("incomplete"); continue; }
      const i = Array.isArray(refs) ? refs.indexOf(id) : -1;
      const prior = i >= 0 && Array.isArray(extra?.derived_marks) ? extra.derived_marks[i] : null;
      const check = !prior || parent.updated_at > at ? "untracked" : attributionMark(parent) === prior ? "same" : "changed";
      if (check !== "same") warn("source_" + check);
      result.links.push({from:row.id,to:id,relation:"derived_from",check});
      if (seen.has(id)) continue;
      seen.add(id);
      const item = describe(parent);
      result.sources.push(item);
      if (item.state !== "valid") warn("source_not_valid");
      // The current parents of a rewritten summary need not be the parents
      // it had when the claim was made.
      if (check !== "changed" && !item.conflict && item.verification !== "doubted") {
        queue.push({row:parent,path:[...path,id]});
      }
    }
  }
  // A new quotation must never masquerade as the old source of a claim.
  const changed = new Set(result.links.filter(link=>link.check === "changed").map(link=>link.to));
  for (const item of [...result.versions,...result.sources]) {
    if (changed.has(item.id)) {
      delete item.excerpt;
      delete item.range;
    }
  }
  return result;
}

export function traceMemory(engine, id, {trace, topics, asOf, expandTopic}) {
  if (!["sources","decision"].includes(trace)) throw new Error("trace 需要 decision 或 sources");
  if (topics !== undefined && trace !== "decision") throw new Error("topics 只用于 decision");
  const filter = topics === undefined ? null : topicFilter(topics);
  if (expandTopic !== undefined && (typeof expandTopic !== "boolean" || filter?.words.length !== 1)) {
    throw new Error("expandTopic 只支持布尔值且需要单个 topics 词组");
  }
  const at = asOf === undefined ? nowSec() : asOf;
  checkUnixSeconds(at, "asOf");
  const {db}=engine;
  const cfg = { ...engine.config, intimateGuardEnabled:true };
  // A single SQLite snapshot even when the hooks commit during a walk.
  db.exec("SAVEPOINT lanxi_trace");
  try {
    const center = engine.sqliteStore.getNodeById(id);
    if (!center) return null;
    const warnings = new Set();
    const conflict = conflictCheck(db,at);
    const ctx = {at, project:memoryProject(center), warn:key=>warnings.add(key), conflict,
      bySession: !engine.sqliteStore.schemaVersionMismatch};
    if (!visible(center,cfg,ctx.project)) return {id:center.id,trace,at,unavailable:true};
    if (expandTopic && !ctx.project) throw new Error("expandTopic 需要中心记录有明确项目");
    const info = trace === "decision" ? decisionTrail(db,center,cfg,ctx,filter,expandTopic) : sourceTrail(db,center,cfg,ctx);
    return {id:center.id,trace,at,...info,warnings:[...warnings]};
  } finally {
    db.exec("RELEASE lanxi_trace");
  }
}
