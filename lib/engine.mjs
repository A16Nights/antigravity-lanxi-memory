import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { listUpcoming, cancelScheduled, hasPredecessors } from "./scheduled.mjs";
import {
  syncExternalSources as syncExtSourcesImpl,
  deleteExternalSourceData,
  searchExternalChunks,
} from "./external-sources.mjs";
import {
  loadAtlasState,
  saveAtlasState,
  scanProjectAtlas,
  syncAtlasToVault,
  normalizeCustomResources as normalizeAtlasResources,
  pathExists as pathExistsSafe,
  computeStats as computeAtlasStats,
  generateAtlasResourceId as slugOrHash,
  generateAtlasCategoryId,
  normalizeCustomCategories,
  isSafeAtlasCategoryId,
  ATLAS_RESOURCE_KINDS,
} from "./project-atlas.mjs";
import {
  DEFAULT_DATA_DIR,
  VALID_LAYERS,
  PROTECTED_LAYERS,
  VALID_WRITE_GATES,
  VALID_RECALL_STRICTNESS,
  VALID_DETAIL_LEVELS,
  VALID_VERIFICATION_STATES,
  EXTRA_META_KEYS,
  DEFAULT_CONFIG,
  ensureDir,
  isSameFsPath,
  sanitizeId,
  nowSec,
  sha256Short,
  safeJsonParse,
  clampNum,
  toFiniteNum,
  validitySeconds,
  extractAbstract,
  tokenizeForFts,
  extractQueryTerms,
  isHintUnconfirmed,
  isNodeProtected,
  memoryProject,
  normalizeDerivedFrom,
  normalizeEvidenceFiles,
  mergeEvidenceFiles,
  checkEvidenceFreshness,
  computeRetention,
  computeReinforcement,
} from "./engine-utils.mjs";
import {
  MarkdownStore,
  parseFrontmatter,
  extractTitle,
  extractWikiLinks,
} from "./store-markdown.mjs";
import { SqliteStore } from "./store-sqlite.mjs";
import { ConfigStore } from "./config-store.mjs";
import {
  findConflictCandidates,
  classifyConflictDeterministic,
  applyConflictResolution,
} from "./conflict-resolver.mjs";
import { MutationJournal, generateBatchId } from "./journal.mjs";
import { createVectorBackend } from "./vector-backend.mjs";
import { traceMemory, markSources } from "./memory-trace.mjs";
import { duplicateTurn, attributionMark } from "./user-trail.mjs";
import { RetrievalEngine } from "./retrieval.mjs";
import { GraphOps } from "./graph-ops.mjs";
import { importFromVault as importFromVaultImpl } from "./vault-importer.mjs";

export {
  DEFAULT_DATA_DIR,
  VALID_LAYERS,
  PROTECTED_LAYERS,
  VALID_WRITE_GATES,
  VALID_RECALL_STRICTNESS,
  VALID_DETAIL_LEVELS,
  VALID_VERIFICATION_STATES,
  DEFAULT_CONFIG,
  sanitizeId,
  nowSec,
  sha256Short,
  extractAbstract,
  tokenizeForFts,
  extractQueryTerms,
  parseFrontmatter,
  isHintUnconfirmed,
  isNodeProtected,
  normalizeDerivedFrom,
  normalizeEvidenceFiles,
  mergeEvidenceFiles,
  checkEvidenceFreshness,
  computeRetention,
  computeReinforcement,
};

export class LanxiEngine {
  constructor(dataDir = DEFAULT_DATA_DIR) {
    this.dataDir = dataDir;
    this.vaultDir = path.join(this.dataDir, "vault");
    this.configPath = path.join(this.dataDir, "config.json");
    this.dbPath = path.join(this.dataDir, "index.sqlite");

    this.markdownStore = new MarkdownStore(this.vaultDir);
    this.ensureDirs();
    this.configStore = new ConfigStore(this.dataDir, this.configPath);
    this._freshnessCache = null;
    this._freshnessCacheAt = 0;

    this.sqliteStore = new SqliteStore(this.dbPath);
    this.journal = new MutationJournal({
      sqliteStore: this.sqliteStore,
      markdownStore: this.markdownStore,
    });
    this.vectorBackend = createVectorBackend({
      sqliteStore: this.sqliteStore,
      backend: this.config?.vectorBackend || "js-rerank",
      extensionPath: this.config?.sqliteVecPath || process.env.LANXI_SQLITE_VEC_PATH || null,
    });
    this.retrieval = new RetrievalEngine({
      sqliteStore: this.sqliteStore,
      vectorBackend: this.vectorBackend,
      getConfig: () => this.config,
      loadConfig: () => this.loadConfig(),
    });
    this.graphOps = new GraphOps({
      sqliteStore: this.sqliteStore,
      getConfig: () => this.config,
      loadConfig: () => this.loadConfig(),
      getPublicConfig: () => this.getPublicConfig(),
      formatNodeSummary: (row, ts) => this.formatNodeSummary(row, ts),
      writeMemory: (opts) => this.writeMemory(opts),
      updateMemory: (id, patch) => this.updateMemory(id, patch),
      forgetMemory: (id, opts) => this.forgetMemory(id, opts),
      readMemory: (id) => this.readMemory(id),
      persistNodeToDisk: (node, edges, opts) => this.persistNodeToDisk(node, edges, opts),
      nodeFilePath: (layer, id) => this.nodeFilePath(layer, id),
      writeFileAtomic: (p, c) => this.writeFileAtomic(p, c),
      markIndexFresh: (tsMs) => this.markIndexFresh(tsMs),
      checkDiskFreshness: (opts) => this.checkDiskFreshness(opts),
      vaultDir: this.vaultDir,
      dataDir: this.dataDir,
    });
  }

  // ===== Compatibility accessors & thin delegates =====
  get config() { return this.configStore.config; }
  set config(v) { this.configStore.config = v; }
  get db() { return this.sqliteStore.db; }
  get stmtUpsertNode() { return this.sqliteStore.stmtUpsertNode; }
  set stmtUpsertNode(v) { this.sqliteStore.stmtUpsertNode = v; }
  get stmtDeleteFts() { return this.sqliteStore.stmtDeleteFts; }
  get stmtInsertFts() { return this.sqliteStore.stmtInsertFts; }
  get stmtUpsertEdge() { return this.sqliteStore.stmtUpsertEdge; }
  get stmtUpsertEmbedding() { return this.sqliteStore.stmtUpsertEmbedding; }
  get stmtAudit() { return this.sqliteStore.stmtAudit; }
  get backupsDir() { return this.markdownStore.backupsDir; }

  ensureDirs() {
    ensureDir(this.dataDir);
    this.markdownStore.ensureDirs();
  }

  close() { this.sqliteStore.close(); }
  logAudit(action, targetId, detail = {}) { this.sqliteStore.logAudit(action, targetId, detail); }
  runInImmediateTransaction(fn) { return this.sqliteStore.runInImmediateTransaction(fn); }
  checkpointWal(mode = "PASSIVE") { return this.sqliteStore.checkpointWal(mode); }
  upsertFtsForNode(node) { this.sqliteStore.upsertFtsForNode(node); }
  recordTurnAndCheck(conversationId, userText) { return this.sqliteStore.recordTurnAndCheck(conversationId, userText); }
  shouldIngestAndMark(conversationId, userText) { return this.sqliteStore.shouldIngestAndMark(conversationId, userText); }

  nodeFilePath(layer, id) { return this.markdownStore.nodeFilePath(layer, id); }
  writeFileAtomic(filePath, content) { this.markdownStore.writeFileAtomic(filePath, content); }
  persistNodeToDisk(node, extraEdges = [], opts = {}) { return this.markdownStore.persistNodeToDisk(node, extraEdges, opts); }
  pruneDuplicateNodeFiles(id, keepFilePath = null, opts = {}) { return this.markdownStore.pruneDuplicateNodeFiles(id, keepFilePath, opts); }
  createNodeBackup(row) { return this.markdownStore.createNodeBackup(row); }
  listBackups(id) { return this.markdownStore.listBackups(id); }

  // ===== Retrieval delegates =====
  formatNodeSummary(row, currentTs = nowSec()) { return this.retrieval.formatNodeSummary(row, currentTs); }
  annotateRecallSignals(items) { return this.retrieval.annotateRecallSignals(items); }
  recall(opts = {}) { return this.retrieval.recall(opts); }
  recallHybrid(opts = {}) { return this.retrieval.recallHybrid(opts); }
  backfillEmbeddings(limit = 50) { return this.retrieval.backfillEmbeddings(limit); }
  listMemories(opts = {}) { return this.retrieval.listMemories(opts); }
  listProjects() { return this.retrieval.listProjects(); }
  buildProjectBriefing(project, opts = {}) { return this.retrieval.buildProjectBriefing(project, opts); }

