import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SqliteStore } from "../lib/store-sqlite.mjs";
import { createVectorBackend } from "../lib/vector-backend.mjs";

test("vector-backend: default js-rerank works with zero deps; sqlite-vec opt-in switches via mock loader and degrades cleanly on failure", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-vec-"));
  let store = null;
  try {
    store = new SqliteStore(path.join(tmpDir, "index.sqlite"));
    const ts = Date.now() / 1000;
    store.stmtUpsertNode.run(
      "v_n1", "knowledge", "向量节点 1", "摘要 1", "正文 1", "[]", "[]",
      0.8, 0, 0.8, "active", "verified", 0, ts, ts, ts, ts, null, null, null,
      "assistant", "test", "/tmp/v_n1.md", "hv1", "{}"
    );
    store.stmtUpsertNode.run(
      "v_n2", "knowledge", "向量节点 2", "摘要 2", "正文 2", "[]", "[]",
      0.8, 0, 0.8, "active", "verified", 0, ts, ts, ts, ts, null, null, null,
      "assistant", "test", "/tmp/v_n2.md", "hv2", "{}"
    );

    // 1. Default zero-dependency js-rerank backend
    const jsBackend = createVectorBackend({ sqliteStore: store, backend: "js-rerank" });
    assert.deepEqual(jsBackend.getStatus(), {
      backend: "js-rerank",
      degraded: false,
      fallbackReason: null,
      degradedReason: null,
    });
    jsBackend.upsertVector("v_n1", "mock-emb", new Float32Array([1, 0, 0, 0]), ts);
    jsBackend.upsertVector("v_n2", "mock-emb", new Float32Array([0, 1, 0, 0]), ts);

    const jsHits = jsBackend.searchCandidates(new Float32Array([1, 0, 0, 0]), {
      model: "mock-emb",
      candidateIds: ["v_n1", "v_n2"],
      minSim: 0.25,
    });
    assert.equal(jsHits.length, 1);
    assert.equal(jsHits[0].row.id, "v_n1");

    // 2. Opt-in sqlite-vec without extensionPath seamlessly degrades to js-rerank
    const degradedBackend = createVectorBackend({ sqliteStore: store, backend: "sqlite-vec" });
    const degStatus = degradedBackend.getStatus();
    assert.equal(degStatus.backend, "js-rerank");
    assert.equal(degStatus.degraded, true);
    assert.ok(degStatus.fallbackReason);
    const degHits = degradedBackend.searchCandidates(new Float32Array([1, 0, 0, 0]), {
      model: "mock-emb",
      candidateIds: ["v_n1", "v_n2"],
      minSim: 0.25,
    });
    assert.equal(degHits.length, 1);
    assert.equal(degHits[0].row.id, "v_n1");

    // 3. Opt-in sqlite-vec with mock extensionLoader activates sqlite-vec and falls back if runtime search throws
    let customSearchCalls = 0;
    let shouldThrow = false;
    const mockVecBackend = createVectorBackend({
      sqliteStore: store,
      backend: "sqlite-vec",
      extensionLoader: () => ({
        ok: true,
        searchCandidates: () => {
          customSearchCalls++;
          if (shouldThrow) throw new Error("MOCK_VEC_CRASH");
          return [{ row: store.getNodeById("v_n2"), sim: 0.99 }];
        },
      }),
    });
    assert.deepEqual(mockVecBackend.getStatus(), {
      backend: "sqlite-vec",
      degraded: false,
      fallbackReason: null,
      degradedReason: null,
    });
    const annHits = mockVecBackend.searchCandidates(new Float32Array([1, 0, 0, 0]), {
      model: "mock-emb",
      candidateIds: ["v_n1", "v_n2"],
    });
    assert.equal(customSearchCalls, 1);
    assert.equal(annHits[0].row.id, "v_n2");

    // Runtime error triggers automatic degradation back to js-rerank
    shouldThrow = true;
    const fallbackHits = mockVecBackend.searchCandidates(new Float32Array([1, 0, 0, 0]), {
      model: "mock-emb",
      candidateIds: ["v_n1", "v_n2"],
      minSim: 0.25,
    });
    assert.equal(mockVecBackend.getStatus().backend, "js-rerank");
    assert.equal(mockVecBackend.getStatus().degraded, true);
    assert.equal(fallbackHits[0].row.id, "v_n1");
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
