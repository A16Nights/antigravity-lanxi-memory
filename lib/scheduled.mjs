// A schedule is a normal validity interval. No timer, queue worker or extra database.
import fs from "node:fs";
import { isNodeProtected, isSameFsPath, memoryProject, nowSec, parseNodeExtra, sha256Short } from "./engine-utils.mjs";
import { parseFrontmatter } from "./store-markdown.mjs";
import { generateBatchId } from "./journal.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { isSessionQuarantined } from "./pollution-guard.mjs";

export function hasPredecessors(engine, id) {
  return Boolean(engine.db.prepare("SELECT 1 FROM nodes WHERE superseded_by = ? LIMIT 1").get(id));
}

export function listUpcoming(engine, { project, limit = 20, offset = 0 } = {}) {
  const at = nowSec(), scope = String(project || "").trim();
  const cap = Math.max(1, Math.min(50, Math.floor(Number(limit) || 20)));
  const skip = Math.max(0, Math.floor(Number(offset) || 0));
  const rows = engine.db.prepare(`SELECT * FROM nodes WHERE lifecycle_state = 'active'
    AND valid_from > ? ORDER BY valid_from, id`).iterate(at);
  const items = [];
  let seen = 0;
  for (const row of rows) {
    if ((scope && memoryProject(row) !== scope) || isIntimateProtectedRow(row, engine.config) ||
        isSessionQuarantined(row.session_id, engine.config.quarantinedSessions)) continue;
    if (seen++ < skip) continue;
    items.push({ id: row.id, title: row.title, project: memoryProject(row), layer: row.layer,
      valid_from: row.valid_from, valid_until: row.valid_until, supersedes: [],
      ...(row.superseded_by ? { followedBy: row.superseded_by } : {}) });
    if (items.length > cap) break;
  }
  const hasMore = items.length > cap;
  if (hasMore) items.pop();
  if (items.length) {
    const map = new Map(items.map(i => [i.id, i]));
    const old = engine.db.prepare(`SELECT id, superseded_by FROM nodes
      WHERE superseded_by IN (${items.map(() => "?").join(",")}) ORDER BY id`);
    for (const r of old.iterate(...map.keys())) map.get(r.superseded_by).supersedes.push(r.id);
  }
  return { at, items, hasMore, offset: skip };
}

function validateDisk(engine, row) {
  const file = engine.nodeFilePath(row.lifecycle_state === "archived" ? "archive" : row.layer, row.id);
  if (!isSameFsPath(row.file_path, file) || !fs.existsSync(file)) throw new Error("排期文件已移动，请先重建索引");
  const original = fs.readFileSync(file, "utf8");
  const { meta, body } = parseFrontmatter(original);
  if (meta.id !== row.id || body !== row.body || meta.title !== row.title ||
      meta.valid_until !== row.valid_until || meta.valid_from !== row.valid_from || meta.superseded_by !== row.superseded_by ||
      meta.abstract !== row.abstract || meta.importance !== row.importance || meta.layer !== row.layer ||
      Object.entries(parseNodeExtra(row)).some(([key, val]) => JSON.stringify(meta[key]) !== JSON.stringify(val)) ||
      JSON.stringify(meta.tags) !== row.tags_json || JSON.stringify(meta.aliases) !== row.aliases_json) {
    throw new Error("排期文件已变化，请先重建索引");
  }
  return original;
}