  // ===== Graph & Maintenance delegates =====
  linkMemories(sourceId, targetId, relation = "related_to", weight = 1.0) { return this.graphOps.linkMemories(sourceId, targetId, relation, weight); }
  getGraph(opts = {}) { return this.graphOps.getGraph(opts); }
  listGoals() { return this.graphOps.listGoals(); }
  upsertGoal(opts = {}) { return this.graphOps.upsertGoal(opts); }
  reflect(opts = {}) { return this.graphOps.reflect(opts); }
  getMaintenanceQueue() { return this.graphOps.getMaintenanceQueue(); }
  listUpcoming(opts = {}) { return listUpcoming(this, opts); }
  cancelScheduled(opts = {}) { return cancelScheduled(this, opts); }
  promoteMemory(id, targetLayer = "knowledge") { return this.graphOps.promoteMemory(id, targetLayer); }
  touchMemory(id) { return this.graphOps.touchMemory(id); }
  setImportanceBatch(opts = {}) { return this.graphOps.setImportanceBatch(opts); }
  consolidateCluster(opts = {}) { return this.graphOps.consolidateCluster(opts); }
  aiConsolidateCluster(opts = {}) { return this.graphOps.aiConsolidateCluster(opts); }
  getOverview() { return this.graphOps.getOverview(); }

  // ===== Config management (delegated to ConfigStore) =====
  loadConfig() { return this.configStore.loadConfig(); }
  getPublicConfig() { return this.configStore.getPublicConfig(); }
  saveConfig(cfg) { return this.configStore.saveConfig(cfg); }
  updateSettings(patch = {}) { return this.configStore.updateSettings(patch); }

  // ===== Freshness coordination =====
  markIndexFresh(tsMs = Date.now()) {
    this.sqliteStore.markIndexFresh(tsMs);
    this._freshnessCache = null;
    this._freshnessCacheAt = 0;
  }

  checkDiskFreshness({ force = false } = {}) {
    const nowMs = Date.now();
    if (!force && this._freshnessCache && nowMs - this._freshnessCacheAt < 3000) {
      return this._freshnessCache;
    }
    const baselineMs = this.sqliteStore.getIndexBaselineMs(nowMs);
    const { diskFileCount, staleFilesCount, maxDiskMtimeMs } = this.markdownStore.scanVaultStats(baselineMs);
    const dbNodeCount = this.sqliteStore.countAllNodes();
    let reason = "fresh";
    if (staleFilesCount > 0 && diskFileCount !== dbNodeCount) reason = "files_modified_and_count_mismatch";
    else if (staleFilesCount > 0) reason = "files_modified_on_disk";
    else if (diskFileCount !== dbNodeCount) reason = "file_count_mismatch";

    const res = {
      dataStale: staleFilesCount > 0 || diskFileCount !== dbNodeCount,
      staleFilesCount,
      diskFileCount,
      dbNodeCount,
      lastIndexedAt: Math.round(baselineMs),
      maxDiskMtimeMs: Math.round(maxDiskMtimeMs),
      reason,
    };
    this._freshnessCache = res;
    this._freshnessCacheAt = nowMs;
    return res;
  }

