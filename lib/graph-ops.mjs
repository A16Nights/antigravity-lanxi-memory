import fs from "node:fs";
import {
  MAINTAINABLE_SQL,
  VALID_LAYERS,
  isSameFsPath,
  nowSec,
  safeJsonParse,
  clampNum,
  computeRetention,
  mergeEvidenceFiles,
  memoryProject,
} from "./engine-utils.mjs";
import { markSources } from "./memory-trace.mjs";
import { synthesizeConsolidation } from "./ai-client.mjs";

export class GraphOps {
  constructor({
    sqliteStore,
    getConfig,
    loadConfig,
    getPublicConfig,
    formatNodeSummary,
    writeMemory,
    updateMemory,
    forgetMemory,
    readMemory,
    persistNodeToDisk,
    nodeFilePath,
    writeFileAtomic,
    markIndexFresh,
    checkDiskFreshness,
    vaultDir,
    dataDir,
  }) {
    this.sqliteStore = sqliteStore;
    this.getConfig = getConfig;
    this.loadConfig = loadConfig;
    this.getPublicConfig = getPublicConfig;
    this.formatNodeSummary = formatNodeSummary;
    this.writeMemory = writeMemory;
    this.updateMemory = updateMemory;
    this.forgetMemory = forgetMemory;
    this.readMemory = readMemory;
    this.persistNodeToDisk = persistNodeToDisk;
    this.nodeFilePath = nodeFilePath;
    this.writeFileAtomic = writeFileAtomic;
    this.markIndexFresh = markIndexFresh;
    this.checkDiskFreshness = checkDiskFreshness;
    this.vaultDir = vaultDir;
    this.dataDir = dataDir;
  }

  get db() {
    return this.sqliteStore.db;
  }

  linkMemories(sourceId, targetId, relation = "related_to", weight = 1.0) {
    const src = this.db.prepare("SELECT * FROM nodes WHERE id = ?").get(String(sourceId || ""));
    if (!src) throw new Error(`源节点不存在: ${sourceId}`);
    const dst = this.db.prepare("SELECT id FROM nodes WHERE id = ?").get(String(targetId || ""));
    if (!dst) throw new Error(`目标节点不存在: ${targetId}`);

    const ts = nowSec();
    const rel = String(relation || "related_to");
    const safeWeight = clampNum(weight, 0, 10);
    const existingEdges = this.sqliteStore.getOutgoingEdges(src.id, { forDisk: true });
    const nextEdges = existingEdges.filter((e) => !(e.target === dst.id && e.relation === rel));
    nextEdges.push({ target: dst.id, relation: rel, weight: safeWeight });

    // Pin new manual derivations just like cg_write, without retroactively
    // certifying old links. Additional edges beyond the metadata cap still work.
    let addOrigin = false;
    if (rel === "derived_from" && !existingEdges.some(e => e.target === dst.id && e.relation === rel)) {
      const previous = safeJsonParse(src.extra_json, {});
      const ids = Array.isArray(previous?.derived_from) ? previous.derived_from : [];
      if (!ids.includes(dst.id) && ids.length < 32) {
        const extra = { ...previous, derived_from: [...ids, dst.id] };
        markSources(this, extra, memoryProject(src), previous || {});
        src.extra_json = JSON.stringify(extra);
        src.updated_at = ts;
        addOrigin = true;
      }
    }

    const oldPath = src.file_path || "";
    const hadOldFile = Boolean(oldPath && fs.existsSync(oldPath));
    const oldContent = hadOldFile ? fs.readFileSync(oldPath, "utf8") : null;
    const expectedTargetPath =
      typeof this.nodeFilePath === "function"
        ? this.nodeFilePath(src.lifecycle_state === "archived" ? "archive" : src.layer, src.id)
        : oldPath;
    const sameFilePath = hadOldFile && isSameFsPath(oldPath, expectedTargetPath);
    const hadPrevTarget = Boolean(!sameFilePath && expectedTargetPath && fs.existsSync(expectedTargetPath));
    const prevTargetContent = hadPrevTarget ? fs.readFileSync(expectedTargetPath, "utf8") : null;

    let writtenPath = expectedTargetPath;
    try {
      writtenPath = this.persistNodeToDisk(src, nextEdges, { pruneDuplicates: false });
      this.sqliteStore.runInImmediateTransaction(() => {
        if (addOrigin) {
          this.db.prepare("UPDATE nodes SET extra_json=?, updated_at=? WHERE id=?").run(src.extra_json,ts,src.id);
        }
        this.sqliteStore.stmtUpsertEdge.run(src.id, dst.id, rel, safeWeight, ts);
        this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
        this.sqliteStore.logAudit("link", src.id, { targetId: dst.id, relation: rel });
      });
    } catch (err) {
      const writeBack = (p, c) => {
        if (typeof this.writeFileAtomic === "function") this.writeFileAtomic(p, c);
        else fs.writeFileSync(p, c, "utf8");
      };
      try {
        if (sameFilePath) {
          if (oldContent !== null) writeBack(oldPath, oldContent);
        } else {
          if (hadPrevTarget && prevTargetContent !== null) writeBack(expectedTargetPath, prevTargetContent);
          else if (writtenPath && fs.existsSync(writtenPath)) fs.unlinkSync(writtenPath);
        }
      } catch {}
      throw err;
    }
    return { linked: true, sourceId: src.id, targetId: dst.id, relation: rel };
  }

