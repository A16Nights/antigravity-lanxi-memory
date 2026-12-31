import { focusListHints } from "./history-coverage.mjs";
import { accountList, sessionAccounts, completeHistory, historyPlan, historyPostings, historyVisible } from "./recall-history.mjs";
import { replacementNeedsReview } from "./conflict-resolver.mjs";
import { mayHaveName } from "./recall-phonetic.mjs";
import { parseTemporalCue, recallByTimeWindow } from "./date-recall.mjs";
import { assistHits, menuQuery, planRecallAssist, userContext, userPassage } from "./recall-assist.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { isSessionQuarantined } from "./pollution-guard.mjs";
import { literalTerm, recallMatcher, recallTerms } from "./tokenizer.mjs";
import { copyRoots, focusPreview, packRecallBrief, selectRecallHits, assessRecallEvidence, planLocalQuery,
  normalizeAlternatives, speakerIntent, withAlternatives } from "./retrieval-enhancements.mjs";
import {
  VALID_LAYERS,
  VALID_RECALL_STRICTNESS,
  VALID_DETAIL_LEVELS,
  nowSec,
  safeJsonParse,
  sha256Short,
  extractAbstract,
  extractQueryTerms,
  extractShortCjkTerms,
  buildFtsQuery,
  isProjectMatch,
  memoryProject,
  checkEvidenceFreshness,
  checkUnixSeconds,
  computeRetention,
  computeReinforcement,
  float32ToBuffer,
  bufferToFloat32,
} from "./engine-utils.mjs";
import { trailEligible, userExcerpt, userEdited } from "./user-trail.mjs";
import {
  resolveAiCredentials,
  cosineSimilarity,
  embedTexts,
} from "./ai-client.mjs";
import { JsRerankVectorBackend } from "./vector-backend.mjs";

// For an open-ended personal suggestion, leave the leading half in place.
// Prefer an already retrieved user recollection from a different session
// over a lower repeat. No new rows, evidence labels or assistant attribution.
function spreadPersonal(selected, fused, limit, copies, eligible) {
  if (limit < 4 || limit > 16 || selected.length < limit) return selected;
  const used = new Set(), roots = new Set(), result = selected.slice();
  const lead = Math.ceil(limit / 2);
  const keep = item => {
    used.add(item.session_id);
    roots.add(copies?.get(item.id) ?? item.id);
  };
  const movable = i => i >= lead && selected[i].role === "assistant" &&
    selected[i].layer === "episodic" && !selected[i].protected && !selected[i].matchedAlias && selected[i].verification_state !== "verified" &&
    selected[i].termCoverage < 0.85 && selected[i].session_id && selected[i].session_id !== "default";
  for (const [i, row] of selected.entries()) if (!movable(i)) keep(row);
  // Calculate qualification once per considered item, even at limit=16.
  const accepted = new Map();
  const qualifies = item => {
    if (!accepted.has(item.id)) accepted.set(item.id, eligible(item));
    return accepted.get(item.id);
  };
  for (let i = lead; i < limit; i++) {
    if (!movable(i)) continue;
    const old = selected[i], duplicate = used.has(old.session_id);
    // A unique source can only be replaced by its own user's words.
    // A repeat may give a different source a turn.
    const replacement = fused.find(item => item.role === "user" && item.layer === "episodic" &&
      item.session_id && item.session_id !== "default" && !used.has(item.session_id) &&
      (duplicate || old.session_id === item.session_id) && !item.superseded_by &&
      (!old.projectMatch || item.projectMatch) &&
      item.score >= 0.55 * selected[0].score && item.matchedChannels.some(c => c !== "graph") &&
      !roots.has(copies?.get(item.id) ?? item.id) && qualifies(item));
    result[i] = replacement || old;
    keep(result[i]);
  }
  return result;
}

// A word like "for" should not fill the FTS window by itself in "Set a
// timer for five minutes". Keep the full original query for alias checks,
// scoring, coverage, evidence and every non-lexical channel.
const FUNCTION_WORDS = new Set((
  "a an the my our your us me you we his her their its she he it they is are was were am " +
  "of in to at for with by from that and but as have has had do did does this these those"
).split(" "));
function englishPostingTerms(terms) {
  const content = terms.filter(t => !FUNCTION_WORDS.has(String(t.term || "").toLowerCase()));
  return content.some(t => t.term.length >= 3) ? content : terms;
}

// Every retrieval channel filters the same nodes before applying a candidate limit.
// SQL fragments only use the fixed alias n. All caller values remain bound parameters.
function recallScope({ layers, project, strictProject, foldProject = false, includeHistorical, includeSuperseded,
  includeExpired, asOf, ts = nowSec() } = {}) {
  if (asOf != null) checkUnixSeconds(asOf, "asOf");
  const snapshot = Number.isFinite(asOf);
  const at = snapshot ? asOf : ts;
  const historical = includeHistorical || includeSuperseded;
  let sql = " AND (n.valid_from IS NULL OR n.valid_from <= ?)";
  const args = [at];
  if (!snapshot && !historical) {
    // A future replacement can point to this row before its validity actually ends.
    sql += " AND (n.superseded_by IS NULL OR n.valid_until > ?)";
    args.push(at);
  }
  if (snapshot || !includeExpired) {
    sql += snapshot || !historical
      ? " AND (n.valid_until IS NULL OR n.valid_until > ?)"
      : " AND (n.superseded_by IS NOT NULL OR n.valid_until IS NULL OR n.valid_until > ?)";
    args.push(at);
  }
  if (Array.isArray(layers) && layers.length) {
    const allowed = VALID_LAYERS.filter(l => layers.includes(l));
    sql += allowed.length ? ` AND n.layer IN (${allowed.map(() => "?").join(",")})` : " AND 0";
    args.push(...allowed);
  }
  if (strictProject && project) {
    // Explicit recall is case-sensitive. Project briefings historically ignore case.
    const collate = foldProject ? " COLLATE NOCASE" : "";
    sql += ` AND coalesce(nullif(CASE WHEN json_valid(n.extra_json)
      THEN trim(json_extract(n.extra_json, '$.project')) END, '')${collate} = ?,
      EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(n.tags_json) THEN n.tags_json ELSE '[]' END)
              WHERE value${collate} IN (?, ?)))`;
    args.push(project, project, `项目:${project}`);
  }
  return { sql, args, at, snapshot, scopedProject: Boolean(strictProject && project) };
}

// Most previews fit in the first two window lengths. Only scan additional text
// if collapsing whitespace would leave a short prefix.
function openingPreview(text) {
  const prefix = text.slice(0, 360).replace(/\s+/g, " ").trim();
  const flat = prefix.length >= 180 || text.length <= 360 ? prefix : text.replace(/\s+/g, " ").trim();
  return flat.slice(0, 180).replace(/[\uD800-\uDBFF]$/, "");
}

export class RetrievalEngine {
  constructor({ sqliteStore, vectorBackend = null, getConfig, loadConfig }) {
    this.sqliteStore = sqliteStore;
    this.vectorBackend = vectorBackend || new JsRerankVectorBackend({ sqliteStore });
    this.getConfig = getConfig;
    this.loadConfig = loadConfig;
  }

  get db() {
    return this.sqliteStore.db;
  }

  formatNodeSummary(row, currentTs = nowSec(), retention = computeRetention(row, this.getConfig(), currentTs)) {
    const extra = safeJsonParse(row.extra_json, {});
    if (extra?.scheduled_change) delete extra.scheduled_change;
    if (extra?.derived_marks) delete extra.derived_marks;
    if (extra?.user_mark) {
      if (userEdited(row)) extra.user_edited = true;
      delete extra.user_mark;
    }
    const abstract = String(row.abstract || "").trim() || extractAbstract({ title: row.title, body: row.body });
    return {
      id: row.id,
      layer: row.layer,
      title: row.title,
      abstract,
      preview: openingPreview(String(row.body || "")),
      tags: safeJsonParse(row.tags_json, []),
      aliases: safeJsonParse(row.aliases_json, []),
      importance: Number(row.importance),
      protected: Boolean(row.protected),
      confidence: Number(row.confidence),
      lifecycle_state: row.lifecycle_state,
      verification_state: row.verification_state,
      access_count: Number(row.access_count),
      last_access: Number(row.last_access),
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
      valid_from: row.valid_from,
      valid_until: row.valid_until,
      superseded_by: row.superseded_by ?? null,
      session_id: row.session_id,
      role: row.role,
      source: row.source,
      retention: Number(retention.toFixed(4)),
      project: extra.project || null,
      rejectionReason: extra.rejection_reason || null,
      ...((row.layer === "structural" || row.layer === "knowledge") && replacementNeedsReview(row)
        ? { replacementReview: true } : {}),
      ...(Array.isArray(extra.evidence_files) && extra.evidence_files.length > 0
        ? { evidence_files: extra.evidence_files }
        : {}),
      ...(Array.isArray(extra.derived_from) && extra.derived_from.length > 0
        ? { derived_from: extra.derived_from }
        : {}),
      extra,
    };
  }

