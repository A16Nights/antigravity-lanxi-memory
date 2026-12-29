import { recallMatcher, recallTerms } from "./tokenizer.mjs";

export const COVERAGE_INTENT_RE = /每个|所有|全部|分别|汇总|对比|比较|各自|各(?=用|使|采|选|有|是|需|为)|列出|总览|各个|逐一|盘点|all\s+docs|every\s+doc|compare|区别|\bvs\b|\bversus\b/i;

export function hasCoverageIntent(query) {
  return COVERAGE_INTENT_RE.test(String(query ?? ""));
}

// Give a small tie-break to the speaker the question is about. An assistant
// paraphrase of the user's preferences must not drown out the user's own words.
export function speakerIntent(query) {
  if (/你(?:当时|之前|上次|刚才|曾经)?(?:建议|推荐|说过|提过|告诉我)|\byou (?:said|recommended|suggested|mentioned|told me|gave me)\b/i.test(query)) return "assistant";
  if (/我(?:的|喜欢|偏好|说过|上次|当时|平常|之前|习惯|不喜欢|常用|选了)|给我推荐|\b(?:can|could|would) you (?:suggest|recommend)\b|\b(?:my|mine|did i|have i|was i|am i|do i|i (?:mentioned|told|prefer|like|use|have|own|went))\b/i.test(query)) return "user";
  return "";
}

function normalize(text) {
  return String(text ?? "").trim().replace(/\s+/g, " ");
}

// These are temporary caller-supplied search phrases. Never store, translate or
// count them as additional questions or independent evidence.
export function normalizeAlternatives(query, alternatives, literal) {
  if (alternatives == null) return [];
  if (!Array.isArray(alternatives) || alternatives.length > 2) throw new Error("alternatives 最多可传两种替代说法");
  if (!alternatives.length) return [];
  if (literal || !normalize(query)) throw new Error("alternatives 需要原查询，不能与 literal 同用");
  const unique = new Map();
  for (const raw of alternatives) {
    const text = normalize(raw);
    if (typeof raw !== "string" || text.length < 2 || text.length > 96 || !text.isWellFormed() ||
        text.includes("\0") || !recallTerms(text).length) {
      throw new Error("alternatives 每项需要 2–96 个字符且有可检索的关键词");
    }
    if (text.toLowerCase() !== normalize(query).toLowerCase()) unique.set(text.toLowerCase(), text);
  }
  return [...unique.values()];
}

export function withAlternatives(phrases, search, limit) {
  const primary = search();
  if (!phrases.length) return primary;
  // When the primary query only matches generic words, prefer a complete
  // alternative. Round-robin by rank, with original wording first on ties.
  const pools = [primary, ...phrases.map(phrase => search(phrase))].map(rows => rows.filter(r => r.termCoverage === 1));
  const found = new Map();
  for (let i = 0; i < Math.max(...pools.map(p => p.length)); i++) {
    for (const [n, rows] of pools.entries()) {
      const row = rows[i];
      if (!row || found.has(row.id)) continue;
      found.set(row.id, n ? { ...row, matchedAlternative: phrases[n - 1] } : row);
      if (found.size === limit) return [...found.values()];
    }
  }
  for (const row of primary) if (!found.has(row.id)) found.set(row.id, row);
  return [...found.values()].slice(0, limit);
}

function redundant(a, b) {
  let shared = 0;
  for (const term of a) if (b.has(term)) shared++;
  return shared === Math.min(a.size, b.size) || shared / (a.size + b.size - shared) >= 0.85;
}

// Explicit comparisons can have one property shared by both names. In
// "甲方和乙方各用什么纸张", a note about 乙方's font is not evidence of its paper.
function comparisonClauses(query) {
  if (query.length >= 512) return null;
  const leading = /^(?:请)?(?:对比|比较|compare\b)\s*/i.exec(query);
  const rest = query.slice(leading?.[0].length || 0).replace(/^请问\s*/, "").replace(/[?？。]+$/, "");
  const diff = rest.match(/^(.+?)(?:的区别|有何区别|有什么区别)$/);
  const each = rest.match(/^(.+?)(?:分别|各自|各(?=用|使|采|选|有|是|需|为))(.*)$/);
  if (!leading && !diff && !each) return null;
  const subjects = (each?.[1] || diff?.[1] || rest).split(/\s+and\s+|[、，,]|和|与/gi).map(s => s.trim());
  if (subjects.length < 2 || subjects.length > 3 || subjects.some(s => !s)) return null;
  // Propagate only a shared property, never replace explicit per-subject properties.
  let aspect = each?.[2] || "";
  const tail = subjects.at(-1).match(/^(.+?)的(.+)$/);
  if (!each && tail && !subjects.slice(0, -1).some(s => s.includes("的"))) {
    subjects[subjects.length - 1] = tail[1].trim();
    aspect = tail[2];
  }
  aspect = aspect.trim().replace(/^(?:的|用|选用|使用|采用|选择|是|有|什么|哪种|哪个|哪款|哪些)+/, "")
    .replace(/(?:是什么|是多少|有哪些|有何区别|有什么区别)$/, "").trim();
  return subjects.map(name => aspect ? `${name} ${aspect}` : name);
}