  getGraph({ centerId = null, limit = 80, layers = null } = {}) {
    const maxNodes = Math.max(10, Math.min(200, Number(limit) || 80));
    let nodes = [];
    let edges = [];

    if (centerId) {
      const center = this.db.prepare("SELECT * FROM nodes WHERE id = ?").get(String(centerId));
      if (center) {
        const directEdges = this.db
          .prepare("SELECT * FROM edges WHERE source_id = ? OR target_id = ? LIMIT 150")
          .all(center.id, center.id);
        const ids = new Set([center.id]);
        for (const e of directEdges) {
          ids.add(e.source_id);
          ids.add(e.target_id);
        }
        const idArr = [...ids].slice(0, maxNodes);
        const placeholders = idArr.map(() => "?").join(",");
        nodes = this.db.prepare(`SELECT * FROM nodes WHERE id IN (${placeholders})`).all(...idArr);
        edges = directEdges.filter((e) => ids.has(e.source_id) && ids.has(e.target_id));
      }
    }

    if (nodes.length === 0) {
      const layerList = Array.isArray(layers) && layers.length > 0 ? layers.filter((l) => VALID_LAYERS.includes(l)) : null;
      if (layerList) {
        const sql = `
          SELECT n.*,
            (SELECT COUNT(*) FROM edges e WHERE e.source_id = n.id OR e.target_id = n.id) AS deg
          FROM nodes n
          WHERE n.lifecycle_state = 'active'
            AND n.layer IN (${layerList.map(() => "?").join(",")})
          ORDER BY deg DESC, n.importance DESC, n.created_at DESC LIMIT ?
        `;
        nodes = this.db.prepare(sql).all(...layerList, maxNodes);
      } else {
        const pool = this.db
          .prepare(`
            SELECT n.*,
              (SELECT COUNT(*) FROM edges e WHERE e.source_id = n.id OR e.target_id = n.id) AS deg
            FROM nodes n
            WHERE n.lifecycle_state = 'active'
            ORDER BY deg DESC, n.importance DESC, n.last_access DESC, n.created_at DESC
            LIMIT 800
          `)
          .all();

        const picked = new Map();
        const addNode = (r) => {
          if (picked.size < maxNodes && !picked.has(r.id)) picked.set(r.id, r);
        };

        const edgeQuota = Math.min(24, Math.floor(maxNodes * 0.28));
        for (const r of pool) {
          if (picked.size >= edgeQuota) break;
          if (Number(r.deg || 0) > 0) addNode(r);
        }

        const corePool = [];
        const midPool = [];
        const outerPool = [];
        for (const r of pool) {
          if (picked.has(r.id)) continue;
          const isCore = Boolean(r.protected) || r.layer === "anchor" || r.layer === "self" || r.layer === "goals";
          if (isCore) corePool.push(r);
          else if (r.layer === "episodic") outerPool.push(r);
          else midPool.push(r);
        }

        const rem = Math.max(0, maxNodes - picked.size);
        const qCore = Math.round(rem * 0.32);
        const qMid = Math.round(rem * 0.36);
        const qOuter = Math.max(0, rem - qCore - qMid);

        for (const r of corePool.slice(0, qCore)) addNode(r);
        for (const r of midPool.slice(0, qMid)) addNode(r);
        for (const r of outerPool.slice(0, qOuter)) addNode(r);

        if (picked.size < maxNodes) {
          for (const r of [...midPool.slice(qMid), ...outerPool.slice(qOuter), ...corePool.slice(qCore)]) {
            if (picked.size >= maxNodes) break;
            addNode(r);
          }
        }
        nodes = [...picked.values()];
      }

      const idSet = new Set(nodes.map((n) => n.id));
      if (idSet.size > 0) {
        const allEdges = this.db.prepare("SELECT * FROM edges LIMIT 2000").all();
        edges = allEdges.filter((e) => idSet.has(e.source_id) && idSet.has(e.target_id));
      }
    }

    const degMap = new Map();
    for (const e of edges) {
      degMap.set(e.source_id, (degMap.get(e.source_id) || 0) + 1);
      degMap.set(e.target_id, (degMap.get(e.target_id) || 0) + 1);
    }

    return {
      nodes: nodes.map((n) => ({ ...this.formatNodeSummary(n), deg: degMap.get(n.id) || Number(n.deg || 0) })),
      edges,
    };
  }

