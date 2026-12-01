import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG } from "../lib/engine-utils.mjs";
import { SqliteStore } from "../lib/store-sqlite.mjs";
import { MarkdownStore } from "../lib/store-markdown.mjs";
import { importFromVault } from "../lib/vault-importer.mjs";

test("vault-importer: clamps invalid edge weight, cleans failed node disk/edges, and cleans batch files on tx rollback", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-imp-"));
  const srcDir = path.join(tmpDir, "source-vault");
  fs.mkdirSync(path.join(srcDir, "knowledge"), { recursive: true });
  let store = null;
  try {
    // 1. Valid note with invalid string weight -> clamped to 1.0
    fs.writeFileSync(
      path.join(srcDir, "knowledge", "good_note.md"),
      '---\nid: "good_note"\ntitle: "正常笔记"\nedges: [{"target":"other_node","relation":"related_to","weight":"high"}]\n---\n\n正文内容。\n',
      "utf8"
    );

    store = new SqliteStore(path.join(tmpDir, "index.sqlite"));
    const md = new MarkdownStore(path.join(tmpDir, "vault"));
    md.ensureDirs();
    const cfg = structuredClone(DEFAULT_CONFIG);

    const res = importFromVault(srcDir, {
      sqliteStore: store,
      getConfig: () => cfg,
      persistNodeToDisk: (node, edges, opts) => md.persistNodeToDisk(node, edges, opts),
      upsertFtsForNode: (node) => store.upsertFtsForNode(node),
      markIndexFresh: () => {},
    });
    assert.equal(res.imported, 1);
    const edgeRow = store.db.prepare("SELECT weight FROM edges WHERE source_id = 'good_note'").get();
    assert.equal(edgeRow.weight, 1.0);

    // 2. Single-node DB failure cleans written .md and skips pushing dangling edges
    fs.writeFileSync(
      path.join(srcDir, "knowledge", "fail_node.md"),
      '---\nid: "fail_node"\ntitle: "失败节点"\nedges: [{"target":"good_note","relation":"related_to","weight":2}]\n---\n\n正文。\n',
      "utf8"
    );
    const origNodeRun = store.stmtUpsertNode.run.bind(store.stmtUpsertNode);
    store.stmtUpsertNode.run = (...args) => {
      if (args[0] === "fail_node") throw new Error("SIMULATED_NODE_FAIL");
      return origNodeRun(...args);
    };
    const res2 = importFromVault(srcDir, {
      sqliteStore: store,
      getConfig: () => cfg,
      persistNodeToDisk: (node, edges, opts) => md.persistNodeToDisk(node, edges, opts),
      upsertFtsForNode: (node) => store.upsertFtsForNode(node),
      markIndexFresh: () => {},
    });
    store.stmtUpsertNode.run = origNodeRun;
    assert.equal(res2.errors, 1);
    assert.equal(fs.existsSync(md.nodeFilePath("knowledge", "fail_node")), false);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM edges WHERE source_id = 'fail_node'").get().c, 0);

    // 2b. SAVEPOINT rollback when stmtUpsertNode succeeds but upsertFtsForNode throws
    fs.writeFileSync(
      path.join(srcDir, "knowledge", "fts_fail_node.md"),
      '---\nid: "fts_fail_node"\ntitle: "FTS失败节点"\n---\n\n正文。\n',
      "utf8"
    );
    const res2b = importFromVault(srcDir, {
      sqliteStore: store,
      getConfig: () => cfg,
      persistNodeToDisk: (node, edges, opts) => md.persistNodeToDisk(node, edges, opts),
      upsertFtsForNode: (node) => {
        if (node.id === "fts_fail_node") throw new Error("SIMULATED_FTS_FAIL");
        store.upsertFtsForNode(node);
      },
      markIndexFresh: () => {},
    });
    assert.ok(res2b.errors >= 1);
    assert.equal(store.getNodeById("fts_fail_node"), undefined, "SAVEPOINT must roll back half-committed node row");
    assert.equal(fs.existsSync(md.nodeFilePath("knowledge", "fts_fail_node")), false);

    // 3. Outer transaction failure (stmtUpsertEdge throws) cleans all newly written batch files
    fs.writeFileSync(
      path.join(srcDir, "knowledge", "tx_rollback_node.md"),
      '---\nid: "tx_rollback_node"\ntitle: "整批回滚节点"\nedges: [{"target":"good_note"}]\n---\n\n正文。\n',
      "utf8"
    );
    const origEdgeRun = store.stmtUpsertEdge.run.bind(store.stmtUpsertEdge);
    store.stmtUpsertEdge.run = () => {
      throw new Error("SIMULATED_EDGE_BATCH_FAIL");
    };
    assert.throws(() => {
      importFromVault(srcDir, {
        sqliteStore: store,
        getConfig: () => cfg,
        persistNodeToDisk: (node, edges, opts) => md.persistNodeToDisk(node, edges, opts),
        upsertFtsForNode: (node) => store.upsertFtsForNode(node),
        markIndexFresh: () => {},
      });
    }, /SIMULATED_EDGE_BATCH_FAIL/);
    store.stmtUpsertEdge.run = origEdgeRun;
    assert.equal(fs.existsSync(md.nodeFilePath("knowledge", "tx_rollback_node")), false);
    assert.equal(store.getNodeById("tx_rollback_node"), undefined);
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