export function planLocalQuery(query, extractQueryTermsFn) {
  const primaryQuery = normalize(query);
  const suggestedCoverageMode = hasCoverageIntent(query) ? "diverse" : "relevance";
  const result = {
    primaryQuery,
    subQueries: [],
    queries: [primaryQuery],
    isDecomposed: false,
    suggestedCoverageMode,
  };
  const comparison = comparisonClauses(primaryQuery);
  // A third lexical pass is reserved for an explicit three-way comparison.
  const cap = comparison?.length || 2;
  const parts = comparison || primaryQuery
    .replace(/与([^；;,，]+?)的关系/g, ";$1")
    .split(/[；;]|以及|还有|同时|并且|对比|区别|\bvs\b\.?|\bversus\b|\bcompared\s+(?:to|with)\b/i);
  if (parts.length === 1 && !/[,，]/.test(primaryQuery)) return result;

  function clause(text) {
    const terms = extractQueryTermsFn(text, { filterStopwords: true });
    if (!terms.length && /^[\u3400-\u9fff]$/.test(text) && suggestedCoverageMode === "diverse") terms.push(text);
    return { text, terms: new Set(terms.map(t => normalize(t).toLowerCase()).filter(Boolean)) };
  }

  const selected = [];
  for (const part of parts) {
    const text = part.trim().replace(/^[,，]+|[,，]+$/g, "").trim();
    if (!text) continue;
    let clauses = text.split(/[,，]/).map(s => clause(s.trim()));
    if (clauses.length > 1 && clauses.some(c => c.terms.size < 2)) {
      clauses = [clause(text)];
    }
    for (const candidate of clauses) {
      if (!candidate.terms.size) continue;
      const duplicate = selected.findIndex(c => redundant(c.terms, candidate.terms));
      if (duplicate < 0) selected.push(candidate);
      else if (candidate.terms.size > selected[duplicate].terms.size) selected[duplicate] = candidate;
      if (selected.length === cap) break;
    }
    if (selected.length === cap) break;
  }
  // A single surviving clause is just a restatement of the primary query.
  if (selected.length < 2) return result;
  const subQueries = selected.map(c => c.text);
  return { ...result, subQueries, queries: [primaryQuery, ...subQueries], isDecomposed: true };
}

export function applyDiversitySelection(items, { limit, keyFn, mode = "relevance" }) {
  if (mode !== "diverse" || items.length <= limit || limit <= 0) return items.slice(0, limit);
  const seen = new Set();
  const selected = [];
  const deferred = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) {
      deferred.push(item);
      continue;
    }
    seen.add(key);
    selected.push(item);
    if (selected.length === limit) return selected;
  }
  return selected.concat(deferred.slice(0, limit - selected.length));
}

function setPassage(item, body, first, end, width, literal) {
  let start = Math.max(0, first - 42, end - width + 2);
  const line = body.lastIndexOf("\n", first) + 1;
  if (line > start) start = line;
  if (/[\uDC00-\uDFFF]/.test(body[start])) start++;
  let stop = Math.min(body.length, start + width - 2);
  if (/[\uD800-\uDBFF]/.test(body[stop - 1])) stop--;
  const text = body.slice(start, stop).trimEnd();
  let lineNo = 1;
  for (let i = body.indexOf("\n"); i >= 0 && i < start; i = body.indexOf("\n", i + 1)) lineNo++;
  item.previewLines = [lineNo, lineNo + (text.match(/\n/g)?.length || 0)];
  // External chunk offsets are local to the joined chunks, never the original file.
  if (item.layer !== "external") item.previewRange = [start, start + text.length];
  const snippet = literal ? text : text.replace(/\s+/g, " ").trim();
  item.preview = (start ? "…" : "") + snippet + (stop < body.length ? "…" : "");
}