  listGoals() {
    const rows = this.db
      .prepare(`SELECT * FROM nodes WHERE layer = 'goals' AND lifecycle_state = 'active'
        AND (valid_from IS NULL OR valid_from <= $at) AND (valid_until IS NULL OR valid_until > $at)
        AND (superseded_by IS NULL OR valid_until > $at) ORDER BY importance DESC, created_at DESC`)
      .all({ $at: nowSec() });
    return rows.map((r) => this.formatNodeSummary(r));
  }

  upsertGoal({ id = null, title, content = "", status = "active", priority = "medium", progress = 0, deadline = null } = {}) {
    if (id) {
      const existing = this.db.prepare("SELECT * FROM nodes WHERE id = ? AND layer = 'goals'").get(id);
      if (existing) {
        return this.updateMemory(id, {
          title: title ?? existing.title,
          content: content || existing.body,
          importanceSource: "confirmed",
          confirmedBy: "goal",
          extra: { status, priority, progress: clampNum(progress, 0, 100), deadline },
        });
      }
    }
    if (!title && !content) throw new Error("目标标题或内容不能为空");
    const imp = priority === "high" ? 0.9 : priority === "low" ? 0.7 : 0.8;
    const res = this.writeMemory({
      id,
      layer: "goals",
      title: title || content.slice(0, 60),
      content: content || title,
      importance: imp,
      protected: true,
      importanceSource: "confirmed",
      confirmedBy: "goal",
      tags: ["goal", status],
      extra: { status, priority, progress: clampNum(progress, 0, 100), deadline },
    });
    return this.readMemory(res.id);
  }

  reflect({ title, content, layer = "self", basedOnIds = [], importance = 0.75, tags = [], project, importanceSource, confirmedBy } = {}) {
    const targetLayer = layer === "unresolved" ? "unresolved" : "self";
    const validBasedOn = [...new Set((basedOnIds || []).map((x) => String(x || "").trim()).filter(Boolean))].filter((bid) =>
      Boolean(this.db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(bid))
    );
    const res = this.writeMemory({
      layer: targetLayer,
      title,
      content,
      importance,
      project,
      importanceSource,
      confirmedBy,
      tags: [...new Set(["reflection", ...tags])],
      edges: validBasedOn.map((bid) => ({ target: bid, relation: "derived_from", weight: 1.0 })),
    });
    return this.readMemory(res.id);
  }

