import { applyDiversitySelection, assessRecallEvidence, planLocalQuery } from "./retrieval-enhancements.mjs";
import {
  VALID_LAYERS,
  VALID_RECALL_STRICTNESS,
  VALID_DETAIL_LEVELS,
  nowSec,
  safeJsonParse,
  extractAbstract,
  extractQueryTerms,
  extractShortCjkTerms,
  buildFtsQuery,
  isProjectMatch,
  checkEvidenceFreshness,
  computeRetention,
  computeReinforcement,
  float32ToBuffer,
  bufferToFloat32,
} from "./engine-utils.mjs";
import {
  resolveAiCredentials,
  cosineSimilarity,
  embedTexts,
} from "./ai-client.mjs";
import { JsRerankVectorBackend } from "./vector-backend.mjs";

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

  formatNodeSummary(row, currentTs = nowSec()) {
    const retention = computeRetention(row, this.getConfig(), currentTs);
    const extra = safeJsonParse(row.extra_json, {});
    const abstract = String(row.abstract || "").trim() || extractAbstract({ title: row.title, body: row.body });
    return {
      id: row.id,
      layer: row.layer,
      title: row.title,
      abstract,
      preview: String(row.body || "").replace(/\s+/g, " ").trim().slice(0, 180),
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
      ...(Array.isArray(extra.evidence_files) && extra.evidence_files.length > 0
        ? { evidence_files: extra.evidence_files }
        : {}),
      ...(Array.isArray(extra.derived_from) && extra.derived_from.length > 0
        ? { derived_from: extra.derived_from }
        : {}),
      extra,
    };
  }

  annotateRecallSignals(items) {
    if (!Array.isArray(items) || items.length === 0) return items;
    const ids = [...new Set(items.map((x) => x?.id).filter(Boolean))];
    const conflictMap = new Map();

    if (ids.length > 0) {
      const placeholders = ids.map(() => "?").join(",");
      try {
        const contraRows = this.db
          .prepare(`
            SELECT e.source_id, e.target_id, ns.title AS source_title, ns.lifecycle_state AS source_state,
                   nt.title AS target_title, nt.lifecycle_state AS target_state
            FROM edges e
            LEFT JOIN nodes ns ON ns.id = e.source_id
            LEFT JOIN nodes nt ON nt.id = e.target_id
            WHERE e.relation = 'contradicts' AND (e.source_id IN (${placeholders}) OR e.target_id IN (${placeholders}))
          `)
          .all(...ids, ...ids);

        const pushConflict = (nodeId, entry) => {
          const list = conflictMap.get(nodeId) || [];
          if (list.length >= 4 || list.some((x) => x.type === entry.type && x.id === entry.id)) return;
          list.push(entry);
          conflictMap.set(nodeId, list);
        };

        const idSet = new Set(ids);
        for (const r of contraRows) {
          if (idSet.has(r.source_id) && r.target_id && r.target_state === "active") {
            pushConflict(r.source_id, { type: "contradicts", id: r.target_id, title: r.target_title || r.target_id });
          }
          if (idSet.has(r.target_id) && r.source_id && r.source_state === "active") {
            pushConflict(r.target_id, { type: "contradicts", id: r.source_id, title: r.source_title || r.source_id });
          }
        }

        const supRows = this.db
          .prepare(`
            SELECT e.source_id, e.target_id, ns.title AS source_title, ns.lifecycle_state AS source_state
            FROM edges e
            LEFT JOIN nodes ns ON ns.id = e.source_id
            WHERE e.relation = 'supersedes' AND e.target_id IN (${placeholders})
          `)
          .all(...ids);

        for (const r of supRows) {
          if (r.source_id && r.source_state === "active") {
            pushConflict(r.target_id, { type: "superseded_by", id: r.source_id, title: r.source_title || r.source_id });
          }
        }
      } catch {
        // fail-open
      }
    }

    return items.map((item) => {
      if (!item || !item.id) return item;
      const alerts = [];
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

  _buildTemporalFilter({ includeExpired = false, includeHistorical = false, includeSuperseded = false, asOf = null, ts = nowSec() } = {}) {
    const asOfTs = typeof asOf === "number" && Number.isFinite(asOf) ? asOf : null;
    if (asOfTs !== null) {
      return {
        sql: " AND (n.valid_from IS NULL OR n.valid_from <= ?) AND (n.valid_until IS NULL OR n.valid_until > ?)",
        args: [asOfTs, asOfTs],
      };
    }
    const showHistorical = Boolean(includeHistorical || includeSuperseded);
    if (showHistorical) {
      if (includeExpired) return { sql: "", args: [] };
      return {
        sql: " AND (n.superseded_by IS NOT NULL OR n.valid_until IS NULL OR n.valid_until > ?)",
        args: [ts],
      };
    }
    if (includeExpired) {
      return { sql: " AND n.superseded_by IS NULL", args: [] };
    }
    return {
      sql: " AND n.superseded_by IS NULL AND (n.valid_until IS NULL OR n.valid_until > ?)",
      args: [ts],
    };
  }

  _matchesTemporalRow(row, { includeExpired = false, includeHistorical = false, includeSuperseded = false, asOf = null, ts = nowSec() } = {}) {
    const asOfTs = typeof asOf === "number" && Number.isFinite(asOf) ? asOf : null;
    if (asOfTs !== null) {
      if (row.valid_from != null && Number(row.valid_from) > asOfTs) return false;
      if (row.valid_until != null && Number(row.valid_until) <= asOfTs) return false;
      return true;
    }
    const showHistorical = Boolean(includeHistorical || includeSuperseded);
    if (showHistorical) {
      if (includeExpired) return true;
      return Boolean(row.superseded_by) || row.valid_until == null || Number(row.valid_until) > ts;
    }
    if (row.superseded_by) return false;
    if (!includeExpired && row.valid_until != null && Number(row.valid_until) <= ts) return false;
    return true;
  }

  recall({
    query = "",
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
  } = {}) {
    const ts = nowSec();
    const cfg = this.getConfig();
    const maxLimit = Math.max(1, Math.min(50, Number(limit) || 8));
    const layerList =
      Array.isArray(layers) && layers.length > 0 ? layers.filter((l) => VALID_LAYERS.includes(l)) : null;
    const projectName = typeof project === "string" ? project.trim() : "";
    const mode = VALID_RECALL_STRICTNESS.includes(strictness) ? strictness : "balanced";
    const temporal = this._buildTemporalFilter({ includeExpired, includeHistorical, includeSuperseded, asOf, ts });

    const coreTerms = extractQueryTerms(query, { filterStopwords: true });
    const queryTerms =
      mode === "strict"
        ? coreTerms
        : coreTerms.length > 0
          ? coreTerms
          : extractQueryTerms(query, { filterStopwords: false });

    if (mode === "strict" && queryTerms.length < 2) {
      return [];
    }

    const ftsQuery =
      queryTerms.length > 0
        ? queryTerms.map((t) => `"${t}"`).join(" OR ")
        : buildFtsQuery(query, { filterStopwords: mode === "strict" });
    if (!ftsQuery && !allowFallback) {
      return [];
    }
    let candidates = [];

    if (ftsQuery) {
      let sql = `
        SELECT n.*, (-bm25(nodes_fts)) AS fts_score
        FROM nodes_fts f
        JOIN nodes n ON n.id = f.id
        WHERE nodes_fts MATCH ?
          AND n.lifecycle_state = 'active'
      `;
      const args = [ftsQuery];
      if (temporal.sql) {
        sql += temporal.sql;
        args.push(...temporal.args);
      }
      if (layerList) {
        sql += ` AND n.layer IN (${layerList.map(() => "?").join(",")})`;
        args.push(...layerList);
      }
      sql += " LIMIT ?";
      args.push(maxLimit * (projectName ? 8 : 6));
      try {
        candidates = this.db.prepare(sql).all(...args);
      } catch {
        candidates = [];
      }
    }

    if (candidates.length === 0 && allowFallback && mode !== "strict") {
      let sql = `
        SELECT n.*, 1.0 AS fts_score
        FROM nodes n
        WHERE n.lifecycle_state = 'active'
      `;
      const args = [];
      if (temporal.sql) {
        sql += temporal.sql;
        args.push(...temporal.args);
      }
      if (layerList) {
        sql += ` AND n.layer IN (${layerList.map(() => "?").join(",")})`;
        args.push(...layerList);
      }
      if (query && String(query).trim()) {
        const shortCjk = extractShortCjkTerms(query);
        const patterns = shortCjk.length > 0 ? shortCjk : [String(query).trim()];
        const clauses = [];
        for (const pat of patterns) {
          const escaped = String(pat).replace(/[\\%_]/g, "\\$&");
          const likePattern = `%${escaped}%`;
          clauses.push(
            "(n.title LIKE ? ESCAPE '\\' OR n.abstract LIKE ? ESCAPE '\\' OR n.body LIKE ? ESCAPE '\\' OR n.tags_json LIKE ? ESCAPE '\\' OR n.aliases_json LIKE ? ESCAPE '\\')"
          );
          args.push(likePattern, likePattern, likePattern, likePattern, likePattern);
        }
        sql += ` AND (${clauses.join(" OR ")})`;
      }
      sql += " ORDER BY n.importance DESC, n.created_at DESC LIMIT ?";
      args.push(maxLimit * (projectName ? 6 : 4));
      candidates = this.db.prepare(sql).all(...args);
    }

    if (strictProject && projectName) {
      candidates = candidates.filter((row) => isProjectMatch(row, projectName));
    }

    const scored = [];
    let activeCount = null;
    for (const row of candidates) {
      let hitCount = 0;
      let titleOrTagHits = 0;
      let coverage = 1.0;

      if (queryTerms.length > 0) {
        const titleTagHay = `${row.title || ""}\n${row.tags_json || ""}\n${row.aliases_json || ""}`.toLowerCase();
        const fullHay = `${titleTagHay}\n${row.body || ""}`.toLowerCase();
        for (const t of queryTerms) {
          if (fullHay.includes(t)) hitCount++;
          if (titleTagHay.includes(t)) titleOrTagHits++;
        }
        coverage = hitCount / queryTerms.length;

        if (mode === "strict") {
          const passesStrict =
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
        if (activeCount === null) {
          activeCount = Number(
            this.db.prepare("SELECT COUNT(*) AS c FROM nodes WHERE lifecycle_state = 'active'").get()?.c || 0
          );
        }
        if (activeCount <= 10) {
          ftsNorm = Math.max(ftsNorm, 2.0 + 3.0 * coverage);
        }
      }
      const retention = computeRetention(row, cfg, ts);
      const reinforcement = computeReinforcement(row);
      const impWeight = 0.4 + 0.6 * Number(row.importance || 0.5);
      const projMatch = projectName ? isProjectMatch(row, projectName) : false;
      const projWeight = !strictProject && projMatch ? 1.25 : 1.0;
      const covWeight = queryTerms.length > 0 ? 0.4 + 0.6 * coverage : 1.0;
      const score = ftsNorm * impWeight * retention * reinforcement * projWeight * covWeight;
      scored.push({
        ...this.formatNodeSummary(row, ts),
        body: row.body,
        projectMatch: projMatch,
        termCoverage: Number(coverage.toFixed(3)),
        score: Number(score.toFixed(4)),
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return this._finalizeRecallResults(scored, { limit: maxLimit, touch, annotate, detailLevel, skipProjection, ts });
  }

  _loadRelationsMap(ids, maxPerNode = 6) {
    const map = new Map();
    if (!Array.isArray(ids) || ids.length === 0) return map;
    const placeholders = ids.map(() => "?").join(",");
    try {
      const rows = this.db
        .prepare(`
          SELECT e.source_id, e.target_id, e.relation, e.weight,
                 ns.title AS source_title, ns.lifecycle_state AS source_state,
                 nt.title AS target_title, nt.lifecycle_state AS target_state
          FROM edges e
          LEFT JOIN nodes ns ON ns.id = e.source_id
          LEFT JOIN nodes nt ON nt.id = e.target_id
          WHERE e.source_id IN (${placeholders}) OR e.target_id IN (${placeholders})
          ORDER BY e.weight DESC
        `)
        .all(...ids, ...ids);
      const idSet = new Set(ids);
      const pushRel = (nodeId, entry) => {
        const list = map.get(nodeId) || [];
        if (list.length >= maxPerNode) return;
        if (list.some((x) => x.id === entry.id && x.relation === entry.relation && x.direction === entry.direction)) return;
        list.push(entry);
        map.set(nodeId, list);
      };
      for (const r of rows) {
        if (idSet.has(r.source_id) && r.target_id && r.target_state === "active") {
          pushRel(r.source_id, {
            id: r.target_id,
            title: r.target_title || r.target_id,
            relation: r.relation,
            direction: "out",
          });
        }
        if (idSet.has(r.target_id) && r.source_id && r.source_state === "active") {
          pushRel(r.target_id, {
            id: r.source_id,
            title: r.source_title || r.source_id,
            relation: r.relation,
            direction: "in",
          });
        }
      }
    } catch {}
    return map;
  }

  projectDetailLevel(items, detailLevel = "l1") {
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

    const relMap = this._loadRelationsMap(items.map((x) => x.id));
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
    { limit, touch = true, annotate = true, detailLevel = "l1", skipProjection = false, ts = nowSec() } = {}
  ) {
    const finalOut = Array.isArray(items) ? items.slice(0, limit) : [];
    if (touch && finalOut.length > 0 && !this.sqliteStore.schemaVersionMismatch) {
      const stmtTouch = this.db.prepare("UPDATE nodes SET access_count = access_count + 1, last_access = ? WHERE id = ?");
      this.sqliteStore.runInImmediateTransaction(() => {
        for (const item of finalOut) stmtTouch.run(ts, item.id);
      });
    }
    const annotated = annotate ? this.annotateRecallSignals(finalOut) : finalOut;
    return skipProjection ? annotated : this.projectDetailLevel(annotated, detailLevel);
  }

  _collectGraphNeighbors(
    seedItems,
    { layerSet, includeExpired, includeHistorical = false, includeSuperseded = false, asOf = null, strictProject, projectName, ts }
  ) {
    const seeds = Array.isArray(seedItems) ? seedItems.slice(0, 6) : [];
    if (seeds.length === 0) return [];
    const seedIds = seeds.map((s) => s.id);
    const seedRankMap = new Map(seeds.map((s, idx) => [s.id, idx + 1]));
    const seedSet = new Set(seedIds);
    const placeholders = seedIds.map(() => "?").join(",");

    try {
      const edgeRows = this.db
        .prepare(`
          SELECT e.source_id, e.target_id, e.relation, e.weight
          FROM edges e
          WHERE (e.source_id IN (${placeholders}) OR e.target_id IN (${placeholders}))
            AND e.relation NOT IN ('contradicts', 'supersedes')
          ORDER BY e.weight DESC
          LIMIT 120
        `)
        .all(...seedIds, ...seedIds);

      const neighborScores = new Map();
      const perSeedQuota = new Map();
      for (const e of edgeRows) {
        let nbId = null;
        let seedId = null;
        let seedRank = 1;
        if (seedSet.has(e.source_id) && !seedSet.has(e.target_id)) {
          nbId = e.target_id;
          seedId = e.source_id;
          seedRank = seedRankMap.get(e.source_id) || 1;
        } else if (seedSet.has(e.target_id) && !seedSet.has(e.source_id)) {
          nbId = e.source_id;
          seedId = e.target_id;
          seedRank = seedRankMap.get(e.target_id) || 1;
        }
        if (!nbId || !seedId) continue;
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
        if (layerSet && !layerSet.has(row.layer)) continue;
        if (!this._matchesTemporalRow(row, { includeExpired, includeHistorical, includeSuperseded, asOf, ts })) continue;
        if (strictProject && projectName && !isProjectMatch(row, projectName)) continue;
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

  assessEvidence(items, ctx) {
    return assessRecallEvidence(items, ctx);
  }

  async recallHybrid({
    query = "",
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
    includeEvidence = false,
    externalHits = [],
  } = {}) {
    const maxLimit = Math.max(1, Math.min(50, Number(limit) || 8));
    const projectName = typeof project === "string" ? project.trim() : "";
    const ts = nowSec();
    const layerSet = Array.isArray(layers) && layers.length > 0 ? new Set(layers) : null;
    const temporalOpts = { includeExpired, includeHistorical, includeSuperseded, asOf, ts };
    const temporal = this._buildTemporalFilter(temporalOpts);

    // Channel 1: Lexical FTS5 candidates (raw, skipProjection avoids duplicate relation queries)
    const plan = planLocalQuery(query, extractQueryTerms);
    const subQueries = decompose && plan.isDecomposed ? plan.subQueries : [];
    const resolvedCoverage = coverageMode === "auto" ? plan.suggestedCoverageMode : coverageMode;
    const lexicalOptions = {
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
    const ftsResults = this.recall({ ...lexicalOptions, query: plan.primaryQuery });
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
        entry.matchedSubQueries.add(subQ);
        candidateMap.set(item.id, entry);
      });
    });

    // Channel 2: 1-hop Graph neighborhood expansion from top lexical seeds
    const graphNeighbors = this._collectGraphNeighbors(ftsResults, {
      layerSet,
      ...temporalOpts,
      strictProject,
      projectName,
    });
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
    const cfg = this.loadConfig();
    const creds = resolveAiCredentials(cfg.ai);
    const q = String(query || "").trim();
    let vectorUsed = false;

    if (creds.embeddingEnabled && creds.embeddingApiKey && q) {
      try {
        const poolIds = [...candidateMap.keys()];
        const poolSet = new Set(poolIds);
        const remainingSlots = Math.max(0, 200 - poolIds.length);
        if (remainingSlots > 0) {
          let extraSql = `
            SELECT n.id, n.extra_json, n.tags_json
            FROM node_embeddings e
            JOIN nodes n ON n.id = e.id
            WHERE e.model = ? AND n.lifecycle_state = 'active'
          `;
          const extraArgs = [creds.embeddingModel];
          if (layerSet && layerSet.size > 0) {
            const lArr = [...layerSet];
            extraSql += ` AND n.layer IN (${lArr.map(() => "?").join(",")})`;
            extraArgs.push(...lArr);
          }
          if (temporal.sql) {
            extraSql += temporal.sql;
            extraArgs.push(...temporal.args);
          }
          if (strictProject && projectName) {
            const quotedProj = JSON.stringify(projectName).replace(/[\\%_]/g, "\\$&");
            const prefixedTag = JSON.stringify(`project:${projectName}`).replace(/[\\%_]/g, "\\$&");
            extraSql +=
              " AND (n.extra_json LIKE ? ESCAPE '\\' OR n.tags_json LIKE ? ESCAPE '\\' OR n.tags_json LIKE ? ESCAPE '\\')";
            extraArgs.push(`%${quotedProj}%`, `%${quotedProj}%`, `%${prefixedTag}%`);
          }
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
            if (!this._matchesTemporalRow(row, temporalOpts)) continue;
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

    const entries = [...candidateMap.values()];


    // Channel 3: Recency + importance + reinforcement ranking across candidates
    const recencyOrdered = [...entries].sort((a, b) => {
      const sa =
        (0.4 + 0.6 * Number(a.item.importance || 0.5)) *
        (0.4 + 0.6 * Number(a.item.retention || 0)) *
        computeReinforcement(a.item);
      const sb =
        (0.4 + 0.6 * Number(b.item.importance || 0.5)) *
        (0.4 + 0.6 * Number(b.item.retention || 0)) *
        computeReinforcement(b.item);
      return sb - sa;
    });
    const recRankMap = new Map(recencyOrdered.map((e, idx) => [e.item.id, idx + 1]));

    // Multi-channel RRF fusion: sum(w_i / (K + rank_i)), re-normalized when vector channel is off
    const RRF_K = 60;
    const wLex = 1.0;
    const subBudget = subQueries.length ? 0.65 : 0;
    const wSub = subBudget / (subQueries.length || 1);
    const wGraph = 0.45;
    const wRec = 0.22;
    const wVec = vectorUsed ? 1.1 : 0;
    const totalW = wLex + wGraph + wRec + wVec;

    const fused = entries.map((entry) => {
      const recRank = recRankMap.get(entry.item.id) || entries.length;
      const hasLex = Boolean(entry.lexRank || entry.subQueryRanks?.size);
      const hasVec = Boolean(entry.vecRank);
      const matchedChannels = [];
      if (hasLex) matchedChannels.push("lexical");
      if (hasVec) matchedChannels.push("vector");
      if (entry.graphRank) matchedChannels.push("graph");
      let lexical = entry.lexRank ? wLex / (RRF_K + entry.lexRank) : 0;
      for (const rank of entry.subQueryRanks?.values() ?? []) lexical += wSub / (RRF_K + rank);
      // Keep the aggregate lexical budget constant relative to graph and vector.
      const cLex = lexical * wLex / (wLex + subBudget);
      const cGraph = entry.graphRank ? wGraph / (RRF_K + entry.graphRank) : 0;
      const graphOnly = !hasLex && !hasVec && entry.graphRank;
      const cRec = wRec / (RRF_K + recRank) * (graphOnly ? 0.5 : 1);
      const cVec = vectorUsed && entry.vecRank ? wVec / (RRF_K + entry.vecRank) : 0;
      const projWeight = !strictProject && projectName && isProjectMatch(entry.item, projectName) ? 1.25 : 1.0;
      const rrfRaw = ((cLex + cGraph + cRec + cVec) / totalW) * (RRF_K + 1) * projWeight;

      const out = {
        ...entry.item,
        matchedChannels,
        ...(entry.matchedSubQueries?.size ? { matchedSubQueries: [...entry.matchedSubQueries] } : {}),
        ...(vectorUsed ? { semanticScore: Number(entry.semSim.toFixed(4)) } : {}),
        score: Number(rrfRaw.toFixed(4)),
      };
      if (debug) {
        const diag = {
          matchedChannels,
          queryPlan: { isDecomposed: subQueries.length > 0, subQueries, coverageMode: resolvedCoverage },
          rrfScore: Number(rrfRaw.toFixed(6)),
          vectorUsed,
          vectorBackend: this.vectorBackend.getStatus(),
          projectWeight: projWeight,
          asOf: typeof asOf === "number" && Number.isFinite(asOf) ? asOf : null,
          includeHistorical: Boolean(includeHistorical || includeSuperseded),
          weights: { lexical: wLex, graph: wGraph, recency: wRec, vector: wVec },
          channels: {
            lexical: { rank: entry.lexRank, rawScore: entry.lexScore },
            graph: { rank: entry.graphRank, edgeScore: Number(entry.graphScore.toFixed(4)) },
            recency: { rank: recRank, retention: entry.item.retention },
            vector: { rank: entry.vecRank, similarity: Number(entry.semSim.toFixed(4)) },
          },
        };
        out.debug = diag;
        out.rrfDebug = diag;
      }
      return out;
    });

    fused.sort((a, b) => b.score - a.score);
    const selected = resolvedCoverage === "diverse" ? applyDiversitySelection(fused, {
      limit: maxLimit, mode: "diverse",
      keyFn: x => x.project ? `proj:${x.project}` : `layer:${x.layer}`,
    }) : fused;
    const results = this._finalizeRecallResults(selected, {
      limit: maxLimit, touch, annotate: true, detailLevel, skipProjection: includeEvidence, ts,
    });
    if (!includeEvidence) return results;
    // Assess before projection so detailLevel cannot hide body matches or alerts.
    const evidence = this.assessEvidence(results, { subQueries, vectorUsed, externalHits });
    return { memories: this.projectDetailLevel(results, detailLevel), evidence };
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
    const all = this.db
      .prepare("SELECT * FROM nodes WHERE lifecycle_state = 'active' ORDER BY importance DESC, id ASC")
      .all();

    const projLower = projName.toLowerCase();
    const matched = all.filter((r) => {
      const extra = safeJsonParse(r.extra_json, {});
      if (String(extra?.project || "").trim().toLowerCase() === projLower) return true;
      const tags = safeJsonParse(r.tags_json, []);
      return tags.some((t) => String(t).toLowerCase() === `项目:${projLower}`);
    });

    if (matched.length === 0) {
      return { project: projName, nodeCount: 0, text: "", sections: {} };
    }

    const pick = (layer, limit) =>
      matched
        .filter((r) => r.layer === layer)
        .slice(0, limit)
        .map((r) => ({
          id: r.id,
          title: r.title,
          snippet: String(r.body || "").replace(/\s+/g, " ").trim().slice(0, 120),
          extra: safeJsonParse(r.extra_json, {}),
        }));

    const structural = pick("structural", 3);
    const goals = pick("goals", 3).filter((g) => (g.extra?.status || "active") === "active");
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
      text = text.slice(0, maxChars - 1) + "…";
    }
    return {
      project: projName,
      nodeCount: matched.length,
      text,
      sections: { structural, goals, unresolved, knowledge },
    };
  }
}
