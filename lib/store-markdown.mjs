import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  VALID_LAYERS,
  ensureDir,
  sanitizeId,
  nowSec,
  safeJsonParse,
} from "./engine-utils.mjs";

export function parseFrontmatter(raw) {
  const text = String(raw || "");
  if (!text.startsWith("---")) {
    return { meta: {}, body: text.trim() };
  }
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: text.trim() };
  }
  const fmBlock = match[1];
  const body = match[2].trim();
  const meta = {};
  for (const line of fmBlock.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    let valStr = trimmed.slice(colonIdx + 1).trim();
    if (!key) continue;
    if (valStr === "") {
      meta[key] = "";
      continue;
    }
    if (valStr === "null" || valStr === "~") {
      meta[key] = null;
      continue;
    }
    try {
      meta[key] = JSON.parse(valStr);
    } catch {
      if (
        (valStr.startsWith("'") && valStr.endsWith("'")) ||
        (valStr.startsWith('"') && valStr.endsWith('"'))
      ) {
        valStr = valStr.slice(1, -1);
      }
      meta[key] = valStr;
    }
  }
  return { meta, body };
}

export function serializeFrontmatter(meta, body) {
  const orderedKeys = Object.keys(meta).filter((k) => meta[k] !== undefined);
  const lines = ["---"];
  for (const k of orderedKeys) {
    lines.push(`${k}: ${JSON.stringify(meta[k])}`);
  }
  lines.push("---", "", String(body || "").trim(), "");
  return lines.join("\n");
}

export function extractTitle(meta, body, fallbackId) {
  if (meta.title && String(meta.title).trim()) return String(meta.title).trim().slice(0, 120);
  for (const l of String(body || "").split(/\r?\n/)) {
    const t = l.trim();
    if (!t) continue;
    if (t.startsWith("#")) return t.replace(/^#+\s*/, "").trim().slice(0, 120);
    return t.slice(0, 100);
  }
  return fallbackId;
}

export function extractWikiLinks(body) {
  const links = [];
  const re = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(String(body || ""))) !== null) {
    const target = m[1].trim();
    if (target) links.push(target);
  }
  return [...new Set(links)];
}

export class MarkdownStore {
  constructor(vaultDir) {
    this.vaultDir = vaultDir;
    this._lastBakStamp = 0;
    this._bakSeq = 0;
  }

  get backupsDir() {
    return path.join(this.vaultDir, ".backups");
  }

  ensureDirs() {
    ensureDir(this.vaultDir);
    for (const sub of [...VALID_LAYERS, "archive", ".backups"]) {
      ensureDir(path.join(this.vaultDir, sub));
    }
  }

  nodeFilePath(layer, id) {
    const safeLayer = layer === "archive" || VALID_LAYERS.includes(layer) ? layer : "knowledge";
    return path.join(this.vaultDir, safeLayer, `${sanitizeId(id)}.md`);
  }