  getMaintenanceQueue() {
    const ts = nowSec();
    const cfg = this.getConfig();
    const episodicRows = this.db
      .prepare(`SELECT * FROM nodes WHERE layer = 'episodic' AND ${MAINTAINABLE_SQL} ORDER BY created_at DESC LIMIT 600`)
      .all({ $at: ts });

    const toPromote = [];
    const decaying = [];
    const recentEpisodic = [];
    let pendingEpisodicCount = 0;
    for (const r of episodicRows) {
      const retention = computeRetention(r, cfg, ts);
      const tags = safeJsonParse(r.tags_json, []);
      if (!r.protected && !tags.includes("consolidated")) {
        pendingEpisodicCount++;
        if (recentEpisodic.length < 40) {
          recentEpisodic.push({ ...this.formatNodeSummary(r, ts), retention: Number(retention.toFixed(4)) });
        }
      }
      if (Number(r.access_count) >= 2 || (Number(r.importance) >= 0.55 && !r.protected)) {
        if (toPromote.length < 30) {
          toPromote.push({ ...this.formatNodeSummary(r, ts), retention: Number(retention.toFixed(4)) });
        }
      } else if (!r.protected && retention < 0.55) {
        if (decaying.length < 30) {
          decaying.push({ ...this.formatNodeSummary(r, ts), retention: Number(retention.toFixed(4)) });
        }
      }
    }

    const unresolvedRows = this.db
      .prepare(`SELECT * FROM nodes WHERE layer = 'unresolved' AND ${MAINTAINABLE_SQL} ORDER BY created_at DESC LIMIT 50`)
      .all({ $at: ts });
    const unresolved = unresolvedRows.map((r) => this.formatNodeSummary(r, ts));

    return {
      toPromote,
      decaying,
      recentEpisodic,
      pendingEpisodicCount,
      unresolved,
      totalCount: toPromote.length + decaying.length,
    };
  }

  promoteMemory(id, targetLayer = "knowledge") {
    const safeTarget = ["knowledge", "structural", "self", "anchor"].includes(targetLayer) ? targetLayer : "knowledge";
    const current = this.readMemory(id);
    if (!current) throw new Error(`未找到节点: ${id}`);
    const updated = this.updateMemory(id, {
      layer: safeTarget,
      importance: Math.max(0.7, Number(current.importance || 0.7)),
      protected: true,
      importanceSource: "confirmed",
      confirmedBy: "maintain",
      override: true,
    });
    this.sqliteStore.logAudit("promote", id, { targetLayer: safeTarget });
    return updated;
  }

  touchMemory(id) {
    const ts = nowSec();
    const info = this.db.prepare("UPDATE nodes SET access_count = access_count + 1, last_access = ? WHERE id = ?").run(ts, id);
    if (info.changes === 0) throw new Error(`节点不存在: ${id}`);
    return this.readMemory(id);
  }

  setImportanceBatch({ ids = [], id = null, importance, confirm = false, confirmedBy = "user", override = false } = {}) {
    const rawList = [...(Array.isArray(ids) ? ids : []), ...(id ? [id] : [])]
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    const targetIds = [...new Set(rawList)];
    if (targetIds.length === 0) {
      throw new Error("请提供至少一个目标节点 id 或 ids");
    }

    const hasImp = importance !== undefined && importance !== null && importance !== "";
    const updated = [];
    const skipped = [];
    const unknownIds = [];

    for (const nid of targetIds) {
      const exists = this.db.prepare("SELECT id FROM nodes WHERE id = ?").get(nid);
      if (!exists) {
        unknownIds.push(nid);
        continue;
      }
      const patch = { override: Boolean(override) };
      if (hasImp) patch.importance = clampNum(importance, 0, 1);
      if (confirm) {
        patch.importanceSource = "confirmed";
        patch.confirmedBy = String(confirmedBy || "user").trim() || "user";
      }
      try {
        const res = this.updateMemory(nid, patch);
        updated.push({
          id: res.id,
          importance: res.importance,
          protected: res.protected,
          verification_state: res.verification_state,
        });
      } catch (err) {
        skipped.push({ id: nid, reason: err.message || String(err) });
      }
    }

    return { updated, skipped, unknownIds };
  }