// Cancel the last link in a chain. Restore only the original end dates, keeping
// subsequent edits. Archive the future node and journal every participant together.
export function cancelScheduled(engine, { id, dryRun = true, override = false, planHash } = {}) {
  const row = engine.sqliteStore.getNodeById(String(id || ""));
  const ts = nowSec();
  if (!row || row.lifecycle_state !== "active" || !(row.valid_from > ts)) throw new Error("仅可撤销尚未生效的活动排期");
  if (row.superseded_by) throw new Error(`请先撤销后续排期 ${row.superseded_by}`);
  const prior = engine.db.prepare("SELECT * FROM nodes WHERE superseded_by = ? ORDER BY id").all(row.id);
  const restore = prior.map(old => {
    const info = parseNodeExtra(old).scheduled_change;
    if (info?.by !== row.id || !(info.previousUntil === null || Number.isFinite(info.previousUntil)) ||
        old.valid_until !== Math.min(row.valid_from, info.previousUntil ?? Infinity) ||
        memoryProject(old) !== memoryProject(row)) {
      throw new Error("缺少可靠的原截止时间或排期已变化，请核对原始批次，不能自动撤销");
    }
    const visible = !isIntimateProtectedRow(old, engine.config) &&
      !isSessionQuarantined(old.session_id, engine.config.quarantinedSessions);
    return { id: old.id, ...(visible ? { title: old.title } : {}), valid_until: info.previousUntil };
  });
  const requiresOverride = [row, ...prior].some(r => isNodeProtected(r, engine.config));
  const stamp = sha256Short(JSON.stringify([row, ...prior].map(n =>
    [n.id, n.content_hash, n.title, n.tags_json, n.aliases_json, n.valid_from, n.valid_until,
      n.extra_json, n.lifecycle_state, n.protected, n.importance, n.verification_state])));
  const impact = { id: row.id, valid_from: row.valid_from, restore, requiresOverride, planHash: stamp };
  if (dryRun !== false) return { ...impact, dryRun: true, cancelled: false };
  if (planHash != null && planHash !== stamp) throw new Error("排期预览已变化，请重新预览");
  if (requiresOverride && override !== true) throw new Error("排期涉及受保护记忆，请确认后传 override=true");

  const batch = generateBatchId("cancel_schedule");
  const edges = r => engine.sqliteStore.getOutgoingEdges(r.id, { forDisk: true });
  const archived = { ...row, lifecycle_state: "archived", updated_at: ts,
    extra_json: JSON.stringify({ ...parseNodeExtra(row), archive_reason: "cancel_schedule", archived_at: ts }) };
  const undo = new Map();
  const before = validateDisk(engine, row);
  try {
    engine._commitNodeTransition(row, archived, edges(row), () => {
      // Check again under the write lock. Never apply a plan across its own cutover.
      const current = engine.sqliteStore.getNodeById(row.id);
      if (nowSec() >= row.valid_from || JSON.stringify(current) !== JSON.stringify(row) ||
          prior.length !== engine.db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE superseded_by = ?").get(row.id).n) {
        throw new Error("排期已变化，请刷新 upcoming 列表");
      }
      engine.journal.recordSnapshot(batch, "cancel_schedule", row, before, ts, archived.file_path);
      for (const [i, old] of prior.entries()) {
        const latest = engine.sqliteStore.getNodeById(old.id);
        if (JSON.stringify(old) !== JSON.stringify(latest)) throw new Error("原记忆已变化，请重新预览");
        const text = validateDisk(engine, old);
        const extra = parseNodeExtra(old);
        delete extra.scheduled_change;
        const updated = { ...old, updated_at: ts, superseded_by: null, valid_until: restore[i].valid_until,
          extra_json: JSON.stringify(extra) };
        undo.set(old.file_path, text);
        engine.persistNodeToDisk(updated, edges(old), { pruneDuplicates: false });
        engine.journal.recordSnapshot(batch, "cancel_schedule", old, text, ts, old.file_path);
        engine.db.prepare(`UPDATE nodes SET superseded_by = NULL, valid_until = ?, updated_at = ?, extra_json = ?
          WHERE id = ?`).run(updated.valid_until, ts, updated.extra_json, old.id);
        engine.db.prepare("DELETE FROM edges WHERE source_id = ? AND target_id = ? AND relation = 'supersedes'").run(row.id, old.id);
      }
      engine.db.prepare(`UPDATE nodes SET lifecycle_state = 'archived', updated_at = ?, file_path = ?, extra_json = ?
        WHERE id = ?`).run(ts, archived.file_path, archived.extra_json, row.id);
      engine.stmtDeleteFts.run(row.id);
      engine.markIndexFresh();
      engine.logAudit("cancel_schedule", row.id, { batch_id: batch, restored: restore.map(r => r.id) });
    });
  } catch (err) {
    for (const [file, text] of undo) {
      try { engine.writeFileAtomic(file, text); } catch { /* keep the original error */ }
    }
    throw err;
  }
  return { ...impact, dryRun: false, cancelled: true, journalBatchId: batch };
}
