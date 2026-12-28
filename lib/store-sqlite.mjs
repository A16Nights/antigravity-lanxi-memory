import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "./sqlite-runtime.mjs";
import {
  ensureDir,
  nowSec,
  sha256Short,
  safeJsonParse,
  tokenizeForFts,
  extractAbstract,
} from "./engine-utils.mjs";
import { initExternalSourceTables } from "./external-sources.mjs";

export const CURRENT_SCHEMA_VERSION = 4;

export class SqliteStore {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.schemaVersionMismatch = null;
    ensureDir(path.dirname(dbPath));
    this.db = new DatabaseSync(this.dbPath);
    try {
      this.initDb();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  initDb() {
    this.db.exec("PRAGMA busy_timeout = 5000;");

    const preVer = this.getSchemaVersion();
    if (preVer > CURRENT_SCHEMA_VERSION) {
      this.schemaVersionMismatch = { current: preVer, expected: CURRENT_SCHEMA_VERSION };
      this.db.exec("PRAGMA query_only = ON;");
      console.warn(
        `[lanxi-memory] Warning: SQLite schema user_version (${preVer}) is newer than supported (${CURRENT_SCHEMA_VERSION}); opening in read-only mode (PRAGMA query_only = ON) to prevent corruption.`
      );
    } else {
      this.db.exec(`
        PRAGMA journal_mode = WAL;

        CREATE TABLE IF NOT EXISTS nodes (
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
          superseded_by TEXT,
          session_id TEXT,
          role TEXT,
          source TEXT,
          file_path TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          extra_json TEXT NOT NULL DEFAULT '{}'
        );

        CREATE INDEX IF NOT EXISTS idx_nodes_layer_state ON nodes(layer, lifecycle_state);
        CREATE INDEX IF NOT EXISTS idx_nodes_created ON nodes(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_nodes_hash ON nodes(content_hash);
        CREATE INDEX IF NOT EXISTS idx_nodes_validity ON nodes(lifecycle_state, valid_until);

        CREATE TABLE IF NOT EXISTS edges (
          source_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          relation TEXT NOT NULL DEFAULT 'related_to',
          weight REAL NOT NULL DEFAULT 1.0,
          created_at REAL NOT NULL,
          PRIMARY KEY (source_id, target_id, relation)
        );

        CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id);

        CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
          id UNINDEXED,
          search_text
        );

        CREATE TABLE IF NOT EXISTS node_embeddings (
          id TEXT PRIMARY KEY,
          model TEXT NOT NULL,
          dims INTEGER NOT NULL,
          vec_blob BLOB NOT NULL,
          updated_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts REAL NOT NULL,
          action TEXT NOT NULL,
          target_id TEXT,
          detail_json TEXT NOT NULL DEFAULT '{}'
        );

        CREATE TABLE IF NOT EXISTS session_turns (
          conversation_id TEXT PRIMARY KEY,
          turn_count INTEGER NOT NULL DEFAULT 0,
          last_user_hash TEXT,
          last_ingested_hash TEXT,
          updated_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS index_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS mutation_journal (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          batch_id TEXT NOT NULL,
          action TEXT NOT NULL,
          node_id TEXT NOT NULL,
          before_meta_json TEXT NOT NULL,
          before_markdown TEXT,
          created_at REAL NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_journal_batch ON mutation_journal(batch_id);
        CREATE INDEX IF NOT EXISTS idx_journal_created ON mutation_journal(created_at DESC);
      `);

      initExternalSourceTables(this.db);
      this.migrateSchema();
      // Only nodes with aliases contribute entries. Older readers can ignore this
      // auxiliary index. No new table, file format or user_version is needed.
      this.db.exec(`CREATE INDEX IF NOT EXISTS idx_nodes_named ON nodes(aliases_json)
        WHERE aliases_json <> '[]' AND lifecycle_state = 'active'`);
      // Bound nearby-turn lookups to a named conversation. Concurrent
      // sessions can otherwise crowd out a reply, or require a full scan.
      this.db.exec(`CREATE INDEX IF NOT EXISTS idx_nodes_session_time ON nodes(session_id, created_at)
        WHERE session_id NOT IN ('', 'default')`);
    }

    this.stmtUpsertNode = this.db.prepare(`
      INSERT INTO nodes (
        id, layer, title, abstract, body, tags_json, aliases_json, importance, protected, confidence,
        lifecycle_state, verification_state, access_count, last_access, created_at, updated_at,
        valid_from, valid_until, superseded_by, session_id, role, source, file_path, content_hash, extra_json
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
        layer = excluded.layer,
        title = excluded.title,
        abstract = excluded.abstract,
        body = excluded.body,
        tags_json = excluded.tags_json,
        aliases_json = excluded.aliases_json,
        importance = excluded.importance,
        protected = excluded.protected,
        confidence = excluded.confidence,
        lifecycle_state = excluded.lifecycle_state,
        verification_state = excluded.verification_state,
        access_count = excluded.access_count,
        last_access = excluded.last_access,
        updated_at = excluded.updated_at,
        valid_from = excluded.valid_from,
        valid_until = excluded.valid_until,
        superseded_by = excluded.superseded_by,
        session_id = excluded.session_id,
        role = excluded.role,
        source = excluded.source,
        file_path = excluded.file_path,
        content_hash = excluded.content_hash,
        extra_json = excluded.extra_json
    `);

    this.stmtDeleteFts = this.db.prepare("DELETE FROM nodes_fts WHERE id = ?");
    this.stmtInsertFts = this.db.prepare("INSERT INTO nodes_fts (id, search_text) VALUES (?, ?)");
    this.stmtUpsertEdge = this.db.prepare(`
      INSERT INTO edges (source_id, target_id, relation, weight, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(source_id, target_id, relation) DO UPDATE SET weight = excluded.weight
    `);
    this.stmtUpsertEmbedding = this.db.prepare(`
      INSERT INTO node_embeddings (id, model, dims, vec_blob, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        model = excluded.model,
        dims = excluded.dims,
        vec_blob = excluded.vec_blob,
        updated_at = excluded.updated_at
    `);
    this.stmtAudit = this.db.prepare(
      "INSERT INTO audit_log (ts, action, target_id, detail_json) VALUES (?, ?, ?, ?)"
    );
  }

  getSchemaVersion() {
    return Number(this.db.prepare("PRAGMA user_version").get()?.user_version || 0);
  }

  migrateSchema() {
    const current = this.getSchemaVersion();
    if (current > CURRENT_SCHEMA_VERSION) {
      this.schemaVersionMismatch = { current, expected: CURRENT_SCHEMA_VERSION };
      console.warn(
        `[lanxi-memory] Warning: SQLite schema user_version (${current}) is newer than supported (${CURRENT_SCHEMA_VERSION}); downgrade may cause compatibility issues.`
      );
      return { migrated: false, downgraded: true, from: current, to: CURRENT_SCHEMA_VERSION };
    }
    if (current === CURRENT_SCHEMA_VERSION) return { migrated: false, from: current, to: current };

    this.runInImmediateTransaction(() => {
      const ver = this.getSchemaVersion();
      if (ver < 2) {
        const cols = this.db.prepare("PRAGMA table_info(nodes)").all().map((c) => c.name);
        if (!cols.includes("abstract")) {
          this.db.exec("ALTER TABLE nodes ADD COLUMN abstract TEXT NOT NULL DEFAULT ''");
        }

        // Backfill deterministic L0 abstract for legacy nodes (zero LLM calls)
        const rows = this.db.prepare("SELECT id, title, body, abstract FROM nodes").all();
        const stmtSetAbs = this.db.prepare("UPDATE nodes SET abstract = ? WHERE id = ?");
        for (const r of rows) {
          if (!String(r.abstract || "").trim()) {
            const abs = extractAbstract({ title: r.title, body: r.body });
            stmtSetAbs.run(abs, r.id);
          }
        }
      }

      if (ver < 3) {
        // Rebuild FTS5 table inside the same transaction using the unified Intl.Segmenter + 2-gram tokenizer
        const rows = this.db
          .prepare("SELECT id, title, abstract, body, tags_json, aliases_json, lifecycle_state FROM nodes")
          .all();
        this.db.exec("DROP TABLE IF EXISTS nodes_fts");
        this.db.exec("CREATE VIRTUAL TABLE nodes_fts USING fts5(id UNINDEXED, search_text)");
        const stmtInsFts = this.db.prepare("INSERT INTO nodes_fts (id, search_text) VALUES (?, ?)");
        for (const r of rows) {
          if (r.lifecycle_state !== "active") continue;
          const tags = safeJsonParse(r.tags_json, []).join(" ");
          const aliases = safeJsonParse(r.aliases_json, []).join(" ");
          const tokenized = tokenizeForFts(`${r.title}\n${r.abstract || ""}\n${tags}\n${aliases}\n${r.body}`);
          if (tokenized) stmtInsFts.run(r.id, tokenized);
        }
      }

      if (ver < 4) {
        // Schema v4: bitemporal evolution (preserving REAL Unix-second valid_from/valid_until) + mutation_journal
        const cols = this.db.prepare("PRAGMA table_info(nodes)").all().map((c) => c.name);
        if (!cols.includes("superseded_by")) {
          this.db.exec("ALTER TABLE nodes ADD COLUMN superseded_by TEXT");
        }
        this.db.exec("UPDATE nodes SET valid_from = created_at WHERE valid_from IS NULL");
        this.db.exec("CREATE INDEX IF NOT EXISTS idx_nodes_validity ON nodes(lifecycle_state, valid_until)");
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS mutation_journal (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            batch_id TEXT NOT NULL,
            action TEXT NOT NULL,
            node_id TEXT NOT NULL,
            before_meta_json TEXT NOT NULL,
            before_markdown TEXT,
            created_at REAL NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_journal_batch ON mutation_journal(batch_id);
          CREATE INDEX IF NOT EXISTS idx_journal_created ON mutation_journal(created_at DESC);
        `);
      }

      this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
    });
    return { migrated: true, from: current, to: CURRENT_SCHEMA_VERSION };
  }

  close() {
    try {
      this.db?.close();
    } catch {}
  }

  assertWritable() {
    if (this.schemaVersionMismatch) {
      throw new Error(
        `SQLite schema version (${this.schemaVersionMismatch.current}) is newer than supported (${this.schemaVersionMismatch.expected}); refusing write to prevent corruption`
      );
    }
  }

  runInImmediateTransaction(fn) {
    this.assertWritable();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const res = fn();
      this.db.exec("COMMIT");
      return res;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
  }

  checkpointWal(mode = "PASSIVE") {
    const safeMode = ["PASSIVE", "FULL", "RESTART", "TRUNCATE"].includes(String(mode || "").toUpperCase())
      ? String(mode).toUpperCase()
      : "PASSIVE";
    try {
      this.db.exec(`PRAGMA wal_checkpoint(${safeMode})`);
      return { ok: true, mode: safeMode };
    } catch {
      return { ok: false, mode: safeMode };
    }
  }

  logAudit(action, targetId, detail = {}) {
    this.assertWritable();
    this.stmtAudit.run(nowSec(), action, targetId || null, JSON.stringify(detail));
  }

  markIndexFresh(tsMs = Date.now()) {
    if (this.schemaVersionMismatch) return;
    try {
      this.db
        .prepare(
          "INSERT INTO index_meta (key, value) VALUES ('last_indexed_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        )
        .run(String(tsMs));
    } catch {}
  }

  getIndexBaselineMs(nowMs = Date.now()) {
    let metaRow = null;
    try {
      metaRow = this.db.prepare("SELECT value FROM index_meta WHERE key = 'last_indexed_at'").get();
    } catch {}
    let baselineMs = metaRow ? Number(metaRow.value) : 0;
    if (!baselineMs || Number.isNaN(baselineMs)) {
      const maxRow = this.db.prepare("SELECT MAX(updated_at) AS max_u FROM nodes").get();
      const maxDbMs = maxRow?.max_u ? Number(maxRow.max_u) * 1000 : 0;
      let dbMtimeMs = 0;
      try {
        if (fs.existsSync(this.dbPath)) dbMtimeMs = fs.statSync(this.dbPath).mtimeMs;
      } catch {}
      baselineMs = Math.max(maxDbMs, dbMtimeMs, nowMs);
      this.markIndexFresh(baselineMs);
    }
    return baselineMs;
  }

  countAllNodes() {
    return Number(this.db.prepare("SELECT COUNT(*) AS cnt FROM nodes").get()?.cnt || 0);
  }

  upsertFtsForNode(node) {
    this.assertWritable();
    const tags = safeJsonParse(node.tags_json, []).join(" ");
    const aliases = safeJsonParse(node.aliases_json, []).join(" ");
    const rawText = `${node.title}\n${node.abstract || ""}\n${tags}\n${aliases}\n${node.body}`;
    const tokenized = tokenizeForFts(rawText);
    this.stmtDeleteFts.run(node.id);
    if (tokenized) {
      this.stmtInsertFts.run(node.id, tokenized);
    }
  }

  getNodeById(id) {
    return this.db.prepare("SELECT * FROM nodes WHERE id = ?").get(String(id || ""));
  }

  setNodeSuperseded(id, supersededBy, validUntil = undefined) {
    this.assertWritable();
    const resolvedUntil = validUntil !== undefined ? validUntil : (supersededBy ? nowSec() : null);
    this.db
      .prepare("UPDATE nodes SET superseded_by = ?, valid_until = ?, updated_at = ? WHERE id = ?")
      .run(supersededBy || null, resolvedUntil, nowSec(), String(id || ""));
  }

  getOutgoingEdges(id, { forDisk = false } = {}) {
    // Managed supersessions have one source of truth in Markdown, the predecessor's
    // superseded_by field. A second persisted edge would reappear after a rollback.
    const filter = forDisk ? ` AND (e.relation <> 'supersedes' OR NOT EXISTS (
      SELECT 1 FROM nodes n WHERE n.id = e.target_id AND n.superseded_by = e.source_id))` : "";
    return this.db.prepare(`SELECT target_id AS target, relation, weight FROM edges e
      WHERE source_id = ?${filter}`).all(id);
  }

  deleteNodeRecords(id) {
    this.assertWritable();
    this.stmtDeleteFts.run(id);
    this.db.prepare("DELETE FROM node_embeddings WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM edges WHERE source_id = ? OR target_id = ?").run(id, id);
    this.db.prepare("DELETE FROM nodes WHERE id = ?").run(id);
  }

  clearIndexTables() {
    this.assertWritable();
    this.db.exec("DELETE FROM nodes; DELETE FROM edges; DELETE FROM nodes_fts;");
  }

  recordTurnAndCheck(conversationId, userText) {
    this.assertWritable();
    const cid = String(conversationId || "default");
    const hash = sha256Short(String(userText || "").trim());
    const row = this.db.prepare("SELECT * FROM session_turns WHERE conversation_id = ?").get(cid);
    const ts = nowSec();
    if (!row) {
      this.db
        .prepare(
          "INSERT INTO session_turns (conversation_id, turn_count, last_user_hash, last_ingested_hash, updated_at) VALUES (?, 1, ?, NULL, ?)"
        )
        .run(cid, hash, ts);
      return { isNewUserTurn: true, turnCount: 1, userHash: hash };
    }
    if (row.last_user_hash === hash) {
      return { isNewUserTurn: false, turnCount: row.turn_count, userHash: hash };
    }
    const nextTurn = Number(row.turn_count || 0) + 1;
    this.db
      .prepare("UPDATE session_turns SET turn_count = ?, last_user_hash = ?, updated_at = ? WHERE conversation_id = ?")
      .run(nextTurn, hash, ts, cid);
    return { isNewUserTurn: true, turnCount: nextTurn, userHash: hash };
  }

  // NULL means there has not been an ingest yet. An empty string means
  // the previous digest can no longer establish adjacency. Do not create
  // sessions, store skipped text, or disturb the pre-invocation turn count.
  interruptIngestSequence(conversationId) {
    if (!conversationId || conversationId === "default") return;
    this.assertWritable();
    this.db.prepare(
      "UPDATE session_turns SET last_ingested_hash='' WHERE conversation_id=? " +
      "AND last_ingested_hash IS NOT NULL AND last_ingested_hash<>'' AND updated_at>=?"
    ).run(conversationId, nowSec() - 1800);
  }

  ingestInterrupted(conversationId) {
    if (!conversationId || conversationId === "default") return false;
    return this.db.prepare("SELECT last_ingested_hash FROM session_turns WHERE conversation_id=?")
      .get(conversationId)?.last_ingested_hash === "";
  }

  shouldIngestAndMark(conversationId, userText) {
    this.assertWritable();
    const cid = String(conversationId || "default");
    const hash = sha256Short(String(userText || "").trim());
    const row = this.db.prepare("SELECT last_ingested_hash FROM session_turns WHERE conversation_id = ?").get(cid);
    if (row && row.last_ingested_hash === hash) {
      return { shouldIngest: false, userHash: hash };
    }
    const ts = nowSec();
    if (!row) {
      this.db
        .prepare(
          "INSERT INTO session_turns (conversation_id, turn_count, last_user_hash, last_ingested_hash, updated_at) VALUES (?, 1, ?, ?, ?)"
        )
        .run(cid, hash, hash, ts);
    } else {
      this.db
        .prepare("UPDATE session_turns SET last_ingested_hash = ?, updated_at = ? WHERE conversation_id = ?")
        .run(hash, ts, cid);
    }
    return row?.last_ingested_hash === ""
      ? { shouldIngest: true, userHash: hash, contextGap: true }
      : { shouldIngest: true, userHash: hash };
  }
}