  consolidateCluster({ sourceIds = [], title, summary, tags = [], targetLayer = "knowledge", archiveSources = false } = {}) {
    if (!summary || !String(summary).trim()) throw new Error("凝结摘要不能为空");
    const projects = new Set();
    let inheritedEvidence = [];
    for (const sid of sourceIds || []) {
      const src = this.readMemory(sid);
      projects.add(src ? memoryProject(src) : "");
      if (src?.evidence_files?.length) {
        inheritedEvidence = mergeEvidenceFiles(inheritedEvidence, src.evidence_files);
      }
    }
    const created = this.writeMemory({
      layer: VALID_LAYERS.includes(targetLayer) ? targetLayer : "knowledge",
      title: title || summary.slice(0, 60),
      content: summary,
      importance: 0.75,
      protected: true,
      importanceSource: "confirmed",
      confirmedBy: "maintain",
      tags: [...new Set(["consolidated", ...(tags || [])])],
      ...(projects.size === 1 && !projects.has("") ? { project: [...projects][0] } : {}),
      derived_from: sourceIds || [],
      ...(inheritedEvidence.length > 0 ? { evidence_files: inheritedEvidence } : {}),
      edges: (sourceIds || []).map((sid) => ({ target: sid, relation: "derived_from", weight: 1.0 })),
    });

    if (archiveSources) {
      for (const sid of sourceIds || []) {
        try {
          this.forgetMemory(sid, { reason: `consolidated_into:${created.id}`, override: false });
        } catch {}
      }
    }
    return this.readMemory(created.id);
  }

  async aiConsolidateCluster({ sourceIds = [], commit = false, targetLayer = null, archiveSources = false } = {}) {
    if (!Array.isArray(sourceIds) || sourceIds.length === 0) {
      throw new Error("请提供至少一个待凝结节点 ID");
    }
    const nodes = [];
    for (const sid of sourceIds.slice(0, 20)) {
      const n = this.readMemory(sid);
      if (n) nodes.push(n);
    }
    if (nodes.length === 0) {
      throw new Error("未找到有效的源记忆节点");
    }
    const cfg = this.loadConfig();
    const draft = await synthesizeConsolidation(nodes, cfg.ai);
    const chosenLayer = targetLayer || draft.targetLayer;

    if (!commit) {
      return { committed: false, preview: { ...draft, targetLayer: chosenLayer, sourceIds: nodes.map((n) => n.id) } };
    }

    const created = this.consolidateCluster({
      sourceIds: nodes.map((n) => n.id),
      title: draft.title,
      summary: draft.summary,
      tags: draft.tags,
      targetLayer: chosenLayer,
      archiveSources,
    });
    return { committed: true, node: created, preview: draft };
  }

  getOverview() {
    const layerRows = this.db
      .prepare("SELECT layer, COUNT(*) AS cnt FROM nodes WHERE lifecycle_state = 'active' GROUP BY layer")
      .all();
    const byLayer = {};
    let totalNodes = 0;
    for (const r of layerRows) {
      byLayer[r.layer] = Number(r.cnt);
      totalNodes += Number(r.cnt);
    }
    const protectedCount = Number(
      this.db.prepare("SELECT COUNT(*) AS cnt FROM nodes WHERE lifecycle_state = 'active' AND protected = 1").get()?.cnt || 0
    );
    const edgesCount = Number(this.db.prepare("SELECT COUNT(*) AS cnt FROM edges").get()?.cnt || 0);
    const embeddedCount = Number(this.db.prepare("SELECT COUNT(*) AS cnt FROM node_embeddings").get()?.cnt || 0);

    const anchorCount = (byLayer.anchor || 0) + (byLayer.self || 0) + (byLayer.goals || 0);
    const unresolvedCount = byLayer.unresolved || 0;
    const maint = this.getMaintenanceQueue();
    const fadingCount = maint.decaying.length;
    const risingCount = Math.max(0, totalNodes - anchorCount - unresolvedCount - fadingCount);
    const freshness = this.checkDiskFreshness({ force: true });

    const recentRows = this.db
      .prepare("SELECT * FROM nodes WHERE lifecycle_state = 'active' ORDER BY created_at DESC LIMIT 8")
      .all();

    return {
      totalNodes,
      activeGoals: Number(byLayer.goals || 0),
      episodicCount: Number(byLayer.episodic || 0),
      maintenanceCount: maint.totalCount,
      protectedCount,
      edgesCount,
      embeddedCount,
      dataStale: freshness.dataStale,
      freshness,
      tideBreakdown: {
        anchor: anchorCount,
        rising: risingCount,
        fading: fadingCount,
        unresolved: unresolvedCount,
      },
      byLayer,
      recentMemories: recentRows.map((r) => this.formatNodeSummary(r)),
      config: this.getPublicConfig(),
      vaultPath: this.vaultDir,
      dataDir: this.dataDir,
    };
  }
}
