import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { countPendingEpisodic, runOrganizeSession, runKnowledgeAuditSession } from "../lib/organizer.mjs";

export const COOLDOWN_MS = 30 * 60 * 1000;
export const STALE_LOCK_MS = 15 * 60 * 1000;

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    if (err && err.code === "EPERM") return true;
    return false;
  }
}

function tryCreateLockFile(lockPath, nowTs) {
  const fd = fs.openSync(lockPath, "wx", 0o600);
  try {
    const payload = JSON.stringify({ pid: process.pid, ts: nowTs }) + "\n";
    fs.writeSync(fd, payload, 0, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export function acquireOrganizeLock(lockPath, { staleMs = STALE_LOCK_MS, now = Date.now() } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  try {
    tryCreateLockFile(lockPath, now);
    return { acquired: true, recoveredStale: false };
  } catch (err) {
    if (!err || err.code !== "EEXIST") throw err;
  }

  // Inspect existing lock for dead PID or stale timestamp
  let stale = false;
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    const meta = JSON.parse(raw);
    const pid = Number(meta?.pid);
    const ts = Number(meta?.ts || 0);
    const age = now - ts;
    const alive = isPidAlive(pid);
    if (!alive || !Number.isFinite(ts) || age >= staleMs) {
      stale = true;
    }
  } catch {
    // Corrupted lock file: check file mtime before reclaiming
    try {
      const stat = fs.statSync(lockPath);
      if (now - stat.mtimeMs >= 5000) stale = true;
    } catch {
      stale = true;
    }
  }

  if (!stale) {
    return { acquired: false, reason: "locked" };
  }

  const stalePath = `${lockPath}.stale.${process.pid}.${now}`;
  try {
    fs.renameSync(lockPath, stalePath);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { acquired: false, reason: "reclaim_race_lost" };
    }
    return { acquired: false, reason: "reclaim_failed" };
  }
  try {
    if (fs.existsSync(stalePath)) fs.unlinkSync(stalePath);
  } catch {}

  try {
    tryCreateLockFile(lockPath, now);
    return { acquired: true, recoveredStale: true };
  } catch (err) {
    if (err && err.code === "EEXIST") {
      return { acquired: false, reason: "race_lost" };
    }
    throw err;
  }
}

export function releaseOrganizeLock(lockPath) {
  try {
    if (!fs.existsSync(lockPath)) return;
    try {
      const meta = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (meta && Number(meta.pid) && Number(meta.pid) !== process.pid) {
        return;
      }
    } catch {}
    fs.unlinkSync(lockPath);
  } catch {}
}

export function isInOrganizeCooldown(statePath, { cooldownMs = COOLDOWN_MS, now = Date.now() } = {}) {
  try {
    if (!fs.existsSync(statePath)) return false;
    const meta = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const lastFinishedAt = Number(meta?.lastFinishedAt || 0);
    return lastFinishedAt > 0 && now - lastFinishedAt < cooldownMs;
  } catch {
    return false;
  }
}

export function recordOrganizeFinished(statePath, { error = false, now = Date.now() } = {}) {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const tmpPath = `${statePath}.tmp.${process.pid}.${now}`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ lastFinishedAt: now, pid: process.pid, error: Boolean(error) }, null, 2) + "\n",
      "utf8"
    );
    fs.renameSync(tmpPath, statePath);
  } catch {}
}

async function main() {
  const taskArg = process.argv.find((a) => a.startsWith("--task="));
  const taskType = taskArg === "--task=audit" ? "audit" : "episodic";

  const engine = new LanxiEngine();
  const lockPath = path.join(engine.dataDir, ".auto-organize.lock");
  const statePath = path.join(engine.dataDir, taskType === "audit" ? "audit-state.json" : "organize-state.json");
  let lockHeld = false;
  let didRunTask = false;
  let hadError = false;
  try {
    const cfg = engine.loadConfig();
    if (!cfg.ai?.llmEnabled) return;

    if (taskType === "audit") {
      if (!cfg.autoKnowledgeAudit) return;
      const intervalMs = Math.max(1, Number(cfg.autoKnowledgeAuditIntervalHours || 24)) * 3600 * 1000;
      if (isInOrganizeCooldown(statePath, { cooldownMs: intervalMs })) return;

      const lockRes = acquireOrganizeLock(lockPath);
      if (!lockRes.acquired) return;
      lockHeld = true;

      if (isInOrganizeCooldown(statePath, { cooldownMs: intervalMs })) return;

      didRunTask = true;
      const projects = Array.isArray(cfg.autoKnowledgeAuditProjects) && cfg.autoKnowledgeAuditProjects.length > 0
        ? cfg.autoKnowledgeAuditProjects
        : null;
      await runKnowledgeAuditSession(engine, {
        mode: "auto",
        maxClusters: Math.max(1, Math.min(24, Number(cfg.autoKnowledgeAuditMaxClusters || 6))),
        projects,
        dryRun: cfg.autoKnowledgeAuditDryRun !== false,
      });
      return;
    }

    if (!cfg.autoOrganize) return;
    const projects = Array.isArray(cfg.autoOrganizeProjects) && cfg.autoOrganizeProjects.length > 0
      ? cfg.autoOrganizeProjects
      : null;
    const threshold = Math.max(4, Number(cfg.autoOrganizeThreshold || 15));
    const pending = countPendingEpisodic(engine, { projects });
    if (pending < threshold) return;

    if (isInOrganizeCooldown(statePath)) return;

    const lockRes = acquireOrganizeLock(lockPath);
    if (!lockRes.acquired) return;
    lockHeld = true;

    // Re-check cooldown after acquiring lock to avoid race at boundary
    if (isInOrganizeCooldown(statePath)) return;

    didRunTask = true;
    await runOrganizeSession(engine, {
      mode: "auto",
      maxNodes: Math.min(12, threshold),
      clusterSize: 6,
      projects,
      order: "oldest",
      archiveSources: cfg.autoOrganizeArchiveSources !== false,
      dryRun: false,
    });
  } catch {
    hadError = true;
  } finally {
    if (lockHeld) {
      if (didRunTask) {
        recordOrganizeFinished(statePath, { error: hadError });
      }
      releaseOrganizeLock(lockPath);
    }
    engine.close();
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch(() => {});
}
