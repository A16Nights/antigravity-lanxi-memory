/**
 * Transactional Mutation Journal & Batch Rollback (lib/journal.mjs)
 *
 * Layer: L3 (depends on store-sqlite, store-markdown, engine-utils; zero circular dependency on engine.mjs).
 * Responsibilities:
 * - Record pre-mutation snapshots into Schema v4 `mutation_journal` table for destructive actions
 *   (archive | merge | supersede | delete | cancel_schedule)
 * - List recent batches and execute atomic batch rollbacks restoring SQLite rows, FTS5 index, and Markdown files
 * - Prune old snapshots automatically (default: keep latest 100 batches / 30 days)
 */
import fs from "node:fs";
import crypto from "node:crypto";
import { nowSec, safeJsonParse, isSameFsPath, sha256Short } from "./engine-utils.mjs";

export const VALID_JOURNAL_ACTIONS = new Set(["archive", "merge", "supersede", "delete", "cancel_schedule"]);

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
  recordSnapshot(batchId, action, nodeRow, beforeMarkdown = null, ts = nowSec(), afterFile = null) {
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
      ...(afterFile ? { afterHash: sha256Short(fs.readFileSync(afterFile, "utf8")) } : {}),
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

  listBatches({ limit = 20, offset = 0, action = null, onlyUnrolled = false, includePreview = false } = {}) {
    const max = Math.max(1, Math.min(100, Number(limit) || 20));
    const off = Math.max(0, Number(offset) || 0);
    const filterAction = typeof action === "string" && action.trim() ? action.trim() : null;

    const activeWhere = filterAction ? "WHERE action = ?" : "";
    const activeArgs = filterAction ? [filterAction] : [];
    const activeRows = this.db
      .prepare(`
        SELECT batch_id,
               MIN(action) AS action,
               COUNT(*) AS node_count,
               MIN(created_at) AS created_at,
               GROUP_CONCAT(node_id, ',') AS node_ids
        FROM mutation_journal
        ${activeWhere}
        GROUP BY batch_id
        ORDER BY created_at DESC
      `)
      .all(...activeArgs);

    const activeItems = activeRows.map((r) => {
      const item = {
        batchId: r.batch_id,
        action: r.action,
        nodeCount: Number(r.node_count || 0),
        nodeIds: String(r.node_ids || "")
          .split(",")
          .filter(Boolean),
        createdAt: Number(r.created_at || 0),
        rolledBack: false,
        rolledBackAt: null,
      };
      if (includePreview) {
        const entries = this.getBatchEntries(r.batch_id);
        item.snapshots = entries.map((e) => {
          const parsed = safeJsonParse(e.before_meta_json, {});
          const n = parsed?.node || {};
          return {
            nodeId: e.node_id,
            action: e.action,
            title: n.title || e.node_id,
            layer: n.layer || "",
            lifecycle_state: n.lifecycle_state || "active",
            superseded_by: n.superseded_by ?? null,
            valid_until: n.valid_until ?? null,
            edgeCount: Array.isArray(parsed?.outgoingEdges) ? parsed.outgoingEdges.length : 0,
            preview: String(n.abstract || n.body || "").replace(/\s+/g, " ").trim().slice(0, 140),
          };
        });
      }
      return item;
    });

    let combined = activeItems;
    if (!onlyUnrolled) {
      const rbRows = this.db
        .prepare("SELECT target_id AS batch_id, ts, detail_json FROM audit_log WHERE action = 'journal_rollback' ORDER BY ts DESC")
        .all();
      const seenSet = new Set(activeItems.map((x) => x.batchId));
      const rbItems = [];
      for (const r of rbRows) {
        if (!r.batch_id || seenSet.has(r.batch_id)) continue;
        seenSet.add(r.batch_id);
        const detail = safeJsonParse(r.detail_json, {});
        const origAction = detail.originalAction || "rollback";
        if (filterAction && origAction !== filterAction) continue;
        const ids = Array.isArray(detail.restoredIds) ? detail.restoredIds : [];
        rbItems.push({
          batchId: r.batch_id,
          action: origAction,
          nodeCount: ids.length,
          nodeIds: ids,
          createdAt: Number(detail.originalCreatedAt || r.ts || 0),
          rolledBack: true,
          rolledBackAt: Number(r.ts || 0),
          ...(includePreview ? { snapshots: [] } : {}),
        });
      }
      combined = [...activeItems, ...rbItems].sort((a, b) => (b.rolledBackAt || b.createdAt) - (a.rolledBackAt || a.createdAt));
    }

    return combined.slice(off, off + max);
  }

  countBatches({ action = null, onlyUnrolled = false } = {}) {
    const filterAction = typeof action === "string" && action.trim() ? action.trim() : null;
    const activeWhere = filterAction ? "WHERE action = ?" : "";
    const activeArgs = filterAction ? [filterAction] : [];
    const activeRow = this.db
      .prepare(`SELECT COUNT(DISTINCT batch_id) AS cnt FROM mutation_journal ${activeWhere}`)
      .get(...activeArgs);
    let total = Number(activeRow?.cnt || 0);

    if (!onlyUnrolled) {
      if (!filterAction) {
        const rbRow = this.db
          .prepare(`
            SELECT COUNT(DISTINCT target_id) AS cnt
            FROM audit_log
            WHERE action = 'journal_rollback'
              AND target_id IS NOT NULL
              AND target_id != ''
              AND target_id NOT IN (SELECT DISTINCT batch_id FROM mutation_journal)
          `)
          .get();
        total += Number(rbRow?.cnt || 0);
      } else {
        const rbRows = this.db
          .prepare(`
            SELECT target_id, detail_json
            FROM audit_log
            WHERE action = 'journal_rollback'
              AND target_id IS NOT NULL
              AND target_id != ''
              AND target_id NOT IN (SELECT DISTINCT batch_id FROM mutation_journal)
            ORDER BY ts DESC
          `)
          .all();
        const seenTargetIds = new Set();
        for (const r of rbRows) {
          if (!r.target_id || seenTargetIds.has(r.target_id)) continue;
          seenTargetIds.add(r.target_id);
          const detail = safeJsonParse(r.detail_json, {});
          if ((detail.originalAction || "rollback") === filterAction) total += 1;
        }
      }
    }
    return total;
  }

  deleteBatch(batchId) {
    this.sqliteStore.assertWritable();
    const bid = String(batchId || "").trim();
    if (!bid) return 0;
    const res = this.db.prepare("DELETE FROM mutation_journal WHERE batch_id = ?").run(bid);
    return Number(res?.changes || 0);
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
      const priorRb = this.db
        .prepare("SELECT ts FROM audit_log WHERE action = 'journal_rollback' AND target_id = ? LIMIT 1")
        .get(bid);
      if (priorRb) {
        const err = new Error(`Journal batch not found (already rolled back): ${bid}`);
        err.code = "ALREADY_ROLLED_BACK";
        err.statusCode = 409;
        err.alreadyRolledBack = true;
        throw err;
      }
      const err = new Error(`Journal batch not found: ${bid}`);
      err.code = "NOT_FOUND";
      err.statusCode = 404;
      throw err;
    }

    const diskUndo = [];
    const restoredIds = [];
    const ts = nowSec();

    try {
      this.sqliteStore.runInImmediateTransaction(() => {
        // Do not let an older batch overwrite a cancellation or a new schedule.
        const newer = this.db.prepare(`SELECT 1 FROM mutation_journal a JOIN mutation_journal b ON b.node_id = a.node_id
          WHERE a.batch_id = ? AND b.batch_id <> a.batch_id AND b.id > a.id
            AND (a.action = 'cancel_schedule' OR b.action = 'cancel_schedule') LIMIT 1`).get(bid);
        if (newer) throw new Error("此批次之后已有排期变更，请先核实并按时间倒序回滚");
        for (const entry of entries) {
          const parsed = safeJsonParse(entry.before_meta_json, null);
          const snap = parsed?.node;
          if (!snap?.id) continue;

          const currentRow = this.sqliteStore.getNodeById(snap.id);
          if (entry.action === "supersede" && currentRow?.superseded_by &&
              safeJsonParse(currentRow.extra_json, {})?.scheduled_change?.by === currentRow.superseded_by &&
              this.sqliteStore.getNodeById(currentRow.superseded_by)?.valid_from > ts) {
            throw new Error(`此批次仍有未来排期，请用 cancel_scheduled 撤销 ${currentRow.superseded_by}`);
          }
          // A later rollback can legitimately change updated_at. Compare the
          // persisted state instead, including edits made outside this process.
          if (entry.action === "cancel_schedule" && (!currentRow?.file_path || !fs.existsSync(currentRow.file_path) ||
              !parsed.afterHash || sha256Short(fs.readFileSync(currentRow.file_path, "utf8")) !== parsed.afterHash)) {
            throw new Error("撤销排期后记忆已变更，不能直接覆盖后续编辑");
          }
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
          if (entry.action === "merge") {
            this.db.prepare("DELETE FROM edges WHERE (source_id = ? OR target_id = ?) AND relation = 'merged_from'").run(snap.id, snap.id);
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

        const originalAction = entries[0]?.action || "archive";
        const originalCreatedAt = Number(entries[0]?.created_at || ts);
        this.db.prepare("DELETE FROM mutation_journal WHERE batch_id = ?").run(bid);
        this.sqliteStore.markIndexFresh(Date.now());
        this.sqliteStore.logAudit("journal_rollback", bid, {
          restoredIds,
          originalAction,
          originalCreatedAt,
        });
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
