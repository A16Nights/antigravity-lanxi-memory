import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const ATLAS_FILENAME = "project-atlas.json";
export const ATLAS_VAULT_KEY = "project-atlas-index";
export const ATLAS_VAULT_TITLE = "本机自有项目与常用资源活地图（Local Atlas）";

export const ATLAS_RESOURCE_KINDS = ["resource", "service", "repo", "plugin"];

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".tmp", ".cache", "coverage", ".next", ".venv", "venv", "__pycache__", "target"]);
const MAX_ENTRY_FILES = 6;

const COMMON_ENTRY_FILES = [
  "mcp-server.mjs",
  "lib/engine.mjs",
  "index.mjs",
  "index.js",
  "src/index.ts",
  "plugin.json",
  "package.json",
];

function safeJsonParse(raw, fallback) {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : fallback;
  } catch {
    return fallback;
  }
}

function readJsonFile(p) {
  try {
    return safeJsonParse(fs.readFileSync(p, "utf8"), null);
  } catch {
    return null;
  }
}

export function generateAtlasResourceId(input) {
  const raw = String(input || "").trim();
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (slug) return slug;
  const hash = crypto.createHash("sha1").update(raw).digest("hex").slice(0, 12);
  return `x${hash}`;
}

export const ATLAS_CUSTOM_CATEGORY_PREFIX = "cat_";
const ATLAS_CUSTOM_CATEGORY_ID_RE = /^cat_[a-z0-9][a-z0-9_-]{0,47}$/;
const ATLAS_BUILTIN_KINDS = new Set(ATLAS_RESOURCE_KINDS);

/**
 * 由分类名生成安全、稳定的分类 ID：cat_<slug>；无可用 slug 时用 cat_<sha1 前 8 位>。
 */
export function generateAtlasCategoryId(label) {
  const raw = String(label || "").trim();
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const hash = crypto.createHash("sha1").update(raw).digest("hex").slice(0, 8);
  return slug ? `${ATLAS_CUSTOM_CATEGORY_PREFIX}${slug}` : `${ATLAS_CUSTOM_CATEGORY_PREFIX}${hash}`;
}

export function isSafeAtlasCategoryId(id) {
  return typeof id === "string" && ATLAS_CUSTOM_CATEGORY_ID_RE.test(id);
}

/**
 * 规范化自定义分类列表：[{ id, label }]，去重 id、剔除非法项、label 限长。
 */
export function normalizeCustomCategories(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const c of raw) {
    if (!c || typeof c !== "object") continue;
    const id = typeof c.id === "string" ? c.id.trim() : "";
    const label = typeof c.label === "string" ? c.label.trim() : "";
    if (!id || !label) continue;
    if (!isSafeAtlasCategoryId(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: label.slice(0, 24) });
  }
  return out;
}

function resolveAtlasKind(kind, customCategoryIds) {
  const k = typeof kind === "string" ? kind.trim() : "";
  if (ATLAS_BUILTIN_KINDS.has(k)) return k;
  // 自定义分类：显式登记的分类 id 优先；其次任何安全的 cat_* 字符串（避免分类表暂时缺失时被降级丢失）
  if (customCategoryIds && customCategoryIds.has(k)) return k;
  if (isSafeAtlasCategoryId(k)) return k;
  return "resource";
}

export function normalizeCustomResources(raw, customCategories) {
  if (!Array.isArray(raw)) return [];
  const catIds = new Set(normalizeCustomCategories(customCategories).map((c) => c.id));
  const out = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    if (typeof r.id !== "string" || !r.id.trim()) continue;
    const kind = resolveAtlasKind(r.kind, catIds);
    out.push({
      id: r.id,
      name: typeof r.name === "string" ? r.name : r.id,
      kind,
      path: typeof r.path === "string" ? r.path : "",
      url: typeof r.url === "string" ? r.url : "",
      description: typeof r.description === "string" ? r.description : "",
      keyFiles: Array.isArray(r.keyFiles) ? r.keyFiles.filter((f) => typeof f === "string") : [],
      tags: Array.isArray(r.tags) ? r.tags.filter((t) => typeof t === "string") : [],
      note: typeof r.note === "string" ? r.note : "",
      updatedAt: Number(r.updatedAt) || 0,
      exists: r.exists !== false,
    });
  }
  return out;
}

function emptyState() {
  return {
    version: 2,
    updatedAt: 0,
    roots: [],
    entries: [],
    customResources: [],
    customCategories: [],
    ignoredIds: [],
    vaultNodeId: "",
    stats: { total: 0, plugins: 0, repos: 0, resources: 0, services: 0, drifted: 0, ignored: 0 },
  };
}