  // Apply project, validity and layer constraints to the opposite endpoint as well.
  // Otherwise unrelated titles can appear in alerts or consume all graph expansion slots.
  // CROSS JOIN keeps the bounded edge lookup outermost, even with many seed IDs.
  _neighborEdges(ids, scope, kind) {
    if (!ids.length) return [];
    const slots = ids.map(() => "?").join(",");
    const predicate = kind === "expand" ? " AND a.relation NOT IN ('contradicts', 'supersedes')"
      : kind === "alerts" ? " AND a.relation IN ('contradicts', 'supersedes')" : "";
    const edges=this.db.prepare(`
      WITH adjacent AS (
        SELECT source_id AS seed, target_id AS neighbor, relation, weight, 'out' AS direction
        FROM edges WHERE source_id IN (${slots})
        UNION ALL
        SELECT target_id, source_id, relation, weight, 'in'
        FROM edges WHERE target_id IN (${slots})
      )
      SELECT a.*, n.title FROM adjacent a CROSS JOIN nodes n ON n.id = a.neighbor
      WHERE n.lifecycle_state = 'active'${predicate}${scope?.sql || ""}
      ORDER BY a.weight DESC${kind === "expand" || scope?.guardNeighbor ? " LIMIT 120" : ""}`)
      .all(...ids, ...ids, ...(scope?.args || []));
    if (!scope?.guardNeighbor) return edges;
    // A previously unseen endpoint can leak a title through relations or
    // alerts. Use a bounded read and the same visibility rules as the hits.
    const eligible=new Map();
    return edges.filter(({neighbor})=>{
      if (!eligible.has(neighbor)) eligible.set(neighbor,scope.guardNeighbor(this.sqliteStore.getNodeById(neighbor)));
      return eligible.get(neighbor);
    });
  }

  annotateRecallSignals(items, scope = recallScope()) {
    if (!Array.isArray(items) || items.length === 0) return items;
    const ids = [...new Set(items.map(x => x?.id).filter(Boolean))];
    const conflictMap = new Map();
    try {
      for (const edge of this._neighborEdges(ids, scope, "alerts")) {
        if (edge.relation === "supersedes" && edge.direction !== "in") continue;
        const type = edge.relation === "supersedes" ? "superseded_by" : "contradicts";
        const list = conflictMap.get(edge.seed) || [];
        if (list.length >= 4 || list.some(x => x.type === type && x.id === edge.neighbor)) continue;
        list.push({ type, id: edge.neighbor, title: edge.title || edge.neighbor });
        conflictMap.set(edge.seed, list);
      }
    } catch {
      // A missing graph does not prevent lexical recall.
    }

    return items.map((item) => {
      if (!item || !item.id) return item;
      const alerts = [];
      // An asOf filter describes applicability, not a reconstruction of disk
      // contents. Warn even through compact recall if the text could be newer.
      if (scope?.snapshot && item.created_at > scope.at) {
        alerts.push("此条在查询时点后才补录，不能据此断定当时已知");
      } else if (scope?.snapshot && item.updated_at > scope.at) {
        alerts.push("此条在查询时点后有更新，当前正文不能作为当时引文");
      }
      if (item.extra?.user_edited) alerts.push("记录正文或归属有变动，不能直接当作用户原话");
      if (item.valid_from > scope?.at) alerts.push("尚未生效，当前请勿采用");
      if (item.superseded_by && item.valid_until > scope?.at) alerts.push("已安排后续替换，当前仍有效");
      if (item.valid_until != null && item.valid_until <= scope?.at) {
        alerts.push(item.superseded_by ? "历史版本，已被取代" : "有效期已结束，采用前请核实");
      }
      if (item.replacementReview) alerts.push("有替换措辞，可能只是提议、例外或转述，请核对原话和有效期");
      if (item.verification_state === "doubted") {
        alerts.push("存疑状态（doubted），采用前请核实");
      }
      const conflicts = conflictMap.get(item.id) || [];
      for (const c of conflicts) {
        if (c.type === "contradicts") {
          alerts.push(`存在冲突记忆：《${c.title}》 (${c.id})`);
        } else if (c.type === "superseded_by") {
          alerts.push(`已被新记忆取代：《${c.title}》 (${c.id})`);
        }
      }
      const evFiles = item.evidence_files || item.extra?.evidence_files;
      const evStatus = Array.isArray(evFiles) && evFiles.length > 0 ? checkEvidenceFreshness(evFiles) : null;
      if (evStatus && evStatus.staleCount > 0) {
        const brief = evStatus.staleFiles.slice(0, 3).map((f) => `${f.name}(${f.status})`).join(", ");
        alerts.push(`关联证据文件已变更（${evStatus.staleCount}/${evStatus.total}）：${brief}`);
      }

      if (alerts.length === 0) return item;
      return {
        ...item,
        ...(conflicts.length > 0 ? { conflicts } : {}),
        ...(evStatus && evStatus.staleCount > 0 ? { evidenceStatus: evStatus } : {}),
        alerts,
      };
    });
  }

