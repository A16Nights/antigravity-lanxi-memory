import { formatCleanIngestText, capIngestText, prepareTurn, skippedTurn } from "../lib/ingest-text.mjs";
import { shortCapture } from "../lib/short-context.mjs";
import { resolveOwnerLabel } from "../lib/user-trail.mjs";
import { recordSessionPulse } from "../lib/cross-session-pulse.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { resolveAiCredentials } from "../lib/ai-client.mjs";
import { observedAt, turnTimes } from "../lib/recall-visibility.mjs";
import { nowSec, sha256Short } from "../lib/engine-utils.mjs";
import { countPendingEpisodic } from "../lib/organizer.mjs";
import {
  detectPollution,
  isSessionQuarantined,
  matchesIgnoreTemplate,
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

function unwrapUserTranscriptText(raw) {
  const s = String(raw || "");
  const wrapped = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(s);
  if (wrapped) return wrapped[1].trim();
  return s
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?(?:<\/ADDITIONAL_METADATA>|$)/gi, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?(?:<\/USER_SETTINGS_CHANGE>|$)/gi, "")
    .replace(/<\/?USER_REQUEST>/gi, "")
    .trim();
}

function readFullTranscriptEntry(transcriptPath, stepIndex, predicate) {
  if (!Number.isSafeInteger(stepIndex) || !transcriptPath) return null;
  try {
    const dir = path.dirname(transcriptPath);
    const fullPath = path.join(dir, "transcript_full.jsonl");
    if (path.resolve(fullPath) === path.resolve(transcriptPath) || !fs.existsSync(fullPath)) return null;
    const stat = fs.statSync(fullPath);
    const readSize = Math.min(stat.size, 512 * 1024);
    const fd = fs.openSync(fullPath, "r");
    const buf = Buffer.alloc(readSize);
    try {
      fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    } finally { fs.closeSync(fd); }
    const lines = buf.toString("utf8").split(/\r?\n/).filter(line => line.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      let obj;
      try { obj = JSON.parse(lines[i]); } catch { continue; }
      if (obj?.step_index === stepIndex && (!predicate || predicate(obj))) return obj;
    }
  } catch {}
  return null;
}

function isUserTranscriptEntry(obj) {
  return Boolean(
    obj &&
    (obj.source === "USER" ||
      obj.source === "USER_EXPLICIT" ||
      obj.role === "user" ||
      obj.type === "USER_INPUT")
  );
}

function isModelReplyEntry(obj) {
  if (!obj || obj.source !== "MODEL") return false;
  // Real Antigravity logs emit tool execution outputs as source="MODEL", type="GENERIC"
  // without tool_calls; only PLANNER_RESPONSE (or legacy untyped MODEL lines) are replies.
  if (obj.type && obj.type !== "PLANNER_RESPONSE") return false;
  return Boolean(obj.content && String(obj.content).trim());
}

