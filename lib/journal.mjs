/**
 * Transactional Mutation Journal & Batch Rollback (lib/journal.mjs)
 *
 * Layer: L3 (depends on store-sqlite, store-markdown, engine-utils; zero circular dependency on engine.mjs).
 * Responsibilities:
 * - Record pre-mutation snapshots into Schema v4 `mutation_journal` table for destructive actions
 *   (archive | merge | supersede | delete)
 * - List recent batches and execute atomic batch rollbacks restoring SQLite rows, FTS5 index, and Markdown files
 * - Prune old snapshots automatically (default: keep latest 100 batches / 30 days)
 */
import fs from "node:fs";
import crypto from "node:crypto";
import { nowSec, safeJsonParse, isSameFsPath } from "./engine-utils.mjs";

export const VALID_JOURNAL_ACTIONS = new Set(["archive", "merge", "supersede", "delete"]);

export function generateBatchId(prefix = "batch") {
  const safePrefix = String(prefix || "batch").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "batch";
  return `${safePrefix}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
}

export class MutationJournal {
  constructor({ sqliteStore, markdownStore }) {
    this.sqliteStore = sqliteStore;
    this.markdownStore = markdownStore;
  }

  get db() {
    return this.sqliteStore.db;
  }

  /**
   * Record a pre-mutation snapshot for a single node inside an active transaction (or standalone).
   */
  recordSnapshot(batchId, action, nodeRow, beforeMarkdown = null, ts = nowSec()) {
    this.sqliteStore.assertWritable();
    const safeAction = VALID_JOURNAL_ACTIONS.has(action) ? action : "archive";
    const safeBatchId = String(batchId || generateBatchId(safeAction)).trim();
    if (!nodeRow?.id) throw new Error("recordSnapshot requires a valid nodeRow with id");

    const outgoingEdges = this.sqliteStore.getOutgoingEdges(nodeRow.id);
    const metaPayload = {
      node: {
        id: nodeRow.id,
        layer: nodeRow.layer,
        title: nodeRow.title,
        abstract: nodeRow.abstract || "",
        body: nodeRow.body,
        tags_json: nodeRow.tags_json || "[]",
        aliases_json: nodeRow.aliases_json || "[]",
        importance: Number(nodeRow.importance ?? 0.5),
        protected: Number(nodeRow.protected ? 1 : 0),
        confidence: Number(nodeRow.confidence ?? 0.6),
        lifecycle_state: nodeRow.lifecycle_state || "active",
        verification_state: nodeRow.verification_state || "unverified",
        access_count: Number(nodeRow.access_count || 0),
        last_access: Number(nodeRow.last_access || 0),
        created_at: Number(nodeRow.created_at || ts),
        updated_at: Number(nodeRow.updated_at || ts),
        valid_from: nodeRow.valid_from ?? null,
        valid_until: nodeRow.valid_until ?? null,
        superseded_by: nodeRow.superseded_by ?? null,
        session_id: nodeRow.session_id || null,
        role: nodeRow.role || "assistant",
        source: nodeRow.source || "lanxi-memory",
        file_path: nodeRow.file_path || "",
        content_hash: nodeRow.content_hash || "",
        extra_json: nodeRow.extra_json || "{}",
      },
      outgoingEdges,
    };

    let mdText = beforeMarkdown;
    if (mdText === null && nodeRow.file_path && fs.existsSync(nodeRow.file_path)) {
      try {
        mdText = fs.readFileSync(nodeRow.file_path, "utf8");
      } catch {
        mdText = null;
      }
    }

    this.db
      .prepare(`
        INSERT INTO mutation_journal (batch_id, action, node_id, before_meta_json, before_markdown, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(safeBatchId, safeAction, nodeRow.id, JSON.stringify(metaPayload), mdText, ts);

    return { batchId: safeBatchId, action: safeAction, nodeId: nodeRow.id, createdAt: ts };
  }

  listBatches({ limit = 20 } = {}) {
    const max = Math.max(1, Math.min(100, Number(limit) || 20));
    const rows = this.db
      .prepare(`
        SELECT batch_id,
               MIN(action) AS action,
               COUNT(*) AS node_count,
               MIN(created_at) AS created_at,
               GROUP_CONCAT(node_id, ',') AS node_ids
        FROM mutation_journal
        GROUP BY batch_id
        ORDER BY created_at DESC
        LIMIT ?
      `)
      .all(max);

    return rows.map((r) => ({
      batchId: r.batch_id,
      action: r.action,
      nodeCount: Number(r.node_count || 0),
      nodeIds: String(r.node_ids || "")
        .split(",")
        .filter(Boolean),
      createdAt: Number(r.created_at || 0),
    }));
  }

  getBatchEntries(batchId) {
    const bid = String(batchId || "").trim();
    if (!bid) return [];
    return this.db
      .prepare("SELECT * FROM mutation_journal WHERE batch_id = ? ORDER BY id DESC")
      .all(bid);
  }

  /**
   * Atomically roll back a recorded batch:
   * - Restores each node's SQLite row, FTS5 index, outgoing edges, and Markdown file on disk
   * - Removes `supersedes` edges pointing to restored nodes when rolling back a `supersede` action
   * - Removes the journal batch entries upon success so the same batch cannot be double-applied
   */
  rollbackBatch(batchId) {
    this.sqliteStore.assertWritable();
    const bid = String(batchId || "").trim();
    if (!bid) throw new Error("batchId is required for rollbackBatch");

    const entries = this.getBatchEntries(bid);
    if (entries.length === 0) {
      throw new Error(`Journal batch not found: ${bid}`);
    }

    const diskUndo = [];
    const restoredIds = [];
    const ts = nowSec();

    try {
      this.sqliteStore.runInImmediateTransaction(() => {
        for (const entry of entries) {
          const parsed = safeJsonParse(entry.before_meta_json, null);
          const snap = parsed?.node;
          if (!snap?.id) continue;

          const currentRow = this.sqliteStore.getNodeById(snap.id);
          const targetDir = snap.lifecycle_state === "archived" ? "archive" : snap.layer;
          const targetPath = this.markdownStore.nodeFilePath(targetDir, snap.id);

          // Capture current disk state for failure rollback
          const targetExisted = fs.existsSync(targetPath);
          const targetPrev = targetExisted ? fs.readFileSync(targetPath, "utf8") : null;
          diskUndo.push(() => {
            try {
              if (targetExisted && targetPrev !== null) this.markdownStore.writeFileAtomic(targetPath, targetPrev);
              else if (!targetExisted && fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
            } catch {}
          });

          if (currentRow?.file_path && !isSameFsPath(currentRow.file_path, targetPath) && fs.existsSync(currentRow.file_path)) {
            const curPath = currentRow.file_path;
            const curPrev = fs.readFileSync(curPath, "utf8");
            diskUndo.push(() => {
              try {
                this.markdownStore.writeFileAtomic(curPath, curPrev);
              } catch {}
            });
          }

          // Restore Markdown file on disk
          if (typeof entry.before_markdown === "string") {
            this.markdownStore.writeFileAtomic(targetPath, entry.before_markdown);
          } else {
            this.markdownStore.persistNodeToDisk(snap, parsed?.outgoingEdges || [], { pruneDuplicates: false });
          }

          // Clean up stale file at moved path (e.g., archive -> original layer)
          if (currentRow?.file_path && !isSameFsPath(currentRow.file_path, targetPath) && fs.existsSync(currentRow.file_path)) {
            try {
              fs.unlinkSync(currentRow.file_path);
            } catch {}
          }

          // Restore SQLite node row (including superseded_by & valid_until)
          this.sqliteStore.stmtUpsertNode.run(
            snap.id, snap.layer, snap.title, snap.abstract, snap.body, snap.tags_json, snap.aliases_json,
            snap.importance, snap.protected, snap.confidence, snap.lifecycle_state,
            snap.verification_state, snap.access_count, snap.last_access,
            snap.created_at, ts, snap.valid_from, snap.valid_until, snap.superseded_by ?? null,
            snap.session_id, snap.role, snap.source, targetPath, snap.content_hash, snap.extra_json
          );

          if (snap.lifecycle_state === "active") {
            this.sqliteStore.upsertFtsForNode(snap);
          } else {
            this.sqliteStore.stmtDeleteFts.run(snap.id);
          }

          if (entry.action === "supersede") {
            this.db.prepare("DELETE FROM edges WHERE target_id = ? AND relation = 'supersedes'").run(snap.id);
          }
          if (Array.isArray(parsed?.outgoingEdges)) {
            for (const e of parsed.outgoingEdges) {
              if (e?.target) {
                this.sqliteStore.stmtUpsertEdge.run(snap.id, String(e.target), e.relation || "related_to", e.weight ?? 1.0, snap.created_at);
              }
            }
          }

          restoredIds.push(snap.id);
        }

        this.db.prepare("DELETE FROM mutation_journal WHERE batch_id = ?").run(bid);
        this.sqliteStore.markIndexFresh(Date.now());
        this.sqliteStore.logAudit("journal_rollback", bid, { restoredIds });
      });
    } catch (err) {
      for (let i = diskUndo.length - 1; i >= 0; i--) {
        diskUndo[i]();
      }
      throw err;
    }

    return {
      rolledBack: true,
      batchId: bid,
      restoredCount: restoredIds.length,
      restoredIds,
    };
  }

  /**
   * Prune journal batches older than `maxAgeDays` or exceeding `maxBatches`.
   */
  pruneJournal({ maxBatches = 100, maxAgeDays = 30 } = {}) {
    this.sqliteStore.assertWritable();
    const cutoff = nowSec() - Math.max(1, Number(maxAgeDays) || 30) * 86400;
    const keepLimit = Math.max(1, Number(maxBatches) || 100);

    let removedBatches = 0;
    this.sqliteStore.runInImmediateTransaction(() => {
      const oldRows = this.db
        .prepare("SELECT DISTINCT batch_id FROM mutation_journal WHERE created_at < ?")
        .all(cutoff);
      if (oldRows.length > 0) {
        this.db.prepare("DELETE FROM mutation_journal WHERE created_at < ?").run(cutoff);
        removedBatches += oldRows.length;
      }

      const overflow = this.db
        .prepare(`
          SELECT batch_id
          FROM (
            SELECT batch_id, MAX(created_at) AS latest_ts
            FROM mutation_journal
            GROUP BY batch_id
            ORDER BY latest_ts DESC
            LIMIT -1 OFFSET ?
          )
        `)
        .all(keepLimit);
      for (const r of overflow) {
        this.db.prepare("DELETE FROM mutation_journal WHERE batch_id = ?").run(r.batch_id);
        removedBatches++;
      }
    });

    return { prunedBatches: removedBatches };
  }
}
