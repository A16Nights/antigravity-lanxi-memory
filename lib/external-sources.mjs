import { menuQuery, planAssist, translationHint } from "./recall-assist.mjs";
import { literalTerm, recallMatcher, recallTerms } from "./tokenizer.mjs";
import { applyDiversitySelection, focusPreview, hasCoverageIntent } from "./retrieval-enhancements.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const EXT_ALLOW = new Set([".md", ".mdx", ".txt"]);
const SKIP_DIRS = new Set([".git", "node_modules", ".obsidian", ".trash", ".backups"]);
const MAX_FILE_BYTES = 512 * 1024;
const MAX_CHUNK_CHARS = 1100;

export function initExternalSourceTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS external_docs (
      doc_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      file_path TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      title TEXT NOT NULL,
      mtime_ms REAL NOT NULL,
      content_hash TEXT NOT NULL,
      chunk_count INTEGER DEFAULT 0,
      updated_at REAL NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ext_docs_source ON external_docs(source_id);

    CREATE TABLE IF NOT EXISTS external_chunks (
      chunk_id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_label TEXT NOT NULL,
      file_path TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      title TEXT NOT NULL,
      heading TEXT NOT NULL,
      body TEXT NOT NULL,
      project TEXT DEFAULT '',
      updated_at REAL NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ext_chunks_doc ON external_chunks(doc_id);
    CREATE INDEX IF NOT EXISTS idx_ext_chunks_source ON external_chunks(source_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS external_chunks_fts USING fts5(
      chunk_id UNINDEXED,
      search_text
    );
  `);
}

function shaShort(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex").slice(0, 16);
}

function walkReadableFiles(rootDir, baseDir = rootDir, out = [], depth = 0) {
  if (depth > 8 || !fs.existsSync(rootDir)) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(rootDir, ent.name);
    if (ent.isDirectory()) {
      walkReadableFiles(full, baseDir, out, depth + 1);
    } else if (ent.isFile() && EXT_ALLOW.has(path.extname(ent.name).toLowerCase())) {
      try {
        const st = fs.statSync(full);
        if (st.size > 0 && st.size <= MAX_FILE_BYTES) {
          out.push({
            filePath: full,
            relPath: path.relative(baseDir, full).replace(/\\/g, "/"),
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {}
    }
  }
  return out;
}

export function chunkMarkdownDocument(rawText, fallbackTitle) {
  const clean = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];

  // Strip YAML frontmatter if present
  const body = clean.replace(/^---\n[\s\S]*?\n---\n*/, "").trim();
  const h1Match = body.match(/^#\s+(.+)$/m);
  const docTitle = (h1Match ? h1Match[1].trim() : fallbackTitle).slice(0, 100);

  const lines = body.split("\n");
  const sections = [];
  let curHeading = docTitle;
  let curLines = [];

  for (const line of lines) {
    const m = line.match(/^#{1,3}\s+(.+)$/);
    if (m) {
      if (curLines.join("\n").trim()) {
        sections.push({ heading: curHeading, text: curLines.join("\n").trim() });
      }
      curHeading = m[1].trim().slice(0, 100);
      curLines = [];
    } else {
      curLines.push(line);
    }
  }
  if (curLines.join("\n").trim()) {
    sections.push({ heading: curHeading, text: curLines.join("\n").trim() });
  }
  if (sections.length === 0) {
    sections.push({ heading: docTitle, text: body });
  }

  const chunks = [];
  const seenHashes = new Set();

  for (const sec of sections) {
    const text = sec.text;
    if (text.length <= MAX_CHUNK_CHARS) {
      const h = shaShort(`${sec.heading}\n${text}`);
      if (!seenHashes.has(h)) {
        seenHashes.add(h);
        chunks.push({ title: docTitle, heading: sec.heading, body: text });
      }
      continue;
    }
    // Split oversized section by paragraphs
    const paras = text.split(/\n{2,}/);
    let buf = "";
    let part = 1;
    for (const p of paras) {
      if (buf && buf.length + p.length + 2 > MAX_CHUNK_CHARS) {
        const h = shaShort(`${sec.heading}\n${buf}`);
        if (!seenHashes.has(h)) {
          seenHashes.add(h);
          chunks.push({ title: docTitle, heading: `${sec.heading} (${part})`, body: buf.trim() });
          part++;
        }
        buf = p.slice(0, MAX_CHUNK_CHARS);
      } else {
        buf = buf ? `${buf}\n\n${p}` : p.slice(0, MAX_CHUNK_CHARS);
      }
    }
    if (buf.trim()) {
      const h = shaShort(`${sec.heading}\n${buf}`);
      if (!seenHashes.has(h)) {
        seenHashes.add(h);
        chunks.push({ title: docTitle, heading: part > 1 ? `${sec.heading} (${part})` : sec.heading, body: buf.trim() });
      }
    }
  }

  return chunks;
}

export function syncExternalSources(engine, { sourceId = null, force = false, tokenizeForFts } = {}) {
  const cfg = engine.loadConfig();
  const sources = Array.isArray(cfg.externalSources) ? cfg.externalSources : [];
  const targets = sourceId ? sources.filter((s) => s.id === sourceId) : sources.filter((s) => s.enabled !== false);

  const db = engine.db;
  const now = Date.now() / 1000;
  const summary = {
    syncedSources: 0,
    filesScanned: 0,
    filesUpdated: 0,
    filesSkipped: 0,
    filesRemoved: 0,
    chunksIndexed: 0,
    errors: [],
  };

  const stmtGetDoc = db.prepare("SELECT * FROM external_docs WHERE doc_id = ?");
  const stmtUpsertDoc = db.prepare(`
    INSERT INTO external_docs (doc_id, source_id, file_path, rel_path, title, mtime_ms, content_hash, chunk_count, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(doc_id) DO UPDATE SET
      file_path = excluded.file_path,
      rel_path = excluded.rel_path,
      title = excluded.title,
      mtime_ms = excluded.mtime_ms,
      content_hash = excluded.content_hash,
      chunk_count = excluded.chunk_count,
      updated_at = excluded.updated_at
  `);
  const stmtDelChunksByDoc = db.prepare("DELETE FROM external_chunks WHERE doc_id = ?");
  const stmtGetChunkIdsByDoc = db.prepare("SELECT chunk_id FROM external_chunks WHERE doc_id = ?");
  const stmtDelFts = db.prepare("DELETE FROM external_chunks_fts WHERE chunk_id = ?");
  const stmtInsertChunk = db.prepare(`
    INSERT INTO external_chunks (chunk_id, doc_id, source_id, source_label, file_path, rel_path, title, heading, body, project, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtInsertFts = db.prepare("INSERT INTO external_chunks_fts (chunk_id, search_text) VALUES (?, ?)");
  const stmtDelDoc = db.prepare("DELETE FROM external_docs WHERE doc_id = ?");

  for (const src of targets) {
    const dir = String(src.path || "").trim();
    if (!dir || !fs.existsSync(dir)) {
      summary.errors.push({ sourceId: src.id, path: dir, error: "目录不存在或不可访问" });
      continue;
    }

    const files = walkReadableFiles(dir);
    summary.syncedSources++;
    summary.filesScanned += files.length;

    const activeDocIds = new Set();
    let srcChunkTotal = 0;

    for (const f of files) {
      const docId = `extdoc_${shaShort(`${src.id}:${f.relPath}`)}`;
      activeDocIds.add(docId);

      const prev = stmtGetDoc.get(docId);
      if (!force && prev && Math.abs(Number(prev.mtime_ms) - f.mtimeMs) < 5) {
        summary.filesSkipped++;
        srcChunkTotal += Number(prev.chunk_count || 0);
        continue;
      }

      let raw = "";
      try {
        raw = fs.readFileSync(f.filePath, "utf8");
      } catch (err) {
        summary.errors.push({ sourceId: src.id, file: f.relPath, error: err.message });
        continue;
      }

      const contentHash = shaShort(raw);
      if (!force && prev && prev.content_hash === contentHash) {
        stmtUpsertDoc.run(docId, src.id, f.filePath, f.relPath, prev.title, f.mtimeMs, contentHash, prev.chunk_count, now);
        summary.filesSkipped++;
        srcChunkTotal += Number(prev.chunk_count || 0);
        continue;
      }

      // Remove old chunks & FTS
      const oldChunks = stmtGetChunkIdsByDoc.all(docId);
      for (const oc of oldChunks) stmtDelFts.run(oc.chunk_id);
      stmtDelChunksByDoc.run(docId);

      const fallbackTitle = path.basename(f.relPath, path.extname(f.relPath));
      const chunks = chunkMarkdownDocument(raw, fallbackTitle);
      const docTitle = chunks[0]?.title || fallbackTitle;
      const srcLabel = src.label || path.basename(dir) || src.id;
      const proj = String(src.project || "").trim();

      chunks.forEach((ch, idx) => {
        const chunkId = `${docId}_c${idx}`;
        stmtInsertChunk.run(
          chunkId,
          docId,
          src.id,
          srcLabel,
          f.filePath,
          f.relPath,
          ch.title,
          ch.heading,
          ch.body,
          proj,
          now
        );
        const ftsText = tokenizeForFts(`${ch.title} ${ch.heading} ${f.relPath} ${ch.body}`);
        stmtInsertFts.run(chunkId, ftsText);
      });

      stmtUpsertDoc.run(docId, src.id, f.filePath, f.relPath, docTitle, f.mtimeMs, contentHash, chunks.length, now);
      summary.filesUpdated++;
      summary.chunksIndexed += chunks.length;
      srcChunkTotal += chunks.length;
    }

    // Remove deleted files
    const existingDocs = db.prepare("SELECT doc_id FROM external_docs WHERE source_id = ?").all(src.id);
    for (const d of existingDocs) {
      if (!activeDocIds.has(d.doc_id)) {
        const oldChunks = stmtGetChunkIdsByDoc.all(d.doc_id);
        for (const oc of oldChunks) stmtDelFts.run(oc.chunk_id);
        stmtDelChunksByDoc.run(d.doc_id);
        stmtDelDoc.run(d.doc_id);
        summary.filesRemoved++;
      }
    }

    src.lastSyncedAt = now;
    src.fileCount = files.length;
    src.chunkCount = srcChunkTotal;
  }

  engine.saveConfig(cfg);
  return summary;
}

export function deleteExternalSourceData(db, sourceId) {
  const chunks = db.prepare("SELECT chunk_id FROM external_chunks WHERE source_id = ?").all(sourceId);
  const stmtDelFts = db.prepare("DELETE FROM external_chunks_fts WHERE chunk_id = ?");
  for (const c of chunks) stmtDelFts.run(c.chunk_id);
  db.prepare("DELETE FROM external_chunks WHERE source_id = ?").run(sourceId);
  db.prepare("DELETE FROM external_docs WHERE source_id = ?").run(sourceId);
}

export function parseChunkId(chunkId) {
  const match = /^(.+)_c(\d+)$/.exec(chunkId);
  if (!match || !Number.isSafeInteger(Number(match[2]))) return null;
  return { docId: match[1], index: Number(match[2]) };
}

function clusterChunks(hits) {
  const documents = new Map();
  const groups = [];
  for (const hit of hits) {
    const parsed = parseChunkId(hit.id);
    if (!parsed || parsed.docId !== hit.doc_id) {
      groups.push([hit]);
      continue;
    }
    hit.chunkRange = [parsed.index, parsed.index];
    if (!documents.has(hit.doc_id)) documents.set(hit.doc_id, []);
    documents.get(hit.doc_id).push(hit);
  }
  for (const chunks of documents.values()) {
    chunks.sort((a, b) => a.chunkRange[0] - b.chunkRange[0]);
    let group;
    for (const hit of chunks) {
      if (!group || hit.chunkRange[0] !== group.at(-1).chunkRange[0] + 1) {
        group = [];
        groups.push(group);
      }
      group.push(hit);
    }
  }
  return groups.map(group => {
    const best = group.reduce((a, b) => b.score > a.score ? b : a);
    const body = [...new Set(group.map(h => h.body))].join("\n\n");
    return {
      ...best, body, seedCount: group.length,
      chunkRange: best.chunkRange ? [group[0].chunkRange[0], group.at(-1).chunkRange[0]] : null,
      preview: body.replace(/\s+/g, " ").trim().slice(0, 220),
    };
  }).sort((a, b) => b.score - a.score);
}

function expandNeighbors(db, selected, win, budget, project) {
  const valid = selected.filter(c => c.doc_id && c.chunkRange);
  const ids = new Set();
  for (const { doc_id, chunkRange: [start, end] } of valid) {
    for (let d = 1; d <= win; d++) {
      if (start >= d) ids.add(`${doc_id}_c${start - d}`);
      ids.add(`${doc_id}_c${end + d}`);
    }
  }
  if (!ids.size) return;
  const rows = db.prepare(`SELECT chunk_id, heading, body FROM external_chunks
    WHERE chunk_id IN (${Array.from(ids, () => "?").join(",")})${project ? " AND project = ?" : ""}`)
    .all(...ids, ...(project ? [project] : []));
  const bodies = new Map(rows.map(row => [row.chunk_id, row.body]));
  for (const cluster of valid) {
    const [start, end] = cluster.chunkRange;
    let body = cluster.body.slice(0, budget);
    let first = start, last = end, added = 0;
    for (let d = 1; d <= win; d++) {
      for (const index of [start - d, end + d]) {
        const available = budget - body.length - 2;
        const neighbor = bodies.get(`${cluster.doc_id}_c${index}`);
        if (!neighbor || available <= 0) continue;
        if (index < start) {
          body = `${neighbor.slice(-available)}\n\n${body}`;
          first = index;
        } else {
          body += `\n\n${neighbor.slice(0, available)}`;
          last = index;
        }
        added++;
      }
    }
    Object.assign(cluster, { expandedBody: body, expandedRange: [first, last], neighborAdded: added });
  }
}

export function searchExternalChunks(db, query, {
  project = "", strictProject = false, literal = false, assist = false, limit = 4, extractQueryTerms, neighborWindow = 0, coverageMode = "auto", maxExpandedChars = 2400,
} = {}) {
  const q = String((assist && !literal ? menuQuery(query) : query) || "").trim();
  if (!q) return [];

  const scope = strictProject ? String(project || "").trim() : "";
  if (strictProject && !scope) return [];
  const terms = literal ? [literalTerm(q)] : recallTerms(q, extractQueryTerms(q, { filterStopwords: true }));
  const ftsQuery = terms.slice(0, 8).map(t => t.fts).join(" OR ");
  // Only fall back to translations for ordinary questions. A manual or an
  // imported conversation must never contribute a personal preference.
  const plan = assist && !literal && !hasCoverageIntent(q) ? planAssist(q) : null;
  const fallback = plan && !plan.personal && plan.groups.length ? plan : null;
  if (!terms.length && !fallback) return [];

  let rows = [], translated = false;
  try {
    if (literal) {
      rows = db.prepare(`SELECT c.*, 0 AS rank FROM external_chunks c
        WHERE (instr(c.body, ?) OR instr(c.title, ?) OR instr(c.heading, ?) OR instr(c.rel_path, ?))
        ${scope ? " AND c.project = ?" : ""} ORDER BY c.chunk_id LIMIT ?`)
        .all(q, q, q, q, ...(scope ? [scope] : []), Math.max(limit * 5, 24));
    } else {
      const lookup = db.prepare(`SELECT c.*, bm25(external_chunks_fts) AS rank
        FROM external_chunks_fts f JOIN external_chunks c ON c.chunk_id = f.chunk_id
        WHERE external_chunks_fts MATCH ?${scope ? " AND c.project = ?" : ""}
        ORDER BY rank LIMIT ?`);
      const args = [...(scope ? [scope] : []), Math.max(limit * 5, 24)];
      if (ftsQuery) rows = lookup.all(ftsQuery, ...args);
      if (!rows.length && fallback) {
        translated = true;
        rows = lookup.all(fallback.match, ...args);
      }
    }
  } catch {
    return [];
  }

  const projLower = String(project || "").trim().toLowerCase();
  const scored = rows.map((r) => {
    const hint = translated ? translationHint(r, fallback) : null;
    if (translated && !hint) return null;
    const hay = recallMatcher(`${r.title} ${r.heading} ${r.rel_path} ${r.body}`);
    let matched = literal ? 1 : 0;
    if (!literal && !translated) for (const t of terms) {
      if (hay.has(t)) matched++;
    }
    const coverage = translated ? 0 : matched / terms.length;
    let score = hint ? 0.75 * hint.weight : Math.min(1, coverage * 0.85 + Math.max(0, 1 / (1 + Math.abs(Number(r.rank || 0)))) * 0.15);
    if (projLower && String(r.project || "").toLowerCase() === projLower) {
      score = Math.min(1, score + 0.12);
    }
    return {
      id: r.chunk_id,
      doc_id: r.doc_id,
      heading: r.heading,
      layer: "external",
      ...(hint ? { recallHint: hint.hint } : {}),
      ...(literal ? { literalField: r.body.includes(q) ? "body" : r.title.includes(q) ? "title"
        : r.heading?.includes(q) ? "heading" : "rel_path" } : {}),
      source_id: r.source_id,
      source_label: r.source_label,
      file_path: r.file_path,
      rel_path: r.rel_path,
      title: `${r.title} · ${r.heading}`,
      preview: String(r.body || "").replace(/\s+/g, " ").trim().slice(0, 220),
      body: r.body,
      project: r.project || "",
      termCoverage: Number(coverage.toFixed(3)),
      score: Number(score.toFixed(3)),
    };
  });

  const clusters = clusterChunks(scored.filter(s => s && s.score >= 0.45));
  const resolvedCoverage = coverageMode === "auto"
    ? (hasCoverageIntent(q) ? "diverse" : "relevance")
    : (coverageMode === "document_coverage" ? "diverse" : coverageMode);
  const selected = applyDiversitySelection(clusters, {
    limit, keyFn: c => c.doc_id || c.rel_path || c.id, mode: resolvedCoverage,
  });
  const win = Math.max(0, Math.min(2, Math.floor(Number(neighborWindow) || 0)));
  for (const hit of selected) {
    const focus = hit.recallHint?.terms.map(term => ({ term, forms: [term] })) || terms;
    focusPreview(hit, focus, 220);
  }
  if (win) expandNeighbors(db, selected, win, Math.max(0, Math.floor(Number(maxExpandedChars) || 0)), scope);
  return selected;
}
