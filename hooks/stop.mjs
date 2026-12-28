import { captureShortDecision, resolveOwnerLabel } from "../lib/user-trail.mjs";
import { recordSessionPulse } from "../lib/cross-session-pulse.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { resolveAiCredentials } from "../lib/ai-client.mjs";
import { nowSec } from "../lib/engine-utils.mjs";
import { countPendingEpisodic } from "../lib/organizer.mjs";
import {
  detectPollution,
  isSessionQuarantined,
  matchesIgnoreTemplate,
  sanitizeIngestSnippet,
} from "../lib/pollution-guard.mjs";
import { detectIntimateContent } from "../lib/intimate-guard.mjs";
import {
  COOLDOWN_MS,
  STALE_LOCK_MS,
  isInOrganizeCooldown,
  isPidAlive,
} from "./auto-organize-worker.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function isOrganizeLockActive(dataDir) {
  const lockPath = path.join(dataDir, ".auto-organize.lock");
  if (!fs.existsSync(lockPath)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    const age = Date.now() - Number(meta.ts || 0);
    return isPidAlive(meta.pid) && age < STALE_LOCK_MS;
  } catch {
    return false;
  }
}

function maybeSpawnAutoOrganize(engine, cfg) {
  try {
    if (!cfg.autoOrganize || !cfg.ai?.llmEnabled) return false;
    const hasKey = Boolean(resolveAiCredentials(cfg.ai).llmApiKey);
    if (!hasKey) return false;

    const statePath = path.join(engine.dataDir, "organize-state.json");
    if (isInOrganizeCooldown(statePath, { cooldownMs: COOLDOWN_MS })) return false;
    if (isOrganizeLockActive(engine.dataDir)) return false;

    const projects = Array.isArray(cfg.autoOrganizeProjects) && cfg.autoOrganizeProjects.length > 0
      ? cfg.autoOrganizeProjects
      : null;
    const threshold = Math.max(4, Number(cfg.autoOrganizeThreshold || 15));
    const pending = countPendingEpisodic(engine, { projects });
    if (pending < threshold) return false;

    const workerPath = path.join(__dirname, "auto-organize-worker.mjs");
    if (!fs.existsSync(workerPath)) return false;

    const child = spawn(process.execPath, [workerPath], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: process.env,
    });
    child.unref();
    return true;
  } catch {
    // fail-open: never block Stop hook
    return false;
  }
}

