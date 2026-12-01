import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function startSidecar(dataDir) {
  const token = "e2e-sidecar-secret-token-998877";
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

test("sidecar-security: enforces Bearer auth, rejects ?token= & cross-origin CSRF, redacts keys, and serves governance APIs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-sidecar-sec-"));
  let srv = null;
  let engine = null;
  try {
    // Seed config with a secret API key and two conflicting nodes
    engine = new LanxiEngine(tmpDir);
    engine.updateSettings({
      ai: { llmApiKey: "sk-topsecret-do-not-leak-987654" },
    });
    engine.writeMemory({
      id: "sec_n1",
      layer: "structural",
      title: "认证策略 A",
      content: "接口必须启用严格 Bearer 认证。",
      importance: 0.8,
      detectConflicts: false,
    });
    engine.writeMemory({
      id: "sec_n2",
      layer: "structural",
      title: "认证策略 B",
      content: "接口严禁启用 Bearer 认证。",
      importance: 0.8,
      detectConflicts: false,
    });
    engine.close();
    engine = null;

    srv = await startSidecar(tmpDir);

    // 1. Missing token -> 401
    const rNoAuth = await fetch(`${srv.baseUrl}/api/overview`);
    assert.equal(rNoAuth.status, 401);

    // 2. Query ?token= must be rejected -> 401
    const rQueryTok = await fetch(`${srv.baseUrl}/api/overview?token=${srv.token}`);
    assert.equal(rQueryTok.status, 401);

    // 3. Unauthenticated /api/check-update -> 401
    const rCheckUpd = await fetch(`${srv.baseUrl}/api/check-update`);
    assert.equal(rCheckUpd.status, 401);

    // 4. Cross-origin POST -> 403 CSRF guard
    const rCrossOrigin = await fetch(`${srv.baseUrl}/api/conflicts/resolve`, {
      method: "POST",
      headers: {
        "x-sidecar-token": srv.token,
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({ keepId: "sec_n1", targetId: "sec_n2", action: "supersede" }),
    });
    assert.equal(rCrossOrigin.status, 403);

    // 5. /api/overview (includes public config) must never expose raw apiKey plaintext
    const rCfg = await fetch(`${srv.baseUrl}/api/overview`, {
      headers: { "x-sidecar-token": srv.token },
    });
    assert.equal(rCfg.status, 200);
    const cfgText = await rCfg.text();
    assert.ok(!cfgText.includes("sk-topsecret-do-not-leak-987654"), "raw llmApiKey must never leak in /api/overview");

    // 6. Governance APIs work end-to-end with valid header token + same-origin headers
    const rResolve = await fetch(`${srv.baseUrl}/api/conflicts/resolve`, {
      method: "POST",
      headers: {
        "x-sidecar-token": srv.token,
        "Content-Type": "application/json",
        Origin: srv.baseUrl,
      },
      body: JSON.stringify({ keepId: "sec_n1", targetId: "sec_n2", action: "supersede", reason: "e2e_test" }),
    });
    assert.equal(rResolve.status, 200);
    const resolved = await rResolve.json();
    assert.equal(resolved.resolved, true);
    assert.ok(resolved.journalBatchId);

    const rBatches = await fetch(`${srv.baseUrl}/api/journal/batches`, {
      headers: { "x-sidecar-token": srv.token },
    });
    assert.equal(rBatches.status, 200);
    const batches = await rBatches.json();
    assert.ok(batches.items.some((b) => b.batchId === resolved.journalBatchId));

    const rRollback = await fetch(`${srv.baseUrl}/api/journal/rollback`, {
      method: "POST",
      headers: {
        "x-sidecar-token": srv.token,
        "Content-Type": "application/json",
        Origin: srv.baseUrl,
      },
      body: JSON.stringify({ batchId: resolved.journalBatchId }),
    });
    assert.equal(rRollback.status, 200);
    const rb = await rRollback.json();
    assert.equal(rb.rolledBack, true);
    assert.deepEqual([...rb.restoredIds].sort(), ["sec_n1", "sec_n2"]);

    // 6. All 5 /api/governance/* endpoints must enforce 401 without token and 403 on cross-origin write
    for (const [method, endpoint] of [
      ["GET", "/api/governance/conflicts"],
      ["GET", "/api/governance/journal"],
      ["POST", "/api/governance/conflicts/resolve"],
      ["POST", "/api/governance/rollback"],
      ["POST", "/api/governance/recall-debug"],
    ]) {
      const rNoTok = await fetch(`${srv.baseUrl}${endpoint}`, {
        method,
        ...(method === "POST" ? { headers: { "Content-Type": "application/json" }, body: "{}" } : {}),
      });
      assert.equal(rNoTok.status, 401, `${method} ${endpoint} without token must return 401`);
    }

    for (const endpoint of [
      "/api/governance/conflicts/resolve",
      "/api/governance/rollback",
      "/api/governance/recall-debug",
    ]) {
      const rEvil = await fetch(`${srv.baseUrl}${endpoint}`, {
        method: "POST",
        headers: {
          "x-sidecar-token": srv.token,
          "Content-Type": "application/json",
          Origin: "https://evil.example",
        },
        body: "{}",
      });
      assert.equal(rEvil.status, 403, `POST ${endpoint} with cross-origin Origin must return 403`);
    }

    // 7. Static /assets/* path traversal protection (raw .. and percent-encoded %2e%2e)
    for (const travPath of ["/assets/../server.mjs", "/assets/%2e%2e/server.mjs", "/assets/..%2fserver.mjs"]) {
      const rTrav = await fetch(`${srv.baseUrl}${travPath}`);
      assert.ok([400, 403, 404].includes(rTrav.status), `${travPath} must be rejected`);
      const txt = await rTrav.text();
      assert.equal(txt.includes("LanxiEngine"), false, "traversal response must never leak server source");
    }
  } finally {
    if (srv?.child) {
      srv.child.kill();
      await new Promise((r) => srv.child.once("exit", r));
    }
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