// Shift the preview only if a later window covers more distinct terms than the opening.
// Offsets refer to the stored body (not frontmatter). Only inspect selected hits.
export function focusPreview(item, terms, width = 180) {
  if (item.preview) item.preview = item.preview.replace(/[\uD800-\uDBFF]$/, "");
  const body = String(item.body || "");
  if (!terms?.length) return;
  if (terms[0].literal) {
    const needle = terms[0].term;
    const at = body.indexOf(needle);
    if (at >= 0) setPassage(item, body, at, at + needle.length, width, true);
    else if (item.literalField) {
      const field = [item.title, item.matchedAlias, item.rel_path, ...(item.tags || [])]
        .find(v => typeof v === "string" && v.includes(needle));
      if (field) {
        const tmp = {};
        const offset = field.indexOf(needle);
        setPassage(tmp, field, offset, offset + needle.length, width, true);
        item.preview = tmp.preview;
      }
    }
    return;
  }
  if (body.length <= width) return;
  const hay = recallMatcher(body);
  const head = recallMatcher(String(item.preview || ""));
  let best = 0, first = -1, end = 0;
  const hits = [];
  for (const { term, forms } of terms) {
    if (head.has({ forms })) best++;
    for (const f of forms) {
      if (!f || f.length > width - 24) continue;
      let at = -1;
      for (let i = 0; i < 12; i++) {
        at = hay.find(f, at + 1);
        if (at < 0) break;
        hits.push({ term, at, end: at + f.length });
      }
    }
  }
  if (best === terms.length || !hits.length) return;
  hits.sort((a, b) => a.at - b.at);
  const counts = new Map();
  let left = 0, right = 0;
  for (const h of hits) {
    counts.set(h.term, (counts.get(h.term) || 0) + 1);
    right = Math.max(right, h.end);
    while (right - hits[left].at > width - 24) {
      const key = hits[left++].term;
      if (counts.get(key) === 1) counts.delete(key);
      else counts.set(key, counts.get(key) - 1);
    }
    if (counts.size > best) {
      best = counts.size;
      first = hits[left].at;
      end = right;
    }
  }
  if (first >= 0) setPassage(item, body, first, end, width, false);
}

