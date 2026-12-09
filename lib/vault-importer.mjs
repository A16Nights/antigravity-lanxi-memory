import fs from "node:fs";
import path from "node:path";
import {
  PROTECTED_LAYERS,
  sanitizeId,
  nowSec,
  sha256Short,
  clampNum,
  extractAbstract,
} from "./engine-utils.mjs";
import {
  parseFrontmatter,
  extractTitle,
  extractWikiLinks,
} from "./store-markdown.mjs";

const SKIP_DIRS = new Set([
  "trash",
  "rejected",
  ".obsidian",
  ".git",
  "node_modules",
  "_protected_history",
  "_node_locks",
  "_evolution",
  "_index_log",
]);

const LAYER_ALIASES = {
  anchor: "anchor",
  self: "self",
  structural: "structural",
  knowledge: "knowledge",
  episodic: "episodic",
  contextual: "episodic",
  goals: "goals",
  unresolved: "unresolved",
  intimate: "intimate",
};

export function importFromVault(
  sourceDir,
  { sqliteStore, getConfig, persistNodeToDisk, upsertFtsForNode, markIndexFresh }
) {
  const start = Date.now();
  const src = String(sourceDir || "").trim();
  if (!src || !fs.existsSync(src)) throw new Error(`未找到待导入的目录: ${src}`);

  let indexNodes = {};
  const indexPath = path.join(src, "_index.json");
  if (fs.existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
      if (parsed?.nodes && typeof parsed.nodes === "object") indexNodes = parsed.nodes;
    } catch {}
  }

  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith("_")) walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        files.push(full);
      }
    }
  };
  walk(src);

  const cfg = getConfig();
  const existingIds = new Set(sqliteStore.db.prepare("SELECT id FROM nodes").all().map((r) => r.id));
  let imported = 0;
  let skipped = 0;
  let errors = 0;
  const byLayer = {};
  const pendingEdges = [];
  const writtenFiles = [];

  try {
    sqliteStore.runInImmediateTransaction(() => {
      for (const fullPath of files) {
        let writtenPath = "";
        try {
          const rel = path.relative(src, fullPath);
          const topSeg = rel.split(/[\\/]/)[0]?.toLowerCase() || "";
          const { meta, body } = parseFrontmatter(fs.readFileSync(fullPath, "utf8"));
          if (!body && Object.keys(meta).length === 0) {
            skipped++;
            continue;
          }

          const rawId = meta.id ? String(meta.id) : path.basename(fullPath, ".md");
          const id = sanitizeId(rawId);
          if (existingIds.has(id)) {
            skipped++;
            continue;
          }

          const merged = { ...(indexNodes[rawId] || indexNodes[id] || {}), ...meta };
          const dstLayer = LAYER_ALIASES[String(merged.layer || topSeg || "knowledge").toLowerCase()] || "knowledge";

          const ts = nowSec();
          const createdAt = Number(merged.created_at) || ts;
          const importance = clampNum(merged.importance ?? (PROTECTED_LAYERS.has(dstLayer) ? 0.85 : 0.5), 0, 1);
          const isProtected =
            Boolean(merged.protected) ||
            importance >= Number(cfg.autoProtectImportance ?? 0.7) ||
            PROTECTED_LAYERS.has(dstLayer);
          const title = extractTitle(merged, body, id);

          const edgeObjs = [];
          const nodePendingEdges = [];
          for (const wl of extractWikiLinks(body)) {
            edgeObjs.push({ target: wl, relation: "wiki_link", weight: 0.9 });
            nodePendingEdges.push([id, wl, "wiki_link", 0.9, createdAt]);
          }
          if (Array.isArray(merged.edges)) {
            for (const e of merged.edges) {
              const target = typeof e === "string" ? e : (e?.target || e?.to || e?.id);
              if (target) {
                const relType = typeof e === "object" && e?.relation ? String(e.relation) : "related_to";
                const rawW = Number(e?.weight ?? 1.0);
                const weight = clampNum(Number.isFinite(rawW) ? rawW : 1.0, 0, 10);
                edgeObjs.push({ target: String(target), relation: relType, weight });
                nodePendingEdges.push([id, String(target), relType, weight, createdAt]);
              }
            }
          }

          const node = {
            id,
            layer: dstLayer,
            title,
            abstract: extractAbstract({ abstract: merged.abstract, summary: merged.summary, title, body: body || title }),
            body: body || title,
            tags_json: JSON.stringify(Array.isArray(merged.tags) ? merged.tags.map(String) : []),
            aliases_json: JSON.stringify(Array.isArray(merged.aliases) ? merged.aliases.map(String) : []),
            importance,
            protected: isProtected ? 1 : 0,
            confidence: clampNum(merged.confidence ?? 0.65, 0, 1),
            lifecycle_state: merged.lifecycle_state === "archived" ? "archived" : "active",
            verification_state: String(merged.verification_state || "unverified"),
            access_count: Number(merged.access_count || 0),
            last_access: Number(merged.last_access) || 0,
            created_at: createdAt,
            updated_at: ts,
            valid_from: merged.valid_from ?? null,
            valid_until: merged.valid_until ?? null,
            session_id: merged.session ? String(merged.session) : null,
            role: merged.role ? String(merged.role) : "user",
            source: "vault-import",
            file_path: "",
            content_hash: sha256Short(`${dstLayer}\n${body || title}`),
            extra_json: JSON.stringify({ imported_from: rel }),
          };

          writtenPath = persistNodeToDisk(node, edgeObjs);
          node.file_path = writtenPath;
          sqliteStore.db.exec("SAVEPOINT import_node");
          try {
            sqliteStore.stmtUpsertNode.run(
              node.id, node.layer, node.title, node.abstract, node.body, node.tags_json, node.aliases_json,
              node.importance, node.protected, node.confidence, node.lifecycle_state,
              node.verification_state, node.access_count, node.last_access,
              node.created_at, node.updated_at, node.valid_from, node.valid_until, node.superseded_by ?? null,
              node.session_id, node.role, node.source, node.file_path, node.content_hash, node.extra_json
            );
            if (node.lifecycle_state === "active") upsertFtsForNode(node);
            sqliteStore.db.exec("RELEASE SAVEPOINT import_node");
          } catch (innerErr) {
            try {
              sqliteStore.db.exec("ROLLBACK TO SAVEPOINT import_node; RELEASE SAVEPOINT import_node");
            } catch {}
            throw innerErr;
          }
          writtenFiles.push(writtenPath);
          pendingEdges.push(...nodePendingEdges);
          existingIds.add(id);
          imported++;
          byLayer[dstLayer] = (byLayer[dstLayer] || 0) + 1;
        } catch {
          if (writtenPath && fs.existsSync(writtenPath)) {
            try { fs.unlinkSync(writtenPath); } catch {}
          }
          errors++;
        }
      }

      for (const [srcId, dstId, relType, weight, ts] of pendingEdges) {
        sqliteStore.stmtUpsertEdge.run(srcId, dstId, relType, weight, ts);
      }
      sqliteStore.logAudit("import_vault", null, { imported, skipped, errors, byLayer });
    });
  } catch (err) {
    for (const fp of writtenFiles) {
      try {
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {}
    }
    throw err;
  }

  markIndexFresh();
  return { imported, skipped, errors, byLayer, elapsedMs: Date.now() - start };
}
