import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { maskKey, isMaskedPlaceholder, resolveAiCredentials } from "./ai-client.mjs";
import {
  syncExternalSources as syncExtSourcesImpl,
  deleteExternalSourceData,
  searchExternalChunks,
} from "./external-sources.mjs";
import {
  DEFAULT_DATA_DIR,
  VALID_LAYERS,
  PROTECTED_LAYERS,
  VALID_WRITE_GATES,
  VALID_RECALL_STRICTNESS,
  VALID_VERIFICATION_STATES,
  EXTRA_META_KEYS,
  DEFAULT_CONFIG,
  ensureDir,
  sanitizeId,
  nowSec,
  sha256Short,
  safeJsonParse,
  clampNum,
  tokenizeForFts,
  extractQueryTerms,
  isHintUnconfirmed,
  isNodeProtected,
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
import { RetrievalEngine } from "./retrieval.mjs";
import { GraphOps } from "./graph-ops.mjs";

export {
  DEFAULT_DATA_DIR,
  VALID_LAYERS,
  PROTECTED_LAYERS,
  VALID_WRITE_GATES,
  VALID_RECALL_STRICTNESS,
  VALID_VERIFICATION_STATES,
  DEFAULT_CONFIG,
  sanitizeId,
  nowSec,
  sha256Short,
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
    this.config = this.loadConfig();
    this._freshnessCache = null;
    this._freshnessCacheAt = 0;

    this.sqliteStore = new SqliteStore(this.dbPath);
    this.retrieval = new RetrievalEngine({
      sqliteStore: this.sqliteStore,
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
      markIndexFresh: (tsMs) => this.markIndexFresh(tsMs),
      checkDiskFreshness: (opts) => this.checkDiskFreshness(opts),
      vaultDir: this.vaultDir,
      dataDir: this.dataDir,
    });
  }

  // ===== Compatibility accessors & thin delegates =====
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
  promoteMemory(id, targetLayer = "knowledge") { return this.graphOps.promoteMemory(id, targetLayer); }
  touchMemory(id) { return this.graphOps.touchMemory(id); }
  setImportanceBatch(opts = {}) { return this.graphOps.setImportanceBatch(opts); }
  consolidateCluster(opts = {}) { return this.graphOps.consolidateCluster(opts); }
  aiConsolidateCluster(opts = {}) { return this.graphOps.aiConsolidateCluster(opts); }
  getOverview() { return this.graphOps.getOverview(); }

  // ===== Config management =====
  loadConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
        return {
          ...DEFAULT_CONFIG,
          ...raw,
          ai: { ...DEFAULT_CONFIG.ai, ...(raw.ai || {}) },
        };
      }
    } catch {}
    const cfg = structuredClone(DEFAULT_CONFIG);
    this.saveConfig(cfg);
    return cfg;
  }

  getPublicConfig() {
    const cfg = this.loadConfig();
    const creds = resolveAiCredentials(cfg.ai);
    return {
      ...cfg,
      ai: {
        ...cfg.ai,
        llmApiKey: maskKey(cfg.ai?.llmApiKey),
        embeddingApiKey: maskKey(cfg.ai?.embeddingApiKey),
        hasLlmKey: Boolean(creds.llmApiKey),
        hasEmbeddingKey: Boolean(creds.embeddingApiKey),
      },
    };
  }

  saveConfig(cfg) {
    ensureDir(this.dataDir);
    const payload = JSON.stringify(cfg, null, 2) + "\n";
    if (process.platform !== "win32") {
      fs.writeFileSync(this.configPath, payload, { encoding: "utf8", mode: 0o600 });
      try { fs.chmodSync(this.configPath, 0o600); } catch {}
    } else {
      fs.writeFileSync(this.configPath, payload, "utf8");
    }
    this.config = cfg;
    return cfg;
  }

  updateSettings(patch = {}) {
    const cfg = this.loadConfig();
    if (typeof patch.brainName === "string" && patch.brainName.trim()) cfg.brainName = patch.brainName.trim();
    if (typeof patch.autoSessionStart === "boolean") cfg.autoSessionStart = patch.autoSessionStart;
    if (typeof patch.projectBriefing === "boolean") cfg.projectBriefing = patch.projectBriefing;
    if (typeof patch.autoRecall === "boolean") cfg.autoRecall = patch.autoRecall;
    if (VALID_RECALL_STRICTNESS.includes(patch.recallStrictness)) cfg.recallStrictness = patch.recallStrictness;
    if (typeof patch.autoIngest === "boolean") cfg.autoIngest = patch.autoIngest;
    if (typeof patch.autoOrganize === "boolean") cfg.autoOrganize = patch.autoOrganize;
    if (typeof patch.autoOrganizeThreshold === "number" && Number.isFinite(patch.autoOrganizeThreshold)) {
      cfg.autoOrganizeThreshold = Math.floor(Math.min(100, Math.max(4, patch.autoOrganizeThreshold)));
    }
    if (typeof patch.autoOrganizeArchiveSources === "boolean") cfg.autoOrganizeArchiveSources = patch.autoOrganizeArchiveSources;
    if (typeof patch.turnReminderInterval === "number" && patch.turnReminderInterval >= 0) {
      cfg.turnReminderInterval = Math.floor(patch.turnReminderInterval);
    }
    if (typeof patch.recallWindow === "number" && patch.recallWindow >= 1 && patch.recallWindow <= 30) {
      cfg.recallWindow = Math.floor(patch.recallWindow);
    }
    if (typeof patch.recallMaxChars === "number" && patch.recallMaxChars >= 400 && patch.recallMaxChars <= 16000) {
      cfg.recallMaxChars = Math.floor(patch.recallMaxChars);
    }
    if (typeof patch.autoRecallMinScore === "number" && Number.isFinite(patch.autoRecallMinScore)) {
      cfg.autoRecallMinScore = Math.min(1, Math.max(0, patch.autoRecallMinScore));
    }
    if (typeof patch.autoRecallMaxChars === "number" && Number.isFinite(patch.autoRecallMaxChars)) {
      cfg.autoRecallMaxChars = Math.floor(Math.min(8000, Math.max(200, patch.autoRecallMaxChars)));
    }
    if (Array.isArray(patch.memoryDisabledPersonas)) {
      const seen = new Set();
      const list = [];
      for (const raw of patch.memoryDisabledPersonas) {
        if (typeof raw !== "string") continue;
        const name = raw.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(name);
      }
      cfg.memoryDisabledPersonas = list;
    }
    if (patch.decayModel === "power_law" || patch.decayModel === "exponential") cfg.decayModel = patch.decayModel;
    if (typeof patch.halfLifeDays === "number" && patch.halfLifeDays >= 0.5) cfg.halfLifeDays = patch.halfLifeDays;
    if (typeof patch.autoProtectImportance === "number" && patch.autoProtectImportance >= 0.1 && patch.autoProtectImportance <= 1.0) {
      cfg.autoProtectImportance = patch.autoProtectImportance;
    }
    if (VALID_WRITE_GATES.includes(patch.writeGate)) cfg.writeGate = patch.writeGate;
    if (patch.ai && typeof patch.ai === "object") {
      const nextAi = { ...DEFAULT_CONFIG.ai, ...(cfg.ai || {}) };
      if (typeof patch.ai.llmEnabled === "boolean") nextAi.llmEnabled = patch.ai.llmEnabled;
      if (typeof patch.ai.llmBaseUrl === "string" && patch.ai.llmBaseUrl.trim()) nextAi.llmBaseUrl = patch.ai.llmBaseUrl.trim();
      if (typeof patch.ai.llmModel === "string" && patch.ai.llmModel.trim()) nextAi.llmModel = patch.ai.llmModel.trim();
      if (patch.ai.clearLlmKey) nextAi.llmApiKey = "";
      else if (typeof patch.ai.llmApiKey === "string" && patch.ai.llmApiKey.trim() && !isMaskedPlaceholder(patch.ai.llmApiKey)) {
        nextAi.llmApiKey = patch.ai.llmApiKey.trim();
      }
      if (typeof patch.ai.embeddingEnabled === "boolean") nextAi.embeddingEnabled = patch.ai.embeddingEnabled;
      if (typeof patch.ai.embeddingBaseUrl === "string" && patch.ai.embeddingBaseUrl.trim()) {
        nextAi.embeddingBaseUrl = patch.ai.embeddingBaseUrl.trim();
      }
      if (typeof patch.ai.embeddingModel === "string" && patch.ai.embeddingModel.trim()) {
        nextAi.embeddingModel = patch.ai.embeddingModel.trim();
      }
      if (patch.ai.clearEmbeddingKey) nextAi.embeddingApiKey = "";
      else if (
        typeof patch.ai.embeddingApiKey === "string" &&
        patch.ai.embeddingApiKey.trim() &&
        !isMaskedPlaceholder(patch.ai.embeddingApiKey)
      ) {
        nextAi.embeddingApiKey = patch.ai.embeddingApiKey.trim();
      }
      cfg.ai = nextAi;
    }
    this.saveConfig(cfg);
    return this.getPublicConfig();
  }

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

    const existing = this.db
      .prepare("SELECT * FROM nodes WHERE layer = ? AND content_hash = ? AND lifecycle_state = 'active' LIMIT 1")
      .get(layer, contentHash);
    if (existing) {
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
    const projectName = typeof opts.project === "string" ? opts.project.trim().slice(0, 80) : "";
    if (projectName) {
      const projTag = `项目:${projectName}`;
      if (!tags.includes(projTag)) tags.push(projTag);
    }

    const aliases = Array.isArray(opts.aliases) ? opts.aliases.map(String) : [];
    const title = extractTitle({ title: opts.title }, body, id);
    const extra = opts.extra && typeof opts.extra === "object" ? { ...opts.extra } : {};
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
    const edgeDerivedIds = Array.isArray(opts.edges)
      ? opts.edges.filter((e) => e && e.target && e.relation === "derived_from").map((e) => String(e.target))
      : [];
    const rawDerived = [
      ...(Array.isArray(opts.derived_from) ? opts.derived_from : []),
      ...(Array.isArray(opts.derivedFrom) ? opts.derivedFrom : []),
      ...edgeDerivedIds,
    ];
    if (rawDerived.length > 0) {
      const normalizedDerived = normalizeDerivedFrom(rawDerived);
      if (normalizedDerived.length > 0) extra.derived_from = normalizedDerived;
    }

    const node = {
      id,
      layer,
      title,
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
      created_at: Number(opts.created_at) || ts,
      updated_at: ts,
      valid_from: opts.valid_from ?? null,
      valid_until: opts.valid_until ?? null,
      session_id: opts.session_id || null,
      role: opts.role || "assistant",
      source: opts.source || "lanxi-memory",
      file_path: "",
      content_hash: contentHash,
      extra_json: JSON.stringify(extra),
    };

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

    node.file_path = this.persistNodeToDisk(node, edgeObjs);
    try {
      this.runInImmediateTransaction(() => {
        this.stmtUpsertNode.run(
          node.id, node.layer, node.title, node.body, node.tags_json, node.aliases_json,
          node.importance, node.protected, node.confidence, node.lifecycle_state,
          node.verification_state, node.access_count, node.last_access,
          node.created_at, node.updated_at, node.valid_from, node.valid_until,
          node.session_id, node.role, node.source, node.file_path, node.content_hash, node.extra_json
        );
        this.upsertFtsForNode(node);
        for (const e of edgeObjs) this.stmtUpsertEdge.run(node.id, e.target, e.relation, e.weight ?? 1.0, ts);
        this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
        this.logAudit("write", node.id, { layer: node.layer, importance: node.importance, protected: isProtected });
      });
    } catch (err) {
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
      filePath: node.file_path,
    };
  }

  readMemory(id) {
    const row = this.sqliteStore.getNodeById(id);
    if (!row) return null;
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
      body: row.body,
      file_path: row.file_path,
      source_ref: summary.extra?.source_ref || row.session_id || "",
      backups: this.listBackups(row.id),
      diskSync,
      outgoing,
      incoming,
    };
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

    const baseTags = Array.isArray(patch.tags) ? patch.tags.map(String) : safeJsonParse(row.tags_json, []);
    if (typeof patch.project === "string") {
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
    const patchDerived = patch.derived_from !== undefined ? patch.derived_from : patch.derivedFrom;
    if (Array.isArray(patchDerived)) {
      const normalizedDerived = normalizeDerivedFrom(patchDerived);
      if (normalizedDerived.length > 0) nextExtraObj.derived_from = normalizedDerived;
      else delete nextExtraObj.derived_from;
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
    const nextTitle = patch.title !== undefined ? String(patch.title).trim() : extractTitle({ title: patch.title }, nextBody, row.id);
    const nextTags = JSON.stringify(baseTags);
    const nextAliases = Array.isArray(patch.aliases) ? JSON.stringify(patch.aliases.map(String)) : row.aliases_json;
    const nextValidUntil = patch.valid_until !== undefined ? patch.valid_until : row.valid_until;
    const nextVerificationState = VALID_VERIFICATION_STATES.has(patch.verification_state)
      ? patch.verification_state
      : (nextExtraObj.importance_source === "confirmed" || nextProtected ? "verified" : row.verification_state);

    const ts = nowSec();
    const updated = {
      ...row,
      layer: nextLayer,
      title: nextTitle,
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

    const oldFilePath = row.file_path || "";
    const hadOldFile = Boolean(oldFilePath && fs.existsSync(oldFilePath));
    const oldFileContent = hadOldFile ? fs.readFileSync(oldFilePath, "utf8") : null;
    const nextFilePath = this.nodeFilePath(updated.lifecycle_state === "archived" ? "archive" : updated.layer, updated.id);
    const sameFilePath = hadOldFile && path.resolve(oldFilePath).toLowerCase() === path.resolve(nextFilePath).toLowerCase();
    const hadPrevTarget = !sameFilePath && fs.existsSync(nextFilePath);
    const prevTargetContent = hadPrevTarget ? fs.readFileSync(nextFilePath, "utf8") : null;

    const edges = this.sqliteStore.getOutgoingEdges(row.id);

    try {
      updated.file_path = this.persistNodeToDisk(updated, edges, { pruneDuplicates: false });
      this.runInImmediateTransaction(() => {
        this.stmtUpsertNode.run(
          updated.id, updated.layer, updated.title, updated.body, updated.tags_json, updated.aliases_json,
          updated.importance, updated.protected, updated.confidence, updated.lifecycle_state,
          updated.verification_state, updated.access_count, updated.last_access,
          updated.created_at, updated.updated_at, updated.valid_from, updated.valid_until,
          updated.session_id, updated.role, updated.source, updated.file_path, updated.content_hash, updated.extra_json
        );
        this.upsertFtsForNode(updated);
        this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
        this.logAudit("update", updated.id, { layer: updated.layer, importance: updated.importance });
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
    return this.readMemory(updated.id);
  }

  forgetMemory(id, { reason = "", override = false } = {}) {
    const row = this.sqliteStore.getNodeById(id);
    if (!row) throw new Error(`未找到记忆节点: ${id}`);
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

    if (row.file_path && fs.existsSync(row.file_path)) {
      try { fs.unlinkSync(row.file_path); } catch {}
    }
    const edges = this.sqliteStore.getOutgoingEdges(row.id);
    updated.file_path = this.persistNodeToDisk(updated, edges);

    this.db
      .prepare("UPDATE nodes SET lifecycle_state = 'archived', updated_at = ?, file_path = ?, extra_json = ? WHERE id = ?")
      .run(ts, updated.file_path, updated.extra_json, row.id);
    this.stmtDeleteFts.run(row.id);
    this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
    this.logAudit("forget", row.id, { reason, override });
    return { archived: true, id: row.id, archivePath: updated.file_path };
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

    if (row.file_path && fs.existsSync(row.file_path)) {
      try { fs.unlinkSync(row.file_path); } catch {}
    }
    const edges = this.sqliteStore.getOutgoingEdges(row.id);
    updated.file_path = this.persistNodeToDisk(updated, edges);

    this.db
      .prepare("UPDATE nodes SET lifecycle_state = 'active', updated_at = ?, last_access = ?, file_path = ?, extra_json = ? WHERE id = ?")
      .run(ts, ts, updated.file_path, updated.extra_json, row.id);
    this.upsertFtsForNode(updated);
    this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
    this.logAudit("restore", row.id, { layer: row.layer });
    return { restored: true, id: row.id, filePath: updated.file_path };
  }

  deleteMemory(id, { override = false } = {}) {
    const row = this.sqliteStore.getNodeById(id);
    if (!row) throw new Error(`未找到记忆节点: ${id}`);
    if (row.lifecycle_state !== "archived" && isNodeProtected(row, this.config) && !override) {
      throw new Error(`节点 ${id} 受硬保护且尚未归档，必须先归档或传 override=true 才能永久删除`);
    }

    const ts = nowSec();
    if (row.file_path && fs.existsSync(row.file_path)) {
      try { fs.unlinkSync(row.file_path); } catch {}
    }
    this.pruneDuplicateNodeFiles(row.id, null);
    this.markdownStore.removeNodeBackups(row.id);
    this.sqliteStore.deleteNodeRecords(row.id);
    this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
    this.logAudit("delete", row.id, { layer: row.layer, title: row.title, fromState: row.lifecycle_state });
    return { deleted: true, id: row.id };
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
    const restoredTags = Array.isArray(parsed.meta?.tags) ? parsed.meta.tags.map(String) : safeJsonParse(row.tags_json, []);
    const restoredImp = parsed.meta?.importance !== undefined ? clampNum(parsed.meta.importance, 0, 1) : Number(row.importance);

    this.createNodeBackup(row);
    const ts = nowSec();
    const updated = {
      ...row,
      layer: restoredLayer,
      title: restoredTitle,
      body: restoredBody,
      tags_json: JSON.stringify(restoredTags),
      importance: restoredImp,
      updated_at: ts,
      content_hash: sha256Short(`${restoredLayer}\n${restoredBody}`),
    };

    if (restoredLayer !== row.layer && row.file_path && fs.existsSync(row.file_path)) {
      try { fs.unlinkSync(row.file_path); } catch {}
    }
    const edges = this.sqliteStore.getOutgoingEdges(row.id);
    updated.file_path = this.persistNodeToDisk(updated, edges);

    this.stmtUpsertNode.run(
      updated.id, updated.layer, updated.title, updated.body, updated.tags_json, updated.aliases_json,
      updated.importance, updated.protected, updated.confidence, updated.lifecycle_state,
      updated.verification_state, updated.access_count, updated.last_access,
      updated.created_at, updated.updated_at, updated.valid_from, updated.valid_until,
      updated.session_id, updated.role, updated.source, updated.file_path, updated.content_hash, updated.extra_json
    );
    this.upsertFtsForNode(updated);
    this.markIndexFresh(Math.max(Date.now(), Math.ceil(ts * 1000)));
    this.logAudit("rollback", updated.id, { restoredFrom: target.file });
    return { restoredFrom: target.file, node: this.readMemory(updated.id) };
  }

  rebuildIndex() {
    const start = Date.now();
    const { candidatesById, deduped, maxMtimeMs } = this.markdownStore.scanVaultForRebuild();
    this.sqliteStore.clearIndexTables();

    let indexed = 0;
    this.runInImmediateTransaction(() => {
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
          id, layer, title, body,
          tags_json: JSON.stringify(Array.isArray(meta.tags) ? meta.tags : []),
          aliases_json: JSON.stringify(Array.isArray(meta.aliases) ? meta.aliases : []),
          importance,
          protected: isProtected ? 1 : 0,
          confidence: clampNum(meta.confidence ?? 0.6, 0, 1),
          lifecycle_state: lifecycle,
          verification_state: String(meta.verification_state || (isProtected ? "verified" : "unverified")),
          access_count: Number(meta.access_count || 0),
          last_access: Number(meta.last_access || 0),
          created_at: Number(meta.created_at) || ts,
          updated_at: Number(meta.updated_at) || Number(meta.created_at) || ts,
          valid_from: meta.valid_from ?? null,
          valid_until: meta.valid_until ?? null,
          session_id: meta.session || null,
          role: meta.role || "assistant",
          source: meta.source || "lanxi-memory",
          file_path: filePath,
          content_hash: sha256Short(`${layer}\n${body}`),
          extra_json: JSON.stringify(extraObj),
        };

        this.stmtUpsertNode.run(
          node.id, node.layer, node.title, node.body, node.tags_json, node.aliases_json,
          node.importance, node.protected, node.confidence, node.lifecycle_state,
          node.verification_state, node.access_count, node.last_access,
          node.created_at, node.updated_at, node.valid_from, node.valid_until,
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
    });

    this.markIndexFresh(Math.max(Date.now(), maxMtimeMs));
    this.checkpointWal("TRUNCATE");
    return { indexed, deduped, elapsedMs: Date.now() - start };
  }

  importFromVault(sourceDir) {
    const start = Date.now();
    const src = String(sourceDir || "").trim();
    if (!src || !fs.existsSync(src)) throw new Error(`未找到待导入的目录: ${src}`);

    let indexNodes = {};
    const indexPath = path.join(src, "_index.json");
    if (fs.existsSync(indexPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
        if (parsed?.nodes && typeof parsed.nodes === "object") indexNodes = parsed.nodes;
      } catch {}
    }

    const skipDirs = new Set(["trash", "rejected", ".obsidian", ".git", "node_modules", "_protected_history", "_node_locks", "_evolution", "_index_log"]);
    const layerAliases = {
      anchor: "anchor", self: "self", structural: "structural", knowledge: "knowledge",
      episodic: "episodic", contextual: "episodic", goals: "goals", unresolved: "unresolved",
    };

    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skipDirs.has(entry.name) && !entry.name.startsWith("_")) walk(full);
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
          files.push(full);
        }
      }
    };
    walk(src);

    const existingIds = new Set(this.db.prepare("SELECT id FROM nodes").all().map((r) => r.id));
    let imported = 0;
    let skipped = 0;
    let errors = 0;
    const byLayer = {};
    const pendingEdges = [];

    this.runInImmediateTransaction(() => {
      for (const fullPath of files) {
        try {
          const rel = path.relative(src, fullPath);
          const topSeg = rel.split(/[\\/]/)[0]?.toLowerCase() || "";
          const { meta, body } = parseFrontmatter(fs.readFileSync(fullPath, "utf8"));
          if (!body && Object.keys(meta).length === 0) { skipped++; continue; }

          const rawId = meta.id ? String(meta.id) : path.basename(fullPath, ".md");
          const id = sanitizeId(rawId);
          if (existingIds.has(id)) { skipped++; continue; }

          const merged = { ...(indexNodes[rawId] || indexNodes[id] || {}), ...meta };
          const dstLayer = layerAliases[String(merged.layer || topSeg || "knowledge").toLowerCase()] || "knowledge";

          const ts = nowSec();
          const createdAt = Number(merged.created_at) || ts;
          const importance = clampNum(merged.importance ?? (PROTECTED_LAYERS.has(dstLayer) ? 0.85 : 0.5), 0, 1);
          const isProtected =
            Boolean(merged.protected) ||
            importance >= Number(this.config.autoProtectImportance ?? 0.7) ||
            PROTECTED_LAYERS.has(dstLayer);
          const title = extractTitle(merged, body, id);

          const edgeObjs = [];
          for (const wl of extractWikiLinks(body)) {
            edgeObjs.push({ target: wl, relation: "wiki_link", weight: 0.9 });
            pendingEdges.push([id, wl, "wiki_link", 0.9, createdAt]);
          }
          if (Array.isArray(merged.edges)) {
            for (const e of merged.edges) {
              const target = typeof e === "string" ? e : (e?.target || e?.to || e?.id);
              if (target) {
                const relType = typeof e === "object" && e?.relation ? String(e.relation) : "related_to";
                const weight = Number(e?.weight ?? 1.0);
                edgeObjs.push({ target: String(target), relation: relType, weight });
                pendingEdges.push([id, String(target), relType, weight, createdAt]);
              }
            }
          }

          const node = {
            id, layer: dstLayer, title, body: body || title,
            tags_json: JSON.stringify(Array.isArray(merged.tags) ? merged.tags.map(String) : []),
            aliases_json: JSON.stringify(Array.isArray(merged.aliases) ? merged.aliases.map(String) : []),
            importance,
            protected: isProtected ? 1 : 0,
            confidence: clampNum(merged.confidence ?? 0.65, 0, 1),
            lifecycle_state: merged.lifecycle_state === "archived" ? "archived" : "active",
            verification_state: String(merged.verification_state || "unverified"),
            access_count: Number(merged.access_count || 0),
            last_access: Number(merged.last_access) || 0,
            created_at: createdAt,
            updated_at: ts,
            valid_from: merged.valid_from ?? null,
            valid_until: merged.valid_until ?? null,
            session_id: merged.session ? String(merged.session) : null,
            role: merged.role ? String(merged.role) : "user",
            source: "vault-import",
            file_path: "",
            content_hash: sha256Short(`${dstLayer}\n${body || title}`),
            extra_json: JSON.stringify({ imported_from: rel }),
          };

          node.file_path = this.persistNodeToDisk(node, edgeObjs);
          this.stmtUpsertNode.run(
            node.id, node.layer, node.title, node.body, node.tags_json, node.aliases_json,
            node.importance, node.protected, node.confidence, node.lifecycle_state,
            node.verification_state, node.access_count, node.last_access,
            node.created_at, node.updated_at, node.valid_from, node.valid_until,
            node.session_id, node.role, node.source, node.file_path, node.content_hash, node.extra_json
          );
          if (node.lifecycle_state === "active") this.upsertFtsForNode(node);
          existingIds.add(id);
          imported++;
          byLayer[dstLayer] = (byLayer[dstLayer] || 0) + 1;
        } catch {
          errors++;
        }
      }

      for (const [srcId, dstId, relType, weight, ts] of pendingEdges) {
        this.stmtUpsertEdge.run(srcId, dstId, relType, weight, ts);
      }
      this.logAudit("import_vault", null, { imported, skipped, errors, byLayer });
    });

    this.markIndexFresh();
    return { imported, skipped, errors, byLayer, elapsedMs: Date.now() - start };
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

  searchExternalKnowledge(query, { project = "", limit = 4 } = {}) {
    return searchExternalChunks(this.db, query, { project, limit, extractQueryTerms });
  }
}
