import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import {
  tokenizeForFts,
  extractQueryTerms,
  extractShortCjkTerms,
  buildFtsQuery,
} from "./tokenizer.mjs";
import { resolvePluginDataDir } from "./storage-path.mjs";

export { tokenizeForFts, extractQueryTerms, extractShortCjkTerms, buildFtsQuery };

const HOME = process.env.USERPROFILE || os.homedir();
export const RAW_DEFAULT_DATA_DIR = path.join(HOME, ".gemini", "lanxi-memory");
export function getLanxiDataDir() {
  return resolvePluginDataDir("lanxi-memory", "LANXI_DATA_DIR", RAW_DEFAULT_DATA_DIR);
}
export const DEFAULT_DATA_DIR = getLanxiDataDir();

export const VALID_LAYERS = [
  "anchor",
  "self",
  "structural",
  "knowledge",
  "episodic",
  "goals",
  "unresolved",
  "intimate",
];
export const PROTECTED_LAYERS = new Set(["anchor", "self", "goals"]);
export const VALID_WRITE_GATES = ["off", "confirm_protect", "strict"];
export const VALID_RECALL_STRICTNESS = ["strict", "balanced", "loose"];
export const VALID_DETAIL_LEVELS = ["l0", "l1", "l2"];
export const VALID_ADAPTER_MODES = ["auto", "on", "off"];
export const VALID_VECTOR_BACKENDS = ["js-rerank", "sqlite-vec"];
export const VALID_CONTEXT_BOUNDARY_MODES = ["neutral", "strict"];
export const VALID_VERIFICATION_STATES = new Set(["verified", "unverified", "doubted"]);
// Automatic maintenance must not rewrite a scheduled predecessor or its
// successor, even when the former is still the current answer for recall.
export const MAINTAINABLE_SQL = `lifecycle_state = 'active' AND superseded_by IS NULL
  AND (valid_from IS NULL OR valid_from <= $at) AND (valid_until IS NULL OR valid_until > $at)`;

export const EXTRA_META_KEYS = [
  "importance_source",
  "importance_confirmed_by",
  "project",
  "source_ref",
  "rejection_reason",
  "scheduled_change",
  "status",
  "priority",
  "progress",
  "deadline",
  "archive_reason",
  "archived_at",
  "imported_from",
  "evidence_files",
  "derived_from",
  "derived_marks",
  "user_edited",
  "user_mark",
  "turn_times",
];

export const DEFAULT_CONFIG = {
  brainName: "蓝汐",
  autoSessionStart: true,
  projectBriefing: true,
  autoRecall: false,
  recallStrictness: "strict",
  autoIngest: true,
  autoIngestMaxChars: 0,
  ownerLabel: "",
  captureShortDecisions: false,
  captureShortContext: false,
  autoOrganize: false,
  autoOrganizeThreshold: 15,
  autoOrganizeArchiveSources: true,
  autoOrganizeProjects: [],
  autoKnowledgeAudit: false,
  autoKnowledgeAuditIntervalHours: 24,
  autoKnowledgeAuditMaxClusters: 6,
  autoKnowledgeAuditDryRun: true,
  autoKnowledgeAuditProjects: [],
  turnReminderInterval: 10,
  recallWindow: 6,
  crossSessionPulse: true,
  crossSessionPulseWindowHours: 4,
  crossSessionPulseMaxSessions: 3,
  crossSessionPulseMaxChars: 420,
  recallMaxChars: 1600,
  maxInjectChars: 2800,
  autoRecallMinScore: 0.55,
  autoRecallMaxChars: 1400,
  pollutionGuardEnabled: true,
  contextBoundaryMode: "neutral",
  verbatimProtectionEnabled: true,
  verbatimTags: ["verbatim", "原典", "心事原典"],
  verbatimPatterns: [],
  intimateFeatureEnabled: false,
  intimateGuardEnabled: true,
  intimateTags: ["intimate", "私密原典", "no-organize"],
  intimatePatterns: [],
  verbatimUserLabel: "用户原话（完整保留）",
  verbatimAssistantLabel: "回应原话（完整保留）",
  verbatimTitlePrefix: "原典记录",
  quarantinedSessions: [],
  ingestTemplateFilterEnabled: true,
  ingestIgnoreTemplates: [],
  recallDedupTurns: 4,
  memoryDisabledPersonas: [],
  externalSources: [],
  decayModel: "power_law",
  halfLifeDays: 7.0,
  autoProtectImportance: 0.7,
  writeGate: "off",
  atlasEnabled: true,
  atlasAutoScanOnStart: true,
  atlasIncludeDefaultPlugins: true,
  atlasIncludeThirdPartyPlugins: false,
  atlasSyncToVault: true,
  atlasScanRoots: [],
  vectorBackend: "js-rerank",
  adapters: {
    azureSuite: {
      mode: "auto",
    },
  },
  ai: {
    apiKeyEnv: "",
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

// Keep Unix seconds (including fractions). A modern millisecond value would
// otherwise silently turn a current plan into a date thousands of years away.
export function checkUnixSeconds(value, name) {
  if (!Number.isFinite(value) || value < -62135596800 || value >= 253402300800) {
    throw new Error(name + " 需要有效的 Unix 秒时间戳，不能用毫秒或日期字符串");
  }
}

export function validitySeconds(value, name) {
  if (value == null) return null;
  const seconds = typeof value === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : value;
  checkUnixSeconds(seconds, name);
  return seconds;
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

export function toFiniteNum(v, fallback = null) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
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
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/(?<!\w)([*_])(?=\S)([^*_]*?\S)\1(?!\w)/g, "$2");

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

export function memoryProject(item) {
  const explicit = String(parseNodeExtra(item)?.project || "").trim();
  if (explicit) return explicit;
  const tags = Array.isArray(item?.tags) ? item.tags : safeJsonParse(item?.tags_json, []);
  const label = Array.isArray(tags) && tags.find(t => typeof t === "string" && t.startsWith("项目:"));
  return label ? label.slice(3).trim() : "";
}

export function isProjectMatch(item, project) {
  const p = String(project || "").trim();
  if (!p) return false;
  const extra = parseNodeExtra(item);
  const explicit = String(extra?.project || "").trim();
  if (explicit) return explicit === p;
  const tags = Array.isArray(item?.tags) ? item.tags : safeJsonParse(item?.tags_json, []);
  return Array.isArray(tags) && (tags.includes(`项目:${p}`) || tags.includes(p));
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
