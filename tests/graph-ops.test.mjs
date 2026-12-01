import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG } from "../lib/engine-utils.mjs";
import { SqliteStore } from "../lib/store-sqlite.mjs";
import { MarkdownStore } from "../lib/store-markdown.mjs";
import { GraphOps } from "../lib/graph-ops.mjs";

test("graph-ops: setImportanceBatch mixed results, reflect filters unknown IDs, linkMemories rolls back disk", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-gops-"));
  let store = null;
  try {
    store = new SqliteStore(path.join(tmpDir, "index.sqlite"));
    const md = new MarkdownStore(path.join(tmpDir, "vault"));
    md.ensureDirs();
    const cfg = structuredClone(DEFAULT_CONFIG);

    const ts = Date.now() / 1000;
    const mkNode = (id, layer, importance, prot) => {
      const node = {
        id, layer, title: `title-${id}`, abstract: `abs-${id}`, body: `body-${id}`,
        tags_json: "[]", aliases_json: "[]", importance, protected: prot, confidence: 0.7,
        lifecycle_state: "active", verification_state: "unverified", access_count: 0,
        last_access: ts, created_at: ts, updated_at: ts, valid_from: null, valid_until: null,
        session_id: null, role: "assistant", source: "test", file_path: "",
        content_hash: `h_${id}`, extra_json: "{}",
      };
      node.file_path = md.persistNodeToDisk(node, []);
      store.stmtUpsertNode.run(
        node.id, node.layer, node.title, node.abstract, node.body, node.tags_json, node.aliases_json,
        node.importance, node.protected, node.confidence, node.lifecycle_state,
        node.verification_state, node.access_count, node.last_access, node.created_at, node.updated_at,
        node.valid_from, node.valid_until, null, node.session_id, node.role, node.source, node.file_path,
        node.content_hash, node.extra_json
      );
      return node;
    };

    const n1 = mkNode("g_n1", "episodic", 0.4, 0);
    const n2 = mkNode("g_n2", "knowledge", 0.9, 1);

    const capturedWrites = [];
    const graphOps = new GraphOps({
      sqliteStore: store,
      getConfig: () => cfg,
      loadConfig: () => cfg,
      getPublicConfig: () => cfg,
      formatNodeSummary: (r) => ({ id: r.id, layer: r.layer, importance: r.importance, protected: Boolean(r.protected) }),
      writeMemory: (opts) => {
        capturedWrites.push(opts);
        return { id: "ref_1" };
      },
      updateMemory: (id, patch) => {
        if (id === "g_n2" && !patch.override) throw new Error("受硬保护");
        return { id, importance: patch.importance ?? 0.5, protected: true, verification_state: "verified" };
      },
      forgetMemory: () => ({}),
      readMemory: (id) => ({ id }),
      persistNodeToDisk: (node, edges, opts) => md.persistNodeToDisk(node, edges, opts),
      writeFileAtomic: (p, c) => md.writeFileAtomic(p, c),
      markIndexFresh: () => {},
      checkDiskFreshness: () => ({ dataStale: false }),
      vaultDir: md.vaultDir,
      dataDir: tmpDir,
    });

    // 1. setImportanceBatch: existing editable + protected skipped + unknown ID
    const batch = graphOps.setImportanceBatch({
      ids: ["g_n1", "g_n2", "missing_id"],
      importance: 0.5,
      confirm: true,
      override: false,
    });
    assert.equal(batch.updated.length, 1);
    assert.equal(batch.updated[0].id, "g_n1");
    assert.equal(batch.skipped.length, 1);
    assert.equal(batch.skipped[0].id, "g_n2");
    assert.deepEqual(batch.unknownIds, ["missing_id"]);

    // 2. reflect filters non-existent basedOnIds before calling writeMemory
    graphOps.reflect({
      title: "反思",
      content: "内容",
      basedOnIds: ["g_n1", "ghost_id", "g_n1"],
    });
    assert.equal(capturedWrites.length, 1);
    assert.deepEqual(capturedWrites[0].edges, [{ target: "g_n1", relation: "derived_from", weight: 1.0 }]);

    // 3. linkMemories rolls back disk content if SQLite transaction fails
    const beforeDisk = fs.readFileSync(n1.file_path, "utf8");
    const origRun = store.stmtUpsertEdge.run.bind(store.stmtUpsertEdge);
    store.stmtUpsertEdge.run = () => {
      throw new Error("SIMULATED_EDGE_DB_FAIL");
    };
    assert.throws(() => graphOps.linkMemories("g_n1", "g_n2", "related_to", 1.0), /SIMULATED_EDGE_DB_FAIL/);
    store.stmtUpsertEdge.run = origRun;
    assert.equal(fs.readFileSync(n1.file_path, "utf8"), beforeDisk);
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
