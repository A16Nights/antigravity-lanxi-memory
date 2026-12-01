import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { LanxiEngine } from "../lib/engine.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

test("journal: deleteMemory rollback restores FTS5 recall, 3-way conflict keeps pending_conflict until all resolved, and MCP tools/list exposes v2.0 schemas", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-jedge-"));
  let engine = null;
  try {
    engine = new LanxiEngine(tmpDir);

    // 1. deleteMemory -> rollbackBatch -> recall() (FTS5) full recovery
    engine.writeMemory({
      id: "del_rb_node",
      layer: "knowledge",
      title: "硬删除回滚验证节点",
      content: "这条包含独特关键词量子星海的记忆被硬删除后应可通过日志回滚完全恢复检索。",
      importance: 0.5,
      detectConflicts: false,
    });
    const delRes = engine.deleteMemory("del_rb_node");
    assert.equal(delRes.deleted, true);
    assert.ok(delRes.journalBatchId);
    assert.equal(engine.sqliteStore.getNodeById("del_rb_node"), undefined);
    assert.equal(engine.recall({ query: "量子星海", touch: false }).length, 0);

    const rbDel = engine.rollbackBatch(delRes.journalBatchId);
    assert.equal(rbDel.rolledBack, true);
    const recovered = engine.sqliteStore.getNodeById("del_rb_node");
    assert.ok(recovered && fs.existsSync(recovered.file_path));
    assert.ok(
      engine.recall({ query: "量子星海", touch: false }).some((x) => x.id === "del_rb_node"),
      "FTS5 recall must immediately find node restored from delete rollback"
    );

    // 2. 3-way conflict: A contradicts both B and C; resolving A-B keeps A's pending_conflict until A-C is resolved
    engine.writeMemory({ id: "tri_a", layer: "structural", title: "三方策略 A", content: "策略 A 必须默认开启。", importance: 0.8, detectConflicts: false });
    engine.writeMemory({ id: "tri_b", layer: "structural", title: "三方策略 B", content: "策略 B 严禁开启。", importance: 0.8, detectConflicts: false });
    engine.writeMemory({ id: "tri_c", layer: "structural", title: "三方策略 C", content: "策略 C 禁止开启。", importance: 0.8, detectConflicts: false });
    const ts = Date.now() / 1000;
    engine.runInImmediateTransaction(() => {
      engine.stmtUpsertEdge.run("tri_a", "tri_b", "contradicts", 1.0, ts);
      engine.stmtUpsertEdge.run("tri_b", "tri_a", "contradicts", 1.0, ts);
      engine.stmtUpsertEdge.run("tri_a", "tri_c", "contradicts", 1.0, ts);
      engine.stmtUpsertEdge.run("tri_c", "tri_a", "contradicts", 1.0, ts);
      const pendingJson = JSON.stringify({ pending_conflict: true });
      for (const nid of ["tri_a", "tri_b", "tri_c"]) {
        engine.db.prepare("UPDATE nodes SET extra_json = ? WHERE id = ?").run(pendingJson, nid);
      }
    });

    engine.resolveConflict("tri_a", "tri_b", { action: "dismiss" });
    const aAfterFirst = JSON.parse(engine.sqliteStore.getNodeById("tri_a").extra_json);
    assert.equal(aAfterFirst.pending_conflict, true, "A must retain pending_conflict while A-C contradiction remains");

    engine.resolveConflict("tri_a", "tri_c", { action: "dismiss" });
    const aAfterSecond = JSON.parse(engine.sqliteStore.getNodeById("tri_a").extra_json);
    assert.equal(aAfterSecond.pending_conflict, undefined, "A's pending_conflict must clear once all contradictions are resolved");

    // 3. MCP protocol tools/list smoke check
    const reqPayload =
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) +
      "\n" +
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) +
      "\n";
    const mcp = spawnSync(process.execPath, [path.join(REPO_ROOT, "mcp-server.mjs")], {
      input: reqPayload,
      encoding: "utf8",
      env: { ...process.env, LANXI_DATA_DIR: tmpDir, LANXI_AZURE_SUITE: "off" },
    });
    assert.equal(mcp.status, 0, `mcp-server exited ${mcp.status}: ${mcp.stderr}`);
    const responses = mcp.stdout
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l));
    const initResp = responses.find((r) => r.id === 1);
    const pkgVer = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version;
    const pluginVer = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "plugin.json"), "utf8")).version;
    assert.equal(initResp?.result?.serverInfo?.version, pkgVer, "mcp-server version must match package.json");
    assert.equal(pluginVer, pkgVer, "plugin.json version must match package.json");

    const listResp = responses.find((r) => r.id === 2);
    const tools = listResp?.result?.tools || [];
    const recallTool = tools.find((t) => t.name === "cg_recall");
    assert.ok(recallTool?.inputSchema?.properties?.includeHistorical, "cg_recall must expose includeHistorical");
    assert.ok(recallTool?.inputSchema?.properties?.asOf, "cg_recall must expose asOf");
    assert.ok(tools.some((t) => t.name === "cg_rollback"), "cg_rollback tool must be registered");
    assert.ok(tools.some((t) => t.name === "cg_resolve_conflict"), "cg_resolve_conflict tool must be registered");
  } finally {
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
