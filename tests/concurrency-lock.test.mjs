import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { acquireOrganizeLock, releaseOrganizeLock } from "../hooks/auto-organize-worker.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("concurrency-lock: 4 parallel processes race for wx lock (at most 1 wins), dead PID lock recovered, and tx failure leaves no orphan Markdown", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-conc-"));
  const lockPath = path.join(tmpDir, ".auto-organize.lock");
  let engine = null;
  try {
    // 1. 4 concurrent child processes race to acquire the same wx lock
    const workerUrl = new URL("../hooks/auto-organize-worker.mjs", import.meta.url).href;
    const childCode = `
      import { acquireOrganizeLock, releaseOrganizeLock } from ${JSON.stringify(workerUrl)};
      const lockPath = process.argv[1];
      const res = acquireOrganizeLock(lockPath, { staleMs: 60000 });
      process.stdout.write(res.acquired ? "WON\\n" : "LOST\\n");
      if (res.acquired) {
        setTimeout(() => { releaseOrganizeLock(lockPath); process.exit(0); }, 1200);
      } else {
        process.exit(0);
      }
    `;

    const runRacer = () =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", childCode, lockPath], {
          cwd: REPO_ROOT,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => { out += d.toString("utf8"); });
        child.stderr.on("data", (d) => { err += d.toString("utf8"); });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) reject(new Error(`racer exit ${code}: ${err}`));
          else resolve(out.trim());
        });
      });

    const results = await Promise.all([runRacer(), runRacer(), runRacer(), runRacer()]);
    const winners = results.filter((r) => r === "WON").length;
    assert.equal(winners, 1, `exactly 1 of 4 racers must acquire wx lock, got results=${JSON.stringify(results)}`);
    assert.equal(fs.existsSync(lockPath), false, "lock file must be released after winner exits");

    // 2. Dead PID stale lock file is safely reclaimed (use real exited child PID to avoid high pid_max collisions)
    const deadPid = await new Promise((resolve, reject) => {
      const dummy = spawn(process.execPath, ["-e", "process.exit(0)"]);
      const pid = dummy.pid;
      dummy.on("error", reject);
      dummy.on("exit", () => resolve(pid));
    });
    fs.writeFileSync(lockPath, JSON.stringify({ pid: deadPid, ts: Date.now() - 1000 }), "utf8");
    const reclaimed = acquireOrganizeLock(lockPath, { staleMs: 60000 });
    assert.equal(reclaimed.acquired, true, "stale lock owned by dead PID must be safely reclaimed");
    assert.equal(reclaimed.recoveredStale, true);
    releaseOrganizeLock(lockPath);

    // 3. SQLite transaction failure during writeMemory rolls back disk without leaving orphan Markdown
    engine = new LanxiEngine(tmpDir);
    const origRun = engine.stmtUpsertNode.run.bind(engine.stmtUpsertNode);
    engine.stmtUpsertNode.run = () => {
      throw new Error("INJECTED_SQLITE_WRITE_FAILURE");
    };
    try {
      assert.throws(
        () =>
          engine.writeMemory({
            id: "orphan_guard_node",
            layer: "knowledge",
            title: "事务失败测试",
            content: "不应遗留孤立 Markdown 文件。",
            detectConflicts: false,
          }),
        /INJECTED_SQLITE_WRITE_FAILURE/
      );
    } finally {
      engine.stmtUpsertNode.run = origRun;
    }

    const expectedPath = engine.nodeFilePath("knowledge", "orphan_guard_node");
    assert.equal(fs.existsSync(expectedPath), false, "failed write transaction must not leave orphan Markdown file");
    assert.equal(engine.sqliteStore.getNodeById("orphan_guard_node"), undefined);
  } finally {
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