/**
 * Extract the `[remote "origin"]` url from a .git/config file body, and strip
 * any embedded credentials (user:pass@ or token@) from the URL.
 */
export function sanitizeGitUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const lines = raw.split(/\r?\n/);
  let inOrigin = false;
  let url = "";
  for (const line of lines) {
    const t = line.trim();
    const section = t.match(/^\[\s*(.+?)\s*(?:"(.+?)")?\s*\]$/);
    if (section) {
      inOrigin = section[1] === "remote" && (section[2] || "") === "origin";
      continue;
    }
    if (inOrigin) {
      const m = t.match(/^url\s*=\s*(.+)$/);
      if (m) {
        url = m[1].trim();
        break;
      }
    }
  }
  if (!url) return "";
  // Strip credentials: scheme://user:pass@host/... -> scheme://host/...
  let cleaned = url.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)(?:[^@/]+)@/, "$1");
  // scp-like with user: git@host:owner/repo -> host:owner/repo? Keep host:owner/repo form for consistency
  cleaned = cleaned.replace(/^[^:/@\s]+@(github\.com|gitlab\.com|bitbucket\.org):/, "$1:");
  return cleaned.trim();
}

function readGitRemote(projectDir) {
  const cfgPath = path.join(projectDir, ".git", "config");
  try {
    return sanitizeGitUrl(fs.readFileSync(cfgPath, "utf8"));
  } catch {
    return "";
  }
}

export function loadAtlasState(dataDir) {
  const p = path.join(dataDir, ATLAS_FILENAME);
  try {
    const parsed = safeJsonParse(fs.readFileSync(p, "utf8"), null);
    if (!parsed || typeof parsed !== "object") return emptyState();
    return {
      version: 2,
      updatedAt: Number(parsed.updatedAt) || 0,
      roots: Array.isArray(parsed.roots) ? parsed.roots.map(String) : [],
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      customCategories: normalizeCustomCategories(parsed.customCategories),
      customResources: normalizeCustomResources(parsed.customResources, parsed.customCategories),
      ignoredIds: Array.isArray(parsed.ignoredIds) ? parsed.ignoredIds.filter((x) => typeof x === "string" && x) : [],
      vaultNodeId: typeof parsed.vaultNodeId === "string" ? parsed.vaultNodeId : "",
      stats: parsed.stats && typeof parsed.stats === "object" ? parsed.stats : emptyState().stats,
    };
  } catch {
    return emptyState();
  }
}

export function saveAtlasState(dataDir, state) {
  const p = path.join(dataDir, ATLAS_FILENAME);
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, p);
  return p;
}

function isProjectDir(dir) {
  const markers = ["plugin.json", "package.json", "pyproject.toml", "Cargo.toml", "go.mod"];
  for (const m of markers) {
    try {
      if (fs.statSync(path.join(dir, m)).isFile()) return true;
    } catch {}
  }
  try {
    if (fs.statSync(path.join(dir, ".git")).exists()) return true;
  } catch {}
  return false;
}

