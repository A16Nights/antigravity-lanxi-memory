import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteStore, CURRENT_SCHEMA_VERSION } from "../lib/store-sqlite.mjs";

test("store-sqlite: transaction rollback, turn/ingest idempotency, and cascade deleteNodeRecords", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-sql-"));
  let store = null;
  try {
    store = new SqliteStore(path.join(tmpDir, "index.sqlite"));
    assert.equal(store.getSchemaVersion(), CURRENT_SCHEMA_VERSION);

    // 1. Transaction rollback on error
    assert.throws(() => {
      store.runInImmediateTransaction(() => {
        store.stmtUpsertNode.run(
          "tx_fail", "knowledge", "T", "Abs", "B", "[]", "[]", 0.5, 0, 0.7,
          "active", "unverified", 0, 100, 100, 100, null, null, null, null,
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
      id: "cascade_n1", layer: "knowledge", title: "级联测试", abstract: "清理四张表摘要", body: "清理四张表",
      tags_json: "[]", aliases_json: "[]", importance: 0.5, protected: 0, confidence: 0.7,
      lifecycle_state: "active", verification_state: "unverified", access_count: 0,
      last_access: 100, created_at: 100, updated_at: 100, valid_from: null, valid_until: null,
      session_id: null, role: "assistant", source: "test", file_path: "/tmp/c.md",
      content_hash: "h_c1", extra_json: "{}",
    };
    store.stmtUpsertNode.run(
      node.id, node.layer, node.title, node.abstract, node.body, node.tags_json, node.aliases_json,
      node.importance, node.protected, node.confidence, node.lifecycle_state,
      node.verification_state, node.access_count, node.last_access, node.created_at, node.updated_at,
      node.valid_from, node.valid_until, null, node.session_id, node.role, node.source, node.file_path,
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

test("store-sqlite: PRAGMA user_version in-place migration from legacy v0 schema backfills abstract and FTS", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-mig-"));
  const dbPath = path.join(tmpDir, "legacy.sqlite");
  let legacyDb = null;
  let store = null;
  try {
    // Create a legacy v0 database without abstract column
    legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE nodes (
        id TEXT PRIMARY KEY,
        layer TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        aliases_json TEXT NOT NULL DEFAULT '[]',
        importance REAL NOT NULL DEFAULT 0.5,
        protected INTEGER NOT NULL DEFAULT 0,
        confidence REAL NOT NULL DEFAULT 0.6,
        lifecycle_state TEXT NOT NULL DEFAULT 'active',
        verification_state TEXT NOT NULL DEFAULT 'unverified',
        access_count INTEGER NOT NULL DEFAULT 0,
        last_access REAL NOT NULL DEFAULT 0,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL,
        valid_from REAL,
        valid_until REAL,
        session_id TEXT,
        role TEXT,
        source TEXT,
        file_path TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE VIRTUAL TABLE nodes_fts USING fts5(id UNINDEXED, search_text);
      INSERT INTO nodes (id, layer, title, body, created_at, updated_at, file_path, content_hash)
      VALUES ('legacy_1', 'knowledge', '老库迁移测试', '# 标题\n\n这是老库里的第一段核心结论，用于验证无损升级。', 100, 100, '/tmp/legacy_1.md', 'h1');
    `);
    legacyDb.close();
    legacyDb = null;

    // Open with SqliteStore -> auto-migrates in place to CURRENT_SCHEMA_VERSION
    store = new SqliteStore(dbPath);
    assert.equal(store.getSchemaVersion(), CURRENT_SCHEMA_VERSION);
    const migrated = store.getNodeById("legacy_1");
    assert.ok(migrated.abstract.includes("老库迁移测试") || migrated.abstract.includes("标题") || migrated.abstract.includes("核心结论"));
    const ftsCnt = store.db.prepare("SELECT COUNT(*) AS c FROM nodes_fts WHERE id = 'legacy_1'").get().c;
    assert.equal(ftsCnt, 1);

    // Re-opening is strictly idempotent
    store.close();
    store = new SqliteStore(dbPath);
    assert.equal(store.getSchemaVersion(), CURRENT_SCHEMA_VERSION);
    assert.equal(store.schemaVersionMismatch, null);

    // Future schema version (> CURRENT_SCHEMA_VERSION) warns instead of silent pass-through
    store.db.exec("PRAGMA user_version = 99");
    store.close();
    const origWarn = console.warn;
    let warned = "";
    console.warn = (msg) => { warned += String(msg); };
    try {
      store = new SqliteStore(dbPath);
    } finally {
      console.warn = origWarn;
    }
    assert.ok(warned.includes("99"));
    assert.equal(store.schemaVersionMismatch?.current, 99);
    assert.equal(Number(store.db.prepare("PRAGMA query_only").get()?.query_only), 1, "PRAGMA query_only must be ON");
    assert.throws(() => store.runInImmediateTransaction(() => {}), /newer than supported/);
    // Direct non-transactional writes must also be blocked (both via assertWritable and SQLite query_only)
    assert.throws(() => store.deleteNodeRecords("legacy_1"), /newer than supported/);
    assert.throws(() => store.setNodeSuperseded("legacy_1", "new_id"), /newer than supported/);
    assert.throws(
      () =>
        store.stmtUpsertNode.run(
          "rogue_node", "knowledge", "Rogue", "Rogue", "Rogue body", "[]", "[]",
          0.5, 0, 0.8, "active", "unverified", 0, 100, 100, 100, null, null, null, null,
          "user", "test", "/tmp/rogue.md", "hr", "{}"
        ),
      /readonly/i
    );
    // Read-only queries still work and the database was not silently mutated
    assert.equal(store.getNodeById("legacy_1")?.id, "legacy_1");
    assert.equal(store.getNodeById("rogue_node"), undefined);
  } finally {
    try { legacyDb?.close(); } catch {}
    try { store?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test("store-sqlite: Schema v3 -> v4 in-place migration preserves REAL timestamps, adds superseded_by & mutation_journal", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-mig-v4-"));
  const dbPath = path.join(tmpDir, "v3.sqlite");
  let v3Db = null;
  let store = null;
  try {
    v3Db = new DatabaseSync(dbPath);
    v3Db.exec(`
      CREATE TABLE nodes (
        id TEXT PRIMARY KEY,
        layer TEXT NOT NULL,
        title TEXT NOT NULL,
        abstract TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        aliases_json TEXT NOT NULL DEFAULT '[]',
        importance REAL NOT NULL DEFAULT 0.5,
        protected INTEGER NOT NULL DEFAULT 0,
        confidence REAL NOT NULL DEFAULT 0.6,
        lifecycle_state TEXT NOT NULL DEFAULT 'active',
        verification_state TEXT NOT NULL DEFAULT 'unverified',
        access_count INTEGER NOT NULL DEFAULT 0,
        last_access REAL NOT NULL DEFAULT 0,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL,
        valid_from REAL,
        valid_until REAL,
        session_id TEXT,
        role TEXT,
        source TEXT,
        file_path TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        extra_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE VIRTUAL TABLE nodes_fts USING fts5(id UNINDEXED, search_text);
      INSERT INTO nodes (id, layer, title, abstract, body, created_at, updated_at, valid_from, valid_until, file_path, content_hash)
      VALUES ('v3_node', 'knowledge', 'v3 老节点', 'v3 摘要', 'v3 正文内容', 1700000100, 1700000200, NULL, NULL, '/tmp/v3_node.md', 'hv3');
      PRAGMA user_version = 3;
    `);
    v3Db.close();
    v3Db = null;

    store = new SqliteStore(dbPath);
    assert.equal(CURRENT_SCHEMA_VERSION, 4);
    assert.equal(store.getSchemaVersion(), 4);

    // Verify REAL valid_from backfill and new superseded_by column
    const row = store.getNodeById("v3_node");
    assert.equal(row.valid_from, 1700000100);
    assert.equal(typeof row.valid_from, "number");
    assert.equal(row.valid_until, null);
    assert.equal(row.superseded_by, null);

    // Verify idx_nodes_validity and mutation_journal table exist
    const idx = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_nodes_validity'")
      .get();
    assert.equal(idx?.name, "idx_nodes_validity");
    const journalTbl = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mutation_journal'")
      .get();
    assert.equal(journalTbl?.name, "mutation_journal");

    // setNodeSuperseded writes superseded_by and REAL valid_until cleanly, and clearing resets valid_until to null
    store.setNodeSuperseded("v3_node", "v4_new_node", 1700000999);
    const updated = store.getNodeById("v3_node");
    assert.equal(updated.superseded_by, "v4_new_node");
    assert.equal(updated.valid_until, 1700000999);

    store.setNodeSuperseded("v3_node", null);
    const cleared = store.getNodeById("v3_node");
    assert.equal(cleared.superseded_by, null);
    assert.equal(cleared.valid_until, null);

    const idxCreated = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_journal_created'")
      .get();
    assert.equal(idxCreated?.name, "idx_journal_created");
  } finally {
    try { v3Db?.close(); } catch {}
    try { store?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
