import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import { isIntimateProtectedRow } from "../lib/intimate-guard.mjs";
import { isSessionQuarantined } from "../lib/pollution-guard.mjs";
import { formatStableSessionBlock } from "../lib/kv-inject.mjs";
import { resolvePluginDataDir } from "../lib/storage-path.mjs";

const DATA_DIR = resolvePluginDataDir(
  "lanxi-memory",
  "LANXI_DATA_DIR",
  path.join(os.homedir(), ".gemini", "lanxi-memory")
);
const SEEN_FILE = path.join(DATA_DIR, "session-start-seen.json");
const MAX_SEEN_ENTRIES = 200;

function hasSessionStartedBefore(convId) {
  if (!convId || convId === "default") return false;
  try {
    if (!fs.existsSync(SEEN_FILE)) return false;
    const data = JSON.parse(fs.readFileSync(SEEN_FILE, "utf8"));
    return Boolean(data && typeof data === "object" && data[convId]);
  } catch {
    return false;
  }
}

function markSessionStarted(convId) {
  if (!convId || convId === "default") return;
  try {
    let data = {};
    if (fs.existsSync(SEEN_FILE)) {
      try { data = JSON.parse(fs.readFileSync(SEEN_FILE, "utf8")) || {}; } catch { data = {}; }
    }
    data[convId] = Date.now();
    const entries = Object.entries(data).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, MAX_SEEN_ENTRIES);
    const trimmed = Object.fromEntries(entries);
    fs.mkdirSync(path.dirname(SEEN_FILE), { recursive: true });
    const tmp = `${SEEN_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(trimmed), "utf8");
    fs.renameSync(tmp, SEEN_FILE);
  } catch {
    // fail-open
  }
}

function extractProjectName(input) {
  const raw = (Array.isArray(input?.workspacePaths) && input.workspacePaths[0]) || input?.cwd || "";
  const trimmed = String(raw || "").trim().replace(/[\\/]+$/, "");
  if (!trimmed || /^[A-Za-z]:$/.test(trimmed)) return "";
  const base = path.basename(trimmed);
  return base.length >= 2 ? base : "";
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

function main(input = {}) {
  const convId = String(input?.conversationId || input?.conversation_id || "").trim();
  const initSteps = Number(input?.initialNumSteps ?? input?.initial_num_steps ?? 0);
  // Antigravity 2.35.1+ 重启/更新后自动恢复进行中会话时，避免重复注入整段开场简报
  if ((Number.isFinite(initSteps) && initSteps > 0) || hasSessionStartedBefore(convId)) {
    return {};
  }

  const engine = new LanxiEngine();
  try {
    const cfg = engine.loadConfig();
    if (cfg.autoSessionStart === false) return {};

    // Lightweight mtime-based incremental sync for enabled external knowledge sources
    try {
      if (Array.isArray(cfg.externalSources) && cfg.externalSources.some((s) => s && s.enabled !== false)) {
        engine.syncExternalSources({ force: false });
      }
    } catch {}

    // Project Atlas 轻量静默保鲜：距上次扫描超过 10 分钟则后台刷新，绝不阻塞
    try {
      if (cfg.atlasEnabled !== false && cfg.atlasAutoScanOnStart !== false) {
        const atlas = engine.getProjectAtlas();
        const stale = Math.floor(Date.now() / 1000) - (Number(atlas.state?.updatedAt) || 0) > 600;
        const hasRoots = (atlas.config.scanRoots || []).length > 0;
        const hasPluginsDir = fs.existsSync(path.join(os.homedir(), ".gemini", "config", "plugins"));
        if (stale && (hasRoots || (atlas.config.includeDefaultPlugins && hasPluginsDir))) {
          engine.refreshProjectAtlas();
        }
      }
    } catch {}

    const overview = engine.getOverview();
    const project = extractProjectName(input);
    const eligible = row => !isIntimateProtectedRow(row, cfg) && !isSessionQuarantined(row.session_id, cfg.quarantinedSessions);
    const identityRows = engine.recall({
      query: "",
      layers: ["anchor", "self"],
      limit: 12,
      touch: false,
      detailLevel: "l2",
    }).filter(eligible);
    const now = Date.now() / 1000;
    const goals = engine.listGoals().filter(g => eligible(g) && (g.extra?.status || "active") === "active" &&
      (g.valid_from == null || g.valid_from <= now) && (g.valid_until == null || g.valid_until > now) &&
      (!g.superseded_by || g.valid_until > now)).slice(0, 3);
    const briefing =
      cfg.projectBriefing !== false && project
        ? engine.buildProjectBriefing(project, { maxChars: 850 })
        : null;

    if (
      overview.totalNodes === 0 &&
      identityRows.length === 0 &&
      goals.length === 0 &&
      (!briefing || briefing.nodeCount === 0)
    ) {
      return {};
    }

    const message = formatStableSessionBlock({
      overview,
      briefing,
      identityRows,
      goals,
      boundaryMode: cfg.contextBoundaryMode || "neutral",
    });

    markSessionStarted(convId);
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: message,
          },
        },
      ],
    };
  } finally {
    engine.close();
  }
}

try {
  const raw = await readStdin();
  const input = raw ? JSON.parse(raw) : {};
  const out = main(input);
  process.stdout.write(JSON.stringify(out) + "\n");
} catch {
  process.stdout.write("{}\n");
}