  writeFileAtomic(filePath, content) {
    ensureDir(path.dirname(filePath));
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(2).toString("hex")}`;
    try {
      fs.writeFileSync(tmpPath, content, "utf8");
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      throw err;
    }
  }

  persistNodeToDisk(node, extraEdges = [], { pruneDuplicates = true } = {}) {
    const targetDir = node.lifecycle_state === "archived" ? "archive" : node.layer;
    const filePath = this.nodeFilePath(targetDir, node.id);
    ensureDir(path.dirname(filePath));
    const extra = safeJsonParse(node.extra_json, {});
    const meta = {
      id: node.id,
      layer: node.layer,
      title: node.title,
      abstract: node.abstract || "",
      tags: safeJsonParse(node.tags_json, []),
      aliases: safeJsonParse(node.aliases_json, []),
      importance: Number(node.importance),
      protected: Boolean(node.protected),
      confidence: Number(node.confidence),
      lifecycle_state: node.lifecycle_state,
      verification_state: node.verification_state,
      access_count: Number(node.access_count),
      last_access: Number(node.last_access),
      created_at: Number(node.created_at),
      updated_at: Number(node.updated_at),
      valid_from: node.valid_from ?? null,
      valid_until: node.valid_until ?? null,
      superseded_by: node.superseded_by ?? null,
      session: node.session_id || null,
      role: node.role || "assistant",
      source: node.source || "lanxi-memory",
      edges: extraEdges,
      ...extra,
    };
    this.writeFileAtomic(filePath, serializeFrontmatter(meta, node.body));
    if (pruneDuplicates) {
      this.pruneDuplicateNodeFiles(node.id, filePath);
    }
    return filePath;
  }

  pruneDuplicateNodeFiles(id, keepFilePath = null, { backup = false } = {}) {
    const safeId = sanitizeId(id);
    const keepNorm = keepFilePath ? path.resolve(keepFilePath).toLowerCase() : "";
    let removed = 0;
    for (const dirName of [...VALID_LAYERS, "archive"]) {
      const candidate = this.nodeFilePath(dirName, safeId);
      if (keepNorm && path.resolve(candidate).toLowerCase() === keepNorm) continue;
      if (!fs.existsSync(candidate)) continue;
      try {
        if (backup) {
          ensureDir(this.backupsDir);
          const bakPath = path.join(this.backupsDir, `${safeId}.dedup-${dirName}-${Date.now()}.md`);
          fs.copyFileSync(candidate, bakPath);
        }
        fs.unlinkSync(candidate);
        removed++;
      } catch {}
    }
    return removed;
  }

  removeNodeBackups(id) {
    try {
      if (!fs.existsSync(this.backupsDir)) return;
      const prefix = `${sanitizeId(id)}.`;
      for (const f of fs.readdirSync(this.backupsDir)) {
        if (f.startsWith(prefix) && f.endsWith(".bak.md")) {
          try {
            fs.unlinkSync(path.join(this.backupsDir, f));
          } catch {}
        }
      }
    } catch {}
  }

  createNodeBackup(row) {
    try {
      if (!row?.id || !row.file_path || !fs.existsSync(row.file_path)) return null;
      ensureDir(this.backupsDir);
      const safeId = sanitizeId(row.id);
      const stamp = Math.max(Date.now(), this._lastBakStamp);
      if (stamp === this._lastBakStamp) {
        this._bakSeq++;
      } else {
        this._lastBakStamp = stamp;
        this._bakSeq = 0;
      }
      const bakName = `${safeId}.${stamp}-${String(this._bakSeq).padStart(3, "0")}.bak.md`;
      const bakPath = path.join(this.backupsDir, bakName);
      fs.copyFileSync(row.file_path, bakPath);

      const prefix = `${safeId}.`;
      const all = fs
        .readdirSync(this.backupsDir)
        .filter((f) => f.startsWith(prefix) && f.endsWith(".bak.md"))
        .sort();
      while (all.length > 5) {
        const oldest = all.shift();
        try {
          fs.unlinkSync(path.join(this.backupsDir, oldest));
        } catch {}
      }
      return bakName;
    } catch {
      return null;
    }
  }

  listBackups(id) {
    try {
      if (!id || !fs.existsSync(this.backupsDir)) return [];
      const safeId = sanitizeId(id);
      const prefix = `${safeId}.`;
      return fs
        .readdirSync(this.backupsDir)
        .filter((f) => f.startsWith(prefix) && f.endsWith(".bak.md"))
        .sort()
        .reverse()
        .map((file) => {
          const full = path.join(this.backupsDir, file);
          let size = 0;
          let mtimeMs = 0;
          try {
            const st = fs.statSync(full);
            size = st.size;
            mtimeMs = st.mtimeMs;
          } catch {}
          return { file, size, mtimeMs };
        });
    } catch {
      return [];
    }
  }

  scanVaultStats(baselineMs) {
    let diskFileCount = 0;
    let staleFilesCount = 0;
    let maxDiskMtimeMs = 0;
    for (const dirName of [...VALID_LAYERS, "archive"]) {
      const fullDir = path.join(this.vaultDir, dirName);
      if (!fs.existsSync(fullDir)) continue;
      let entries;
      try {
        entries = fs.readdirSync(fullDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isFile() || !ent.name.endsWith(".md")) continue;
        diskFileCount++;
        try {
          const st = fs.statSync(path.join(fullDir, ent.name));
          if (st.mtimeMs > maxDiskMtimeMs) maxDiskMtimeMs = st.mtimeMs;
          if (st.mtimeMs > baselineMs + 2000) {
            staleFilesCount++;
          }
        } catch {}
      }
    }
    return { diskFileCount, staleFilesCount, maxDiskMtimeMs };
  }

  scanVaultForRebuild() {
    const candidatesById = new Map();
    const duplicatePaths = [];
    let maxMtimeMs = 0;

    for (const dirName of [...VALID_LAYERS, "archive"]) {
      const fullDir = path.join(this.vaultDir, dirName);
      if (!fs.existsSync(fullDir)) continue;
      for (const f of fs.readdirSync(fullDir).filter((x) => x.endsWith(".md"))) {
        const filePath = path.join(fullDir, f);
        let mtimeMs = 0;
        try {
          const st = fs.statSync(filePath);
          mtimeMs = st.mtimeMs;
          if (mtimeMs > maxMtimeMs) maxMtimeMs = mtimeMs;
        } catch {}
        const raw = fs.readFileSync(filePath, "utf8");
        const { meta, body } = parseFrontmatter(raw);
        const id = meta.id ? sanitizeId(meta.id) : sanitizeId(f.slice(0, -3));
        const layer = dirName === "archive" ? (VALID_LAYERS.includes(meta.layer) ? meta.layer : "episodic") : dirName;
        const lifecycle = dirName === "archive" ? "archived" : (meta.lifecycle_state || "active");
        const updatedAt = Number(meta.updated_at) || Number(meta.created_at) || Math.floor(mtimeMs / 1000) || nowSec();
        const entry = { dirName, filePath, mtimeMs, meta, body, id, layer, lifecycle, updatedAt };

        const prev = candidatesById.get(id);
        if (!prev) {
          candidatesById.set(id, entry);
        } else {
          const preferNew =
            (entry.dirName === "archive" && prev.dirName !== "archive") ||
            (entry.dirName === prev.dirName && entry.updatedAt >= prev.updatedAt) ||
            (entry.dirName !== "archive" &&
              prev.dirName !== "archive" &&
              (entry.updatedAt > prev.updatedAt ||
                (entry.updatedAt === prev.updatedAt && entry.mtimeMs >= prev.mtimeMs)));
          if (preferNew) {
            duplicatePaths.push({ id, dirName: prev.dirName, filePath: prev.filePath });
            candidatesById.set(id, entry);
          } else {
            duplicatePaths.push({ id, dirName: entry.dirName, filePath: entry.filePath });
          }
        }
      }
    }

    let deduped = 0;
    if (duplicatePaths.length > 0) {
      ensureDir(this.backupsDir);
      for (const dup of duplicatePaths) {
        try {
          if (fs.existsSync(dup.filePath)) {
            const bakPath = path.join(this.backupsDir, `${sanitizeId(dup.id)}.dedup-${dup.dirName}-${Date.now()}.md`);
            fs.copyFileSync(dup.filePath, bakPath);
            fs.unlinkSync(dup.filePath);
            deduped++;
          }
        } catch {}
      }
    }

    return { candidatesById, deduped, maxMtimeMs };
  }
}