function readLastTranscriptMeta(transcriptPath, userText, convId, maxChars = 60000) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return { snippet: "", stepIndex: null };
  try {
    const stat = fs.statSync(transcriptPath);
    // A retained 60k CJK answer can exceed 128 KiB in a single JSON line.
    const readSize = Math.min(stat.size, 320 * 1024);
    const fd = fs.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(readSize);
    try {
      fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    } finally { fs.closeSync(fd); }
    const lines = buf.toString("utf8").split(/\r?\n/).filter(line => line.trim());
    let answer, fallback, userAt, userStep, messageId, matched=false, finalCount=0;
    // Never borrow the response from an older user turn. A final
    // response has priority over tool-call text from this same turn.
    for (let i = lines.length - 1; i >= 0; i--) {
      let obj;
      try { obj = JSON.parse(lines[i]); } catch {
        // A partial last line can hide a newer user. Do not cross it.
        if (i === 0 && stat.size > readSize) break;
        return { snippet: "", stepIndex: null };
      }
      const from = obj?.conversationId ?? obj?.conversation_id;
      if (from != null && String(from) !== convId) return { snippet: "", stepIndex: null };
      if (isUserTranscriptEntry(obj)) {
        if (typeof obj.content !== "string" || !obj.content.trim())
          return { snippet: "", stepIndex: null };
        let candidateUser = unwrapUserTranscriptText(obj.content);
        const userTruncated = Array.isArray(obj.truncated_fields) && obj.truncated_fields.includes("content");
        if (candidateUser !== userText && userTruncated) {
          const fullUserObj = readFullTranscriptEntry(transcriptPath, obj.step_index, isUserTranscriptEntry);
          if (fullUserObj && typeof fullUserObj.content === "string") {
            candidateUser = unwrapUserTranscriptText(fullUserObj.content);
          }
        }
        const prefixOk =
          userTruncated &&
          candidateUser.length >= 24 &&
          userText.startsWith(candidateUser.replace(/(?:\.\.\.|…)+$/u, "").trim());
        if (candidateUser !== userText && !prefixOk)
          return { snippet: "", stepIndex: null };
        matched = true;
        messageId = obj.id ?? obj.messageId;
        userAt = obj.timestamp ?? obj.created_at;
        userStep = obj.step_index;
        break;
      }
      if (!isModelReplyEntry(obj)) continue;
      fallback ??= obj;
      if (!obj.tool_calls?.length) { answer ??= obj; finalCount++; }
    }
    // Single-MODEL transcripts are valid for older hosts. An incomplete
    // head or several unbound final answers cannot establish one turn.
    if (!matched && (stat.size > readSize || finalCount > 1)) return { snippet: "", stepIndex: null };
    const chosen = answer || fallback;
    const replyAt = chosen?.timestamp ?? chosen?.created_at;
    const parent = chosen?.replyTo ?? chosen?.parentId ?? chosen?.parent_id;
    // A delayed response can arrive below a newer prompt in the log.
    // Host step IDs and source timestamps take precedence over file order.
    if ((Number.isSafeInteger(userStep) && Number.isSafeInteger(chosen?.step_index) && chosen.step_index < userStep) ||
        (messageId != null && parent != null && String(parent) !== String(messageId)) ||
        (userAt != null && replyAt != null && observedAt(replyAt) < observedAt(userAt))) {
      return { snippet: "", stepIndex: null, userStep, userAt, messageId };
    }
    let chosenContent = String(chosen?.content || "").trim();
    if (
      chosen &&
      Array.isArray(chosen.truncated_fields) &&
      chosen.truncated_fields.includes("content") &&
      Number.isSafeInteger(chosen.step_index)
    ) {
      const fullReplyObj = readFullTranscriptEntry(transcriptPath, chosen.step_index, isModelReplyEntry);
      if (fullReplyObj && typeof fullReplyObj.content === "string" && fullReplyObj.content.trim()) {
        chosenContent = fullReplyObj.content.trim();
      }
    }
    return {
      snippet: capIngestText(chosenContent, maxChars),
      stepIndex: Number.isSafeInteger(chosen?.step_index) ? chosen.step_index : null,
      userAt, replyAt, userStep, messageId, responseId: chosen?.id ?? chosen?.messageId,
      // Preserve legacy single-response storage, but do not attribute it to
      // the supplied user in another window without a matching boundary.
      unbound: !matched,
    };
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
    engine.sqliteStore.interruptIngestSequence(convId);
    return false;
  }

  const ownerLabel = resolveOwnerLabel(cfg);
  const ingestLimit = Number.isFinite(Number(cfg.autoIngestMaxChars)) ? Math.floor(Number(cfg.autoIngestMaxChars)) : 0;
  const safeUserTitle = redactSecrets(userText).replace(/\s+/g, " ").trim().slice(0, 320);
  const safeUser = formatCleanIngestText(redactSecrets(userText), ingestLimit);
  const meta = readLastTranscriptMeta(input.transcriptPath, userText, convId);
  // Read before prepareTurn advances the cursor. A mismatching invocation
  // cannot date this user, and an old transcript cannot date today's reply.
  const previous = engine.db.prepare("SELECT last_user_hash, updated_at FROM session_turns WHERE conversation_id=?").get(convId);
  const seen = previous?.last_user_hash === sha256Short(userText) ? previous.updated_at : null;
  const now = nowSec();
  const userAt = observedAt(meta.userAt, observedAt(seen, now), now);
  meta.hostUserAt = meta.userAt;
  if (meta.replyAt != null && observedAt(meta.replyAt,now) < userAt) {
    meta.snippet = "";
    meta.stepIndex = null;
  }
  const rawAssistantFull = redactSecrets(meta.snippet).trim();

  // 亲密/私密内容本地守卫：仅当 intimateFeatureEnabled=true 且守卫开启时，命中自定义规则自动完整分流进 intimate 层
  if (cfg.intimateFeatureEnabled === true && cfg.intimateGuardEnabled !== false) {
    const intimateHit = detectIntimateContent(
      `${userText.slice(0,60000)}\n${rawAssistantFull}`,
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
        extra: { verbatim: true, intimate: true, noOrganize: true, ...turnTimes(userAt, meta.replyAt, !!fullAssistant, meta) },
      });
      return true;
    }
  }

  const short = userText.length < 12;
  const trivial = TRIVIAL_RE.test(userText);
  const shortKind = short && !trivial && shortCapture(engine, cfg, convId, extractProjectName(input), userText, meta.snippet);
  if (trivial || (short && !shortKind)) {
    skippedTurn(engine, convId, userText, meta.snippet, trivial);
    return false;
  }

  // 可配置的"原典保护"：完整保留本轮用户原话与回应原文（self 层），若近期已有手动精筛写入则自动让位
  if (cfg.verbatimProtectionEnabled !== false && Array.isArray(cfg.verbatimPatterns) && cfg.verbatimPatterns.length > 0 && userText.length >= 24) {
    if (!/```/.test(userText + "\n" + rawAssistantFull)) {
      const verbatimMatched = matchesIgnoreTemplate(userText + "\n" + rawAssistantFull, cfg.verbatimPatterns).matched;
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
          extra: { verbatim: true, ...turnTimes(userAt, meta.replyAt, !!fullAssistant, meta) },
        });
        return true;
      }
    }
  }
  const assistantSnippet = formatCleanIngestText(rawAssistantFull, ingestLimit, {
    assistant: true, guard: pollutionGuard,
  });

  // 先做防污染校验，再标记 shouldIngestAndMark；避免首轮报错被拦截后，用户重试同问题时正常回复被误吞
  if (pollutionGuard) {
    if (rawAssistantFull && detectPollution(rawAssistantFull, { sessionId: convId, quarantinedSessions }).polluted) {
      engine.sqliteStore.interruptIngestSequence(convId);
      return false;
    }
    if (!assistantSnippet && detectPollution(safeUser, { sessionId: convId, quarantinedSessions }).polluted) {
      engine.sqliteStore.interruptIngestSequence(convId);
      return false;
    }
  }

  const paired = Boolean((!short || shortKind === "short-options") && assistantSnippet);
  const step = paired ? meta.stepIndex ?? meta.userStep : meta.userStep;
  const sourceRef = Number.isSafeInteger(step) && step >= 0 ? `${convId}#${step}` : convId;
  const title = safeUserTitle.slice(0, 56);
  const body = (!short || shortKind === "short-options") && assistantSnippet
    ? `**${ownerLabel}问题**：${safeUser}\n\n**回应摘要**：${assistantSnippet}`
    : `**${ownerLabel}记录**：${safeUser}`;
  const { shouldIngest, decisionGap } = prepareTurn(engine, convId, userText, body, rawAssistantFull, shortKind, userAt);
  if (!shouldIngest) return false;

  const written = engine.writeMemory({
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
    decisionGap,
    extra: turnTimes(userAt, meta.replyAt, paired, meta),
    tags: ["auto-ingest", "antigravity", ...(short ? [shortKind] : [])],
  });
  recordSessionPulse(engine, cfg, { convId, written, project: extractProjectName(input), userText, assistantText: meta.snippet });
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
