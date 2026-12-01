import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("e2e-cold-start: clean empty HOME runs init -> write -> L0/L1/L2 -> supersedes -> cg_rollback with zero errors", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-e2e-home-"));
  const dataDir = path.join(fakeHome, ".gemini", "lanxi-memory");
  let engine = null;
  let mockEmbSrv = null;
  try {
    // 1. Subprocess hooks (SessionStart & PreInvocation) in completely empty HOME (auto & off modes)
    for (const suiteMode of ["auto", "off"]) {
      const env = {
        ...process.env,
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        LANXI_DATA_DIR: dataDir,
        LANXI_AZURE_SUITE: suiteMode,
      };
      delete env.SOUL_MD_CONFIG;

      const ss = spawnSync(process.execPath, [path.join(REPO_ROOT, "hooks", "session-start.mjs")], {
        input: JSON.stringify({ conversationId: `cold_${suiteMode}`, cwd: fakeHome }),
        encoding: "utf8",
        env,
      });
      assert.equal(ss.status, 0, `session-start failed in mode=${suiteMode}: ${ss.stderr}`);
      assert.doesNotThrow(() => JSON.parse(ss.stdout.trim() || "{}"));

      const pi = spawnSync(process.execPath, [path.join(REPO_ROOT, "hooks", "pre-invocation.mjs")], {
        input: JSON.stringify({ conversationId: `cold_${suiteMode}`, lastUserInput: "你好，测试冷启动" }),
        encoding: "utf8",
        env,
      });
      assert.equal(pi.status, 0, `pre-invocation failed in mode=${suiteMode}: ${pi.stderr}`);
      assert.doesNotThrow(() => JSON.parse(pi.stdout.trim() || "{}"));
    }

    // 2. Verify config.json created with strict POSIX 0600 permissions
    const cfgPath = path.join(dataDir, "config.json");
    assert.equal(fs.existsSync(cfgPath), true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
    }

    // 3. Engine lifecycle: write -> L0/L1/L2 recall -> supersedes -> asOf/includeHistorical -> rollbackBatch
    engine = new LanxiEngine(dataDir);
    const t1 = 1700100000;
    const w1 = engine.writeMemory({
      id: "cold_arch_v1",
      layer: "structural",
      title: "冷启动缓存方案",
      content: "第一版冷启动缓存方案采用本地内存 LRU 缓存，容量上限 256MB。",
      importance: 0.85,
      importanceSource: "confirmed",
      created_at: t1,
      valid_from: t1,
      detectConflicts: false,
    });
    assert.equal(w1.committed, true);

    // L0 / L1 / L2 progressive disclosure
    const l0 = engine.recall({ query: "冷启动缓存方案", detailLevel: "l0", touch: false });
    const l1 = engine.recall({ query: "冷启动缓存方案", detailLevel: "l1", touch: false });
    const l2 = engine.recall({ query: "冷启动缓存方案", detailLevel: "l2", touch: false });
    assert.equal(l0[0].body, undefined);
    assert.ok(l0[0].abstract.length > 0);
    assert.equal(l1[0].body, undefined);
    assert.ok(Array.isArray(l1[0].relations));
    assert.ok(l2[0].body.includes("256MB"));

    // 4. Cold-start vault with 0 vectors must NOT hit remote embedding API even if embeddingEnabled=true
    let remoteEmbCalls = 0;
    mockEmbSrv = http.createServer((req, res) => {
      remoteEmbCalls++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ index: 0, embedding: [1, 0, 0, 0] }] }));
    });
    await new Promise((resolve) => mockEmbSrv.listen(0, "127.0.0.1", resolve));
    const embPort = mockEmbSrv.address().port;
    engine.updateSettings({
      ai: {
        embeddingEnabled: true,
        embeddingBaseUrl: `http://127.0.0.1:${embPort}/v1`,
        embeddingApiKey: "sk-e2e-mock-key-1234",
        embeddingModel: "mock-emb",
      },
    });
    await engine.recallHybrid({ query: "冷启动缓存方案", limit: 3, touch: false });
    assert.equal(remoteEmbCalls, 0, "hasVectors pre-check must prevent remote embedding call on empty vector table");

    // 5. Supersede old node and verify rollback restores both SQLite & Vault Markdown identically
    const w2 = engine.writeMemory({
      id: "cold_arch_v2",
      layer: "structural",
      title: "冷启动缓存方案升级",
      content: "冷启动缓存方案改为迁移到 SQLite 磁盘缓存，不再使用内存 LRU 缓存。",
      importance: 0.9,
      importanceSource: "confirmed",
    });
    const supAction = (w2.conflictActions || []).find((a) => a.relation === "supersedes" && a.targetId === "cold_arch_v1");
    assert.ok(supAction && supAction.batchId, "supersede must record a journal batchId");

    // Default recall hides v1; asOf(t1+5) still sees v1
    assert.ok(!engine.recall({ query: "冷启动缓存方案", touch: false }).some((x) => x.id === "cold_arch_v1"));
    assert.ok(engine.recall({ query: "冷启动缓存方案", asOf: t1 + 5, touch: false }).some((x) => x.id === "cold_arch_v1"));

    // Roll back supersede batch -> v1 is active again on both SQLite and Markdown
    const rb = engine.rollbackBatch(supAction.batchId);
    assert.equal(rb.rolledBack, true);
    const v1After = engine.sqliteStore.getNodeById("cold_arch_v1");
    assert.equal(v1After.superseded_by, null);
    assert.equal(v1After.valid_until, null);
    const mdAfter = fs.readFileSync(v1After.file_path, "utf8");
    assert.ok(!mdAfter.includes("cold_arch_v2"));
    assert.ok(engine.recall({ query: "冷启动缓存方案", touch: false }).some((x) => x.id === "cold_arch_v1"));
  } finally {
    if (mockEmbSrv) await new Promise((r) => mockEmbSrv.close(r));
    try { engine?.close(); } catch {}
    fs.rmSync(fakeHome, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
