/**
 * Pluggable Vector Backend Interface (lib/vector-backend.mjs)
 *
 * Layer: L2 (depends on ai-client & engine-utils; zero npm dependencies).
 * - Default backend ("js-rerank"): Top-200 candidate-set JS cosine rerank (zero native deps, allowExtension: false).
 * - Optional opt-in backend ("sqlite-vec"): Dynamically probes local sqlite-vec extension ONLY when explicitly configured;
 *   silently degrades back to "js-rerank" with diagnostics when extension is absent or fails to load.
 */
import { cosineSimilarity } from "./ai-client.mjs";
import { float32ToBuffer, bufferToFloat32, nowSec } from "./engine-utils.mjs";

export class JsRerankVectorBackend {
  constructor({ sqliteStore }) {
    this.name = "js-rerank";
    this.degraded = false;
    this.fallbackReason = null;
    this.sqliteStore = sqliteStore;
  }

  get db() {
    return this.sqliteStore.db;
  }

  getStatus() {
    return {
      backend: this.name,
      degraded: this.degraded,
      fallbackReason: this.fallbackReason,
      degradedReason: this.fallbackReason,
    };
  }

  upsertVector(id, model, vec, ts = nowSec()) {
    this.sqliteStore.assertWritable();
    const arr = vec instanceof Float32Array ? vec : new Float32Array(vec || []);
    const buf = float32ToBuffer(arr);
    this.sqliteStore.stmtUpsertEmbedding.run(String(id), String(model), arr.length, buf, ts);
  }

  deleteVector(id) {
    this.sqliteStore.assertWritable();
    this.db.prepare("DELETE FROM node_embeddings WHERE id = ?").run(String(id));
  }

  /**
   * Fast existence check so callers skip remote embedding API calls when
   * no vectors have been indexed yet for the candidate pool.
   */
  hasVectors(model, candidateIds = []) {
    if (!Array.isArray(candidateIds) || candidateIds.length === 0) return false;
    const placeholders = candidateIds.map(() => "?").join(",");
    const row = this.db
      .prepare(`
        SELECT 1 AS hit
        FROM node_embeddings e
        JOIN nodes n ON n.id = e.id
        WHERE e.model = ? AND n.lifecycle_state = 'active' AND e.id IN (${placeholders})
        LIMIT 1
      `)
      .get(String(model), ...candidateIds);
    return Boolean(row?.hit);
  }

  /**
   * Score candidate IDs against queryVec using cosine similarity in JS.
   * Returns sorted array of { row, sim } descending by sim.
   */
  searchCandidates(queryVec, { model, candidateIds = [], minSim = 0.25, keepIds = null } = {}) {
    if (!queryVec || !Array.isArray(candidateIds) || candidateIds.length === 0) return [];
    const placeholders = candidateIds.map(() => "?").join(",");
    const embRows = this.db
      .prepare(`
        SELECT e.id, e.vec_blob, n.*
        FROM node_embeddings e
        JOIN nodes n ON n.id = e.id
        WHERE e.model = ? AND n.lifecycle_state = 'active' AND e.id IN (${placeholders})
      `)
      .all(String(model), ...candidateIds);

    const scored = [];
    for (const row of embRows) {
      const sim = Math.max(0, cosineSimilarity(queryVec, bufferToFloat32(row.vec_blob)));
      if (sim < minSim && !(keepIds && keepIds.has(row.id))) continue;
      scored.push({ row, sim });
    }
    scored.sort((a, b) => b.sim - a.sim);
    return scored;
  }
}

export class SqliteVecBackend extends JsRerankVectorBackend {
  constructor({ sqliteStore, extensionPath = null, extensionLoader = null } = {}) {
    super({ sqliteStore });
    this.requestedBackend = "sqlite-vec";
    this.extensionLoaded = false;
    this._customSearch = null;
    this._initExtension({ extensionPath, extensionLoader });
  }

  _initExtension({ extensionPath, extensionLoader }) {
    try {
      if (typeof extensionLoader === "function") {
        const handle = extensionLoader(this.sqliteStore);
        if (!handle || handle.ok === false) {
          throw new Error(handle?.reason || "extensionLoader returned not ok");
        }
        if (typeof handle.searchCandidates !== "function") {
          throw new Error("sqlite-vec extensionLoader did not provide a searchCandidates handler");
        }
        this.extensionLoaded = true;
        this.name = "sqlite-vec";
        this.degraded = false;
        this.fallbackReason = null;
        this._customSearch = handle.searchCandidates;
        return;
      }

      if (!extensionPath) {
        throw new Error("sqlite-vec extension path not configured");
      }
      if (typeof this.db?.loadExtension !== "function") {
        throw new Error("SQLite connection does not support loadExtension (allowExtension is false)");
      }
      this.db.loadExtension(extensionPath);
      // Extension loaded into SQLite, but native vec0 virtual-table query path is not yet wired;
      // honestly report degraded=true so Starfield Inspector reflects that searchCandidates runs js-rerank.
      throw new Error("sqlite-vec native vec0 query path not initialized; falling back to js-rerank");
    } catch (err) {
      // Seamless degradation to zero-dependency js-rerank
      this.extensionLoaded = false;
      this.name = "js-rerank";
      this.degraded = true;
      this.fallbackReason = err?.message || String(err);
    }
  }

  searchCandidates(queryVec, opts = {}) {
    if (this.extensionLoaded && typeof this._customSearch === "function") {
      try {
        return this._customSearch(queryVec, opts);
      } catch (err) {
        this.extensionLoaded = false;
        this.name = "js-rerank";
        this.degraded = true;
        this.fallbackReason = err?.message || String(err);
      }
    }
    return super.searchCandidates(queryVec, opts);
  }
}

export function createVectorBackend({
  sqliteStore,
  backend = "js-rerank",
  extensionPath = null,
  extensionLoader = null,
} = {}) {
  const mode = String(backend || "js-rerank").trim().toLowerCase();
  if (mode === "sqlite-vec") {
    return new SqliteVecBackend({ sqliteStore, extensionPath, extensionLoader });
  }
  return new JsRerankVectorBackend({ sqliteStore });
}
