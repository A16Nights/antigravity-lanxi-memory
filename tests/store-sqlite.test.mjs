import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SqliteStore } from "../lib/store-sqlite.mjs";

test("store-sqlite: transaction rollback, turn/ingest idempotency, and cascade deleteNodeRecords", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-sql-"));
  let store = null;
  try {
    store = new SqliteStore(path.join(tmpDir, "index.sqlite"));

    // 1. Transaction rollback on error
    assert.throws(() => {
      store.runInImmediateTransaction(() => {
        store.stmtUpsertNode.run(
          "tx_fail", "knowledge", "T", "B", "[]", "[]", 0.5, 0, 0.7,
          "active", "unverified", 0, 100, 100, 100, null, null, null,
          "assistant", "test", "/tmp/tx.md", "hash1", "{}"
        );
        throw new Error("BOOM_TX");
      });
    }, /BOOM_TX/);
    assert.equal(store.getNodeById("tx_fail"), undefined);

    // 2. recordTurnAndCheck & shouldIngestAndMark idempotency
    const t1 = store.recordTurnAndCheck("conv-a", "相同输入");
    assert.equal(t1.isNewUserTurn, true);
    assert.equal(t1.turnCount, 1);
    const t2 = store.recordTurnAndCheck("conv-a", "相同输入");
    assert.equal(t2.isNewUserTurn, false);
    assert.equal(t2.turnCount, 1);
    const t3 = store.recordTurnAndCheck("conv-a", "不同输入");
    assert.equal(t3.isNewUserTurn, true);
    assert.equal(t3.turnCount, 2);

    const ing1 = store.shouldIngestAndMark("conv-a", "归档文本");
    assert.equal(ing1.shouldIngest, true);
    const ing2 = store.shouldIngestAndMark("conv-a", "归档文本");
    assert.equal(ing2.shouldIngest, false);

    // 3. deleteNodeRecords cascades across nodes, nodes_fts, edges, node_embeddings
    const node = {
      id: "cascade_n1", layer: "knowledge", title: "级联测试", body: "清理四张表",
      tags_json: "[]", aliases_json: "[]", importance: 0.5, protected: 0, confidence: 0.7,
      lifecycle_state: "active", verification_state: "unverified", access_count: 0,
      last_access: 100, created_at: 100, updated_at: 100, valid_from: null, valid_until: null,
      session_id: null, role: "assistant", source: "test", file_path: "/tmp/c.md",
      content_hash: "h_c1", extra_json: "{}",
    };
    store.stmtUpsertNode.run(
      node.id, node.layer, node.title, node.body, node.tags_json, node.aliases_json,
      node.importance, node.protected, node.confidence, node.lifecycle_state,
      node.verification_state, node.access_count, node.last_access, node.created_at, node.updated_at,
      node.valid_from, node.valid_until, node.session_id, node.role, node.source, node.file_path,
      node.content_hash, node.extra_json
    );
    store.upsertFtsForNode(node);
    store.stmtUpsertEdge.run("cascade_n1", "other_n2", "related_to", 1.0, 100);
    store.stmtUpsertEmbedding.run("cascade_n1", "mock-emb", 2, Buffer.alloc(8), 100);

    store.deleteNodeRecords("cascade_n1");
    assert.equal(store.getNodeById("cascade_n1"), undefined);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM nodes_fts WHERE id = ?").get("cascade_n1").c, 0);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM edges WHERE source_id = ? OR target_id = ?").get("cascade_n1", "cascade_n1").c, 0);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM node_embeddings WHERE id = ?").get("cascade_n1").c, 0);
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
