import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG } from "../lib/engine-utils.mjs";
import { SqliteStore } from "../lib/store-sqlite.mjs";
import { RetrievalEngine } from "../lib/retrieval.mjs";

function seedNode(store, { id, layer = "knowledge", title, abstract = "", body, verification_state = "unverified" }) {
  const ts = Date.now() / 1000;
  const node = {
    id, layer, title, abstract, body, tags_json: "[]", aliases_json: "[]",
    importance: 0.8, protected: 1, confidence: 0.8, lifecycle_state: "active",
    verification_state, access_count: 0, last_access: ts, created_at: ts, updated_at: ts,
    valid_from: null, valid_until: null, session_id: null, role: "assistant",
    source: "test", file_path: `/tmp/${id}.md`, content_hash: `h_${id}`, extra_json: "{}",
  };
  store.stmtUpsertNode.run(
    node.id, node.layer, node.title, node.abstract, node.body, node.tags_json, node.aliases_json,
    node.importance, node.protected, node.confidence, node.lifecycle_state,
    node.verification_state, node.access_count, node.last_access, node.created_at, node.updated_at,
    node.valid_from, node.valid_until, node.session_id, node.role, node.source, node.file_path,
    node.content_hash, node.extra_json
  );
  store.upsertFtsForNode(node);
}

test("retrieval: strictness tiers, bidirectional conflict/supersedes alerts, and hybrid fallback", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-ret-"));
  let store = null;
  try {
    store = new SqliteStore(path.join(tmpDir, "index.sqlite"));
    const cfg = structuredClone(DEFAULT_CONFIG);
    const retrieval = new RetrievalEngine({
      sqliteStore: store,
      getConfig: () => cfg,
      loadConfig: () => cfg,
    });

    seedNode(store, { id: "r_old", title: "网关超时配置", body: "旧版网关默认超时 3000ms。", verification_state: "doubted" });
    seedNode(store, { id: "r_contra", title: "网关并发策略", body: "建议网关超时调整为 8000ms。" });
    seedNode(store, { id: "r_new", title: "新版网关超时", body: "统一使用 5000ms 超时。" });

    const ts = Date.now() / 1000;
    store.stmtUpsertEdge.run("r_contra", "r_old", "contradicts", 1.0, ts);
    store.stmtUpsertEdge.run("r_new", "r_old", "supersedes", 1.0, ts);

    // strict requires >= 2 core terms; single short term returns []
    assert.equal(retrieval.recall({ query: "网关", strictness: "strict", allowFallback: false }).length, 0);
    // balanced/loose returns matching nodes
    const hits = retrieval.recall({ query: "网关超时配置", strictness: "balanced", touch: false });
    const oldHit = hits.find((h) => h.id === "r_old");
    assert.ok(oldHit);
    assert.ok(oldHit.alerts.some((a) => a.includes("doubted")));
    assert.ok(oldHit.alerts.some((a) => a.includes("存在冲突记忆") && a.includes("r_contra")));
    assert.ok(oldHit.alerts.some((a) => a.includes("已被新记忆取代") && a.includes("r_new")));

    // recallHybrid with embedding disabled reuses ftsResults cleanly
    const hyb = await retrieval.recallHybrid({ query: "网关超时配置", limit: 3, touch: false });
    assert.ok(hyb.length >= 1);

    // L0 / L1 / L2 progressive disclosure + case-insensitive / invalid detailLevel fallback
    const l0 = retrieval.recall({ query: "网关超时配置", strictness: "balanced", touch: false, detailLevel: "L0" });
    const l0Old = l0.find((h) => h.id === "r_old");
    assert.ok(l0Old.abstract);
    assert.equal(l0Old.body, undefined);
    assert.equal(l0Old.relations, undefined);

    const l1 = retrieval.recall({ query: "网关超时配置", strictness: "balanced", touch: false, detailLevel: "invalid_lvl" });
    const l1Old = l1.find((h) => h.id === "r_old");
    assert.equal(l1Old.body, undefined);
    assert.ok(Array.isArray(l1Old.relations) && l1Old.relations.length >= 2);

    const l2 = retrieval.recall({ query: "网关超时配置", strictness: "balanced", touch: false, detailLevel: "l2" });
    const l2Old = l2.find((h) => h.id === "r_old");
    assert.equal(l2Old.body, "旧版网关默认超时 3000ms。");
    assert.ok(Array.isArray(l2Old.relations) && l2Old.relations.length >= 2);

    // Archived counterpart must NOT leak into l1/l2 relations
    store.db.prepare("UPDATE nodes SET lifecycle_state = 'archived' WHERE id = 'r_contra'").run();
    const l1AfterArch = retrieval.recall({ query: "网关超时配置", strictness: "balanced", touch: false, detailLevel: "l1" });
    const l1OldAfterArch = l1AfterArch.find((h) => h.id === "r_old");
    assert.ok(!l1OldAfterArch.relations.some((r) => r.id === "r_contra"));

    // 1-hop graph neighborhood wake-up + RRF debug diagnostics + 2-char CJK short query
    seedNode(store, { id: "r_nb", title: "断路器熔断策略", body: "连续失败三次触发半开状态。" });
    store.stmtUpsertEdge.run("r_new", "r_nb", "related_to", 1.0, ts);
    const hybDebug = await retrieval.recallHybrid({
      query: "新版网关超时",
      limit: 5,
      touch: false,
      detailLevel: "l1",
      debug: true,
    });
    const nbHit = hybDebug.find((h) => h.id === "r_nb");
    assert.ok(nbHit, "1-hop active neighbor must be awakened by graph RRF channel");
    assert.ok(nbHit.debug && nbHit.debug.channels.graph.rank >= 1);
    assert.equal(nbHit.debug.vectorUsed, false);

    // 2-char CJK short word recall (balanced mode)
    const shortHits = retrieval.recall({ query: "熔断", strictness: "balanced", touch: false });
    assert.ok(shortHits.some((h) => h.id === "r_nb"));
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
