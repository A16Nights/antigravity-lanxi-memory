import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const HOME = process.env.USERPROFILE || os.homedir();
export const DEFAULT_DATA_DIR = process.env.LANXI_DATA_DIR || path.join(HOME, ".gemini", "lanxi-memory");

export const VALID_LAYERS = [
  "anchor",
  "self",
  "structural",
  "knowledge",
  "episodic",
  "goals",
  "unresolved",
];
export const PROTECTED_LAYERS = new Set(["anchor", "self", "goals"]);
export const VALID_WRITE_GATES = ["off", "confirm_protect", "strict"];
export const VALID_RECALL_STRICTNESS = ["strict", "balanced", "loose"];
export const VALID_DETAIL_LEVELS = ["l0", "l1", "l2"];
export const VALID_VERIFICATION_STATES = new Set(["verified", "unverified", "doubted"]);
export const EXTRA_META_KEYS = [
  "importance_source",
  "importance_confirmed_by",
  "project",
  "source_ref",
  "rejection_reason",
  "status",
  "priority",
  "progress",
  "deadline",
  "archive_reason",
  "archived_at",
  "imported_from",
  "evidence_files",
  "derived_from",
];

export const DEFAULT_CONFIG = {
  brainName: "蓝汐",
  autoSessionStart: true,
  projectBriefing: true,
  autoRecall: false,
  recallStrictness: "strict",
  autoIngest: true,
  autoOrganize: false,
  autoOrganizeThreshold: 15,
  autoOrganizeArchiveSources: true,
  turnReminderInterval: 10,
  recallWindow: 6,
  recallMaxChars: 1600,
  maxInjectChars: 2800,
  autoRecallMinScore: 0.55,
  autoRecallMaxChars: 1400,
  memoryDisabledPersonas: [],
  externalSources: [],
  decayModel: "power_law",
  halfLifeDays: 7.0,
  autoProtectImportance: 0.7,
  writeGate: "off",
  ai: {
    llmEnabled: false,
    llmBaseUrl: "https://api.openai.com/v1",
    llmModel: "gpt-4o-mini",
    llmApiKey: "",
    embeddingEnabled: false,
    embeddingBaseUrl: "https://api.openai.com/v1",
    embeddingModel: "text-embedding-3-small",
    embeddingApiKey: "",
  },
};

export function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function isSameFsPath(a, b) {
  if (!a || !b) return false;
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  if (process.platform === "win32" || process.platform === "darwin") {
    return ra.toLowerCase() === rb.toLowerCase();
  }
  return ra === rb;
}

export function sanitizeId(raw) {
  const s = String(raw || "")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\.+$/g, "");
  if (!s || s === "." || s === "..") {
    throw new Error("无效的节点 ID");
  }
  return s.slice(0, 140);
}

export function nowSec() {
  return Date.now() / 1000;
}

export function sha256Short(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex").slice(0, 16);
}