function collectEntryFiles(dir) {
  const out = [];
  for (const rel of COMMON_ENTRY_FILES) {
    try {
      if (fs.statSync(path.join(dir, rel)).isFile()) out.push(rel);
    } catch {}
    if (out.length >= MAX_ENTRY_FILES) return out;
  }
  // sidecars/*/server.mjs
  try {
    const sidecarDir = path.join(dir, "sidecars");
    if (fs.statSync(sidecarDir).isDirectory()) {
      for (const d of fs.readdirSync(sidecarDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const rel = path.join("sidecars", d.name, "server.mjs").replace(/\\/g, "/");
        try {
          if (fs.statSync(path.join(dir, rel)).isFile()) out.push(rel);
        } catch {}
        if (out.length >= MAX_ENTRY_FILES) break;
      }
    }
  } catch {}
  return out.slice(0, MAX_ENTRY_FILES);
}

function buildEntry(dir, kind, extra = {}) {
  const plugin = readJsonFile(path.join(dir, "plugin.json"));
  const pkg = readJsonFile(path.join(dir, "package.json"));
  const dirName = path.basename(dir);
  const pluginId = typeof plugin?.name === "string" && plugin.name.trim() ? plugin.name.trim() : "";
  const name =
    (typeof plugin?.displayName === "string" && plugin.displayName.trim()) ||
    (typeof pkg?.name === "string" && pkg.name.trim()) ||
    dirName;
  const version =
    (typeof plugin?.version === "string" && plugin.version.trim()) ||
    (typeof pkg?.version === "string" && pkg.version.trim()) ||
    "";
  const entry = {
    id: pluginId || dirName,
    kind,
    name,
    version,
    path: dir,
    entryFiles: collectEntryFiles(dir),
    note: "",
    ...extra,
  };
  if (pluginId) entry.pluginId = pluginId;
  const gitRemote = readGitRemote(dir);
  if (gitRemote) entry.gitRemote = gitRemote;
  return entry;
}

export function pathExists(p) {
  if (typeof p !== "string" || !p.trim()) return false;
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
}

export function computeStats(entries, customResources, ignoredIds) {
  const plugins = entries.filter((e) => e.kind === "plugin").length;
  const repos = entries.filter((e) => e.kind === "repo").length;
  const resources = customResources.filter((r) => r.kind === "resource").length;
  const services = customResources.filter((r) => r.kind === "service").length;
  const drifted = entries.filter((e) => e.versionDrift).length;
  return {
    total: entries.length + customResources.length,
    plugins,
    repos,
    resources,
    services,
    drifted,
    ignored: ignoredIds.length,
  };
}

export function scanProjectAtlas({
  dataDir,
  scanRoots = [],
  includeDefaultPlugins = true,
  includeThirdPartyPlugins = false,
  defaultPluginsDir = path.join(os.homedir(), ".gemini", "config", "plugins"),
  existingState = null,
}) {
  const repoCandidates = [];
  const roots = [];
  for (const root of scanRoots) {
    if (typeof root !== "string" || !root.trim()) continue;
    const abs = path.resolve(root.trim());
    roots.push(abs);
    try {
      if (!fs.statSync(abs).isDirectory()) continue;
    } catch {
      continue;
    }
    if (isProjectDir(abs)) {
      repoCandidates.push(abs);
      continue;
    }
    let children = [];
    try {
      children = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const c of children) {
      if (!c.isDirectory() || SKIP_DIRS.has(c.name) || c.name.startsWith(".")) continue;
      const child = path.join(abs, c.name);
      if (isProjectDir(child)) repoCandidates.push(child);
    }
  }

  const installedCandidates = [];
  if (includeDefaultPlugins) {
    try {
      if (fs.statSync(defaultPluginsDir).isDirectory()) {
        for (const c of fs.readdirSync(defaultPluginsDir, { withFileTypes: true })) {
          if (!c.isDirectory() || SKIP_DIRS.has(c.name) || c.name.startsWith(".")) continue;
          const child = path.join(defaultPluginsDir, c.name);
          if (isProjectDir(child)) installedCandidates.push(child);
        }
      }
    } catch {}
  }

  const prevNotes = new Map();
  if (existingState && Array.isArray(existingState.entries)) {
    for (const e of existingState.entries) {
      if (e && typeof e.id === "string" && typeof e.note === "string" && e.note.trim()) {
        prevNotes.set(e.id, e.note);
      }
    }
  }

  const entries = new Map();
  for (const dir of repoCandidates) {
    const e = buildEntry(dir, "plugin");
    entries.set(e.id, e);
  }
  for (const dir of installedCandidates) {
    const e = buildEntry(dir, "plugin");
    const existing = entries.get(e.id);
    if (existing) {
      existing.repoPath = existing.repoPath || existing.path;
      existing.repoVersion = existing.repoVersion || existing.version;
      existing.installedPath = e.path;
      existing.installedVersion = e.version;
      existing.versionDrift = Boolean(
        existing.repoVersion && existing.installedVersion && existing.repoVersion !== existing.installedVersion
      );
      existing.entryFiles = Array.from(new Set([...(existing.entryFiles || []), ...(e.entryFiles || [])])).slice(0, MAX_ENTRY_FILES);
      if (!existing.gitRemote) existing.gitRemote = e.gitRemote || "";
    } else if (includeThirdPartyPlugins) {
      e.installedPath = e.path;
      e.installedVersion = e.version;
      e.versionDrift = false;
      e.thirdParty = true;
      entries.set(e.id, e);
    }
  }

  const ignoredIds = Array.isArray(existingState?.ignoredIds) ? existingState.ignoredIds.filter((x) => typeof x === "string") : [];

  const finalEntries = Array.from(entries.values())
    .filter((e) => !ignoredIds.includes(e.id))
    .map((e) => {
      const note = prevNotes.get(e.id);
      if (note) e.note = note;
      return e;
    })
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "plugin" ? -1 : 1;
      return String(a.name).localeCompare(String(b.name));
    });

  const customCategories = normalizeCustomCategories(existingState?.customCategories);
  const customResources = normalizeCustomResources(existingState?.customResources, customCategories).map((r) => ({
    ...r,
    exists: pathExists(r.path),
  }));

  return {
    version: 2,
    updatedAt: Math.floor(Date.now() / 1000),
    roots,
    entries: finalEntries,
    customResources,
    customCategories,
    ignoredIds,
    vaultNodeId: existingState?.vaultNodeId || "",
    stats: computeStats(finalEntries, customResources, ignoredIds),
  };
}