// A pasted paragraph with a short header/footer can have a different session ID.
// Compare only small texts against a bounded set of representatives. Never erase a hit.
export function copyRoots(items) {
  const roots = new Map(), samples = [];
  for (const item of items) {
    if (!item.body || item.body.length > 640) continue;
    const text = item.body.normalize("NFKC").replace(/[\s#*`。！？、，；：]+/g, "").toLowerCase();
    if (text.length < 16) continue;
    const signals = text.match(/\d+(?:\.\d+)*|[-+!]|不|未|否|无|禁|取消|废弃|改为|暂停|no|never|disabled?|false|fail/g)?.join("|");
    const same = samples.find(s => s.project === item.project && signals === s.signals &&
      Math.min(text.length, s.text.length) >= 0.85 * Math.max(text.length, s.text.length) &&
      (text.includes(s.text) || s.text.includes(text)));
    if (same) roots.set(item.id, same.id);
    else if (samples.length < 16) samples.push({ text, signals, project: item.project, id: item.id });
  }
  return roots;
}

function originKeys(item, copies, groupSession = true) {
  if (item.doc_id || item.rel_path) return [`doc:${item.doc_id || item.rel_path}`];
  const keys = [`mem:${item.id}`];
  if (copies?.has(item.id)) keys.push(`mem:${copies.get(item.id)}`);
  if (groupSession && item.session_id) keys.push(`session:${item.session_id}`);
  const ref = item.source_ref || item.extra?.source_ref;
  if (ref) keys.push(`ref:${ref}`);
  if (Array.isArray(item.derived_from)) {
    for (const id of item.derived_from) keys.push(`mem:${id}`);
  }
  if (Array.isArray(item.evidence_files)) {
    for (const file of item.evidence_files) if (file?.path) keys.push(`file:${file.path}`);
  }
  return keys;
}

// Merge siblings and transitive references even when the original is outside the result set.
function countOrigins(items, copies) {
  const groups = [];
  for (const item of items) {
    const keys = new Set(originKeys(item, copies));
    for (let i = groups.length - 1; i >= 0; i--) {
      if (!groups[i].some(k => keys.has(k))) continue;
      for (const k of groups.splice(i, 1)[0]) keys.add(k);
    }
    groups.push([...keys]);
  }
  return groups.length;
}

// Keep a seat for each well-matched clause. A repeated source can still fill spare
// slots, and a graph-only neighbor never wins just because its source is new.
export function selectRecallHits(items, { limit, mode, subQueries, copies, compact = false }) {
  if (mode === "relevance" || limit <= 1 || items.length <= 1) return items.slice(0, limit);
  const direct = items.filter(i => i.matchedChannels.some(c => c !== "graph"));
  const ordered = mode === "diverse" ? applyDiversitySelection(direct, {
    limit, mode, keyFn: i => i.project ? `proj:${i.project}` : `layer:${i.layer}`,
  }) : [];
  // Different turns in one session often answer different parts of the same question.
  // Keep them together in auto mode, but count them as one origin for evidence.
  const keysFor = item => originKeys(item, copies, mode === "diverse");
  const picked = new Set();
  const seen = new Set();
  const add = item => {
    if (!item || picked.size >= limit) return;
    picked.add(item);
    for (const k of keysFor(item)) seen.add(k);
  };
  // Reserve the leading slots for direct answers, even when a later JSON budget
  // shrinks a large request to just two or three visible hits.
  const first = subQueries.length && (compact || limit <= subQueries.length)
    ? direct.find(i => i.matchedSubQueries?.length) : null;
  add(first || items[0]);
  for (const q of subQueries) {
    if (![...picked].some(i => i.matchedSubQueries?.includes(q))) {
      add(direct.find(i => i.matchedSubQueries?.includes(q)));
    }
  }
  for (const item of [...ordered, ...direct]) {
    if (picked.size >= limit) break;
    if (item.score < items[0].score * 0.65 || keysFor(item).some(k => seen.has(k))) continue;
    if (mode === "auto" && items[0].termCoverage >= 0.85 && item.termCoverage < 0.6) continue;
    add(item);
  }
  for (const item of items) {
    if (picked.size >= limit) break;
    add(item);
  }
  return [...picked];
}

function matchesClause(item, terms) {
  const fields = [item.title, item.project, item.abstract, item.body ?? item.preview, item.tags, item.aliases, item.matchedAlias].flat();
  if (terms[0]?.literal) return [item.title, item.body ?? item.preview, item.rel_path, item.tags, item.aliases, item.matchedAlias]
    .flat().some(v => typeof v === "string" && v.includes(terms[0].term));
  const text = fields.join("\n");
  const matcher = recallMatcher(text);
  return terms.length > 0 && terms.every(t => t.inflected ? matcher.find(t.term) >= 0 : matcher.has(t));
}

export function assessRecallEvidence(items, {
  subQueries = [], externalHits = [], vectorUsed = false, terms = [], copies, personal = false, uninformative = false,
} = {}) {
  const all = [...items, ...externalHits];
  const direct = items.filter(i => i.matchedChannels
    ? i.matchedChannels.some(c => c === "lexical" || c === "vector") : i.score > 0).concat(externalHits.filter(i => !i.recallHint));
  const hasAlerts = all.some(item => item.alerts?.length > 0 || item.verification_state === "doubted");
  const multi = subQueries.length > 1;
  const clauses = multi ? subQueries.map(q => ({ q, terms: recallTerms(q) })) : [];
  const covered = new Set();
  // Matching a topic is not confirmation of the user's preferences. Assistant
  // suggestions, indirect topics, translations and third-party sources cannot
  // corroborate a first-person claim, even if a vector or graph also matched.
  const eligible = uninformative ? [] : personal ? direct.filter(i => i.recallHint?.kind === "preference" &&
    i.recallHint.terms?.length && !i.recallHint.translated && !i.recallHint.caution &&
    !i.recallHint.related && !i.recallHint.via) : direct;
  const support = eligible.filter(item => {
    if (!multi) return terms.length ? matchesClause(item, terms) : !item.matchedAlternative;
    let hit = false;
    for (const clause of clauses) {
      if (!matchesClause(item, clause.terms)) continue;
      hit = true;
      covered.add(clause.q);
    }
    return hit;
  });
  const missing = multi ? subQueries.filter(q => !covered.has(q)) : [];
  const origins = countOrigins(support, copies);
  const cross = eligible.filter(i => i.matchedChannels?.includes("lexical") &&
    (i.matchedChannels.includes("vector") || (i.matchedChannels.includes("graph") && i.termCoverage >= 0.35)));
  const vectorConfirmed = !personal && !multi && support.some(i => cross.includes(i) &&
    i.matchedChannels.includes("vector") && i.termCoverage >= 0.85);
  let level, reason;
  if (!all.length) {
    level = "NONE";
    reason = "没有检索结果";
  } else if (!direct.length) {
    level = "WEAK";
    reason = personal ? "回看本人表述，留意否定和时间变化"
      : all.some(i => i.recallHint?.kind === "history") ? "历史线索来自有限范围的记录，请核对原话及事件日期"
      : all.some(i => i.recallHint?.via === "phonetic") ? "同音姓名与话题相符，请核对原文和身份"
      : all.some(i => i.recallHint) ? "词表匹配，请核对原意" : "仅有间接线索，缺少直接命中";
  } else if (!hasAlerts && !missing.length && (origins >= 2 || vectorConfirmed)) {
    level = "SUFFICIENT";
    reason = origins >= 2 ? "查询有多个来源直接支持" : "词法和语义均高度匹配同一条记录";
  } else {
    level = "PARTIAL";
    reason = hasAlerts ? "存在冲突、过时或存疑告警"
      : uninformative ? "缺少明确的检索主题，请补充关键词"
      : missing.length ? "部分子查询缺少证据"
      : personal ? "需核对本人偏好、限制和适用时间"
      : !support.length && direct.some(i => i.matchedAlternative) ? "命中替代说法，请核对原意"
      : !support.length ? "仅命中部分关键词" : "缺少独立来源佐证";
  }
  return {
    level, reason, directHitCount: direct.length, crossValidatedCount: cross.length,
    uniqueOrigins: origins, coveredSubQueries: covered.size, totalSubQueries: subQueries.length,
    ...(missing.length ? { missingSubQueries: missing } : {}),
    hasAlerts, vectorUsed,
  };
}

// Budget the compact JSON text that the model actually receives, including escaped quotes,
// identifiers and separators. Metadata and full bodies remain available through cg_read.
export function packRecallBrief(items, maxChars, { externalHits, includeEvidence, ...context }) {
  const clip = (s, n) => s?.length > n ? s.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : s;
  const out = { memories: [], omitted: items.length + externalHits.length };
  if (externalHits.length) out.externalHits = [];
  const rows = [...items];
  const slots = Math.min(items.length, context.subQueries.length);
  rows.splice(slots || 1, 0, ...externalHits);
  const visible = [];
  let size = JSON.stringify(out).length;
  // Reserve space for the bounded verdict. Reassess after packing, never credit hidden hits.
  const budget = maxChars - (includeEvidence ? 172 : 0);
  for (const [index, item] of rows.entries()) {
    // Share a small budget across comparison subjects. Unused space rolls forward.
    const sharing = slots > 1 && index < slots;
    let cap = sharing ? size + Math.floor((budget - size) / (slots - index)) : budget;
    const external = item.layer === "external";
    const list = external ? out.externalHits : out.memories;
    const row = {
      id: item.id, layer: item.layer, title: clip(item.title, 80), preview: item.preview || item.abstract,
      ...(item.project ? { project: item.project } : {}),
      ...(item.matchedAlias ? { matchedAlias: item.matchedAlias } : {}),
      ...(item.previewLines ? { previewLines: item.previewLines } : {}),
      ...(item.previewRole ? { previewRole: item.previewRole } : {}),
      ...(item.previewRange ? { previewRange: item.previewRange, contentHash: item.contentHash } : {}),
      ...(item.userRange ? {userRange:item.userRange,contentHash:item.contentHash} : {}),
      ...(item.literalField ? { literalField: item.literalField } : {}),
      ...(item.recallHint ? { recallHint: item.recallHint } : {}),
      ...(item.decisionContext ? { decisionContext:item.decisionContext } : {}),
      ...((item.temporalMatch || item.recallHint?.kind==="history" || item.decisionContext)
        && Number.isFinite(item.created_at) ? {created_at:item.created_at} : {}),
      ...(item.matchedAlternative ? { matchedAlternative: item.matchedAlternative } : {}),
      ...(external ? { rel_path: item.rel_path } : {}),
      ...(item.alerts?.length ? { alerts: [clip(item.alerts[0], 80)] } : {}),
    };
    const cost = () => JSON.stringify(row).length + Number(list.length > 0);
    // A lead and its warning must either fit together or be omitted together.
    if (row.decisionContext && size + cost() > cap) delete row.decisionContext;
    if (size + cost() > cap && (!list.length || sharing)) {
      // Trim optional labels before sacrificing the best hit. Keep IDs intact and make
      // any warning visible even when a long path or lots of escaping consumes the budget.
      const text = row.preview || row.title || "";
      row.title = clip(row.title, sharing ? 20 : 36);
      row.preview = clip(text, sharing ? 48 : 80);
      delete row.previewLines;
      delete row.previewRange;
      delete row.previewRole;
      if (!row.userRange) delete row.contentHash;
      if (size + cost() > cap) {
        delete row.title;
        delete row.matchedAlias;
        if (row.alerts) row.alerts = ["有告警，需核实原文"];
        row.preview = "";
        if (size + cost() + Math.min(text.length, 24) > cap) delete row.project;
        if (size + cost() + 24 > cap) delete row.rel_path;
        // Sharing is a preference. A valid first ID with a warning must not be
        // skipped solely because three items cannot divide the budget evenly.
        const reserve = JSON.stringify(clip(text, 16)).length - 2;
        if (size + cost() + reserve > cap && index === 0) {
          cap = Math.min(budget, Math.max(cap, size + cost() + reserve));
        }
        if (size + cost() + reserve > cap && row.recallHint) {
          const { terms, ...hint } = row.recallHint;
          row.recallHint = hint;
        }
        if (size + cost() + reserve > cap && row.matchedAlternative) {
          row.matchedAlternative = clip(row.matchedAlternative, 16);
          if (size + cost() + reserve > cap) delete row.matchedAlternative;
        }
        const room = cap - size - cost();
        if (room < Math.min(text.length, 12)) continue;
        let lo = 0, hi = Math.min(text.length, room);
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (JSON.stringify(clip(text, mid)).length - 2 <= room) lo = mid;
          else hi = mid - 1;
        }
        row.preview = clip(text, lo);
      }
    }
    const length = cost();
    if (size + length > cap) continue;
    size += length;
    list.push(row);
    out.omitted--;
    if (!external) visible.push({ ...row, matchedAlternative: item.matchedAlternative,
      matchedChannels: item.matchedChannels, session_id: item.session_id,
      derived_from: item.derived_from, evidence_files: item.evidence_files, source_ref: item.extra?.source_ref });
  }
  if (includeEvidence) {
    const ev = assessRecallEvidence(visible, { ...context, externalHits: (out.externalHits || []).map(h => ({
      ...h, doc_id: externalHits.find(x => x.id === h.id)?.doc_id,
      matchedAlternative: externalHits.find(x => x.id === h.id)?.matchedAlternative,
    })) });
    const { level, reason, uniqueOrigins, coveredSubQueries, totalSubQueries, hasAlerts } = ev;
    out.evidence = { level, reason, uniqueOrigins, coveredSubQueries, totalSubQueries, hasAlerts };
    if (ev.missingSubQueries?.length) {
      out.evidence.missingSubQueries = ev.missingSubQueries;
      if (JSON.stringify(out).length > maxChars) delete out.evidence.missingSubQueries;
    }
  }
  return out;
}

export function createRecallDedupCache({ ttlMs = 20000, maxEntries = 32 } = {}) {
  const entries = new Map();
  let version = 0;

  // Fixed TTL and insertion order allow lazy expiry without a background timer.
  function expire(now) {
    for (const [key, entry] of entries) {
      if (entry.expiresAt > now) break;
      entries.delete(key);
    }
  }

  return {
    get(key) {
      expire(Date.now());
      return entries.get(key)?.value;
    },
    set(key, value) {
      if (maxEntries <= 0 || ttlMs <= 0) return;
      const now = Date.now();
      expire(now);
      entries.delete(key);
      entries.set(key, { value, expiresAt: now + ttlMs });
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    },
    invalidate() {
      version++;
      entries.clear();
    },
    getVersion() {
      return version;
    },
    size() {
      expire(Date.now());
      return entries.size;
    },
  };
}