export function safeJsonParse(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

export function clampNum(v, min, max) {
  const n = Number(v);
  if (Number.isNaN(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function extractAbstract({ abstract, summary, title, body } = {}, maxChars = 120) {
  const limit = Math.max(24, Math.min(400, Number(maxChars) || 120));
  const explicit = String(abstract ?? summary ?? "").replace(/\s+/g, " ").trim();
  if (explicit) {
    return explicit.length > limit ? explicit.slice(0, limit - 1) + "…" : explicit;
  }

  const cleanMd = String(body || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|#]+)(?:[|#]([^\]]*))?\]\]/g, (_, target, alias) => alias || target)
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/^>\s+/gm, "")
    .replace(/[*_`~]+/g, "");

  const paragraphs = cleanMd
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const firstPara = paragraphs[0] || "";
  const cleanTitle = String(title || "").replace(/\s+/g, " ").trim();
  let picked = firstPara;
  if (!picked) {
    picked = cleanTitle;
  } else if (cleanTitle && picked.length < 16 && !picked.includes(cleanTitle)) {
    picked = `${cleanTitle}：${picked}`;
  }
  if (!picked) return "";
  return picked.length > limit ? picked.slice(0, limit - 1) + "…" : picked;
}

export function tokenizeForFts(text, maxChars = 2000) {
  const input = String(text || "").slice(0, maxChars);
  const tokens = [];
  const wordRe = /[A-Za-z0-9_]+|[\u4e00-\u9fff\u3400-\u4dbf]+/g;
  let m;
  while ((m = wordRe.exec(input)) !== null) {
    const seg = m[0];
    if (/^[A-Za-z0-9_]+$/.test(seg)) {
      tokens.push(seg.toLowerCase());
    } else {
      const chars = Array.from(seg);
      for (let i = 0; i < chars.length; i++) {
        tokens.push(chars[i]);
        if (i + 1 < chars.length) {
          tokens.push(chars[i] + chars[i + 1]);
        }
      }
    }
    if (tokens.length > 1500) break;
  }
  return tokens.join(" ");
}

const QUERY_STOPWORDS_RE =
  /(?:不需要的|不需要|有没有|做一做|看一看|试一试|先试试|主要是|主要|发现|稍微|调查|一下吧|一下|哪些|可能|原因|导致|导致的|试试|先试|然后|或者|以及|如果|因为|所以|但是|不过|其实|已经|现在|刚才|目前|之前|之后|可以|怎么|什么|这个|那个|这些|那些|我们|你们|他们|它们|咱们|自己|这里|那里|需要|认为|觉得|应该|是不是|能不能|要不要|好不好|没有|还是|就是|不是|帮我|给我|看看|好呀|好的|谢谢|只保留|保留|关掉|打开|开启|关闭|设置|独立|按钮|时候|地方|问题|情况|内容|方式|方法|[把被让给在从向往对跟和与或但而且只都也还又再先后就才那这也没不])/g;

export function extractQueryTerms(query, { filterStopwords = false } = {}) {
  let raw = String(query || "").trim();
  if (!raw) return [];
  if (filterStopwords) {
    raw = raw.replace(QUERY_STOPWORDS_RE, " ");
  }
  const terms = [];
  const seen = new Set();
  const wordRe = /[A-Za-z0-9_]+|[\u4e00-\u9fff\u3400-\u4dbf]+/g;
  let m;
  while ((m = wordRe.exec(raw)) !== null) {
    const seg = m[0];
    if (/^[A-Za-z0-9_]+$/.test(seg)) {
      const lower = seg.toLowerCase();
      if (filterStopwords && lower.length < 2) continue;
      if (!seen.has(lower)) {
        seen.add(lower);
        terms.push(lower);
      }
    } else {
      const chars = Array.from(seg);
      if (chars.length === 1) {
        if (filterStopwords) continue;
        if (!seen.has(chars[0])) {
          seen.add(chars[0]);
          terms.push(chars[0]);
        }
      } else {
        for (let i = 0; i + 1 < chars.length; i++) {
          const bg = chars[i] + chars[i + 1];
          if (!seen.has(bg)) {
            seen.add(bg);
            terms.push(bg);
          }
        }
      }
    }
    if (terms.length >= 24) break;
  }
  return terms;
}

export function buildFtsQuery(query, options = {}) {
  const terms = extractQueryTerms(query, options);
  if (terms.length === 0) return "";
  return terms.map((t) => `"${t}"`).join(" OR ");
}

export function parseNodeExtra(node) {
  if (node?.extra && typeof node.extra === "object") return node.extra;
  return safeJsonParse(node?.extra_json, {});
}

export function isHintUnconfirmed(extra) {
  return extra?.importance_source === "hint" && !extra?.importance_confirmed_by;
}

export function isNodeProtected(node, config = DEFAULT_CONFIG) {
  if (!node) return false;
  if (Boolean(node.protected) || PROTECTED_LAYERS.has(node.layer)) {
    return true;
  }
  const extra = parseNodeExtra(node);
  if (isHintUnconfirmed(extra)) {
    return false;
  }
  return Number(node.importance) >= Number(config?.autoProtectImportance ?? 0.7);
}

export function isProjectMatch(item, project) {
  const p = String(project || "").trim();
  if (!p) return false;
  const extra = parseNodeExtra(item);
  if (extra?.project && String(extra.project).trim() === p) return true;
  const tags = Array.isArray(item?.tags) ? item.tags : safeJsonParse(item?.tags_json, []);
  return tags.includes(`项目:${p}`) || tags.includes(p);
}

export function normalizeDerivedFrom(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const id = String(item || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 32) break;
  }
  return out;
}

export function normalizeEvidenceFiles(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const rawPath = typeof item === "string" ? item : item?.path;
    const filePath = String(rawPath || "").trim();
    if (!filePath) continue;
    const dedupKey = process.platform === "win32" ? filePath.toLowerCase() : filePath;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const note = typeof item === "object" && item?.note ? String(item.note).trim().slice(0, 120) : undefined;
    const hasRecordedMtime = typeof item === "object" && Number.isFinite(Number(item?.mtimeMs)) && Number(item.mtimeMs) > 0;
    if (hasRecordedMtime) {
      const entry = { path: filePath, mtimeMs: Math.round(Number(item.mtimeMs)) };
      if (Number.isFinite(Number(item.size)) && Number(item.size) >= 0) entry.size = Number(item.size);
      if (note) entry.note = note;
      out.push(entry);
    } else if (typeof item === "object" && item?.missingAtWrite) {
      const entry = { path: filePath, missingAtWrite: true };
      if (note) entry.note = note;
      out.push(entry);
    } else {
      try {
        const st = fs.statSync(filePath);
        const entry = { path: filePath, mtimeMs: Math.round(st.mtimeMs), size: st.size };
        if (note) entry.note = note;
        out.push(entry);
      } catch {
        const entry = { path: filePath, missingAtWrite: true };
        if (note) entry.note = note;
        out.push(entry);
      }
    }
    if (out.length >= 12) break;
  }
  return out;
}

export function mergeEvidenceFiles(existing = [], incoming = []) {
  return normalizeEvidenceFiles([
    ...(Array.isArray(existing) ? existing : []),
    ...(Array.isArray(incoming) ? incoming : []),
  ]);
}

export function checkEvidenceFreshness(evidenceFiles) {
  if (!Array.isArray(evidenceFiles) || evidenceFiles.length === 0) return null;
  let modifiedCount = 0;
  let deletedCount = 0;
  const staleFiles = [];

  for (const entry of evidenceFiles) {
    const filePath = typeof entry === "string" ? entry : entry?.path;
    if (!filePath) continue;
    const name = path.basename(filePath);
    const note = typeof entry === "object" ? entry.note : undefined;
    try {
      const st = fs.statSync(filePath);
      const currentMtimeMs = Math.round(st.mtimeMs);
      const recordedMtime = typeof entry === "object" ? Number(entry.mtimeMs) : NaN;
      const recordedSize = typeof entry === "object" && entry.size !== undefined ? Number(entry.size) : NaN;
      const mtimeChanged = Number.isFinite(recordedMtime) && recordedMtime > 0 && currentMtimeMs > recordedMtime + 1500;
      const sizeChanged = Number.isFinite(recordedSize) && recordedSize >= 0 && st.size !== recordedSize;
      if (mtimeChanged || sizeChanged) {
        modifiedCount++;
        staleFiles.push({
          path: filePath,
          name,
          status: "modified",
          ...(note ? { note } : {}),
        });
      }
    } catch {
      deletedCount++;
      staleFiles.push({
        path: filePath,
        name,
        status: typeof entry === "object" && entry.missingAtWrite ? "missing" : "deleted",
        ...(note ? { note } : {}),
      });
    }
  }

  return {
    total: evidenceFiles.length,
    staleCount: staleFiles.length,
    modifiedCount,
    deletedCount,
    staleFiles,
  };
}

export function computeRetention(node, config, currentTs = nowSec()) {
  if (isNodeProtected(node, config)) {
    return 1.0;
  }
  const refTs = Number(node.last_access) > 0 ? Number(node.last_access) : Number(node.created_at) || currentTs;
  const ageDays = Math.max(0, (currentTs - refTs) / 86400);
  const halfLife = Math.max(0.5, Number(config.halfLifeDays || 7.0));
  if (config.decayModel === "exponential") {
    return Math.pow(0.5, ageDays / halfLife);
  }
  return 1 / Math.pow(1 + (3 * ageDays) / halfLife, 0.5);
}

export function computeReinforcement(node) {
  return 1 + 0.15 * Math.log1p(Math.max(0, Number(node.access_count || 0)));
}

export function float32ToBuffer(vec) {
  const f32 = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

export function bufferToFloat32(buf) {
  const copy = new Uint8Array(buf).buffer;
  return new Float32Array(copy);
}
