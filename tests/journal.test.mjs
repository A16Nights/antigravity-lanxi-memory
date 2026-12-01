import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";

test("journal: archive & supersede record pre-mutation snapshots and rollbackBatch restores SQLite, FTS5, and Markdown atomically", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-journal-"));
  let engine = null;
  try {
    engine = new LanxiEngine(tmpDir);
    const created = engine.writeMemory({
      id: "j_node_1",
      layer: "knowledge",
      title: "部署回滚规范",
      content: "所有破坏性变更必须记录写前快照并支持按批次一键回滚。",
      importance: 0.6,
      detectConflicts: false,
    });
    assert.equal(created.committed, true);
    const origRow = engine.sqliteStore.getNodeById("j_node_1");
    const origPath = origRow.file_path;
    assert.equal(fs.existsSync(origPath), true);

    // 1. Archive records a journal batch and moves file to archive/
    const archived = engine.forgetMemory("j_node_1", { reason: "test_archive" });
    assert.equal(archived.archived, true);
    assert.ok(archived.journalBatchId);
    assert.equal(fs.existsSync(origPath), false);
    assert.equal(fs.existsSync(archived.archivePath), true);
    assert.equal(engine.recall({ query: "部署回滚规范", limit: 5, touch: false }).length, 0);

    const batches = engine.listJournalBatches(10);
    assert.ok(batches.some((b) => b.batchId === archived.journalBatchId && b.action === "archive"));

    // 2. Rollback restores original file path, SQLite active state, and FTS5 recall
    const rb = engine.rollbackBatch(archived.journalBatchId);
    assert.equal(rb.rolledBack, true);
    assert.deepEqual(rb.restoredIds, ["j_node_1"]);
    assert.equal(fs.existsSync(origPath), true, "original layer file must be restored");
    assert.equal(fs.existsSync(archived.archivePath), false, "archived copy must be removed after rollback");
    assert.equal(engine.sqliteStore.getNodeById("j_node_1").lifecycle_state, "active");
    assert.ok(engine.recall({ query: "部署回滚规范", limit: 5, touch: false }).some((x) => x.id === "j_node_1"));

    // Double rollback on the same batchId must fail cleanly
    assert.throws(() => engine.rollbackBatch(archived.journalBatchId), /Journal batch not found/);

    // 3. Conflict resolution (supersede) records journal and supports full rollback
    engine.writeMemory({
      id: "j_node_2",
      layer: "knowledge",
      title: "新版部署回滚规范",
      content: "升级后的部署回滚规范说明。",
      importance: 0.8,
      detectConflicts: false,
    });
    const resolved = engine.resolveConflict("j_node_2", "j_node_1", { action: "supersede", reason: "manual_pick" });
    assert.equal(resolved.resolved, true);
    assert.ok(resolved.journalBatchId);
    assert.equal(engine.sqliteStore.getNodeById("j_node_1").superseded_by, "j_node_2");

    const rbConflict = engine.rollbackBatch(resolved.journalBatchId);
    assert.equal(rbConflict.rolledBack, true);
    const restoredOld = engine.sqliteStore.getNodeById("j_node_1");
    assert.equal(restoredOld.superseded_by, null);
    assert.equal(restoredOld.valid_until, null);
  } finally {
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test("journal: pruneJournal enforces maxBatches cap", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-jprune-"));
  let engine = null;
  try {
    engine = new LanxiEngine(tmpDir);
    engine.writeMemory({ id: "p_node", layer: "knowledge", title: "裁剪测试", content: "裁剪测试正文", detectConflicts: false });
    const row = engine.sqliteStore.getNodeById("p_node");
    const baseTs = Date.now() / 1000;
    for (let i = 0; i < 6; i++) {
      engine.journal.recordSnapshot(`b_${i}`, "archive", row, null, baseTs + i);
    }
    assert.equal(engine.listJournalBatches(20).length, 6);
    const pruned = engine.pruneJournal({ maxBatches: 3, maxAgeDays: 30 });
    assert.equal(pruned.prunedBatches, 3);
    assert.equal(engine.listJournalBatches(20).length, 3);
  } finally {
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