  recall({
    query = "",
    literal = false,
    layers = null,
    project = null,
    strictProject = false,
    allowFallback = true,
    strictness = "balanced",
    limit = 8,
    includeExpired = false,
    includeHistorical = false,
    includeSuperseded = false,
    asOf = null,
    touch = true,
    annotate = true,
    detailLevel = "l1",
    skipProjection = false,
    focusEnglish = false,
    skipDate = false,
    historyLookup = null,
  } = {}) {
    const ts = nowSec();
    const cfg = this.getConfig();
    const maxLimit = Math.max(1, Math.min(50, Number(limit) || 8));
    const projectName = typeof project === "string" ? project.trim() : "";
    const mode = VALID_RECALL_STRICTNESS.includes(strictness) ? strictness : "balanced";
    const filters = { layers, project: projectName, strictProject, includeExpired, includeHistorical, includeSuperseded, asOf, ts };
    const scope = recallScope(filters);
    const cue=!literal && !skipDate && asOf==null ? parseTemporalCue(query,ts) : null;
    if(cue?.recordWindow){
      scope.guardNeighbor=row=>historyVisible(row,cfg,ts,projectName) &&
        row.created_at>=cue.startSec && row.created_at<=cue.endSec;
      const items=recallByTimeWindow(this,cue,{...filters,cfg,limit:maxLimit,
        scope:projectName&&!strictProject ? recallScope({...filters,strictProject:true}) : scope});
      return this._finalizeRecallResults(items,{limit:maxLimit,touch:false,annotate,detailLevel,
        skipProjection,ts,scope,terms:recallTerms(cue.residualQuery)});
    }

    const needle = literal ? literalTerm(query) : null;
    const coreTerms = needle ? [needle.term] : extractQueryTerms(query, { filterStopwords: true });
    const queryTerms =
      mode === "strict"
        ? coreTerms
        : coreTerms.length > 0
          ? coreTerms
          : extractQueryTerms(query, { filterStopwords: false });

    const terms = needle ? [needle] : recallTerms(query, queryTerms);
    const queryText = String(query || "").trim();
    const queryMatch = recallMatcher(queryText);
    const aliasMatch = row => {
      if (!row.aliases_json || row.aliases_json === "[]") return null;
      const aliases = safeJsonParse(row.aliases_json, []);
      return Array.isArray(aliases) && aliases.find(a => typeof a === "string" &&
        a.trim().length >= 2 && queryMatch.find(a.trim().toLowerCase()) >= 0);
    };
    const compound = terms.length === 1 && terms[0].term.length >= 8 && terms[0].forms.length > 1;
    if (!literal && mode === "strict" && terms.length < 2 && !compound) return [];

    const ftsTerms = focusEnglish ? englishPostingTerms(terms) : terms;
    const ftsQuery = literal ? "" :
      queryTerms.length > 0
        ? ftsTerms.map(t => t.fts).join(" OR ")
        : buildFtsQuery(query, { filterStopwords: mode === "strict" });
    if (!literal && !ftsQuery && !allowFallback) {
      return [];
    }
    let candidates = [];

    if (literal) {
      // Explicit deep search only. Bind a single raw substring and test each field
      // separately so delimiters in JSON or two adjacent tags cannot invent a hit.
      const inList = column => `(${column} <> '[]' AND
        (instr(${column}, $needle) OR instr(${column}, char(92))) AND EXISTS (
        SELECT 1 FROM json_each(CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END)
        WHERE type = 'text' AND instr(value, $needle)))`;
      candidates = this.db.prepare(`
        SELECT n.*, CASE WHEN instr(n.title, $needle) THEN 2 ELSE 1 END AS fts_score
        FROM nodes n WHERE n.lifecycle_state = 'active'
          AND (instr(n.body, $needle) OR instr(n.title, $needle)
            OR ${inList("n.aliases_json")} OR ${inList("n.tags_json")})${scope.sql}
        ORDER BY fts_score DESC, n.importance DESC, n.updated_at DESC, n.id LIMIT ?`)
        .all({ $needle: needle.term }, ...scope.args, maxLimit * 3);
    } else if (ftsQuery) {
      const ranked = (filter, cap) => {
        if (historyLookup) {
          try {
            const subset=historyPostings(this.db,ftsQuery,historyLookup,filter,cap);
            if (subset) return subset;
          } catch { /* Keep the existing FTS route on older SQLite builds. */ }
        }
        // Let FTS stream by rank for broad queries. With an exact project scope,
        // score surviving rows after the join instead of sorting unrelated matches first.
        const rank = filter.scopedProject ? "bm25(nodes_fts)" : "f.rank";
        return this.db.prepare(`
          SELECT n.*, -${rank} AS fts_score
          FROM nodes_fts f JOIN nodes n ON n.id = f.id
          WHERE nodes_fts MATCH ? AND n.lifecycle_state = 'active'${filter.sql}
          ORDER BY ${rank} LIMIT ?`).all(ftsQuery, ...filter.args, cap);
      };
      const cap = maxLimit * 6;
      try {
        candidates = ranked(scope, cap);
        const saturated = candidates.length === cap;
        // Soft project preference still needs local candidates when other projects fill the pool.
        if (projectName && !strictProject && saturated && !candidates.some(r => isProjectMatch(r, projectName))) {
          candidates.push(...ranked(recallScope({ ...filters, strictProject: true }), Math.min(maxLimit, 24)));
        }
        // A common keyword can crowd explicit aliases out of the ranked pool.
        // Scan only nonempty alias lists, then recheck literal boundaries in JS.
        if (saturated && queryText.length <= 256) {
          const named = this.db.prepare(`
            SELECT n.*, 1.0 AS fts_score FROM nodes n INDEXED BY idx_nodes_named
            WHERE n.aliases_json <> '[]' AND n.lifecycle_state = 'active'
              AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(n.aliases_json) THEN n.aliases_json ELSE '[]' END)
                WHERE length(trim(value)) >= 2 AND instr(lower(?), lower(trim(value))) > 0)${scope.sql}
            LIMIT 12`).all(queryText, ...scope.args);
          const seen = new Set(candidates.map(r => r.id));
          for (const row of named) if (!seen.has(row.id) && aliasMatch(row)) candidates.push(row);
        }
      } catch {
        // If only a supplemental lookup failed, keep the original ranked candidates.
      }
    }

    if (!literal && candidates.length === 0 && allowFallback && mode !== "strict") {
      let sql = `
        SELECT n.*, 1.0 AS fts_score
        FROM nodes n
        WHERE n.lifecycle_state = 'active'
      `;
      sql += scope.sql;
      const args = [...scope.args];
      if (query && String(query).trim()) {
        const shortCjk = extractShortCjkTerms(query);
        if (shortCjk.length) {
          // Han-only patterns have no wildcards or case folds. Keep looking
          // through unindexed long passages, but avoid redundant LIKE work.
          const parts = shortCjk.filter(p => !shortCjk.some(s => p !== s && p.includes(s)));
          const fields = ["title", "abstract", "body", "tags_json", "aliases_json"];
          const clauses = fields.map(column => {
            const list = column.endsWith("_json") ? `n.${column} <> '[]' AND ` : "";
            args.push(...parts);
            return `(${list}(${parts.map(() => `instr(n.${column}, ?)`).join(" OR ")}))`;
          });
          sql += ` AND (${clauses.join(" OR ")})`;
        } else {
          const escaped = String(query).trim().replace(/[\\%_]/g, "\\$&");
          const likePattern = `%${escaped}%`;
          sql += " AND (n.title LIKE ? ESCAPE '\\' OR n.abstract LIKE ? ESCAPE '\\' OR n.body LIKE ? ESCAPE '\\' OR n.tags_json LIKE ? ESCAPE '\\' OR n.aliases_json LIKE ? ESCAPE '\\')";
          args.push(likePattern, likePattern, likePattern, likePattern, likePattern);
        }
      }
      sql += " ORDER BY n.importance DESC, n.created_at DESC LIMIT ?";
      args.push(maxLimit * (projectName ? 6 : 4));
      candidates = this.db.prepare(sql).all(...args);
    }

    if (strictProject && projectName) {
      candidates = candidates.filter((row) => isProjectMatch(row, projectName));
    }

    const scored = [];
    let smallVault;
    for (const row of candidates) {
      let hitCount = 0;
      let titleOrTagHits = 0;
      let coverage = 1.0;

      if (!literal && queryTerms.length > 0) {
        const meta = `${row.title || ""}\n${row.tags_json || ""}\n${row.aliases_json || ""}`;
        const titleTags = recallMatcher(meta);
        let content;
        for (const term of terms) {
          if (titleTags.has(term)) {
            titleOrTagHits++;
            hitCount++;
          } else {
            content ??= recallMatcher(`${row.abstract || ""}\n${row.body || ""}`);
            if (content.has(term)) hitCount++;
          }
        }
        if (!hitCount && mode !== "loose") continue;
        coverage = hitCount / queryTerms.length;

        if (mode === "strict") {
          const passesStrict =
            (compound && hitCount === 1) ||
            (hitCount >= 3 && coverage >= 0.35) ||
            (hitCount >= 2 && coverage >= 0.45) ||
            (titleOrTagHits >= 2 && coverage >= 0.3);
          if (!passesStrict) continue;
        } else if (mode === "balanced" && !allowFallback) {
          const passesBalancedHook =
            hitCount >= 2 || (queryTerms.length === 1 && hitCount === 1 && titleOrTagHits >= 1);
          if (!passesBalancedHook || coverage < 0.25) continue;
        }
      }

      let ftsNorm = Math.max(0.1, Number(row.fts_score || 1));
      if (ftsNorm < 1.0 && queryTerms.length > 0 && coverage >= 0.45) {
        smallVault ??= !this.db.prepare("SELECT 1 FROM nodes WHERE lifecycle_state = 'active' LIMIT 1 OFFSET 10").get();
        if (smallVault) {
          ftsNorm = Math.max(ftsNorm, 2.0 + 3.0 * coverage);
        }
      }
      const matchedAlias = literal
        ? safeJsonParse(row.aliases_json, [])?.find?.(v => typeof v === "string" && v.includes(needle.term))
        : coverage >= 0.30 ? aliasMatch(row) : null;
      const literalField = !literal ? null : row.body.includes(needle.term) ? "body"
        : row.title.includes(needle.term) ? "title" : matchedAlias ? "alias" : "tag";
      if (matchedAlias) ftsNorm = Math.max(ftsNorm, 4) * 1.2;
      const retention = computeRetention(row, cfg, ts);
      const reinforcement = computeReinforcement(row);
      const impWeight = 0.4 + 0.6 * Number(row.importance || 0.5);
      const projMatch = projectName ? isProjectMatch(row, projectName) : false;
      const projWeight = !strictProject && projMatch ? 1.25 : 1.0;
      const covWeight = queryTerms.length > 0 ? 0.4 + 0.6 * coverage : 1.0;
      const score = ftsNorm * impWeight * retention * reinforcement * projWeight * covWeight;
      scored.push({ row, retention, matchedAlias, literalField, projMatch, coverage, score: Number(score.toFixed(4)) });
    }

    // Sort on the same rounded score before parsing metadata and building previews.
    // The raw FTS pool can be six times as large as the requested lexical window.
    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, maxLimit).map(({ row, retention, matchedAlias, literalField, projMatch, coverage, score }) => ({
      ...this.formatNodeSummary(row, ts, retention),
      body: row.body,
      ...(matchedAlias ? { matchedAlias } : {}),
      ...(literalField ? { literalField } : {}),
      projectMatch: projMatch,
      termCoverage: Number(coverage.toFixed(3)),
      score,
    }));
    // Natural retrospective temporal fallback (e.g. "昨天聊了啥", "上周的配置", "12月20号"):
    // when lexical recall yields few/no hits for a retrospective time expression, surface memories from that date bucket.
    if (!literal && asOf == null && top.length < Math.min(maxLimit, 3)) {
      if (cue) {
        const seenIds = new Set(top.map((x) => x.id));
        const timeHits = recallByTimeWindow(this, cue, {
          scope,
          project: projectName,
          strictProject,
          limit: maxLimit,
          ts,
          cfg,
          includeExpired,
          includeHistorical,
          includeSuperseded,
        });
        for (const item of timeHits) {
          if (top.length >= maxLimit) break;
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          top.push(item);
        }
      }
    }
    return this._finalizeRecallResults(top, { limit: maxLimit, touch, annotate, detailLevel, skipProjection, ts, scope, terms: skipProjection && !annotate ? null : terms });
  }

  _loadRelationsMap(ids, scope) {
    const map = new Map();
    try {
      for (const { seed, neighbor, title, direction, relation } of this._neighborEdges(ids, scope, "relations")) {
        const list = map.get(seed) || [];
        if (list.length >= 6) continue;
        list.push({ id: neighbor, title: title || neighbor, relation, direction });
        map.set(seed, list);
      }
    } catch {}
    return map;
  }

  projectDetailLevel(items, detailLevel = "l1", scope) {
    if (!Array.isArray(items) || items.length === 0) return items;
    const normalized = String(detailLevel || "l1").trim().toLowerCase();
    const level = VALID_DETAIL_LEVELS.includes(normalized) ? normalized : "l1";

    if (level === "l0") {
      return items.map((item) => {
        const out = {
          id: item.id,
          layer: item.layer,
          title: item.title,
          abstract: item.abstract || item.preview || "",
          preview: item.preview || item.abstract || "",
          tags: item.tags || [],
          importance: item.importance,
          protected: item.protected,
          retention: item.retention,
          score: item.score,
        };
        if (Number.isFinite(Number(item.created_at))) out.created_at = item.created_at;
        if (item.temporalMatch) out.temporalMatch = item.temporalMatch;
        if (item.decisionContext) out.decisionContext = item.decisionContext;
        if (item.previewLines) out.previewLines = item.previewLines;
        if (item.userRange) Object.assign(out,{userRange:item.userRange,contentHash:item.contentHash});
        if (item.previewRole) out.previewRole = item.previewRole;
        if (item.previewRange) Object.assign(out, { previewRange: item.previewRange, contentHash: item.contentHash });
        if (item.literalField) out.literalField = item.literalField;
        if (item.recallHint) out.recallHint = item.recallHint;
        if (item.matchedAlternative) out.matchedAlternative = item.matchedAlternative;
        if (item.matchedAlias) out.matchedAlias = item.matchedAlias;
        if (item.project) out.project = item.project;
        if (item.session_id) out.session_id = item.session_id;
        if (item.projectMatch !== undefined) out.projectMatch = item.projectMatch;
        if (item.termCoverage !== undefined) out.termCoverage = item.termCoverage;
        if (item.semanticScore !== undefined) out.semanticScore = item.semanticScore;
        if (item.alerts) out.alerts = item.alerts;
        if (item.conflicts) out.conflicts = item.conflicts;
        if (item.evidenceStatus) out.evidenceStatus = item.evidenceStatus;
        if (item.superseded_by) out.superseded_by = item.superseded_by;
        if (item.matchedChannels) out.matchedChannels = item.matchedChannels;
        if (item.matchedSubQueries) out.matchedSubQueries = item.matchedSubQueries;
        if (item.debug) out.debug = item.debug;
        if (item.rrfDebug) out.rrfDebug = item.rrfDebug;
        return out;
      });
    }

    const relMap = this._loadRelationsMap(items.map((x) => x.id), scope);
    return items.map((item) => {
      const relations = relMap.get(item.id) || [];
      if (level === "l2") {
        return { ...item, relations };
      }
      const { body: _omittedBody, ...rest } = item;
      return { ...rest, relations };
    });
  }

  _finalizeRecallResults(
    items,
    { limit, touch = true, annotate = true, detailLevel = "l1", skipProjection = false, ts = nowSec(), scope, terms } = {}
  ) {
    const finalOut = Array.isArray(items) ? items.slice(0, limit) : [];
    for (const item of finalOut) {
      if (item.superseded_by && item.valid_until > scope?.at) item.superseded_by = null;
      const shownTerms = item.verbatim ? [literalTerm(item.verbatim)]
        : item.recallHint?.terms.length ? item.recallHint.terms.map(term => ({ term, forms: [term] }))
        : item.matchedAlternative ? recallTerms(item.matchedAlternative) : terms;
      delete item.verbatim;
      // Preserve an exact speaker-labelled range. The highlighter looks at
      // the whole document and could otherwise jump to the opposite side.
      const exact = item.previewRole && item.previewRange &&
        item.body.slice(...item.previewRange) === item.preview;
      if (!exact) delete item.previewRole;
      const fullUser = item.userRange;
      if (!exact && fullUser) {
        // Retain normal context for a long passage without a standalone
        // quote, but never crop a correction so only the old claim remains.
        const [start,end] = fullUser;
        const body = item.body.slice(start,end);
        delete item.previewRange;
        delete item.previewLines;
        if (/更正|说错|收回|不对|作废|实际是|改口|假设|举例|\b(?:i meant|actually no|retract|correction|cancelled|not really|i didn['’]t|made a mistake|ignore that|hypothetical|just an example)\b/iu.test(body)) {
          item.preview = item.abstract = "本段包含限定或更正，请按 userRange 回读用户原话。";
        } else {
          const view = { body, preview: openingPreview(body) };
          focusPreview(view, shownTerms);
          item.preview = item.abstract = view.preview;
          if (view.previewRange) {
            item.previewRange = view.previewRange.map(i=>i+start);
            const lines=(item.body.slice(0,start).match(/\n/gu)||[]).length;
            item.previewLines = view.previewLines?.map(n=>n+lines);
          }
        }
      } else if (!exact && item.recallHint && item.recallHint.kind !== "translation" &&
          (item.source === "auto-ingest" || item.source === "verbatim-ingest")) {
        const body = userPassage(item, this.getConfig());
        const view = { body, preview: openingPreview(body) };
        focusPreview(view, shownTerms);
        item.preview = view.preview;
        item.abstract = extractAbstract({ body });
        if (view.previewRange) Object.assign(item, { previewRange: view.previewRange, previewLines: view.previewLines });
      } else if (!exact && shownTerms?.length) focusPreview(item, shownTerms);
      if (item.previewRange || fullUser) item.contentHash = sha256Short(`${item.layer}\n${item.body}`);
      if (item.debug && shownTerms) {
        // Send offsets from the same boundary-aware matcher used for scoring.
        const hay = shownTerms[0]?.literal ? { find: (form, from) => item.preview.indexOf(form, from) }
          : recallMatcher(item.preview);
        const marks = new Uint8Array(item.preview.length + 1);
        for (const form of shownTerms.flatMap(t => t.forms)) {
          for (let i = hay.find(form); i >= 0; i = hay.find(form, i + 1)) marks.fill(1, i, i + form.length);
        }
        const ranges = [];
        let start = -1;
        for (const [i, marked] of marks.entries()) {
          if (marked && start < 0) start = i;
          if (!marked && start >= 0) { ranges.push([start, i]); start = -1; }
        }
        item.debug.previewRanges = ranges;
      }
    }
    if (touch) this._touchResults(finalOut, ts);
    const annotated = annotate ? this.annotateRecallSignals(finalOut, scope) : finalOut;
    return skipProjection ? annotated : this.projectDetailLevel(annotated, detailLevel, scope);
  }

  _touchResults(finalOut, ts) {
    if (finalOut.length > 0 && !this.sqliteStore.schemaVersionMismatch) {
      const stmtTouch = this.db.prepare("UPDATE nodes SET access_count = access_count + 1, last_access = ? WHERE id = ?");
      this.sqliteStore.runInImmediateTransaction(() => {
        for (const item of finalOut) stmtTouch.run(ts, item.id);
      });
    }
  }

  _collectGraphNeighbors(seedItems, scope) {
    const seeds = Array.isArray(seedItems) ? seedItems.slice(0, 6) : [];
    if (seeds.length === 0) return [];
    const seedIds = seeds.map((s) => s.id);
    const seedRankMap = new Map(seeds.map((s, idx) => [s.id, idx + 1]));
    const seedSet = new Set(seedIds);

    try {
      const edgeRows = this._neighborEdges(seedIds, scope, "expand");
      const neighborScores = new Map();
      const perSeedQuota = new Map();
      for (const e of edgeRows) {
        const { neighbor: nbId, seed: seedId } = e;
        if (seedSet.has(nbId)) continue;
        const seedRank = seedRankMap.get(seedId) || 1;
        const usedForSeed = perSeedQuota.get(seedId) || 0;
        if (usedForSeed >= 15) continue;
        perSeedQuota.set(seedId, usedForSeed + 1);
        const edgeBoost = Number(e.weight || 1.0) / (1 + 0.35 * (seedRank - 1));
        neighborScores.set(nbId, Math.max(neighborScores.get(nbId) || 0, edgeBoost));
      }

      const nbIds = [...neighborScores.keys()].slice(0, 24);
      if (nbIds.length === 0) return [];
      const nbPlaceholders = nbIds.map(() => "?").join(",");
      const rows = this.db
        .prepare(`SELECT * FROM nodes WHERE lifecycle_state = 'active' AND id IN (${nbPlaceholders})`)
        .all(...nbIds);

      const out = [];
      for (const row of rows) {
        out.push({
          row,
          edgeScore: neighborScores.get(row.id) || 0,
        });
      }
      out.sort((a, b) => b.edgeScore - a.edgeScore);
      return out;
    } catch {
      return [];
    }
  }

  // Read-only context for a known hit. Never infer a session from a timestamp alone.
  sessionContext(center, window, userTrail) {
    const result = { before: [], after: [] };
    const cfg = this.getConfig();
    const session = center.session_id;
    if (!Number.isInteger(window) || window < 1 || window > 3) throw new Error("neighborWindow 应为 0 到 3 的整数");
    if (!session || session === "default" || center.lifecycle_state !== "active" ||
        isSessionQuarantined(session, cfg.quarantinedSessions) || isIntimateProtectedRow(center, cfg)) return result;
    if (userTrail !== undefined && !["before", "after"].includes(userTrail)) throw new Error("无效的 userTrail");
    const project = memoryProject(center);
    const scope = recallScope({ project, strictProject: Boolean(project) });
    if (userTrail) {
      result.userTrail = userTrail;
      result.notice = "邻近用户片段，可能截断或已有后续变化。仅供核对，不能据此认定最终选择、长期偏好或执行指令。";
      if (!trailEligible(center, cfg, scope.at)) return result;
    }
    for (const [side, op, order] of [["before", "<", "DESC"], ["after", ">", "ASC"]]) {
      if (userTrail && userTrail !== side) continue;
      let visited = 0;
      const stmt = this.db.prepare(`
        SELECT n.* FROM nodes n WHERE n.session_id = ? AND n.session_id NOT IN ('', 'default')
          AND n.lifecycle_state = 'active'
          AND (n.created_at, n.id) ${op} (?, ?)${scope.sql}
        ORDER BY n.created_at ${order}, n.id ${order} LIMIT 24`);
      const args = [session, center.created_at, center.id, ...scope.args];
      const rows = stmt.iterate ? stmt.iterate(...args) : stmt.all(...args);
      for (const row of rows) {
        if (memoryProject(row) !== project || isIntimateProtectedRow(row, cfg)) continue;
        if (userTrail) {
          // Count eligible positions, not just user messages. Do not scan further
          // in search of an answer or infer the order of simultaneous writes.
          if (row.created_at !== center.created_at) {
            const entry = userExcerpt(row, cfg, scope.at);
            if (entry) result[side].push(entry);
          }
          if (++visited >= window) break;
          continue;
        }
        const { id, layer, title, abstract, created_at, verification_state } = row;
        result[side].push({ id, layer, title, abstract, created_at, verification_state });
        if (result[side].length === window) break;
      }
    }
    result.before.reverse();
    return result;
  }

  assessEvidence(items, ctx) {
    return assessRecallEvidence(items, ctx);
  }

  async recallHybrid({
    query = "",
    literal = false,
    layers = null,
    project = null,
    strictProject = false,
    limit = 8,
    includeExpired = false,
    includeHistorical = false,
    includeSuperseded = false,
    asOf = null,
    touch = true,
    detailLevel = "l1",
    debug = false,
    coverageMode = "auto",
    decompose = true,
    alternatives,
    assist = true,
    phoneticNames = false,
    includeEvidence = false,
    maxChars = null,
    externalHits = [],
  } = {}) {
    const maxLimit = Math.max(1, Math.min(50, Number(limit) || 8));
    const projectName = typeof project === "string" ? project.trim() : "";
    const ts = nowSec();
    const layerSet = Array.isArray(layers) && layers.length > 0 ? new Set(layers) : null;
    const temporalOpts = { includeExpired, includeHistorical, includeSuperseded, asOf, ts };
    const scope = recallScope({ ...temporalOpts, layers, strictProject, project: projectName });

    if (typeof assist !== "boolean") throw new Error("assist 需要布尔值");
    if (typeof phoneticNames !== "boolean") throw new Error("phoneticNames 需要布尔值");
    // Channel 1: Lexical FTS5 candidates (raw, skipProjection avoids duplicate relation queries)
    const phrases = normalizeAlternatives(query, alternatives, literal);
    const assisted = assist && !literal && !phrases.length;
    const temporalCue=!literal && !phrases.length && asOf==null ? parseTemporalCue(query,ts) : null;
    const dateOnly=temporalCue?.recordWindow;
    if (dateOnly) {
      touch=false;
      externalHits=[];
    }
    const lexicalQuery = assisted ? menuQuery(query) : query;
    const plan = literal ? { primaryQuery: literalTerm(query).term, suggestedCoverageMode: "relevance" }
      : planLocalQuery(lexicalQuery, extractQueryTerms);
    const clauses = !dateOnly && decompose && plan.isDecomposed ? plan.subQueries : [];
    const localPlan = assisted ? planRecallAssist(plan.primaryQuery, clauses) : null;
    // "Any suggestions?" is not a second fact requiring separate evidence.
    const subQueries = localPlan?.preamble ? [] : clauses;
    const resolvedCoverage = coverageMode === "auto" ? plan.suggestedCoverageMode : coverageMode;
    const sentence = localPlan?.sentence;
    const cfg = this.loadConfig();
    const history=assisted && !includeHistorical && !includeExpired && !includeSuperseded &&
      asOf==null && coverageMode==="auto" ? historyPlan(query,temporalCue,!layerSet||layerSet.has('episodic')?cfg:null) : null;
    const listing = assisted && !includeHistorical && !includeExpired && !includeSuperseded && asOf==null &&
      coverageMode==="auto" && (!layerSet||layerSet.has("episodic")) && maxLimit>=5 && maxLimit<=16 ?
      accountList(query,temporalCue,history)?.list : undefined;
    // Reuse the bounded history path on very frequent list words. Include
    // the named subject separately even if it occurs only in the middle.
    const lexicalOptions = {
      historyLookup:history || (listing && {groups:[recallTerms(listing.direct[0].term)]}),
      literal, skipDate:true,
      focusEnglish: !subQueries.length && Boolean(sentence?.command || sentence?.counted),
      layers,
      project: projectName,
      strictProject,
      limit: Math.max(maxLimit * 3, 24),
      includeExpired,
      includeHistorical,
      includeSuperseded,
      asOf,
      touch: false,
      annotate: false,
      skipProjection: true,
    };
    const ftsResults = dateOnly ? [] : withAlternatives(phrases,
      (q = plan.primaryQuery) => this.recall({ ...lexicalOptions, query: q }), Math.min(50, lexicalOptions.limit));
    const candidateMap = new Map();
    const lexicalEntry = item => ({
      item, lexRank: null, lexScore: Number(item.score || 0),
      graphRank: null, graphScore: 0, vecRank: null, semSim: 0,
      subQueryRanks: new Map(), matchedSubQueries: new Set(),
    });
    ftsResults.forEach((item, idx) => {
      if (!candidateMap.has(item.id)) candidateMap.set(item.id, { ...lexicalEntry(item), lexRank: idx + 1 });
    });
    subQueries.forEach((subQ, subIdx) => {
      const results = this.recall({ ...lexicalOptions, query: subQ });
      results.forEach((item, idx) => {
        const entry = candidateMap.get(item.id) || lexicalEntry(item);
        if (entry.subQueryRanks.has(subIdx)) return;
        entry.subQueryRanks.set(subIdx, idx + 1);
        if (item.termCoverage === 1) entry.matchedSubQueries.add(subQ);
        candidateMap.set(item.id, entry);
      });
    });

    // Channel 2: 1-hop Graph neighborhood expansion from top lexical seeds
    const graphNeighbors = literal ? [] : this._collectGraphNeighbors(ftsResults, scope);
    graphNeighbors.forEach(({ row, edgeScore }, idx) => {
      const existing = candidateMap.get(row.id);
      if (existing) {
        existing.graphRank = idx + 1;
        existing.graphScore = edgeScore;
      } else {
        candidateMap.set(row.id, {
          item: {
            ...this.formatNodeSummary(row, ts),
            body: row.body,
            projectMatch: projectName ? isProjectMatch(row, projectName) : false,
            score: 0,
          },
          lexRank: null,
          lexScore: 0,
          graphRank: idx + 1,
          graphScore: edgeScore,
          vecRank: null,
          semSim: 0,
        });
      }
    });

    // Channel 4 (optional): Candidate-set vector rerank (Top-200 pool, never full-table scan)
    const creds = resolveAiCredentials(cfg.ai);
    const q = String(query || "").trim();
    let vectorUsed = false;

    if (!dateOnly && !literal && creds.embeddingEnabled && creds.embeddingApiKey && q) {
      try {
        const poolIds = [...candidateMap.keys()];
        const poolSet = new Set(poolIds);
        const remainingSlots = Math.max(0, 200 - poolIds.length);
        if (remainingSlots > 0) {
          let extraSql = `
            SELECT n.id, n.extra_json, n.tags_json
            FROM node_embeddings e
            JOIN nodes n ON n.id = e.id
            WHERE e.model = ? AND n.lifecycle_state = 'active'${scope.sql}
          `;
          const extraArgs = [creds.embeddingModel, ...scope.args];
          extraSql += " ORDER BY n.importance DESC, n.last_access DESC LIMIT ?";
          extraArgs.push(Math.max(remainingSlots * 3, remainingSlots + poolIds.length + 50));

          const extraRows = this.db.prepare(extraSql).all(...extraArgs);
          for (const r of extraRows) {
            if (poolIds.length >= 200) break;
            if (strictProject && projectName && !isProjectMatch(r, projectName)) continue;
            if (!poolSet.has(r.id)) {
              poolSet.add(r.id);
              poolIds.push(r.id);
            }
          }
        }

        if (poolIds.length > 0 && this.vectorBackend.hasVectors(creds.embeddingModel, poolIds)) {
          const [qVec] = await embedTexts([q], cfg.ai, { timeoutMs: 8000 });
          const rawScored = this.vectorBackend.searchCandidates(qVec, {
            model: creds.embeddingModel,
            candidateIds: poolIds,
            minSim: 0.25,
            keepIds: candidateMap,
          });
          const vecScored = [];
          for (const { row, sim } of rawScored) {
            if (layerSet && !layerSet.has(row.layer)) continue;
            if (!poolSet.has(row.id)) continue;
            if (strictProject && projectName && !isProjectMatch(row, projectName)) continue;
            vecScored.push({ row, sim });
          }
          if (vecScored.length > 0) {
            vectorUsed = true;
            vecScored.forEach(({ row, sim }, idx) => {
              const existing = candidateMap.get(row.id);
              if (existing) {
                existing.vecRank = idx + 1;
                existing.semSim = sim;
              } else {
                candidateMap.set(row.id, {
                  item: {
                    ...this.formatNodeSummary(row, ts),
                    body: row.body,
                    projectMatch: projectName ? isProjectMatch(row, projectName) : false,
                    score: 0,
                  },
                  lexRank: null,
                  lexScore: 0,
                  graphRank: null,
                  graphScore: 0,
                  vecRank: idx + 1,
                  semSim: sim,
                });
              }
            });
          }
        }
      } catch {
        // fail-open: gracefully degrade to non-vector RRF channels
      }
    }

    // Local hints compete for the lexical budget. They cannot seed graph
    // expansion, alter the vector request, or add a second vote to a direct hit.
    let hints = [];
    const probe = phoneticNames && assisted && !localPlan?.personal && !localPlan?.direction &&
      !subQueries.length && !candidateMap.size && !externalHits?.length && mayHaveName(q) ? q : "";
    if (!dateOnly && (localPlan || probe)) {
      try {
        hints = assistHits(focusListHints(this.db,localPlan,listing), ftsResults, {
          probe, db: this.db, scope, cfg,
          format: row => ({ ...this.formatNodeSummary(row, ts), body: row.body,
            projectMatch: Boolean(projectName && isProjectMatch(row, projectName)), termCoverage: 0, score: 0 }),
        });
      } catch (error) {
        // An unavailable supplemental index must not break ordinary recall.
        if (!String(error.code).includes("SQLITE")) throw error;
      }
    }
    // A tentative pronunciation is neither a new alias nor a reason to
    // reinforce a memory. This channel is exclusive to otherwise empty results.
    if (hints[0]?.hint.via === "phonetic") touch = false;
    hints.forEach(({ item, weight, hint }, i) => {
      const entry = candidateMap.get(item.id) || lexicalEntry(item);
      entry.hint = hint;
      entry.hintWeight = weight;
      entry.hintRank = i + 1;
      candidateMap.set(item.id, entry);
    });

    // A request for what we said on a particular date must not inherit
    // off-date lexical, graph, vector or external results.
    if (temporalCue && (dateOnly || candidateMap.size < maxLimit)) {
      const timeHits = recallByTimeWindow(this, temporalCue, {
        scope:projectName&&!strictProject ? recallScope({...temporalOpts,layers,project:projectName,strictProject:true}) : scope,
        project: projectName,
        strictProject,
        limit: Math.max(maxLimit * 2, 16),
        ts,
        cfg,
        includeExpired,
        includeHistorical,
        includeSuperseded,
      });
      timeHits.forEach((item, idx) => {
        const existing = candidateMap.get(item.id);
        if (existing) {
          existing.tempRank = idx + 1;
          existing.item.temporalMatch = item.temporalMatch;
        } else if (!temporalCue.residualQuery || item.termCoverage > 0) {
          candidateMap.set(item.id, {
            ...lexicalEntry(item),
            tempRank: idx + 1,
          });
        }
      });
    }
    if (dateOnly || history) {
      scope.guardNeighbor=row=>historyVisible(row,cfg,ts,dateOnly || strictProject ? projectName : "") &&
        (!dateOnly || row.created_at>=temporalCue.startSec && row.created_at<=temporalCue.endSec);
    }
    const entries = [...candidateMap.values()].filter(entry=>!history ||
      historyVisible(entry.item,cfg,ts,strictProject ? projectName : ""));

    // Channel 3: Recency + importance + reinforcement ranking across candidates
    const recencyOrdered = entries.map(({ item }) => ({
      id: item.id,
      score: (0.4 + 0.6 * Number(item.importance || 0.5)) *
        (0.4 + 0.6 * Number(item.retention || 0)) * computeReinforcement(item),
    })).sort((a, b) => b.score - a.score);
    const recRankMap = new Map(recencyOrdered.map((e, idx) => [e.id, idx + 1]));

    // Multi-channel RRF fusion: sum(w_i / (K + rank_i)), re-normalized when vector channel is off
    const RRF_K = 60;
    const wLex = 1.0;
    const subBudget = subQueries.length ? 0.65 : 0;
    const wSub = subBudget / (subQueries.length || 1);
    const wGraph = literal ? 0 : 0.45;
    const wRec = 0.22;
    const wVec = vectorUsed ? 1.1 : 0;
    const totalW = wLex + wGraph + wRec + wVec;

    // An indexed occurrence of a pasted file name, flag, or version string
    // outranks a similar spelling. No additional SQL scan in the default mode.
    const pasted = !literal && !subQueries.length && q.length >= 3 && q.length <= 128 &&
      q.isWellFormed() && !q.includes("\0") &&
      (!/\s/.test(q) || /(?:--\w|->|=>)/.test(q)) &&
      /[/\\_:+%=#@]|[a-z0-9]\.[a-z0-9]|--\w|->/i.test(q);
    const speaker = literal || pasted ? "" : speakerIntent(query);
    const wantedRole = speaker === "assistant" && localPlan?.personal ? "user" : speaker;
    const personalContext = localPlan?.personal && !localPlan.factual && !localPlan.direction && !subQueries.length;
    const bestLexScore = ftsResults[0]?.score || 1;
    const fused = entries.map((entry) => {
      const recRank = recRankMap.get(entry.item.id) || entries.length;
      const hasLex = Boolean(entry.lexRank || entry.subQueryRanks?.size);
      const hasVec = Boolean(entry.vecRank);
      const hasTemp = Boolean(entry.tempRank);
      const matchedChannels = [];
      if (hasLex) matchedChannels.push("lexical");
      if (entry.hint) matchedChannels.push("assist");
      if (hasVec) matchedChannels.push("vector");
      if (entry.graphRank) matchedChannels.push("graph");
      if (hasTemp) matchedChannels.push("temporal");
      // Ordinal RRF alone almost ties adjacent ranks, even if #2 matched only a generic word.
      const relative = Math.min(1, entry.lexScore / bestLexScore);
      const matchWeight = entry.item.matchedAlias ? 1.12 : 0.7 + 0.15 * (entry.item.termCoverage ?? 1) + 0.15 * relative;
      let lexical = entry.lexRank ? wLex * matchWeight / (RRF_K + entry.lexRank) : 0;
      for (const rank of entry.subQueryRanks?.values() ?? []) lexical += wSub / (RRF_K + rank);
      // Keep the aggregate lexical budget constant relative to graph and vector.
      const hinted = entry.hint ? entry.hintWeight / (RRF_K + entry.hintRank) : 0;
      const tempWeight = dateOnly ? 0.7+0.3*entry.item.termCoverage :
        !temporalCue?.residualQuery ? 0.92 : (entry.item.termCoverage > 0 ? 0.85 : 0.48);
      const tempScore = hasTemp ? tempWeight / (RRF_K + entry.tempRank) : 0;
      const cLex = Math.max(lexical, hinted, tempScore) * wLex / (wLex + subBudget);
      const cGraph = entry.graphRank ? wGraph / (RRF_K + entry.graphRank) : 0;
      const graphOnly = !hasLex && !hasVec && !entry.hint && !hasTemp && entry.graphRank;
      const cRec = wRec / (RRF_K + recRank) * (graphOnly ? 0.5 : 1);
      const cVec = vectorUsed && entry.vecRank ? wVec / (RRF_K + entry.vecRank) : 0;
      const projWeight = !strictProject && projectName && isProjectMatch(entry.item, projectName) ? 1.25 : 1.0;
      const roleWeight = !(hasLex || entry.hint) ? 1 :
        personalContext && userContext(entry.item, entry.hint, cfg) ? 1.25 :
          wantedRole && entry.item.role === wantedRole ? 1.14 : 1;
      const inTempBoost = hasTemp && (hasLex || hasVec) ? 1.15 : 1.0;
      const verbatim = pasted && hasLex && (entry.item.body?.includes(q) || entry.item.title?.includes(q));
      const rrfRaw = ((cLex + cGraph + cRec + cVec) / totalW) * (RRF_K + 1) *
        projWeight * roleWeight * inTempBoost * (verbatim ? 1.32 : 1);

      const out = {
        ...entry.item,
        ...(verbatim ? { verbatim: q } : {}),
        ...(entry.hint ? { recallHint: entry.hint } : {}),
        matchedChannels,
        ...(entry.matchedSubQueries?.size ? { matchedSubQueries: [...entry.matchedSubQueries] } : {}),
        ...(vectorUsed ? { semanticScore: Number(entry.semSim.toFixed(4)) } : {}),
        score: Number(rrfRaw.toFixed(4)),
      };
      if (debug) {
        const diag = {
          matchedChannels,
          queryPlan: { literal, alternatives: phrases, isDecomposed: subQueries.length > 0, subQueries, coverageMode: resolvedCoverage },
          rrfScore: Number(rrfRaw.toFixed(6)),
          vectorUsed,
          vectorBackend: this.vectorBackend.getStatus(),
          projectWeight: projWeight,
          ...(wantedRole ? { speaker: wantedRole, roleWeight } : {}),
          ...(entry.hint ? { assist: { rank: entry.hintRank,
            weight: Number(entry.hintWeight.toFixed(3)), used: hinted > lexical } } : {}),
          ...(verbatim ? { verbatimWeight: 1.32 } : {}),
          asOf: typeof asOf === "number" && Number.isFinite(asOf) ? asOf : null,
          temporalDisabledByAsOf: asOf != null,
          temporal: temporalCue ? { label: temporalCue.label, rank: entry.tempRank || null, contribution: tempScore } : null,
          includeHistorical: Boolean(includeHistorical || includeSuperseded),
          weights: { lexical: wLex, graph: wGraph, recency: wRec, vector: wVec },
          contributions: { lexical: cLex, graph: cGraph, recency: cRec, vector: cVec, temporal: tempScore },
          channels: {
            lexical: { rank: entry.lexRank, rawScore: entry.lexScore },
            graph: { rank: entry.graphRank, edgeScore: Number(entry.graphScore.toFixed(4)) },
            recency: { rank: recRank, retention: entry.item.retention },
            vector: { rank: entry.vecRank, similarity: Number(entry.semSim.toFixed(4)) },
            temporal: { rank: entry.tempRank || null },
          },
        };
        out.debug = diag;
        out.rrfDebug = diag;
      }
      return out;
    });

    fused.sort((a, b) => b.score - a.score);
    const copies = includeEvidence || coverageMode !== "relevance" ? copyRoots(fused) : null;
    let selected = selectRecallHits(fused, {
      limit: maxLimit, mode: resolvedCoverage === "diverse" ? "diverse" : coverageMode, subQueries, copies, compact: Boolean(maxChars),
    });
    if (personalContext && !includeHistorical && !includeSuperseded && asOf == null &&
        coverageMode === "auto" && resolvedCoverage !== "diverse" && speaker !== "assistant") {
      selected = spreadPersonal(selected, fused, maxLimit, copies, item => userContext(item, item.recallHint, cfg));
    }
    const beforeHistory=selected;
    if (history && !pasted && speaker!=="assistant") {
      selected=completeHistory(this,selected,fused,history,{scope,cfg,at:ts,project:projectName},maxLimit);
      // Retrospective inspection must not reinforce the very row under review.
      touch=false;
    }
    if (assisted && !pasted && !dateOnly && !history?.first && !history?.last && !history?.timeline &&
        !includeHistorical && !includeSuperseded && !includeExpired && asOf==null &&
        coverageMode==="auto" && (!layerSet||layerSet.has("episodic"))) {
      selected=sessionAccounts(this,query,selected,beforeHistory,{cfg,at:ts,project:projectName,scope},maxLimit,history,speaker);
      if (selected.some(x=>x.previewRole || x.userRange || ["session-detail","history-coverage"].includes(x.recallHint?.via))) touch=false;
    }
    const terms = literal ? [literalTerm(query)] : subQueries.length
      ? [...new Map(subQueries.flatMap(q => recallTerms(q)).map(t => [t.forms.join("\n"), t])).values()]
      : recallTerms(lexicalQuery);
    const results = this._finalizeRecallResults(selected, {
      limit: maxLimit, touch: touch && !maxChars, annotate: true, detailLevel, skipProjection: includeEvidence || maxChars, ts, scope, terms,
    });
    const evidenceTerms = pasted ? [literalTerm(q)] : terms;
    const context = { subQueries, vectorUsed, externalHits, terms: evidenceTerms, copies, includeEvidence,
      personal: Boolean(localPlan?.personal),
      // A stripped natural-language question can leave just an article
      // or a pronoun. Several copies of "a" are still not corroboration.
      uninformative: assisted && !pasted && !subQueries.length &&
        /^(?:what|where|why|how|who|which|when|is|are|do|can)\b/i.test(q) && /^[a-zA-Z ?!'’]+$/.test(q) &&
        !/\b[A-Z]\b/.test(q) && terms.every(t => /^(?:a|an|the|i|it|my|me|is|we|us|you|by|of)$/.test(t.term)) };
    if (maxChars) {
      const brief = packRecallBrief(results, maxChars, context);
      if (touch) this._touchResults(brief.memories, ts);
      return brief;
    }
    if (!includeEvidence) return results;
    // Assess before projection so detailLevel cannot hide body matches or alerts.
    const evidence = this.assessEvidence(results, context);
    return { memories: this.projectDetailLevel(results, detailLevel, scope), evidence };
  }

  async backfillEmbeddings(limit = 50) {
    const cfg = this.loadConfig();
    const creds = resolveAiCredentials(cfg.ai);
    if (!creds.embeddingApiKey) {
      throw new Error("未配置 Embedding API Key，无法生成向量索引");
    }
    const maxNodes = Math.max(1, Math.min(200, Number(limit) || 50));
    const missing = this.db
      .prepare(`
        SELECT n.id, n.title, n.body, n.tags_json
        FROM nodes n
        LEFT JOIN node_embeddings e ON e.id = n.id AND e.model = ?
        WHERE n.lifecycle_state = 'active' AND e.id IS NULL
        ORDER BY n.importance DESC, n.created_at DESC
        LIMIT ?
      `)
      .all(creds.embeddingModel, maxNodes);

    let embedded = 0;
    const batchSize = 16;
    const ts = nowSec();

    for (let i = 0; i < missing.length; i += batchSize) {
      const batch = missing.slice(i, i + batchSize);
      const texts = batch.map((n) => `${n.title}\n${safeJsonParse(n.tags_json, []).join(" ")}\n${n.body}`);
      const vecs = await embedTexts(texts, cfg.ai, { timeoutMs: 15000 });
      this.sqliteStore.runInImmediateTransaction(() => {
        for (let j = 0; j < batch.length; j++) {
          const v = vecs[j];
          if (!v || v.length === 0) continue;
          this.sqliteStore.stmtUpsertEmbedding.run(batch[j].id, creds.embeddingModel, v.length, float32ToBuffer(v), ts);
          embedded++;
        }
      });
    }

    const totalRemaining = Number(
      this.db
        .prepare(`
          SELECT COUNT(*) AS cnt FROM nodes n
          LEFT JOIN node_embeddings e ON e.id = n.id AND e.model = ?
          WHERE n.lifecycle_state = 'active' AND e.id IS NULL
        `)
        .get(creds.embeddingModel)?.cnt || 0
    );

    return { embedded, remaining: totalRemaining, model: creds.embeddingModel };
  }

  listMemories({
    layer = null,
    query = "",
    project = null,
    lifecycle = "active",
    sort = "recent",
    limit = 50,
    offset = 0,
  } = {}) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    const off = Math.max(0, Number(offset) || 0);
    const projectName = typeof project === "string" ? project.trim() : "";

    if (query && query.trim()) {
      const layers = layer && VALID_LAYERS.includes(layer) ? [layer] : null;
      const items = this.recall({ query: query.trim(), layers, project: projectName, limit: lim, touch: false });
      return { total: items.length, items };
    }

    let where = "WHERE lifecycle_state = ?";
    const args = [lifecycle];
    if (layer && VALID_LAYERS.includes(layer)) {
      where += " AND layer = ?";
      args.push(layer);
    }

    const orderMap = {
      recent: "ORDER BY created_at DESC",
      access: "ORDER BY access_count DESC, created_at DESC",
      importance: "ORDER BY importance DESC, created_at DESC",
    };
    const orderSql = orderMap[sort] || orderMap.recent;

    if (projectName) {
      const allRows = this.db.prepare(`SELECT * FROM nodes ${where} ${orderSql}`).all(...args);
      const matched = allRows.filter((r) => isProjectMatch(r, projectName));
      let items = matched.slice(off, off + lim).map((r) => this.formatNodeSummary(r));
      if (sort === "retention_asc") {
        items = matched
          .map((r) => this.formatNodeSummary(r))
          .sort((a, b) => a.retention - b.retention)
          .slice(off, off + lim);
      }
      return { total: matched.length, items };
    }

    const countRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM nodes ${where}`).get(...args);
    const rows = this.db
      .prepare(`SELECT * FROM nodes ${where} ${orderSql} LIMIT ? OFFSET ?`)
      .all(...args, lim, off);
    let items = rows.map((r) => this.formatNodeSummary(r));
    if (sort === "retention_asc") {
      items.sort((a, b) => a.retention - b.retention);
    }
    return { total: Number(countRow?.cnt || 0), items };
  }

  listProjects() {
    const rows = this.db.prepare("SELECT extra_json FROM nodes WHERE lifecycle_state = 'active'").all();
    const counts = new Map();
    for (const r of rows) {
      const proj = String(safeJsonParse(r.extra_json, {})?.project || "").trim();
      if (proj) counts.set(proj, (counts.get(proj) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([project, count]) => ({ project, count }));
  }

  buildProjectBriefing(project, { maxChars = 900 } = {}) {
    const projName = String(project || "").trim();
    if (!projName) {
      return { project: "", nodeCount: 0, text: "", sections: {} };
    }
    const cfg = this.getConfig();
    const projLower = projName.toLowerCase();
    // SQLite NOCASE folds ASCII. Fall back to JS for names with cased non-ASCII letters.
    const rest = projName.replace(/[a-z]/gi, "");
    const scope = recallScope({ project: projName, strictProject: rest.toLowerCase() === rest.toUpperCase(), foldProject: true });
    const matched = this.db.prepare(`
      SELECT n.id, n.layer, n.title, substr(n.body, 1, 480) AS body, n.extra_json, n.tags_json, n.session_id
      FROM nodes n WHERE n.lifecycle_state = 'active' AND n.verification_state <> 'doubted'
        AND n.created_at <= ?${scope.sql}
      ORDER BY n.importance DESC, n.id ASC`)
      .all(scope.at, ...scope.args)
      .filter(r => memoryProject(r).toLowerCase() === projLower && !isIntimateProtectedRow(r, cfg) &&
        !isSessionQuarantined(r.session_id, cfg.quarantinedSessions));

    if (matched.length === 0) {
      return { project: projName, nodeCount: 0, text: "", sections: {} };
    }

    const pick = (layer, limit) =>
      matched
        .filter(r => r.layer === layer && (layer !== "goals" || (safeJsonParse(r.extra_json, {})?.status || "active") === "active"))
        .slice(0, limit)
        .map((r) => ({
          id: r.id,
          title: r.title,
          snippet: String(r.body || "").replace(/\s+/g, " ").trim().slice(0, 120),
          extra: safeJsonParse(r.extra_json, {}),
        }));

    const structural = pick("structural", 3);
    const goals = pick("goals", 3);
    const unresolved = pick("unresolved", 2);
    const knowledge = pick("knowledge", 3);

    const lines = [`【项目活地图：${projName}】（共关联 ${matched.length} 条记忆）`];
    if (structural.length) {
      lines.push("▪ 架构与规范：");
      structural.forEach((n) => lines.push(`  - [${n.id}] ${n.title}: ${n.snippet}`));
    }
    if (goals.length) {
      lines.push("▪ 进行中目标：");
      goals.forEach((g) => lines.push(`  - ${g.title}（进度 ${g.extra?.progress ?? 0}%）`));
    }
    if (unresolved.length) {
      lines.push("▪ 待解决疑点：");
      unresolved.forEach((n) => lines.push(`  - [${n.id}] ${n.title}: ${n.snippet}`));
    }
    if (knowledge.length) {
      lines.push("▪ 核心知识与避坑：");
      knowledge.forEach((n) => lines.push(`  - [${n.id}] ${n.title}: ${n.snippet}`));
    }

    let text = lines.join("\n");
    if (text.length > maxChars) {
      text = text.slice(0, maxChars - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
    }
    return {
      project: projName,
      nodeCount: matched.length,
      text,
      sections: { structural, goals, unresolved, knowledge },
    };
  }
}
