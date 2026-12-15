import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { applyKnowledgeAuditDecision } from "../lib/organizer.mjs";
import { createVectorBackend } from "../lib/vector-backend.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function startSidecar(dataDir) {
  const token = "gov-e2e-token-11223344";
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "sidecars", "starfield", "server.mjs")], {
    env: {
      ...process.env,
      LANXI_DATA_DIR: dataDir,
      LANXI_SIDECAR_PORT: "0",
      ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
      LANXI_AZURE_SUITE: "off",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const port = await new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`sidecar startup timeout: ${stderr}`)), 8000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`sidecar exited early (${code}): ${stderr}`));
    });
  });

  return { child, port, token, baseUrl: `http://127.0.0.1:${port}` };
}

test("v2.1.0 Commit 1: 3 backend P2s closed (sqlite-vec degraded status, merge rollback, symmetrical conflict rollback)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-v21-p2-"));
  let engine = null;
  try {
    engine = new LanxiEngine(tmpDir);

    // P2 #1: sqlite-vec with extensionPath (or loader without searchCandidates) must honestly report degraded=true
    const fakeStore = {
      db: { loadExtension: () => {} },
      assertWritable: () => {},
    };
    const pathBackend = createVectorBackend({
      sqliteStore: fakeStore,
      backend: "sqlite-vec",
      extensionPath: "/fake/vec0.so",
    });
    assert.equal(pathBackend.getStatus().backend, "js-rerank");
    assert.equal(pathBackend.getStatus().degraded, true);
    assert.ok(pathBackend.getStatus().degradedReason);

    const noHandlerBackend = createVectorBackend({
      sqliteStore: engine.sqliteStore,
      backend: "sqlite-vec",
      extensionLoader: () => ({ ok: true }),
    });
    assert.equal(noHandlerBackend.getStatus().backend, "js-rerank");
    assert.equal(noHandlerBackend.getStatus().degraded, true);

    // P2 #2: merge decision records unified journal snapshot (with disk .md) and rollbackBatch restores keepNode + merged sources
    engine.writeMemory({
      id: "m_keep",
      layer: "knowledge",
      title: "缓存规范原始版",
      content: "原始缓存规范正文。\n- 规则 1：本地 LRU 上限 512MB",
      tags: ["cache", "orig"],
      importance: 0.7,
      detectConflicts: false,
    });
    engine.writeMemory({
      id: "m_dup",
      layer: "knowledge",
      title: "缓存规范碎片补充",
      content: "碎片补充正文。\n- 规则 2：过期时间 600s",
      tags: ["cache", "dup"],
      importance: 0.5,
      detectConflicts: false,
    });
    const keepMdPath = engine.sqliteStore.getNodeById("m_keep").file_path;
    const dupMdPath = engine.sqliteStore.getNodeById("m_dup").file_path;
    const origKeepMd = fs.readFileSync(keepMdPath, "utf8");
    const origDupMd = fs.readFileSync(dupMdPath, "utf8");

    const mergeRes = applyKnowledgeAuditDecision(engine, {
      status: "merge",
      keepId: "m_keep",
      archiveIds: ["m_dup"],
      mergedTitle: "缓存规范合并版",
      mergedSummary: "合并后的完整缓存规范正文。",
      reason: "dedup",
    });
    assert.equal(mergeRes.applied, true);
    assert.ok(mergeRes.journalBatchId, "merge must return journalBatchId");
    assert.equal(engine.sqliteStore.getNodeById("m_keep").title, "缓存规范合并版");
    assert.equal(engine.sqliteStore.getNodeById("m_dup").lifecycle_state, "archived");
    assert.notEqual(fs.readFileSync(keepMdPath, "utf8"), origKeepMd, "keep .md should reflect merged content");

    const rbMerge = engine.rollbackBatch(mergeRes.journalBatchId);
    assert.equal(rbMerge.rolledBack, true);
    assert.equal(engine.sqliteStore.getNodeById("m_keep").title, "缓存规范原始版");
    assert.equal(engine.sqliteStore.getNodeById("m_dup").lifecycle_state, "active");
    assert.equal(fs.readFileSync(keepMdPath, "utf8"), origKeepMd, "keep .md on disk must be restored verbatim");
    assert.equal(fs.readFileSync(dupMdPath, "utf8"), origDupMd, "archived source .md on disk must be restored verbatim");
    const mergedEdges = engine.db.prepare("SELECT COUNT(*) AS c FROM edges WHERE relation = 'merged_from'").get().c;
    assert.equal(mergedEdges, 0, "merged_from edges must be cleaned on merge rollback");

    // P1-2: mid-merge partial write error must trigger rollbackBatch (restoring disk .md) and leave no orphan journal batch
    const origUpdate = engine.updateMemory.bind(engine);
    const beforeBatches = engine.countJournalBatches({ onlyUnrolled: true });
    engine.updateMemory = () => {
      // Simulate partial disk write before throwing
      fs.writeFileSync(keepMdPath, "CORRUPTED_PARTIAL_WRITE", "utf8");
      throw new Error("simulated_merge_failure");
    };
    try {
      assert.throws(() => {
        applyKnowledgeAuditDecision(engine, {
          status: "merge",
          keepId: "m_keep",
          archiveIds: ["m_dup"],
          mergedSummary: "不会生效的正文",
        });
      }, /simulated_merge_failure/);
    } finally {
      engine.updateMemory = origUpdate;
    }
    assert.equal(fs.readFileSync(keepMdPath, "utf8"), origKeepMd, "partial disk write before error must be restored via rollbackBatch");
    assert.equal(engine.countJournalBatches({ onlyUnrolled: true }), beforeBatches, "failed merge must clean up orphan journal batch");

    // P2: duplicate journal_rollback rows in audit_log for same target_id must be deduplicated in countBatches & listBatches
    const dupBatchId = "dup_rb_batch_001";
    const dupDetail = JSON.stringify({ originalAction: "merge", restoredIds: ["m_keep"], originalCreatedAt: 1700550000 });
    engine.db.prepare("INSERT INTO audit_log (ts, action, target_id, detail_json) VALUES (?, 'journal_rollback', ?, ?)").run(1700550001, dupBatchId, dupDetail);
    engine.db.prepare("INSERT INTO audit_log (ts, action, target_id, detail_json) VALUES (?, 'journal_rollback', ?, ?)").run(1700550002, dupBatchId, dupDetail);
    assert.equal(engine.countJournalBatches(), engine.listJournalBatches({ limit: 1000 }).length, "countBatches must match deduplicated listBatches total");
    assert.equal(engine.countJournalBatches({ action: "merge" }), engine.listJournalBatches({ limit: 1000, action: "merge" }).length);

    // P2 #3: resolveConflict('supersede') rollback restores BOTH keepRow (pending_conflict + contradicts edges) and targetRow
    engine.writeMemory({
      id: "sym_a",
      layer: "structural",
      title: "日志格式规范 A",
      content: "生产环境日志必须默认开启 JSON 结构化输出。",
      importance: 0.85,
      detectConflicts: false,
    });
    engine.writeMemory({
      id: "sym_b",
      layer: "structural",
      title: "日志格式规范 B",
      content: "生产环境日志严禁开启 JSON 结构化输出。",
      importance: 0.85,
      detectConflicts: true,
    });
    assert.equal(engine.listPendingConflicts().total, 1);

    const resConf = engine.resolveConflict("sym_a", "sym_b", { action: "supersede", reason: "pick_a" });
    assert.equal(resConf.resolved, true);
    assert.equal(engine.listPendingConflicts().total, 0);
    assert.equal(JSON.parse(engine.sqliteStore.getNodeById("sym_a").extra_json).pending_conflict, undefined);

    const rbConf = engine.rollbackBatch(resConf.journalBatchId);
    assert.equal(rbConf.rolledBack, true);
    assert.equal(engine.listPendingConflicts().total, 1, "conflict pair must be fully restored after rollback");
    assert.equal(JSON.parse(engine.sqliteStore.getNodeById("sym_a").extra_json).pending_conflict, true);
    assert.equal(JSON.parse(engine.sqliteStore.getNodeById("sym_b").extra_json).pending_conflict, true);
    assert.equal(engine.sqliteStore.getNodeById("sym_b").superseded_by, null);
  } finally {
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test("v2.1.0 Commit 1: /api/governance/* HTTP contract (conflicts pagination, 409 rollback idempotency, touch=false recall-debug)", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-gov-http-"));
  let engine = null;
  let srv = null;
  try {
    engine = new LanxiEngine(tmpDir);
    const t1 = 1700500000;
    engine.writeMemory({
      id: "gov_a",
      layer: "structural",
      title: "治理接口测试规范 A",
      content: "治理接口必须默认开启严格鉴权校验。",
      importance: 0.85,
      created_at: t1,
      valid_from: t1,
      detectConflicts: false,
    });
    engine.writeMemory({
      id: "gov_b",
      layer: "structural",
      title: "治理接口测试规范 B",
      content: "治理接口严禁开启严格鉴权校验。",
      importance: 0.85,
      detectConflicts: true,
    });
    engine.close();
    engine = null;

    srv = await startSidecar(tmpDir);
    const authHdr = { "x-sidecar-token": srv.token };
    const postHdr = { ...authHdr, "Content-Type": "application/json", Origin: srv.baseUrl };

    // 1. GET /api/governance/conflicts
    const rConf = await fetch(`${srv.baseUrl}/api/governance/conflicts?limit=10&offset=0`, { headers: authHdr });
    assert.equal(rConf.status, 200);
    const confData = await rConf.json();
    assert.equal(confData.ok, true);
    assert.equal(confData.total, 1);
    assert.equal(confData.items.length, 1);

    // 2. POST /api/governance/recall-debug (read-only: touch=false, access_count unchanged)
    const rDbg1 = await fetch(`${srv.baseUrl}/api/governance/recall-debug`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ query: "治理接口 严格鉴权", limit: 5, includeHistorical: true }),
    });
    assert.equal(rDbg1.status, 200);
    const dbg1 = await rDbg1.json();
    assert.equal(dbg1.ok, true);
    assert.ok(dbg1.vectorBackend && dbg1.vectorBackend.backend);
    assert.ok(dbg1.items.length >= 1 && dbg1.items[0].rrfDebug);
    assert.ok(dbg1.evidence.directHitCount > 0);
    assert.ok(Array.isArray(dbg1.items[0].rrfDebug.previewRanges));
    assert.ok(dbg1.items[0].rrfDebug.contributions.lexical > 0);
    const accessBefore = dbg1.items[0].access_count;

    const rDbg2 = await fetch(`${srv.baseUrl}/api/governance/recall-debug`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ query: "治理接口 严格鉴权", limit: 5, asOf: t1 + 5 }),
    });
    assert.equal(rDbg2.status, 200);
    const dbg2 = await rDbg2.json();
    assert.equal(dbg2.items[0].access_count, accessBefore, "recall-debug must never mutate access_count");

    // 3. POST /api/governance/conflicts/resolve -> GET /api/governance/journal -> POST /api/governance/rollback (200 then 409)
    const rRes = await fetch(`${srv.baseUrl}/api/governance/conflicts/resolve`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ keepId: "gov_a", targetId: "gov_b", action: "supersede", reason: "http_test" }),
    });
    assert.equal(rRes.status, 200);
    const resolved = await rRes.json();
    assert.ok(resolved.journalBatchId);

    // 3b. Verify recall-debug hides superseded gov_b when includeHistorical=false, surfaces ghost when includeHistorical=true, and preserves access_count
    const rDbgNoHist = await fetch(`${srv.baseUrl}/api/governance/recall-debug`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ query: "治理接口 严格鉴权", limit: 10, includeHistorical: false }),
    });
    assert.equal(rDbgNoHist.status, 200);
    const dbgNoHist = await rDbgNoHist.json();
    assert.equal(dbgNoHist.items.some((x) => x.id === "gov_b"), false, "superseded node must be hidden when includeHistorical=false");

    const rDbgHist = await fetch(`${srv.baseUrl}/api/governance/recall-debug`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ query: "治理接口 严格鉴权", limit: 10, includeHistorical: true }),
    });
    assert.equal(rDbgHist.status, 200);
    const dbgHist = await rDbgHist.json();
    const ghostB = dbgHist.items.find((x) => x.id === "gov_b");
    assert.ok(ghostB && ghostB.superseded_by === "gov_a", "includeHistorical=true must surface superseded ghost node");
    const ghostAccessBefore = ghostB.access_count;

    const rDbgBlank = await fetch(`${srv.baseUrl}/api/governance/recall-debug`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ query: "   ", limit: 5 }),
    });
    assert.equal(rDbgBlank.status, 200);
    const dbgBlank = await rDbgBlank.json();
    assert.equal(dbgBlank.ok, true);
    assert.ok(Array.isArray(dbgBlank.items));

    const rDbgHist2 = await fetch(`${srv.baseUrl}/api/governance/recall-debug`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ query: "治理接口 严格鉴权", limit: 10, includeHistorical: true }),
    });
    const ghostBAfter = (await rDbgHist2.json()).items.find((x) => x.id === "gov_b");
    assert.equal(ghostBAfter.access_count, ghostAccessBefore, "recall-debug must never mutate access_count on historical nodes");

    const rJournal = await fetch(`${srv.baseUrl}/api/governance/journal?limit=10&offset=0`, { headers: authHdr });
    assert.equal(rJournal.status, 200);
    const journalData = await rJournal.json();
    assert.ok(journalData.items.some((b) => b.batchId === resolved.journalBatchId && b.rolledBack === false && Array.isArray(b.snapshots)));

    const rRb1 = await fetch(`${srv.baseUrl}/api/governance/rollback`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ batchId: resolved.journalBatchId }),
    });
    assert.equal(rRb1.status, 200);
    assert.equal((await rRb1.json()).rolledBack, true);

    // Repeating rollback on the same batchId must return 409 alreadyRolledBack
    const rRb2 = await fetch(`${srv.baseUrl}/api/governance/rollback`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ batchId: resolved.journalBatchId }),
    });
    assert.equal(rRb2.status, 409);
    const rb2Body = await rRb2.json();
    assert.equal(rb2Body.alreadyRolledBack, true);

    // 4. Invalid query params on /api/governance/journal must normalize limit/offset
    const rBadPage = await fetch(`${srv.baseUrl}/api/governance/journal?limit=abc&offset=-5`, { headers: authHdr });
    assert.equal(rBadPage.status, 200);
    const badPageData = await rBadPage.json();
    assert.equal(badPageData.limit, 20);
    assert.equal(badPageData.offset, 0);

    // 5. Validation (400/404) & dismiss branch on /api/governance/conflicts/resolve
    const rMissing = await fetch(`${srv.baseUrl}/api/governance/conflicts/resolve`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ keepId: " " }),
    });
    assert.equal(rMissing.status, 400);

    const rSameId = await fetch(`${srv.baseUrl}/api/governance/conflicts/resolve`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ keepId: "gov_a", targetId: "gov_a", action: "supersede" }),
    });
    assert.equal(rSameId.status, 400);

    const rBadAct = await fetch(`${srv.baseUrl}/api/governance/conflicts/resolve`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ keepId: "gov_a", targetId: "gov_b", action: "drop_table" }),
    });
    assert.equal(rBadAct.status, 400);

    const rNotFound = await fetch(`${srv.baseUrl}/api/governance/conflicts/resolve`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ keepId: "gov_a", targetId: "nonexistent_node_xyz", action: "supersede" }),
    });
    assert.equal(rNotFound.status, 404);

    // After previous rollback, gov_a vs gov_b conflict is restored; test dismiss creates NO new journal batch
    const beforeDismissJournal = await (await fetch(`${srv.baseUrl}/api/governance/journal?onlyUnrolled=1`, { headers: authHdr })).json();
    const rDismiss = await fetch(`${srv.baseUrl}/api/governance/conflicts/resolve`, {
      method: "POST",
      headers: postHdr,
      body: JSON.stringify({ keepId: "gov_a", targetId: "gov_b", action: "dismiss", reason: "false_positive" }),
    });
    assert.equal(rDismiss.status, 200);
    const dismissBody = await rDismiss.json();
    assert.equal(dismissBody.ok, true);
    assert.equal(dismissBody.journalBatchId ?? null, null, "dismiss must not return a journalBatchId");
    const afterDismissConf = await (await fetch(`${srv.baseUrl}/api/governance/conflicts`, { headers: authHdr })).json();
    assert.equal(afterDismissConf.total, 0);
    const afterDismissJournal = await (await fetch(`${srv.baseUrl}/api/governance/journal?onlyUnrolled=1`, { headers: authHdr })).json();
    assert.equal(afterDismissJournal.total, beforeDismissJournal.total, "dismiss must not add a new mutation_journal batch");
  } finally {
    if (srv?.child) {
      srv.child.kill();
      await new Promise((r) => srv.child.once("exit", r));
    }
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test("v2.1.0 fix(governance): journal pagination exceeds 100 batches without truncation", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-gov-105-"));
  let engine = null;
  let srv = null;
  try {
    engine = new LanxiEngine(tmpDir);
    engine.writeMemory({
      id: "pg_node",
      layer: "knowledge",
      title: "分页压力测试节点",
      content: "用于构造 105 个事务日志批次。",
      detectConflicts: false,
    });
    const row = engine.sqliteStore.getNodeById("pg_node");
    const baseTs = 1700600000;
    for (let i = 0; i < 105; i++) {
      const act = i % 3 === 0 ? "merge" : (i % 3 === 1 ? "supersede" : "archive");
      engine.journal.recordSnapshot(`batch_bulk_${String(i).padStart(3, "0")}`, act, row, null, baseTs + i);
    }
    assert.equal(engine.countJournalBatches(), 105);
    engine.close();
    engine = null;

    srv = await startSidecar(tmpDir);
    const rPage = await fetch(`${srv.baseUrl}/api/governance/journal?limit=20&offset=100`, {
      headers: { "x-sidecar-token": srv.token },
    });
    assert.equal(rPage.status, 200);
    const page = await rPage.json();
    assert.equal(page.total, 105);
    assert.equal(page.unrolledTotal, 105);
    assert.equal(page.limit, 20);
    assert.equal(page.offset, 100);
    assert.equal(page.items.length, 5);

    // unrolledTotal must stay global (105) even when filtered by action=merge & paginated limit=15
    const rFiltered = await fetch(`${srv.baseUrl}/api/governance/journal?limit=15&offset=0&action=merge`, {
      headers: { "x-sidecar-token": srv.token },
    });
    assert.equal(rFiltered.status, 200);
    const filteredPage = await rFiltered.json();
    assert.equal(filteredPage.total, 35);
    assert.equal(filteredPage.unrolledTotal, 105, "unrolledTotal must reflect global unrolled count regardless of action filter/pagination");

    // Commit 2, 3 & 4: /assets/* static asset serving, traversal guard, loadSeq race guard, and zero-innerHTML XSS hygiene
    const rHtml = await fetch(`${srv.baseUrl}/`);
    assert.equal(rHtml.status, 200);
    const html = await rHtml.text();
    assert.ok(html.includes('data-gov-inline="governance.css"'), "index.html must inline governance.css for sidecar Webview compatibility");
    assert.ok(html.includes('id="gov-conflict-btn"'), "index.html must mount topbar conflict button");
    assert.ok(html.includes('id="gov-journal-btn"'), "index.html must mount topbar journal button");
    assert.ok(html.includes('id="gov-inspector-btn"'), "index.html must mount topbar inspector button");
    assert.ok(html.includes('data-gov-inline="governance-bundle"'), "index.html must inline governance ESM bundle for sidecar Webview compatibility");
    assert.ok(html.includes("initGovernanceConflicts") && html.includes("initGovernanceJournal") && html.includes("initGovernanceInspector"));
    const bundleMatch = /<script data-gov-inline="governance-bundle">([\s\S]*?)<\/script>/.exec(html);
    assert.ok(bundleMatch, "inlined governance bundle script must be present");
    // Validate syntax of the inlined JS bundle
    assert.doesNotThrow(() => new Function(bundleMatch[1]), "inlined governance JS bundle must be syntactically valid");

    const rCss = await fetch(`${srv.baseUrl}/assets/governance.css`);
    assert.equal(rCss.status, 200);
    assert.match(rCss.headers.get("content-type") || "", /text\/css/i);
    assert.equal(rCss.headers.get("x-content-type-options"), "nosniff");

    for (const modFile of ["governance-conflicts.mjs", "governance-journal.mjs", "governance-inspector.mjs"]) {
      const rJs = await fetch(`${srv.baseUrl}/assets/${modFile}`);
      assert.equal(rJs.status, 200);
      assert.match(rJs.headers.get("content-type") || "", /javascript/i);
      const jsSource = await rJs.text();
      assert.equal(/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(jsSource), false, `${modFile} must never use unsafe HTML sinks`);
      assert.ok(/\b(loadSeq|searchSeq)\b/.test(jsSource), `${modFile} must include monotonic async race guard`);
      if (modFile === "governance-inspector.mjs") {
        assert.ok(jsSource.includes("Boolean(focusStarNode?.("), "inspector must check focusStarNode boolean return value");
        assert.ok(jsSource.includes("!state.error && !state.loading"), "inspector status bar must suppress stale timing on error/loading");
      }
    }

    const rTrav1 = await fetch(`${srv.baseUrl}/assets/..%2Fserver.mjs`);
    assert.equal(rTrav1.status, 404);
    const rTrav2 = await fetch(`${srv.baseUrl}/assets/sidecar.json`);
    assert.equal(rTrav2.status, 404);
  } finally {
    if (srv?.child) {
      srv.child.kill();
      await new Promise((r) => srv.child.once("exit", r));
    }
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