function esc(s) {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function renderAtlasMarkdown(state) {
  const entries = Array.isArray(state?.entries) ? state.entries : [];
  const customResources = Array.isArray(state?.customResources) ? state.customResources : [];
  const stats = state?.stats || computeStats(entries, customResources, state?.ignoredIds || []);
  const lines = [];
  lines.push(`# ${ATLAS_VAULT_TITLE}`);
  lines.push("");
  lines.push(
    `> 更新时间：${state?.updatedAt ? new Date(state.updatedAt * 1000).toISOString() : "-"} ｜ 共 ${stats.total} 项（插件 ${stats.plugins}，仓库 ${stats.repos}，资源 ${stats.resources}，服务 ${stats.services}，版本漂移 ${stats.drifted}，已隐藏 ${stats.ignored}）`
  );
  lines.push("");
  lines.push("## 一、自有插件与代码项目");
  lines.push("");
  lines.push("| 名称 | ID | 源码仓路径 | 安装目录 | 版本/漂移 | 入口文件 | 备注 |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const e of entries) {
    const repo = e.repoPath || (e.installedPath ? "" : e.path) || "";
    const installed = e.installedPath || "";
    let ver = esc(e.repoVersion || e.version || "");
    if (e.versionDrift) ver += ` ⚠️ 安装版 ${esc(e.installedVersion || "")}`;
    lines.push(
      `| ${esc(e.name)} | ${esc(e.id)} | ${esc(repo)} | ${esc(installed)} | ${ver} | ${esc((e.entryFiles || []).join(", "))} | ${esc(e.note)} |`
    );
  }
  if (entries.length === 0) {
    lines.push("| （暂无自有插件/项目） | | | | | | |");
  }
  lines.push("");
  lines.push("## 二、本机常用目录、资料与服务");
  lines.push("");
  lines.push("| 名称 | 分类 | 路径/地址 | 用途与备注 |");
  lines.push("| --- | --- | --- | --- |");
  const categoryLabels = new Map(
    normalizeCustomCategories(state?.customCategories).map((c) => [c.id, c.label])
  );
  for (const r of customResources) {
    const loc = r.path || r.url || "";
    const flag = r.exists === false ? " ⚠️路径不存在" : "";
    const desc = [r.description, r.note].filter((x) => typeof x === "string" && x.trim()).join("；");
    const tags = (r.tags || []).length ? ` #${r.tags.join(" #")}` : "";
    const kindLabel = categoryLabels.get(r.kind) || r.kind;
    lines.push(`| ${esc(r.name)} | ${esc(kindLabel)}${tags} | ${esc(loc)}${flag} | ${esc(desc)} |`);
  }
  if (customResources.length === 0) {
    lines.push("| （暂无自定义资源） | | | |");
  }
  lines.push("");
  return lines.join("\n");
}

export function syncAtlasToVault(engine, state) {
  const md = renderAtlasMarkdown(state);
  let row = null;
  try {
    if (engine.sqliteStore?.db) {
      row = engine.sqliteStore.db
        .prepare("SELECT * FROM nodes WHERE lifecycle_state = 'active' AND extra_json LIKE ? LIMIT 1")
        .get(`%"${ATLAS_VAULT_KEY}"%`);
    }
  } catch {}
  if (!row && state.vaultNodeId) {
    try {
      const cand = engine.sqliteStore.db.prepare("SELECT * FROM nodes WHERE id = ?").get(state.vaultNodeId);
      if (cand && cand.lifecycle_state === "active") row = cand;
    } catch {}
  }
  if (row) {
    if (row.body.trim() === md.trim()) return { nodeId: row.id, action: "unchanged" };
    engine.updateMemory(row.id, { content: md, extra: { [ATLAS_VAULT_KEY]: true } });
    return { nodeId: row.id, action: "updated" };
  }
  const res = engine.writeMemory({
    layer: "structural",
    title: ATLAS_VAULT_TITLE,
    abstract: "本机自有项目与常用资源的活地图索引（自动扫描生成）",
    content: md,
    importance: 0.8,
    importanceSource: "confirmed",
    confirmedBy: "user",
    protected: true,
    tags: ["project-atlas", "活地图", "项目索引"],
    extra: { [ATLAS_VAULT_KEY]: true },
  });
  return { nodeId: res.id, action: "created" };
}