function maybeSpawnAutoKnowledgeAudit(engine, cfg) {
  try {
    if (!cfg.autoKnowledgeAudit || !cfg.ai?.llmEnabled) return false;
    const hasKey = Boolean(resolveAiCredentials(cfg.ai).llmApiKey);
    if (!hasKey) return false;

    const statePath = path.join(engine.dataDir, "audit-state.json");
    const intervalMs = Math.max(1, Number(cfg.autoKnowledgeAuditIntervalHours || 24)) * 3600 * 1000;
    if (isInOrganizeCooldown(statePath, { cooldownMs: intervalMs })) return false;
    if (isOrganizeLockActive(engine.dataDir)) return false;

    const workerPath = path.join(__dirname, "auto-organize-worker.mjs");
    if (!fs.existsSync(workerPath)) return false;

    const child = spawn(process.execPath, [workerPath, "--task=audit"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: process.env,
    });
    child.unref();
    return true;
  } catch {
    return false;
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

const TRIVIAL_RE = /^(好的|好呀|谢谢|感谢|收到|明白|ok|okay|yes|no|嗯+|哈哈+|辛苦了|没问题|可以)[!！。.~～\s]*$/i;

function redactSecrets(text) {
  return String(text || "")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[A-Za-z0-9_-]{16,})\b/g, "[REDACTED_KEY]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, "Bearer [REDACTED_TOKEN]");
}

function formatCleanIngestText(rawText, maxChars = 0) {
  const cleaned = String(rawText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (/^at\s+(?:async\s+)?[\w$.<>]+\s+\([^)]+:\d+:\d+\)/.test(t)) return false;
      if (/^FullyQualifiedErrorId\s*:/i.test(t)) return false;
      if (/^CategoryInfo\s*:/i.test(t)) return false;
      return true;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const cap = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0
    ? Math.min(60000, Math.max(200, Math.floor(Number(maxChars))))
    : 60000;
  if (cleaned.length <= cap) return cleaned;
  return `${cleaned.slice(0, cap - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}

function readLastTranscriptMeta(transcriptPath, maxChars = 60000) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return { snippet: "", stepIndex: null };
  try {
    const stat = fs.statSync(transcriptPath);
    const readSize = Math.min(stat.size, 128 * 1024);
    const fd = fs.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split(/\r?\n/).filter(Boolean);
    let snippet = "";
    let fallbackSnippet = "";
    let stepIndex = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const obj = JSON.parse(lines[i]);
        if (stepIndex === null && typeof obj.step_index === "number") {
          stepIndex = obj.step_index;
        }
        if (obj.source === "MODEL" && obj.content && String(obj.content).trim()) {
          const content = String(obj.content).trim().slice(0, maxChars);
          const hasToolCalls = Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0;
          // 优先保留"无工具调用"的最终回应；若全部模型条目均带 tool_calls，则回退到任一非空内容
          if (!snippet && !hasToolCalls) {
            // 保留原始换行，交给 sanitizeIngestSnippet 逐行剥离堆栈后再折叠与截断
            snippet = content;
          }
          if (!fallbackSnippet) fallbackSnippet = content;
        }
        if (snippet && stepIndex !== null) break;
      } catch {}
    }
    if (!snippet) snippet = fallbackSnippet;
    return { snippet, stepIndex };
  } catch {}
  return { snippet: "", stepIndex: null };
}

function maybeAutoIngest(engine, cfg, input) {
  if (!cfg.autoIngest) return false;

  const userText = String(input.lastUserInput || "").trim();
  if (!userText) return false;

  const convId = input.conversationId || "default";
  const pollutionGuard = cfg.pollutionGuardEnabled !== false;
  const quarantinedSessions = Array.isArray(cfg.quarantinedSessions) ? cfg.quarantinedSessions : [];

  // 不计入记忆的隔离会话直接跳过自动入库（独立生效，不依赖防污染总开关）
  if (isSessionQuarantined(convId, quarantinedSessions)) {
    return false;
  }

  // 模板文隔离：命中用户配置的固定模板（子串或 /regex/）时直接跳过自动入库
  const templateFilterOn = cfg.ingestTemplateFilterEnabled !== false;
  const ignoreTemplates = Array.isArray(cfg.ingestIgnoreTemplates) ? cfg.ingestIgnoreTemplates : [];
  if (templateFilterOn && ignoreTemplates.length > 0 && matchesIgnoreTemplate(userText, ignoreTemplates).matched) {
    return false;
  }

  const ownerLabel = resolveOwnerLabel(cfg);
  const ingestLimit = Number.isFinite(Number(cfg.autoIngestMaxChars)) ? Math.floor(Number(cfg.autoIngestMaxChars)) : 0;
  const safeUserTitle = redactSecrets(userText).replace(/\s+/g, " ").trim().slice(0, 320);
  const safeUser = formatCleanIngestText(redactSecrets(userText), ingestLimit);
  const meta = readLastTranscriptMeta(input.transcriptPath, 60000);
  const rawAssistantFull = redactSecrets(meta.snippet).trim();
  const rawAssistantSnippet = rawAssistantFull.slice(0, 1200);

  // 亲密/私密内容本地守卫：仅当 intimateFeatureEnabled=true 且守卫开启时，命中自定义规则自动完整分流进 intimate 层
  if (cfg.intimateFeatureEnabled === true && cfg.intimateGuardEnabled !== false) {
    const intimateHit = detectIntimateContent(
      `${userText}\n${rawAssistantSnippet}`,
      cfg.intimatePatterns
    );
    if (intimateHit.matched) {
      const fullMeta = meta;
      const fullUser = redactSecrets(userText).slice(0, 60000);
      const fullAssistant = redactSecrets(fullMeta.snippet).trim().slice(0, 60000);
      const { shouldIngest } = engine.shouldIngestAndMark(convId, `intimate:${userText}\n---\n${fullAssistant.slice(0, 240)}`);
      if (!shouldIngest) return false;
      const userLabel = cfg.verbatimUserLabel || `${ownerLabel}原话（完整保留）`;
      const assistantLabel = cfg.verbatimAssistantLabel || "回应原话（完整保留）";
      const intimateBody = fullAssistant
        ? `**${userLabel}**：\n${fullUser}\n\n**${assistantLabel}**：\n${fullAssistant}`
        : `**${userLabel}**：\n${fullUser}`;
      engine.writeMemory({
        layer: "intimate",
        title: `私密原典 · ${safeUserTitle.slice(0, 48)}`,
        content: intimateBody,
        importance: 0.85,
        confidence: 0.95,
        project: extractProjectName(input) || undefined,
        session_id: convId,
        source_ref: fullMeta.stepIndex !== null ? `${convId}#${fullMeta.stepIndex}` : convId,
        role: "both",
        source: "intimate-ingest",
        tags: ["intimate", "verbatim", "no-organize", "antigravity"],
        extra: { verbatim: true, intimate: true, noOrganize: true },
      });
      return true;
    }
  }

  // The pulse applies its own full-turn pollution check before the trivial-turn exit.
  recordSessionPulse(engine.dataDir, cfg, {
    convId, project: extractProjectName(input), userText, assistantText: meta.snippet,
  });
  const short = userText.length < 12;
  if (TRIVIAL_RE.test(userText) || (short &&
      !captureShortDecision(engine, cfg, convId, extractProjectName(input), userText, meta.snippet))) {
    return false;
  }

  // 可配置的"原典保护"：完整保留本轮用户原话与回应原文（self 层），若近期已有手动精筛写入则自动让位
  if (cfg.verbatimProtectionEnabled !== false && Array.isArray(cfg.verbatimPatterns) && cfg.verbatimPatterns.length > 0 && userText.length >= 24) {
    if (!/```/.test(userText + "\n" + rawAssistantSnippet)) {
      const verbatimMatched = matchesIgnoreTemplate(userText + "\n" + rawAssistantSnippet, cfg.verbatimPatterns).matched;
      if (verbatimMatched) {
        const recentManualSelf = engine.db
          .prepare(
            "SELECT created_at FROM nodes WHERE layer = 'self' AND source NOT IN ('auto-ingest', 'verbatim-ingest') AND created_at >= ? ORDER BY created_at DESC LIMIT 1"
          )
          .get(nowSec() - 240);
        if (recentManualSelf) {
          return false;
        }
        const fullMeta = meta;
        const fullUser = redactSecrets(userText).slice(0, 60000);
        const fullAssistant = redactSecrets(fullMeta.snippet).trim().slice(0, 60000);
        const { shouldIngest } = engine.shouldIngestAndMark(convId, `${userText}\n---\n${fullAssistant.slice(0, 240)}`);
        if (!shouldIngest) return false;
        const userLabel = cfg.verbatimUserLabel || `${ownerLabel}原话（完整保留）`;
        const assistantLabel = cfg.verbatimAssistantLabel || "回应原话（完整保留）";
        const titlePrefix = cfg.verbatimTitlePrefix || "原典记录";
        const verbatimBody = fullAssistant
          ? `**${userLabel}**：\n${fullUser}\n\n**${assistantLabel}**：\n${fullAssistant}`
          : `**${userLabel}**：\n${fullUser}`;
        engine.writeMemory({
          layer: "self",
          title: `${titlePrefix} · ${safeUserTitle.slice(0, 48)}`,
          content: verbatimBody,
          importance: 0.88,
          confidence: 0.95,
          project: extractProjectName(input) || undefined,
          session_id: convId,
          source_ref: fullMeta.stepIndex !== null ? `${convId}#${fullMeta.stepIndex}` : convId,
          role: "both",
          source: "verbatim-ingest",
          tags: ["verbatim", "antigravity", ...(Array.isArray(cfg.verbatimTags) ? cfg.verbatimTags : [])],
          extra: { verbatim: true },
        });
        return true;
      }
    }
  }
  const assistantSnippet = ingestLimit > 0 && ingestLimit <= 400
    ? (pollutionGuard ? sanitizeIngestSnippet(rawAssistantFull, ingestLimit) : formatCleanIngestText(rawAssistantFull, ingestLimit))
    : formatCleanIngestText(rawAssistantFull, ingestLimit);

  // 先做防污染校验，再标记 shouldIngestAndMark；避免首轮报错被拦截后，用户重试同问题时正常回复被误吞
  if (pollutionGuard) {
    if (rawAssistantSnippet && detectPollution(rawAssistantSnippet, { sessionId: convId, quarantinedSessions }).polluted) {
      return false;
    }
    if (!assistantSnippet && detectPollution(safeUser, { sessionId: convId, quarantinedSessions }).polluted) {
      return false;
    }
  }

  const { shouldIngest } = engine.shouldIngestAndMark(convId, userText);
  if (!shouldIngest) {
    return false;
  }

  const sourceRef = meta.stepIndex !== null ? `${convId}#${meta.stepIndex}` : convId;
  const title = safeUserTitle.slice(0, 56);
  const body = !short && assistantSnippet
    ? `**${ownerLabel}问题**：${safeUser}\n\n**回应摘要**：${assistantSnippet}`
    : `**${ownerLabel}记录**：${safeUser}`;

  engine.writeMemory({
    layer: "episodic",
    title,
    content: body,
    importance: 0.45,
    confidence: 0.65,
    project: extractProjectName(input) || undefined,
    session_id: convId,
    source_ref: sourceRef,
    role: "user",
    source: "auto-ingest",
    tags: ["auto-ingest", "antigravity", ...(short ? ["short-decision"] : [])],
  });
  return true;
}

function main(input) {
  const engine = new LanxiEngine();
  try {
    const cfg = engine.loadConfig();
    if (input.terminationReason && input.terminationReason !== "NO_TOOL_CALL") {
      return { decision: "allow" };
    }

    // 1) 自动入库（独立早退，不阻塞后台整理与知识体检调度）
    maybeAutoIngest(engine, cfg, input);

    // 2) 后台自动整理与知识体检（与 autoIngest 解耦，按各自冷却策略拉起）
    const spawnedOrg = maybeSpawnAutoOrganize(engine, cfg);
    if (!spawnedOrg) {
      maybeSpawnAutoKnowledgeAudit(engine, cfg);
    }
  } finally {
    engine.close();
  }
  return { decision: "allow" };
}

try {
  const raw = await readStdin();
  const input = raw ? JSON.parse(raw) : {};
  const res = main(input);
  process.stdout.write(JSON.stringify(res) + "\n");
} catch {
  process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
}