  // ===== Dual-write consistency orchestration (Markdown + SQLite) =====
  writeMemory(opts = {}) {
    const layer = VALID_LAYERS.includes(opts.layer) ? opts.layer : "episodic";
    const body = String(opts.content ?? opts.body ?? "").trim();
    if (!body) throw new Error("记忆正文不能为空");

    const confirmedByRaw = opts.confirmedBy || opts.importanceConfirmedBy;
    const confirmedBy = typeof confirmedByRaw === "string" ? confirmedByRaw.trim() : "";
    const rawImpSource = opts.importanceSource ?? opts.importance_source;
    const importanceSource = confirmedBy
      ? "confirmed"
      : rawImpSource === "hint" || rawImpSource === "confirmed"
        ? rawImpSource
        : this.config.writeGate !== "off"
          ? "hint"
          : undefined;

    if (
      this.config.writeGate === "strict" &&
      ["anchor", "self", "structural"].includes(layer) &&
      importanceSource !== "confirmed"
    ) {
      throw new Error(`strict 写入闸门已开启：写入 ${layer} 层需提供 importanceSource="confirmed" 或 confirmedBy`);
    }

    const ts = nowSec();
    const contentHash = sha256Short(`${layer}\n${body}`);

    // Equal Markdown can be a separate decision in a different project or validity window.
    const projectName = typeof opts.project === "string" ? opts.project.trim().slice(0, 80) : "";
    const projectKey = projectName || memoryProject(opts);
    const from = validitySeconds(opts.valid_from, "valid_from");
    const until = validitySeconds(opts.valid_until, "valid_until");
    if (from !== null && until !== null && until <= from) throw new Error("valid_until 必须晚于 valid_from");
    const explicitSupersedes = Array.isArray(opts.supersedes)
      ? opts.supersedes.map((x) => String(x || "").trim()).filter(Boolean)
      : typeof opts.supersedes === "string" && opts.supersedes.trim()
        ? [opts.supersedes.trim()]
        : [];
    const edgeDerivedIds = Array.isArray(opts.edges)
      ? opts.edges.filter((e) => e && e.target && e.relation === "derived_from").map((e) => String(e.target))
      : [];
    const rawDerived = [
      ...(Array.isArray(opts.derived_from) ? opts.derived_from : []),
      ...(Array.isArray(opts.derivedFrom) ? opts.derivedFrom : []),
      ...(Array.isArray(opts.extra?.derived_from) ? opts.extra.derived_from : []),
      ...edgeDerivedIds,
    ];
    const origins = normalizeDerivedFrom(rawDerived);
    // Identical summaries may be based on different evidence. Deduplicating
    // across distinct origins silently discards the later source list.
    const coversOrigins = row => {
      if (!origins.length) return true;
      const known = safeJsonParse(row.extra_json, {})?.derived_from;
      return Array.isArray(known) && origins.length === known.length && origins.every(id => known.includes(id));
    };
    const duplicates = this.db
      .prepare(`SELECT * FROM nodes WHERE layer = ? AND content_hash = ? AND lifecycle_state = 'active'
                AND superseded_by IS NULL AND (valid_until IS NULL OR valid_until > ?)`)
      .all(layer, contentHash, ts)
      .filter(r => memoryProject(r) === projectKey && r.valid_until === until &&
        coversOrigins(r) &&
        (from === null ? r.valid_from == null || r.valid_from <= ts : r.valid_from === from));
    const existing = duplicates.length && layer === "episodic"
      ? duplicateTurn(this.db, duplicates, opts, body, projectKey, ts) : duplicates[0];
    if (existing) {
      if (existing.valid_from > ts && explicitSupersedes.some(target =>
        this.sqliteStore.getNodeById(target)?.superseded_by !== existing.id)) {
        throw new Error("已有相同内容的排期，但替换目标不同，请先核实 upcoming 列表");
      }
      this.db.prepare("UPDATE nodes SET access_count = access_count + 1, last_access = ? WHERE id = ?").run(ts, existing.id);
      return {
        committed: true,
        deduplicated: true,
        id: existing.id,
        layer: existing.layer,
        protected: Boolean(existing.protected),
        filePath: existing.file_path,
      };
    }

    const prefix = layer === "goals" ? "goal" : layer === "unresolved" ? "unr" : "mem";
    const rawId = opts.id ? sanitizeId(opts.id) : `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    let id = rawId;
    if (this.db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(id)) {
      id = `${rawId}_${crypto.randomBytes(2).toString("hex")}`;
    }

    const importance = clampNum(opts.importance ?? (PROTECTED_LAYERS.has(layer) ? 0.85 : 0.5), 0, 1);
    const unconfirmedHint = importanceSource === "hint" && !confirmedBy;
    const layerLocked = PROTECTED_LAYERS.has(layer);
    const wantsProtect = Boolean(opts.protected) || importance >= Number(this.config.autoProtectImportance ?? 0.7);
    const protectionPendingConfirm = Boolean(!layerLocked && unconfirmedHint && wantsProtect);
    const isProtected = layerLocked || (!unconfirmedHint && wantsProtect);

    const tags = Array.isArray(opts.tags) ? opts.tags.map(String) : [];
    if (projectName) {
      const projTag = `项目:${projectName}`;
      if (!tags.includes(projTag)) tags.push(projTag);
    }

    const aliases = Array.isArray(opts.aliases) ? opts.aliases.map(String) : [];
    const title = extractTitle({ title: opts.title }, body, id);
    const abstract = extractAbstract({ abstract: opts.abstract, summary: opts.summary, title, body });
    const extra = opts.extra && typeof opts.extra === "object" ? { ...opts.extra } : {};
    delete extra.scheduled_change;
    delete extra.derived_marks;
    delete extra.user_mark;
    if (projectName) extra.project = projectName;
    if (typeof opts.source_ref === "string" && opts.source_ref.trim()) extra.source_ref = opts.source_ref.trim().slice(0, 140);
    if (typeof opts.rejection_reason === "string" && opts.rejection_reason.trim()) extra.rejection_reason = opts.rejection_reason.trim();
    if (importanceSource) extra.importance_source = importanceSource;
    if (confirmedBy) extra.importance_confirmed_by = confirmedBy;
    const rawEvidence = opts.evidence_files ?? opts.evidenceFiles;
    if (Array.isArray(rawEvidence) && rawEvidence.length > 0) {
      const normalizedEv = normalizeEvidenceFiles(rawEvidence);
      if (normalizedEv.length > 0) extra.evidence_files = normalizedEv;
    }
    if (origins.length) extra.derived_from = origins;
    markSources(this, extra, projectKey);
    const node = {
      id,
      layer,
      title,
      abstract,
      body,
      tags_json: JSON.stringify(tags),
      aliases_json: JSON.stringify(aliases),
      importance,
      protected: isProtected ? 1 : 0,
      confidence: clampNum(opts.confidence ?? 0.75, 0, 1),
      lifecycle_state: "active",
      verification_state: VALID_VERIFICATION_STATES.has(opts.verification_state)
        ? opts.verification_state
        : isProtected
          ? "verified"
          : "unverified",
      access_count: 0,
      last_access: ts,
      created_at: toFiniteNum(opts.created_at, ts),
      updated_at: ts,
      valid_from: from ?? toFiniteNum(opts.created_at, ts),
      valid_until: until,
      superseded_by: opts.superseded_by ? String(opts.superseded_by) : null,
      session_id: opts.session_id || null,
      role: opts.role || "assistant",
      source: opts.source || "lanxi-memory",
      file_path: "",
      content_hash: contentHash,
      extra_json: JSON.stringify(extra),
    };

    if (layer === "episodic" && node.role === "user") {
      extra.user_mark = attributionMark(node, opts.decisionGap);
      node.extra_json = JSON.stringify(extra);
    }

    const edgeObjs = [];
    for (const wl of extractWikiLinks(body)) edgeObjs.push({ target: wl, relation: "wiki_link", weight: 0.9 });
    if (Array.isArray(opts.edges)) {
      for (const e of opts.edges) {
        if (e && e.target) edgeObjs.push({ target: String(e.target), relation: e.relation || "related_to", weight: e.weight ?? 1.0 });
      }
    }

    const targetPath = this.nodeFilePath(node.layer, node.id);
    const hadPrevFile = fs.existsSync(targetPath);
    const prevFileContent = hadPrevFile ? fs.readFileSync(targetPath, "utf8") : null;

    const conflictActions = [];
    const rollbackHooks = [];
    const writeBatchId = generateBatchId("write");

    node.file_path = this.persistNodeToDisk(node, edgeObjs);
    try {
      this.runInImmediateTransaction(() => {
        this.stmtUpsertNode.run(
          node.id, node.layer, node.title, node.abstract, node.body, node.tags_json, node.aliases_json,
          node.importance, node.protected, node.confidence, node.lifecycle_state,
          node.verification_state, node.access_count, node.last_access,
          node.created_at, node.updated_at, node.valid_from, node.valid_until, node.superseded_by ?? null,
          node.session_id, node.role, node.source, node.file_path, node.content_hash, node.extra_json
        );
        this.upsertFtsForNode(node);
        for (const e of edgeObjs) this.stmtUpsertEdge.run(node.id, e.target, e.relation, e.weight ?? 1.0, ts);

        // 1. Apply explicit supersedes targets
        const handledTargets = new Set();
        for (const targetId of explicitSupersedes) {
          if (targetId === node.id || handledTargets.has(targetId)) continue;
          const targetRow = this.sqliteStore.getNodeById(targetId);
          if (node.valid_from > ts && !targetRow) throw new Error("定时替换需要同一项目下已存在的目标记忆");
          if (!targetRow) continue;
          const res = applyConflictResolution({
            sqliteStore: this.sqliteStore,
            markdownStore: this.markdownStore,
            journal: this.journal,
            batchId: writeBatchId,
            rollbackHooks,
            newNode: node,
            targetNode: targetRow,
            relation: "supersedes",
            reason: "explicit_supersedes",
            ts,
          });
          if (res.applied) {
            handledTargets.add(targetId);
            conflictActions.push(res);
          }
        }

        // 2. Optional zero-LLM deterministic conflict screening
        if (opts.detectConflicts !== false && node.layer !== "episodic" && node.valid_from <= ts) {
          const candidates = findConflictCandidates(this.sqliteStore, node, { limit: 5, ts });
          for (const { row: cand, overlap } of candidates) {
            if (handledTargets.has(cand.id) || cand.content_hash === node.content_hash) continue;
            const verdict = classifyConflictDeterministic(node, cand, overlap);
            if (!verdict) continue;
            const res = applyConflictResolution({
              sqliteStore: this.sqliteStore,
              markdownStore: this.markdownStore,
              journal: this.journal,
              batchId: writeBatchId,
              rollbackHooks,
              newNode: node,
              targetNode: cand,
              relation: verdict.relation,
              reason: verdict.reason,
              ts,
            });
            if (res.applied) {
              handledTargets.add(cand.id);
              conflictActions.push({ ...res, confidence: verdict.confidence, overlap: verdict.overlap });
            }
          }
        }

        this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
        this.logAudit("write", node.id, { layer: node.layer, importance: node.importance, protected: isProtected });
      });
    } catch (err) {
      for (let i = rollbackHooks.length - 1; i >= 0; i--) {
        try { rollbackHooks[i](); } catch {}
      }
      try {
        if (hadPrevFile && prevFileContent !== null) this.writeFileAtomic(node.file_path, prevFileContent);
        else if (node.file_path && fs.existsSync(node.file_path)) fs.unlinkSync(node.file_path);
      } catch {}
      throw err;
    }

    return {
      committed: true,
      deduplicated: false,
      id: node.id,
      layer: node.layer,
      title: node.title,
      importance: node.importance,
      protected: isProtected,
      protectionPendingConfirm,
      ...(conflictActions.length > 0 ? { conflictActions } : {}),
      filePath: node.file_path,
    };
  }

  readMemory(id, { neighborWindow = 0, userTrail, range, ifHash, padding = 0, trace, topics, asOf, expandTopic } = {}) {
    if (trace !== undefined) {
      if (neighborWindow !== 0 || userTrail !== undefined || range !== undefined || ifHash !== undefined || padding !== 0) {
        throw new Error("trace 不能与 neighborWindow、userTrail、range、padding 或 ifHash 混用");
      }
      return traceMemory(this, id, { trace, topics, asOf, expandTopic });
    }
    if (topics !== undefined || asOf !== undefined || expandTopic !== undefined) throw new Error("cg_read 的 topics、expandTopic 和 asOf 需要 trace");
    if (userTrail !== undefined && (!["before", "after"].includes(userTrail) ||
        !Number.isInteger(neighborWindow) || neighborWindow < 1 || neighborWindow > 3)) {
      throw new Error("userTrail 只支持 before 或 after，需指定 1 到 3 的 neighborWindow");
    }
    const row = this.sqliteStore.getNodeById(id);
    if (!row) return null;
    if (ifHash != null) {
      if (ifHash !== row.content_hash) throw new Error("记忆正文已变化，请重新召回再读取");
      // A direct Markdown edit may not have reached SQLite, even when the file
      // length and timestamp are unchanged. Verify only explicit guarded reads.
      // Reject stale cross-directory paths before reading disk so migrated vaults must rebuild.
      const expectedDir = path.join(this.vaultDir, row.lifecycle_state === "archived" ? "archive" : row.layer);
      if (!row.file_path || !isSameFsPath(path.dirname(row.file_path), expectedDir)) {
        throw new Error("记忆原文路径与当前数据目录不一致，请先重建索引再重新召回");
      }
      let disk;
      try { disk = parseFrontmatter(fs.readFileSync(row.file_path, "utf8")); }
      catch { throw new Error("无法读取记忆原文，请检查文件并重建索引"); }
      // Active layers follow the folder, and imported IDs are normalized on reindex.
      const folder = path.basename(path.dirname(row.file_path));
      const layer = folder === "archive" ? (VALID_LAYERS.includes(disk.meta.layer) ? disk.meta.layer : "episodic") : folder;
      if (disk.body !== row.body || layer !== row.layer || (disk.meta.id && sanitizeId(disk.meta.id) !== row.id)) {
        throw new Error("记忆原文已变化，请先重建索引再重新召回");
      }
    }
    if (!Number.isInteger(padding) || padding < 0 || padding > 1024 || (padding && range == null)) {
      throw new Error("padding 需要配合 range 使用，前后各扩展 0–1024 个字符");
    }
    if (range != null) {
      if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger) ||
          range[0] < 0 || range[0] >= row.body.length || range[1] <= range[0] || range[1] - range[0] > 4096) {
        throw new Error("range 需要正文中的 [起点, 终点) 偏移，最多 4096 个 UTF-16 单元");
      }
      let [start, end] = range;
      end = Math.min(end, row.body.length);
      if (/[\uDC00-\uDFFF]/.test(row.body[start]) || /[\uD800-\uDBFF]/.test(row.body[end - 1])) {
        throw new Error("range 边界不能截断 Unicode 字符");
      }
      if (padding) {
        const pad = Math.min(padding, Math.floor((4096 - end + start) / 2));
        start = Math.max(0, start - pad);
        end = Math.min(row.body.length, end + pad);
        if (/[\uDC00-\uDFFF]/.test(row.body[start])) start++;
        if (/[\uD800-\uDBFF]/.test(row.body[end - 1])) end--;
      }
      const [summary] = this.annotateRecallSignals([this.formatNodeSummary(row)]);
      return {
        id: row.id, layer: row.layer, title: row.title, project: summary.project,
        range: [start, end], bodyLength: row.body.length, contentHash: row.content_hash,
        body: row.body.slice(start, end),
        ...(summary.alerts ? { alerts: summary.alerts } : {}),
        ...(neighborWindow ? { context: this.retrieval.sessionContext(row, neighborWindow, userTrail) } : {}),
      };
    }
    const outgoing = this.db.prepare("SELECT target_id, relation, weight, created_at FROM edges WHERE source_id = ?").all(row.id);
    const incoming = this.db.prepare("SELECT source_id, relation, weight, created_at FROM edges WHERE target_id = ?").all(row.id);
    let diskSync = { exists: false, stale: false };
    if (row.file_path && fs.existsSync(row.file_path)) {
      try {
        const st = fs.statSync(row.file_path);
        diskSync = { exists: true, stale: st.mtimeMs > Number(row.updated_at || 0) * 1000 + 2000 };
      } catch {}
    }
    const summary = this.formatNodeSummary(row);
    const [annotated] = this.annotateRecallSignals([summary]);
    return {
      ...annotated,
      ...(neighborWindow ? { context: this.retrieval.sessionContext(row, neighborWindow, userTrail) } : {}),
      body: row.body,
      file_path: row.file_path,
      source_ref: summary.extra?.source_ref || row.session_id || "",
      backups: this.listBackups(row.id),
      diskSync,
      outgoing,
      incoming,
    };
  }

  _commitNodeTransition(row, updated, edges, dbFn) {
    const oldFilePath = row.file_path || "";
    const hadOldFile = Boolean(oldFilePath && fs.existsSync(oldFilePath));
    const oldFileContent = hadOldFile ? fs.readFileSync(oldFilePath, "utf8") : null;
    const nextFilePath = this.nodeFilePath(
      updated.lifecycle_state === "archived" ? "archive" : updated.layer,
      updated.id
    );
    const sameFilePath = hadOldFile && isSameFsPath(oldFilePath, nextFilePath);
    const hadPrevTarget = !sameFilePath && fs.existsSync(nextFilePath);
    const prevTargetContent = hadPrevTarget ? fs.readFileSync(nextFilePath, "utf8") : null;

    try {
      updated.file_path = this.persistNodeToDisk(updated, edges, { pruneDuplicates: false });
      this.runInImmediateTransaction(() => {
        dbFn(updated);
      });
    } catch (err) {
      try {
        if (sameFilePath) {
          if (oldFileContent !== null) this.writeFileAtomic(oldFilePath, oldFileContent);
        } else {
          if (hadPrevTarget && prevTargetContent !== null) this.writeFileAtomic(nextFilePath, prevTargetContent);
          else if (fs.existsSync(nextFilePath)) fs.unlinkSync(nextFilePath);
        }
      } catch {}
      throw err;
    }

    if (!sameFilePath && oldFilePath && fs.existsSync(oldFilePath)) {
      try { fs.unlinkSync(oldFilePath); } catch {}
    }
    this.pruneDuplicateNodeFiles(updated.id, updated.file_path);
    return updated.file_path;
  }

  updateMemory(id, patch = {}) {
    const row = this.sqliteStore.getNodeById(id);
    if (!row) throw new Error(`未找到记忆节点: ${id}`);

    const override = Boolean(patch.override);
    const wasProtected = isNodeProtected(row, this.config);
    const nextLayer = patch.layer && VALID_LAYERS.includes(patch.layer) ? patch.layer : row.layer;
    if (wasProtected && !override && PROTECTED_LAYERS.has(row.layer) && nextLayer !== row.layer && !PROTECTED_LAYERS.has(nextLayer)) {
      throw new Error(`节点 ${row.id} 处于受保护层 ${row.layer}，降级到 ${nextLayer} 需要 override=true`);
    }

    const existingExtra = safeJsonParse(row.extra_json, {});
    const nextExtraObj = patch.extra && typeof patch.extra === "object" ? { ...existingExtra, ...patch.extra } : { ...existingExtra };

    // Host-observed turn times do not change on edits, including extra patches.
    delete nextExtraObj.turn_times;
    if (existingExtra.turn_times) nextExtraObj.turn_times = existingExtra.turn_times;
    delete nextExtraObj.user_mark;
    if (existingExtra.user_mark) nextExtraObj.user_mark = existingExtra.user_mark;
    delete nextExtraObj.derived_marks;
    if (existingExtra.derived_marks) nextExtraObj.derived_marks = existingExtra.derived_marks;
    if (existingExtra.scheduled_change) nextExtraObj.scheduled_change = existingExtra.scheduled_change;
    else delete nextExtraObj.scheduled_change;
    const patchConfirmedByRaw = patch.confirmedBy || patch.importanceConfirmedBy;
    const patchConfirmedBy = typeof patchConfirmedByRaw === "string" ? patchConfirmedByRaw.trim() : "";
    if (patchConfirmedBy) {
      nextExtraObj.importance_source = "confirmed";
      nextExtraObj.importance_confirmed_by = patchConfirmedBy;
    } else if (patch.importanceSource === "confirmed") {
      nextExtraObj.importance_source = "confirmed";
      nextExtraObj.importance_confirmed_by = nextExtraObj.importance_confirmed_by || "user";
    } else if (patch.importanceSource === "hint") {
      nextExtraObj.importance_source = "hint";
      delete nextExtraObj.importance_confirmed_by;
    }

    let baseTags = Array.isArray(patch.tags) ? patch.tags.map(String) : safeJsonParse(row.tags_json, []);
    if (typeof patch.project === "string") {
      baseTags = baseTags.filter(t => !String(t).startsWith("项目:"));
      const proj = patch.project.trim().slice(0, 80);
      if (proj) {
        nextExtraObj.project = proj;
        const projTag = `项目:${proj}`;
        if (!baseTags.includes(projTag)) baseTags.push(projTag);
      } else {
        delete nextExtraObj.project;
      }
    }
    if (typeof patch.rejection_reason === "string") {
      if (patch.rejection_reason.trim()) nextExtraObj.rejection_reason = patch.rejection_reason.trim();
      else delete nextExtraObj.rejection_reason;
    }
    const patchEvidence = patch.evidence_files !== undefined ? patch.evidence_files : patch.evidenceFiles;
    if (Array.isArray(patchEvidence)) {
      const normalizedEv = normalizeEvidenceFiles(patchEvidence);
      if (normalizedEv.length > 0) nextExtraObj.evidence_files = normalizedEv;
      else delete nextExtraObj.evidence_files;
    }
    const patchDerived = patch.derived_from !== undefined ? patch.derived_from :
      patch.derivedFrom !== undefined ? patch.derivedFrom : patch.extra?.derived_from;
    if (Array.isArray(patchDerived)) {
      const normalizedDerived = normalizeDerivedFrom(patchDerived);
      if (normalizedDerived.length > 0) nextExtraObj.derived_from = normalizedDerived;
      else delete nextExtraObj.derived_from;
      markSources(this, nextExtraObj, memoryProject({extra:nextExtraObj, tags:baseTags}), existingExtra);
    }

    const threshold = Number(this.config.autoProtectImportance ?? 0.7);
    const nextImportance = patch.importance !== undefined ? clampNum(patch.importance, 0, 1) : Number(row.importance);
    const unconfirmedHint = isHintUnconfirmed(nextExtraObj);
    let nextProtected = patch.protected !== undefined ? Boolean(patch.protected) : Boolean(row.protected);

    if (!unconfirmedHint && (nextImportance >= threshold || PROTECTED_LAYERS.has(nextLayer)) && patch.protected !== false) {
      nextProtected = true;
    }
    if (wasProtected && !override && (patch.protected === false || nextImportance < threshold)) {
      throw new Error("该记忆受硬保护（importance >= 0.7 或 protected=true），降级/解除保护需要 override=true");
    }

    const nextBody = patch.content !== undefined ? String(patch.content).trim() : (patch.body !== undefined ? String(patch.body).trim() : row.body);
    // A later edit via cg_update is no longer the original speaker's
    // stored passage. Preserve this distinction even after a rebuild.
    if (existingExtra.user_edited || (row.role === "user" && nextBody !== row.body)) nextExtraObj.user_edited = true;
    const nextTitle = patch.title !== undefined ? String(patch.title).trim()
      : nextBody === row.body ? row.title : extractTitle({}, nextBody, row.id);
    const hasExplicitAbs = patch.abstract !== undefined || patch.summary !== undefined;
    const bodyOrTitleChanged = patch.content !== undefined || patch.body !== undefined || patch.title !== undefined;
    const nextAbstract = hasExplicitAbs
      ? extractAbstract({ abstract: patch.abstract, summary: patch.summary, title: nextTitle, body: nextBody })
      : bodyOrTitleChanged || !String(row.abstract || "").trim()
        ? extractAbstract({ title: nextTitle, body: nextBody })
        : row.abstract;
    const nextTags = JSON.stringify(baseTags);
    let nextAliases = Array.isArray(patch.aliases) ? JSON.stringify(patch.aliases.map(String)) : row.aliases_json;
    if (Array.isArray(patch.addAliases)) {
      const aliases = new Set(safeJsonParse(nextAliases, []));
      for (const name of patch.addAliases) {
        if (typeof name === "string" && name.trim()) aliases.add(name.trim());
      }
      nextAliases = JSON.stringify([...aliases]);
    }
    const nextValidUntil = patch.valid_until !== undefined ? validitySeconds(patch.valid_until, "valid_until") : row.valid_until;
    if (nextValidUntil != null && row.valid_from > nowSec() && nextValidUntil <= row.valid_from) {
      throw new Error("valid_until 必须晚于 valid_from");
    }
    const moving = memoryProject(row) !== memoryProject({ extra: nextExtraObj, tags: baseTags });
    if ((moving || nextValidUntil !== row.valid_until) && row.superseded_by &&
        this.sqliteStore.getNodeById(row.superseded_by)?.valid_from > nowSec()) {
      throw new Error("此记录已有定时替换，请先撤销排期再改项目或截止时间");
    }
    if (moving && row.valid_from > nowSec() && hasPredecessors(this, row.id)) {
      throw new Error("定时替换不能单独变更项目，请先撤销排期");
    }
    const nextVerificationState = VALID_VERIFICATION_STATES.has(patch.verification_state)
      ? patch.verification_state
      : (nextExtraObj.importance_source === "confirmed" || nextProtected ? "verified" : row.verification_state);

    const ts = nowSec();
    const updated = {
      ...row,
      layer: nextLayer,
      title: nextTitle,
      abstract: nextAbstract,
      body: nextBody,
      tags_json: nextTags,
      aliases_json: nextAliases,
      importance: nextImportance,
      protected: nextProtected ? 1 : 0,
      verification_state: nextVerificationState,
      valid_until: nextValidUntil,
      updated_at: ts,
      content_hash: sha256Short(`${nextLayer}\n${nextBody}`),
      extra_json: JSON.stringify(nextExtraObj),
    };

    this.createNodeBackup(row);
    // A replacement list also retires obsolete source edges on disk and in
    // SQLite. Other relations and weights are independent.
    const obsolete = [];
    const retained = Array.isArray(patchDerived) ? new Set(patchDerived.map(id => String(id || "").trim())) : null;
    const edges = this.sqliteStore.getOutgoingEdges(row.id, { forDisk: true }).filter(e => {
      if (!retained || e.relation !== "derived_from" || retained.has(e.target)) return true;
      obsolete.push(e.target);
      return false;
    });
    this._commitNodeTransition(row, updated, edges, () => {
      if (obsolete.length) {
        const drop = this.db.prepare("DELETE FROM edges WHERE source_id=? AND target_id=? AND relation='derived_from'");
        for (const target of obsolete) drop.run(row.id, target);
      }
      this.stmtUpsertNode.run(
        updated.id, updated.layer, updated.title, updated.abstract, updated.body, updated.tags_json, updated.aliases_json,
        updated.importance, updated.protected, updated.confidence, updated.lifecycle_state,
        updated.verification_state, updated.access_count, updated.last_access,
        updated.created_at, updated.updated_at, updated.valid_from, updated.valid_until, updated.superseded_by ?? null,
        updated.session_id, updated.role, updated.source, updated.file_path, updated.content_hash, updated.extra_json
      );
      this.upsertFtsForNode(updated);
      this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
      this.logAudit("update", updated.id, { layer: updated.layer, importance: updated.importance });
    });
    return this.readMemory(updated.id);
  }

  forgetMemory(id, { reason = "", override = false, skipJournal = false } = {}) {
    const row = this.sqliteStore.getNodeById(id);
    if (!row) throw new Error(`未找到记忆节点: ${id}`);
    if (row.valid_from > nowSec() && hasPredecessors(this, id)) {
      throw new Error("此记忆有定时替换目标，请用 cg_maintain cancel_scheduled 撤销排期");
    }
    if (isNodeProtected(row, this.config) && !override) {
      throw new Error(`节点 ${id} 受硬保护（importance=${row.importance}），必须传 override=true 才能归档/遗忘`);
    }

    const ts = nowSec();
    const updated = {
      ...row,
      lifecycle_state: "archived",
      updated_at: ts,
      extra_json: JSON.stringify({ ...safeJsonParse(row.extra_json, {}), archive_reason: reason, archived_at: ts }),
    };

    const edges = this.sqliteStore.getOutgoingEdges(row.id, { forDisk: true });
    const batchId = skipJournal ? null : generateBatchId("archive");
    const prevMd = !skipJournal && row.file_path && fs.existsSync(row.file_path) ? fs.readFileSync(row.file_path, "utf8") : null;
    this._commitNodeTransition(row, updated, edges, () => {
      if (batchId) this.journal.recordSnapshot(batchId, "archive", row, prevMd, ts);
      this.db
        .prepare("UPDATE nodes SET lifecycle_state = 'archived', updated_at = ?, file_path = ?, extra_json = ? WHERE id = ?")
        .run(ts, updated.file_path, updated.extra_json, row.id);
      this.stmtDeleteFts.run(row.id);
      this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
      this.logAudit("forget", row.id, { reason, override, ...(batchId ? { batch_id: batchId } : {}) });
    });
    return { archived: true, id: row.id, archivePath: updated.file_path, ...(batchId ? { journalBatchId: batchId } : {}) };
  }

  listJournalBatches(opts = 20) {
    if (typeof opts === "number") return this.journal.listBatches({ limit: opts });
    return this.journal.listBatches(opts || {});
  }

  countJournalBatches(opts = {}) {
    return this.journal.countBatches(opts);
  }

  listPendingConflicts({ limit = 20, offset = 0 } = {}) {
    const max = Math.max(1, Math.min(100, Number(limit) || 20));
    const off = Math.max(0, Number(offset) || 0);
    const edgeRows = this.db
      .prepare(`
        SELECT e.source_id, e.target_id, e.created_at
        FROM edges e
        JOIN nodes na ON na.id = e.source_id
        JOIN nodes nb ON nb.id = e.target_id
        WHERE e.relation = 'contradicts'
          AND na.lifecycle_state = 'active'
          AND nb.lifecycle_state = 'active'
          AND na.superseded_by IS NULL
          AND nb.superseded_by IS NULL
        ORDER BY e.created_at DESC
      `)
      .all();

    const pairMap = new Map();
    const conflictCountByNode = new Map();
    for (const r of edgeRows) {
      const a = String(r.source_id);
      const b = String(r.target_id);
      if (!a || !b || a === b) continue;
      const [idA, idB] = a < b ? [a, b] : [b, a];
      const key = `${idA}|${idB}`;
      if (!pairMap.has(key)) {
        pairMap.set(key, { pairId: key, idA, idB, createdAt: Number(r.created_at || 0) });
        conflictCountByNode.set(idA, (conflictCountByNode.get(idA) || 0) + 1);
        conflictCountByNode.set(idB, (conflictCountByNode.get(idB) || 0) + 1);
      }
    }

    const allPairs = [...pairMap.values()];
    const sliced = allPairs.slice(off, off + max);
    const formatSide = (id) => {
      const row = this.sqliteStore.getNodeById(id);
      if (!row) return null;
      const extra = safeJsonParse(row.extra_json, {});
      return {
        id: row.id,
        layer: row.layer,
        title: row.title,
        abstract: row.abstract || "",
        body: row.body || "",
        tags: safeJsonParse(row.tags_json, []),
        importance: Number(row.importance ?? 0.5),
        confidence: Number(row.confidence ?? 0.6),
        valid_from: row.valid_from ?? null,
        valid_until: row.valid_until ?? null,
        created_at: Number(row.created_at || 0),
        pending_conflict: Boolean(extra.pending_conflict),
        remainingConflicts: conflictCountByNode.get(id) || 0,
      };
    };

    const items = [];
    for (const p of sliced) {
      const nodeA = formatSide(p.idA);
      const nodeB = formatSide(p.idB);
      if (nodeA && nodeB) {
        items.push({
          pairId: p.pairId,
          createdAt: p.createdAt,
          nodeA,
          nodeB,
        });
      }
    }

    return {
      total: allPairs.length,
      limit: max,
      offset: off,
      items,
    };
  }

  rollbackBatch(batchId) {
    return this.journal.rollbackBatch(batchId);
  }

  pruneJournal(opts = {}) {
    return this.journal.pruneJournal(opts);
  }

  getVectorBackendStatus() {
    return this.vectorBackend.getStatus();
  }

  resolveConflict(keepId, targetId, { action = "supersede", reason = "" } = {}) {
    const keepRow = this.sqliteStore.getNodeById(keepId);
    const targetRow = this.sqliteStore.getNodeById(targetId);
    if (!keepRow) {
      const err = new Error(`未找到保留节点: ${keepId}`);
      err.statusCode = 404;
      throw err;
    }
    if (!targetRow) {
      const err = new Error(`未找到目标冲突节点: ${targetId}`);
      err.statusCode = 404;
      throw err;
    }
    if (keepRow.id === targetRow.id) {
      const err = new Error("保留节点与目标节点不能相同");
      err.statusCode = 400;
      throw err;
    }

    const ts = nowSec();
    const batchId = generateBatchId("conflict");
    const rollbackHooks = [];
    let outcome = null;

    const captureDiskBeforeWrite = (nodeRow) => {
      const expectedPath = this.markdownStore.nodeFilePath(
        nodeRow.lifecycle_state === "archived" ? "archive" : nodeRow.layer,
        nodeRow.id
      );
      const existed = fs.existsSync(expectedPath);
      const prevContent = existed ? fs.readFileSync(expectedPath, "utf8") : null;
      rollbackHooks.push(() => {
        try {
          if (existed && prevContent !== null) this.markdownStore.writeFileAtomic(expectedPath, prevContent);
          else if (!existed && fs.existsSync(expectedPath)) fs.unlinkSync(expectedPath);
        } catch {}
      });
    };

    const origKeepMd =
      keepRow.file_path && fs.existsSync(keepRow.file_path)
        ? fs.readFileSync(keepRow.file_path, "utf8")
        : null;
    const origTargetMd =
      targetRow.file_path && fs.existsSync(targetRow.file_path)
        ? fs.readFileSync(targetRow.file_path, "utf8")
        : null;

    try {
      this.runInImmediateTransaction(() => {
        // Record pre-mutation snapshots of BOTH keepRow and targetRow (including pending_conflict & contradicts edges)
        // BEFORE mutating edges/extra_json so rollbackBatch restores the full conflict pair symmetrically.
        if (action !== "dismiss") {
          this.journal.recordSnapshot(batchId, "supersede", keepRow, origKeepMd, ts);
          this.journal.recordSnapshot(batchId, "supersede", targetRow, origTargetMd, ts);
        }

        // Remove contradicts edges only between this specific pair
        this.db
          .prepare(
            "DELETE FROM edges WHERE relation = 'contradicts' AND ((source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?))"
          )
          .run(keepRow.id, targetRow.id, targetRow.id, keepRow.id);

        const hasRemainingContradiction = (nodeId) => {
          const hit = this.db
            .prepare("SELECT 1 AS c FROM edges WHERE relation = 'contradicts' AND (source_id = ? OR target_id = ?) LIMIT 1")
            .get(nodeId, nodeId);
          return Boolean(hit?.c);
        };

        const clearPendingIfClean = (nodeRow) => {
          const ex = safeJsonParse(nodeRow.extra_json, {});
          if (!ex.pending_conflict || hasRemainingContradiction(nodeRow.id)) return nodeRow;
          delete ex.pending_conflict;
          const nextJson = JSON.stringify(ex);
          const nextRow = { ...nodeRow, extra_json: nextJson, updated_at: ts };
          this.db.prepare("UPDATE nodes SET extra_json = ?, updated_at = ? WHERE id = ?").run(nextJson, ts, nodeRow.id);
          return nextRow;
        };

        const cleanKeep = clearPendingIfClean(keepRow);
        const cleanTarget = clearPendingIfClean(targetRow);

        if (cleanKeep.extra_json !== keepRow.extra_json) {
          captureDiskBeforeWrite(cleanKeep);
          this.persistNodeToDisk(cleanKeep, this.sqliteStore.getOutgoingEdges(cleanKeep.id, { forDisk: true }), { pruneDuplicates: false });
        }

        if (action === "dismiss") {
          if (cleanTarget.extra_json !== targetRow.extra_json) {
            captureDiskBeforeWrite(cleanTarget);
            this.persistNodeToDisk(cleanTarget, this.sqliteStore.getOutgoingEdges(cleanTarget.id, { forDisk: true }), { pruneDuplicates: false });
          }
          this.logAudit("conflict_dismiss", targetRow.id, { keep_id: keepRow.id, reason });
          outcome = { resolved: true, action: "dismiss", keepId: keepRow.id, targetId: targetRow.id };
        } else {
          const res = applyConflictResolution({
            sqliteStore: this.sqliteStore,
            markdownStore: this.markdownStore,
            journal: null,
            batchId,
            rollbackHooks,
            newNode: cleanKeep,
            targetNode: cleanTarget,
            relation: "supersedes",
            reason: reason || "manual_conflict_resolution",
            ts,
          });
          outcome = { resolved: true, action: "supersede", keepId: keepRow.id, targetId: targetRow.id, journalBatchId: batchId, detail: res };
        }
        this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
      });
    } catch (err) {
      for (let i = rollbackHooks.length - 1; i >= 0; i--) {
        try { rollbackHooks[i](); } catch {}
      }
      throw err;
    }

    return outcome;
  }

  restoreMemory(id) {
    const row = this.sqliteStore.getNodeById(id);
    if (!row) throw new Error(`未找到记忆节点: ${id}`);
    if (row.lifecycle_state !== "archived") return { restored: true, id: row.id, alreadyActive: true };

    const ts = nowSec();
    const extra = { ...safeJsonParse(row.extra_json, {}) };
    delete extra.archive_reason;
    delete extra.archived_at;
    extra.restored_at = ts;

    const updated = {
      ...row,
      lifecycle_state: "active",
      updated_at: ts,
      last_access: ts,
      extra_json: JSON.stringify(extra),
    };

    const edges = this.sqliteStore.getOutgoingEdges(row.id, { forDisk: true });
    this._commitNodeTransition(row, updated, edges, () => {
      this.db
        .prepare("UPDATE nodes SET lifecycle_state = 'active', updated_at = ?, last_access = ?, file_path = ?, extra_json = ? WHERE id = ?")
        .run(ts, ts, updated.file_path, updated.extra_json, row.id);
      this.upsertFtsForNode(updated);
      this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
      this.logAudit("restore", row.id, { layer: row.layer });
    });
    return { restored: true, id: row.id, filePath: updated.file_path };
  }

  deleteMemory(id, { override = false } = {}) {
    const row = this.sqliteStore.getNodeById(id);
    if (!row) throw new Error(`未找到记忆节点: ${id}`);
    if (row.valid_from > nowSec() && hasPredecessors(this, id)) {
      throw new Error("此记忆有定时替换目标，请用 cg_maintain cancel_scheduled 撤销排期");
    }
    if (row.lifecycle_state !== "archived" && isNodeProtected(row, this.config) && !override) {
      throw new Error(`节点 ${id} 受硬保护且尚未归档，必须先归档或传 override=true 才能永久删除`);
    }

    const ts = nowSec();
    const batchId = generateBatchId("delete");
    const prevMd = row.file_path && fs.existsSync(row.file_path) ? fs.readFileSync(row.file_path, "utf8") : null;
    this.runInImmediateTransaction(() => {
      this.journal.recordSnapshot(batchId, "delete", row, prevMd, ts);
      this.sqliteStore.deleteNodeRecords(row.id);
      this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
      this.logAudit("delete", row.id, { layer: row.layer, title: row.title, fromState: row.lifecycle_state, batch_id: batchId });
    });
    if (row.file_path && fs.existsSync(row.file_path)) {
      try { fs.unlinkSync(row.file_path); } catch {}
    }
    this.pruneDuplicateNodeFiles(row.id, null);
    this.markdownStore.removeNodeBackups(row.id);
    return { deleted: true, id: row.id, journalBatchId: batchId };
  }

  purgeArchived({ ids = null } = {}) {
    let targetIds = [];
    if (Array.isArray(ids) && ids.length > 0) {
      const clean = [...new Set(ids.map((x) => String(x || "").trim()).filter(Boolean))];
      if (clean.length > 0) {
        const placeholders = clean.map(() => "?").join(",");
        targetIds = this.db
          .prepare(`SELECT id FROM nodes WHERE lifecycle_state = 'archived' AND id IN (${placeholders})`)
          .all(...clean)
          .map((r) => r.id);
      }
    } else {
      targetIds = this.db.prepare("SELECT id FROM nodes WHERE lifecycle_state = 'archived'").all().map((r) => r.id);
    }

    let deleted = 0;
    for (const id of targetIds) {
      try {
        this.deleteMemory(id, { override: true });
        deleted++;
      } catch {}
    }
    this.checkpointWal("TRUNCATE");
    return { purged: true, deleted, requested: targetIds.length };
  }

  rollbackMemory(id, backupFile = null) {
    const row = this.sqliteStore.getNodeById(id);
    if (!row) throw new Error(`未找到记忆节点: ${id}`);
    const backups = this.listBackups(row.id);
    if (backups.length === 0) throw new Error(`节点 ${row.id} 暂无可回滚的 .bak 快照`);
    const target = backupFile ? backups.find((b) => b.file === path.basename(String(backupFile))) : backups[0];
    if (!target) throw new Error(`未找到指定快照: ${backupFile}`);

    const bakPath = path.join(this.backupsDir, target.file);
    const parsed = parseFrontmatter(fs.readFileSync(bakPath, "utf8"));
    const restoredBody = String(parsed.body || "").trim();
    if (!restoredBody) throw new Error("快照正文为空，无法回滚");

    const restoredLayer = VALID_LAYERS.includes(parsed.meta?.layer) ? parsed.meta.layer : row.layer;
    const restoredTitle = String(parsed.meta?.title || row.title || row.id).trim();
    const restoredAbstract = extractAbstract({
      abstract: parsed.meta?.abstract,
      summary: parsed.meta?.summary,
      title: restoredTitle,
      body: restoredBody,
    });
    const restoredTags = Array.isArray(parsed.meta?.tags) ? parsed.meta.tags.map(String) : safeJsonParse(row.tags_json, []);
    const restoredImp = parsed.meta?.importance !== undefined ? clampNum(parsed.meta.importance, 0, 1) : Number(row.importance);

    this.createNodeBackup(row);
    const ts = nowSec();
    const updated = {
      ...row,
      layer: restoredLayer,
      title: restoredTitle,
      abstract: restoredAbstract,
      body: restoredBody,
      tags_json: JSON.stringify(restoredTags),
      importance: restoredImp,
      updated_at: ts,
      content_hash: sha256Short(`${restoredLayer}\n${restoredBody}`),
    };

    const edges = this.sqliteStore.getOutgoingEdges(row.id, { forDisk: true });
    this._commitNodeTransition(row, updated, edges, () => {
      this.stmtUpsertNode.run(
        updated.id, updated.layer, updated.title, updated.abstract, updated.body, updated.tags_json, updated.aliases_json,
        updated.importance, updated.protected, updated.confidence, updated.lifecycle_state,
        updated.verification_state, updated.access_count, updated.last_access,
        updated.created_at, updated.updated_at, updated.valid_from, updated.valid_until, updated.superseded_by ?? null,
        updated.session_id, updated.role, updated.source, updated.file_path, updated.content_hash, updated.extra_json
      );
      this.upsertFtsForNode(updated);
      this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
      this.logAudit("rollback", updated.id, { restoredFrom: target.file });
    });
    return { restoredFrom: target.file, node: this.readMemory(updated.id) };
  }

  rebuildIndex() {
    const start = Date.now();
    const { candidatesById, deduped, maxMtimeMs } = this.markdownStore.scanVaultForRebuild();

    let indexed = 0;
    this.runInImmediateTransaction(() => {
      this.sqliteStore.clearIndexTables();
      for (const item of candidatesById.values()) {
        const { meta, body, id, layer, lifecycle, filePath } = item;
        const title = extractTitle(meta, body, id);
        const ts = nowSec();
        const extraObj = {};
        for (const k of EXTRA_META_KEYS) {
          if (meta[k] !== undefined) extraObj[k] = meta[k];
        }
        const importance = clampNum(meta.importance ?? 0.5, 0, 1);
        const isProtected = isNodeProtected({ ...meta, layer, importance, extra: extraObj }, this.config);

        const node = {
          id, layer, title,
          abstract: extractAbstract({ abstract: meta.abstract || undefined, summary: meta.summary || undefined, title, body }),
          body,
          tags_json: JSON.stringify(Array.isArray(meta.tags) ? meta.tags : []),
          aliases_json: JSON.stringify(Array.isArray(meta.aliases) ? meta.aliases : []),
          importance,
          protected: isProtected ? 1 : 0,
          confidence: clampNum(meta.confidence ?? 0.6, 0, 1),
          lifecycle_state: lifecycle,
          verification_state: String(meta.verification_state || (isProtected ? "verified" : "unverified")),
          access_count: Number(meta.access_count || 0),
          last_access: Number(meta.last_access || 0),
          created_at: toFiniteNum(meta.created_at, ts),
          updated_at: toFiniteNum(meta.updated_at, toFiniteNum(meta.created_at, ts)),
          valid_from: toFiniteNum(meta.valid_from, toFiniteNum(meta.created_at, ts)),
          valid_until: toFiniteNum(meta.valid_until, null),
          superseded_by: meta.superseded_by ? String(meta.superseded_by) : null,
          session_id: meta.session || null,
          role: meta.role || "assistant",
          source: meta.source || "lanxi-memory",
          file_path: filePath,
          content_hash: sha256Short(`${layer}\n${body}`),
          extra_json: JSON.stringify(extraObj),
        };

        this.stmtUpsertNode.run(
          node.id, node.layer, node.title, node.abstract, node.body, node.tags_json, node.aliases_json,
          node.importance, node.protected, node.confidence, node.lifecycle_state,
          node.verification_state, node.access_count, node.last_access,
          node.created_at, node.updated_at, node.valid_from, node.valid_until, node.superseded_by ?? null,
          node.session_id, node.role, node.source, node.file_path, node.content_hash, node.extra_json
        );
        if (lifecycle === "active") this.upsertFtsForNode(node);
        if (Array.isArray(meta.edges)) {
          for (const e of meta.edges) {
            const target = typeof e === "string" ? e : e?.target;
            if (target) this.stmtUpsertEdge.run(node.id, String(target), e?.relation || "related_to", e?.weight ?? 1.0, node.created_at);
          }
        }
        indexed++;
      }
      // Re-create generated edges from the canonical pointer after all rows exist.
      this.db.exec(`INSERT OR IGNORE INTO edges(source_id, target_id, relation, weight, created_at)
        SELECT newer.id, old.id, 'supersedes', 1.0, newer.created_at
        FROM nodes old JOIN nodes newer ON newer.id = old.superseded_by`);
    });

    this.markIndexFresh(Math.max(Date.now(), maxMtimeMs));
    this.checkpointWal("TRUNCATE");
    return { indexed, deduped, elapsedMs: Date.now() - start };
  }

  importFromVault(sourceDir) {
    return importFromVaultImpl(sourceDir, {
      sqliteStore: this.sqliteStore,
      getConfig: () => this.config,
      persistNodeToDisk: (node, edges, opts) => this.persistNodeToDisk(node, edges, opts),
      upsertFtsForNode: (node) => this.upsertFtsForNode(node),
      markIndexFresh: (tsMs) => this.markIndexFresh(tsMs),
    });
  }

  // ===== External Knowledge Sources =====
  listExternalSources() {
    const cfg = this.loadConfig();
    const list = Array.isArray(cfg.externalSources) ? cfg.externalSources : [];
    return list.map((s) => {
      const docCount = this.db.prepare("SELECT COUNT(*) AS c FROM external_docs WHERE source_id = ?").get(s.id)?.c || 0;
      const chunkCount = this.db.prepare("SELECT COUNT(*) AS c FROM external_chunks WHERE source_id = ?").get(s.id)?.c || 0;
      return {
        ...s,
        exists: Boolean(s.path && fs.existsSync(s.path)),
        fileCount: Number(docCount),
        chunkCount: Number(chunkCount),
      };
    });
  }

  addExternalSource({ dirPath, path: rawPath, label = "", project = "" } = {}) {
    const targetPath = path.resolve(String(dirPath || rawPath || "").trim());
    if (!targetPath || !fs.existsSync(targetPath)) throw new Error(`外部知识目录不存在: ${targetPath}`);
    if (!fs.statSync(targetPath).isDirectory()) throw new Error(`指定路径不是文件夹: ${targetPath}`);

    const cfg = this.loadConfig();
    const list = Array.isArray(cfg.externalSources) ? [...cfg.externalSources] : [];
    const norm = targetPath.toLowerCase();
    const existing = list.find((s) => path.resolve(String(s.path || "")).toLowerCase() === norm);
    if (existing) {
      existing.label = String(label || existing.label || path.basename(targetPath)).trim();
      existing.project = String(project ?? existing.project ?? "").trim();
      existing.enabled = true;
      cfg.externalSources = list;
      this.saveConfig(cfg);
      const sync = this.syncExternalSources({ sourceId: existing.id });
      return { source: existing, sync };
    }

    const src = {
      id: `ext_${sha256Short(targetPath)}`,
      path: targetPath,
      label: String(label || path.basename(targetPath) || "外部知识库").trim(),
      project: String(project || "").trim(),
      enabled: true,
      lastSyncedAt: 0,
      fileCount: 0,
      chunkCount: 0,
    };
    list.push(src);
    cfg.externalSources = list;
    this.saveConfig(cfg);
    const sync = this.syncExternalSources({ sourceId: src.id });
    this.logAudit("add_external_source", src.id, { path: targetPath, label: src.label });
    return { source: src, sync };
  }

  toggleExternalSource(sourceId, enabled) {
    const cfg = this.loadConfig();
    const list = Array.isArray(cfg.externalSources) ? [...cfg.externalSources] : [];
    const target = list.find((s) => s.id === sourceId);
    if (!target) throw new Error(`未找到外部知识源: ${sourceId}`);
    target.enabled = Boolean(enabled);
    cfg.externalSources = list;
    this.saveConfig(cfg);
    if (!target.enabled) deleteExternalSourceData(this.db, sourceId);
    else this.syncExternalSources({ sourceId });
    return this.listExternalSources();
  }

  removeExternalSource(sourceId) {
    const cfg = this.loadConfig();
    cfg.externalSources = Array.isArray(cfg.externalSources) ? cfg.externalSources.filter((s) => s.id !== sourceId) : [];
    this.saveConfig(cfg);
    deleteExternalSourceData(this.db, sourceId);
    this.logAudit("remove_external_source", sourceId, {});
    return this.listExternalSources();
  }

  syncExternalSources({ sourceId = null, force = false } = {}) {
    return syncExtSourcesImpl(this, { sourceId, force, tokenizeForFts });
  }

  // ===== Project Atlas（本地项目 / 插件活地图）=====
  getProjectAtlas() {
    const cfg = this.loadConfig();
    return {
      config: {
        enabled: cfg.atlasEnabled !== false,
        autoScanOnStart: cfg.atlasAutoScanOnStart !== false,
        includeDefaultPlugins: cfg.atlasIncludeDefaultPlugins !== false,
        includeThirdPartyPlugins: Boolean(cfg.atlasIncludeThirdPartyPlugins),
        syncToVault: cfg.atlasSyncToVault !== false,
        scanRoots: Array.isArray(cfg.atlasScanRoots) ? cfg.atlasScanRoots : [],
      },
      state: loadAtlasState(this.dataDir),
    };
  }

  refreshProjectAtlas({ syncToVault } = {}) {
    const cfg = this.loadConfig();
    const existing = loadAtlasState(this.dataDir);
    const state = scanProjectAtlas({
      dataDir: this.dataDir,
      scanRoots: Array.isArray(cfg.atlasScanRoots) ? cfg.atlasScanRoots : [],
      includeDefaultPlugins: cfg.atlasIncludeDefaultPlugins !== false,
      includeThirdPartyPlugins: Boolean(cfg.atlasIncludeThirdPartyPlugins),
      existingState: existing,
    });
    saveAtlasState(this.dataDir, state);
    let vault = null;
    const shouldSync = syncToVault === undefined ? cfg.atlasSyncToVault !== false : Boolean(syncToVault);
    if (shouldSync) {
      vault = syncAtlasToVault(this, state);
      if (vault?.nodeId) {
        state.vaultNodeId = vault.nodeId;
        saveAtlasState(this.dataDir, state);
      }
    }
    this.logAudit("refresh_project_atlas", "atlas", { total: state.stats?.total || 0, vault: vault?.action || "skipped" });
    return { ...state, vault };
  }

  addAtlasRoot(dirPath) {
    const p = String(dirPath || "").trim();
    if (!p) throw new Error("目录路径不能为空");
    const cfg = this.loadConfig();
    const roots = Array.isArray(cfg.atlasScanRoots) ? [...cfg.atlasScanRoots] : [];
    if (!roots.includes(p)) roots.push(p);
    cfg.atlasScanRoots = roots.slice(0, 20);
    this.saveConfig(cfg);
    return this.refreshProjectAtlas();
  }

  removeAtlasRoot(dirPath) {
    const p = String(dirPath || "").trim();
    const cfg = this.loadConfig();
    cfg.atlasScanRoots = (Array.isArray(cfg.atlasScanRoots) ? cfg.atlasScanRoots : []).filter((r) => r !== p);
    this.saveConfig(cfg);
    return this.refreshProjectAtlas();
  }

  setAtlasEntryNote(id, note) {
    const state = loadAtlasState(this.dataDir);
    const entry = state.entries.find((e) => e && e.id === id);
    if (!entry) throw new Error(`未找到活地图条目: ${id}`);
    entry.note = String(note ?? "");
    state.updatedAt = Math.floor(Date.now() / 1000);
    saveAtlasState(this.dataDir, state);
    const cfg = this.loadConfig();
    if (cfg.atlasSyncToVault !== false) {
      const vault = syncAtlasToVault(this, state);
      if (vault?.nodeId && vault.nodeId !== state.vaultNodeId) {
        state.vaultNodeId = vault.nodeId;
        saveAtlasState(this.dataDir, state);
      }
      return { entry, vault };
    }
    return { entry, vault: null };
  }

  upsertAtlasResource({ id, name, kind, path, url, description, keyFiles, tags, note } = {}) {
    const state = loadAtlasState(this.dataDir);
    const resources = normalizeAtlasResources(state.customResources, state.customCategories);
    const cleanName = String(name || "").trim();
    const cleanPath = typeof path === "string" ? String(path).trim() : "";
    if (!cleanName && !cleanPath) throw new Error("资源需要提供 name 或 path");
    const catIds = new Set(normalizeCustomCategories(state.customCategories).map((c) => c.id));
    const kindClean = typeof kind === "string" ? kind.trim() : "";
    const kindOk =
      ATLAS_RESOURCE_KINDS.includes(kindClean) || catIds.has(kindClean) || isSafeAtlasCategoryId(kindClean)
        ? kindClean
        : "resource";
    const resId =
      typeof id === "string" && id.trim()
        ? id.trim()
        : `res_${slugOrHash(cleanName || cleanPath)}`;
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      name: cleanName || path.basename(cleanPath) || resId,
      kind: kindOk,
      path: cleanPath,
      url: typeof url === "string" ? String(url).trim() : "",
      description: typeof description === "string" ? String(description).trim() : "",
      keyFiles: Array.isArray(keyFiles) ? keyFiles.map((f) => String(f)).slice(0, 20) : [],
      tags: Array.isArray(tags) ? tags.map((t) => String(t)).slice(0, 20) : [],
      note: typeof note === "string" ? String(note) : "",
      updatedAt: now,
      exists: pathExistsSafe(cleanPath),
    };
    const idx = resources.findIndex((r) => r.id === resId);
    if (idx >= 0) resources[idx] = { ...resources[idx], ...payload };
    else resources.push({ id: resId, ...payload });
    state.customResources = resources;
    state.customCategories = normalizeCustomCategories(state.customCategories);
    state.ignoredIds = Array.isArray(state.ignoredIds) ? state.ignoredIds : [];
    state.version = 2;
    state.updatedAt = now;
    state.stats = computeAtlasStats(state.entries || [], resources, state.ignoredIds);
    saveAtlasState(this.dataDir, state);
    const vault = this.#syncAtlasVaultIfEnabled(state);
    return { resource: idx >= 0 ? resources[idx] : resources[resources.length - 1], vault };
  }

  /**
   * 新增自定义资源分类。同名（trim 后）分类直接返回已有项；label 限 1~24 字。
   */
  addAtlasCategory(label) {
    const clean = typeof label === "string" ? label.trim() : "";
    if (!clean) throw new Error("分类名称不能为空");
    if (clean.length > 24) throw new Error("分类名称不能超过 24 个字符");
    const state = loadAtlasState(this.dataDir);
    const cats = normalizeCustomCategories(state.customCategories);
    const existing = cats.find((c) => c.label === clean);
    if (existing) {
      state.customCategories = cats;
      return { category: existing, created: false, vault: null };
    }
    const used = new Set(cats.map((c) => c.id));
    let id = generateAtlasCategoryId(clean);
    let n = 2;
    while (used.has(id)) {
      const suffix = `-${n++}`;
      id = `${generateAtlasCategoryId(clean).slice(0, 48 - suffix.length)}${suffix}`;
    }
    const category = { id, label: clean };
    cats.push(category);
    state.customCategories = cats;
    state.customResources = normalizeAtlasResources(state.customResources, cats);
    state.updatedAt = Math.floor(Date.now() / 1000);
    saveAtlasState(this.dataDir, state);
    const vault = this.#syncAtlasVaultIfEnabled(state);
    return { category, created: true, vault };
  }

  /**
   * 删除自定义资源分类。该分类下的资源 kind 安全回退为 "resource"，条目本身保留。
   */
  removeAtlasCategory(id) {
    const target = typeof id === "string" ? id.trim() : "";
    if (!target) throw new Error("分类 ID 不能为空");
    const state = loadAtlasState(this.dataDir);
    const cats = normalizeCustomCategories(state.customCategories);
    const idx = cats.findIndex((c) => c.id === target);
    if (idx < 0) throw new Error(`未找到自定义分类: ${target}`);
    const [removed] = cats.splice(idx, 1);
    state.customCategories = cats;
    let demoted = 0;
    state.customResources = normalizeAtlasResources(state.customResources, cats).map((r) => {
      if (r.kind !== target) return r;
      demoted += 1;
      return { ...r, kind: "resource" };
    });
    state.ignoredIds = Array.isArray(state.ignoredIds) ? state.ignoredIds : [];
    state.updatedAt = Math.floor(Date.now() / 1000);
    state.stats = computeAtlasStats(state.entries || [], state.customResources, state.ignoredIds);
    saveAtlasState(this.dataDir, state);
    const vault = this.#syncAtlasVaultIfEnabled(state);
    return { removed, demoted, vault };
  }

  removeAtlasResource(id) {
    const target = String(id || "").trim();
    if (!target) throw new Error("资源 ID 不能为空");
    const state = loadAtlasState(this.dataDir);
    const resources = normalizeAtlasResources(state.customResources);
    const idx = resources.findIndex((r) => r.id === target);
    if (idx < 0) throw new Error(`未找到自定义资源: ${target}`);
    const [removed] = resources.splice(idx, 1);
    state.customResources = resources;
    state.updatedAt = Math.floor(Date.now() / 1000);
    state.stats = computeAtlasStats(state.entries || [], resources, state.ignoredIds || []);
    saveAtlasState(this.dataDir, state);
    const vault = this.#syncAtlasVaultIfEnabled(state);
    return { removed, vault };
  }

  ignoreAtlasEntry(id) {
    const target = String(id || "").trim();
    if (!target) throw new Error("条目 ID 不能为空");
    const state = loadAtlasState(this.dataDir);
    state.ignoredIds = Array.isArray(state.ignoredIds) ? state.ignoredIds : [];
    if (!state.ignoredIds.includes(target)) state.ignoredIds.push(target);
    saveAtlasState(this.dataDir, state);
    return this.refreshProjectAtlas();
  }

  unignoreAtlasEntry(id) {
    const target = String(id || "").trim();
    const state = loadAtlasState(this.dataDir);
    state.ignoredIds = (Array.isArray(state.ignoredIds) ? state.ignoredIds : []).filter((x) => x !== target);
    saveAtlasState(this.dataDir, state);
    return this.refreshProjectAtlas();
  }

  #syncAtlasVaultIfEnabled(state) {
    const cfg = this.loadConfig();
    if (cfg.atlasSyncToVault === false) return null;
    const vault = syncAtlasToVault(this, state);
    if (vault?.nodeId && vault.nodeId !== state.vaultNodeId) {
      state.vaultNodeId = vault.nodeId;
      saveAtlasState(this.dataDir, state);
    }
    return vault;
  }

  searchExternalKnowledge(query, opts = {}) {
    return searchExternalChunks(this.db, query, { ...opts, extractQueryTerms });
  }
}
