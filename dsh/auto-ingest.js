import { formatCleanIngestText, capIngestText, prepareTurn, skippedTurn } from "../lib/ingest-text.mjs";
import { shortCapture } from "../lib/short-context.mjs";
import { resolveOwnerLabel } from "../lib/user-trail.mjs";
import { continuationSeconds } from "../lib/turn-continuation.mjs";
import { observedAt, turnTimes } from "../lib/recall-visibility.mjs";
import { recordSessionPulse } from "../lib/cross-session-pulse.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { redactSecrets as redactSecretsBase, resolveAiCredentials } from "../lib/ai-client.mjs";
import { countPendingEpisodic } from "../lib/organizer.mjs";
import { detectPollution, isSessionQuarantined, matchesIgnoreTemplate } from "../lib/pollution-guard.mjs";
import { detectIntimateContent } from "../lib/intimate-guard.mjs";
import { COOLDOWN_MS, STALE_LOCK_MS, isInOrganizeCooldown, isPidAlive } from "../hooks/auto-organize-worker.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRIVIAL_RE = /^(好的|好呀|谢谢|感谢|收到|明白|ok|okay|yes|no|嗯+|哈哈+|辛苦了|没问题|可以)[!！。.~～\s]*$/i;
const MAX_PENDING = 200;

/** 脱敏：剥离私钥 / API Key / Bearer Token。 */
export function redactSecrets(text) { return redactSecretsBase(String(text ?? "")); }

/** 兼容 string 与 ContentBlock[] 的纯文本提取。 */
export function extractContentText(content) {
  if (typeof content === "string") return content.trim();
  if (content && typeof content === "object" && !Array.isArray(content)) {
    const t = content.text ?? content.content;
    return typeof t === "string" ? t.trim() : extractContentText(t);
  }
  if (!Array.isArray(content)) return "";
  return content.map((b) => {
    if (typeof b === "string") return b;
    if (!b || typeof b !== "object") return "";
    if (b.type && b.type !== "text" && b.type !== "output_text" && !b.text) return "";
    return typeof b.text === "string" ? b.text : typeof b.content === "string" ? b.content : "";
  }).filter(Boolean).join("\n").trim();
}

function isLockActive(dataDir) {
  const lockPath = path.join(dataDir, ".auto-organize.lock");
  if (!fs.existsSync(lockPath)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    return isPidAlive(meta.pid) && Date.now() - Number(meta.ts || 0) < STALE_LOCK_MS;
  } catch { return false; }
}

/** 后台子进程显式指向本插件数据目录，与其它运行时物理隔离。 */
function spawnWorker(engine, args) {
  const workerPath = path.join(__dirname, "..", "hooks", "auto-organize-worker.mjs");
  if (!fs.existsSync(workerPath)) return false;
  const child = spawn(process.execPath, [workerPath, ...args], {
    detached: true, stdio: "ignore", windowsHide: true,
    env: { ...process.env, LANXI_DATA_DIR: engine.dataDir },
  });
  child.unref();
  return true;
}

export function maybeSpawnAutoOrganize(engine, cfg) {
  try {
    if (!cfg.autoOrganize || !cfg.ai?.llmEnabled) return false;
    if (!resolveAiCredentials(cfg.ai).llmApiKey) return false;
    const statePath = path.join(engine.dataDir, "organize-state.json");
    if (isInOrganizeCooldown(statePath, { cooldownMs: COOLDOWN_MS })) return false;
    if (isLockActive(engine.dataDir)) return false;
    const projects = Array.isArray(cfg.autoOrganizeProjects) && cfg.autoOrganizeProjects.length > 0 ? cfg.autoOrganizeProjects : null;
    const threshold = Math.max(4, Number(cfg.autoOrganizeThreshold || 15));
    if (countPendingEpisodic(engine, { projects }) < threshold) return false;
    return spawnWorker(engine, []);
  } catch { return false; }
}

export function maybeSpawnAutoKnowledgeAudit(engine, cfg) {
  try {
    if (!cfg.autoKnowledgeAudit || !cfg.ai?.llmEnabled) return false;
    if (!resolveAiCredentials(cfg.ai).llmApiKey) return false;
    const statePath = path.join(engine.dataDir, "audit-state.json");
    const intervalMs = Math.max(1, Number(cfg.autoKnowledgeAuditIntervalHours || 24)) * 3600 * 1000;
    if (isInOrganizeCooldown(statePath, { cooldownMs: intervalMs })) return false;
    if (isLockActive(engine.dataDir)) return false;
    return spawnWorker(engine, ["--task=audit"]);
  } catch { return false; }
}

function buildVerbatimBody(userText, assistantText, cfg) {
  const owner = resolveOwnerLabel(cfg);
  const u = cfg.verbatimUserLabel || `${owner}原话（完整保留）`;
  const a = cfg.verbatimAssistantLabel || "回应原话（完整保留）";
  return assistantText ? `**${u}**：\n${userText}\n\n**${a}**：\n${assistantText}` : `**${u}**：\n${userText}`;
}

const shortTitle = (text, n) => String(text || "").replace(/\s+/g, " ").slice(0, n);

/** 每轮对话自动收录器：亲密内容进 intimate 层、原典内容进 self 层、其余进 episodic 层。 */
export function createDshAutoIngestor(engine, opts = {}) {
  const pendingBySession = new Map();
  // Keep a committed node ID only. Any skipped turn ends continuity.
  const completed = new Map();
  const seenEvents = new WeakSet();
  const spawnWorkers = opts.spawnWorkers !== false;

  function ingestTurn(input) {
    try {
      completed.delete(input?.sessionId);
      return ingestTurnInner(input);
    } catch {
      return { ingested: false, reason: "error" };
    }
  }

  function ingestTurnInner({ sessionId, userText, assistantText, userAt, replyAt, origin }) {
    const cfg = engine.loadConfig();
    if (cfg.autoIngest === false) return { ingested: false, reason: "disabled" };
    if (!userText) return { ingested: false, reason: "empty" };
    const convId = sessionId || "default";
    const quarantinedSessions = Array.isArray(cfg.quarantinedSessions) ? cfg.quarantinedSessions : [];
    if (isSessionQuarantined(convId, quarantinedSessions)) return { ingested: false, reason: "quarantined" };

    const ignoreTemplates = Array.isArray(cfg.ingestIgnoreTemplates) ? cfg.ingestIgnoreTemplates : [];
    if (cfg.ingestTemplateFilterEnabled !== false && ignoreTemplates.length > 0 && matchesIgnoreTemplate(userText, ignoreTemplates).matched) {
      engine.sqliteStore.interruptIngestSequence(convId);
      return { ingested: false, reason: "template" };
    }

    const ownerLabel = resolveOwnerLabel(cfg);
    const ingestLimit = Number.isFinite(Number(cfg.autoIngestMaxChars)) ? Math.floor(Number(cfg.autoIngestMaxChars)) : 0;
    const safeUser = capIngestText(redactSecrets(userText));
    const staleReply = userAt != null && replyAt != null && observedAt(replyAt) < observedAt(userAt);
    const rawAssistant = staleReply ? "" : capIngestText(redactSecrets(assistantText || "").trim());
    const combined = `${safeUser}\n${rawAssistant}`;

    // 亲密内容：完整保留双向原话进 intimate 层，不触发外部整理
    if (cfg.intimateFeatureEnabled === true && cfg.intimateGuardEnabled !== false) {
      if (detectIntimateContent(combined, cfg.intimatePatterns).matched) {
        const { shouldIngest } = engine.shouldIngestAndMark(convId, `intimate:${safeUser}\n---\n${rawAssistant.slice(0, 240)}`);
        if (!shouldIngest) return { ingested: false, reason: "duplicate" };
        engine.writeMemory({
          layer: "intimate",
          title: `私密原典 · ${shortTitle(safeUser, 48)}`,
          content: buildVerbatimBody(safeUser, rawAssistant, cfg),
          importance: 0.85, confidence: 0.95,
          session_id: convId, source_ref: convId, role: "both",
          source: "intimate-ingest",
          tags: ["intimate", "verbatim", "no-organize", "dsh"],
          extra: { verbatim: true, intimate: true, noOrganize: true, ...turnTimes(userAt,replyAt,!!rawAssistant,origin) },
        });
        return { ingested: true, layer: "intimate" };
      }
    }

    const short = userText.length < 12;
    const trivial = TRIVIAL_RE.test(userText);
    const shortKind = short && !trivial && shortCapture(engine, cfg, convId, "", userText, rawAssistant);
    if (trivial || (short && !shortKind)) {
      skippedTurn(engine, convId, userText, rawAssistant, trivial);
      return { ingested: false, reason: "trivial" };
    }

    // 原典保护：完整保留双向原话到 self 层
    if (cfg.verbatimProtectionEnabled !== false && Array.isArray(cfg.verbatimPatterns) && cfg.verbatimPatterns.length > 0 && userText.length >= 24) {
      if (!/```/.test(combined) && matchesIgnoreTemplate(combined, cfg.verbatimPatterns).matched) {
        const { shouldIngest } = engine.shouldIngestAndMark(convId, `${safeUser}\n---\n${rawAssistant.slice(0, 240)}`);
        if (!shouldIngest) return { ingested: false, reason: "duplicate" };
        engine.writeMemory({
          layer: "self",
          title: `${cfg.verbatimTitlePrefix || "原典记录"} · ${shortTitle(safeUser, 48)}`,
          content: buildVerbatimBody(safeUser, rawAssistant, cfg),
          importance: 0.88, confidence: 0.95,
          session_id: convId, source_ref: convId, role: "both",
          source: "verbatim-ingest",
          tags: ["verbatim", "dsh", ...(Array.isArray(cfg.verbatimTags) ? cfg.verbatimTags : [])],
          extra: { verbatim: true, ...turnTimes(userAt,replyAt,!!rawAssistant,origin) },
        });
        return { ingested: true, layer: "self" };
      }
    }

    // 常规：防污染 + 按配置保留全文或摘要，进入 episodic 层
    const pollutionGuard = cfg.pollutionGuardEnabled !== false;
    const snippet = formatCleanIngestText(rawAssistant, ingestLimit, {
      assistant: true, guard: pollutionGuard,
    });
    if (pollutionGuard) {
      if (rawAssistant && detectPollution(rawAssistant, { sessionId: convId, quarantinedSessions }).polluted) {
        engine.sqliteStore.interruptIngestSequence(convId);
        return { ingested: false, reason: "polluted" };
      }
      if (!rawAssistant && detectPollution(safeUser, { sessionId: convId, quarantinedSessions }).polluted) {
        engine.sqliteStore.interruptIngestSequence(convId);
        return { ingested: false, reason: "polluted" };
      }
    }
    const safeUserBody = formatCleanIngestText(safeUser, ingestLimit);
    const body = (!short || shortKind === "short-options") && snippet
      ? `**${ownerLabel}问题**：${safeUserBody}\n\n**回应摘要**：${snippet}`
      : `**${ownerLabel}记录**：${safeUserBody}`;
    const { shouldIngest, decisionGap } = prepareTurn(engine, convId, safeUser, body, rawAssistant, shortKind, observedAt(userAt));
    if (!shouldIngest) return { ingested: false, reason: "duplicate" };

    const written = engine.writeMemory({
      layer: "episodic",
      title: shortTitle(safeUser, 56),
      content: body,
      importance: 0.45, confidence: 0.65,
      session_id: convId, source_ref: convId, role: "user",
      source: "auto-ingest",
      decisionGap,
      extra: turnTimes(userAt, replyAt, Boolean((!short || shortKind === "short-options") && snippet), origin),
      tags: ["auto-ingest", "dsh", ...(short ? [shortKind] : [])],
    });

    if (convId !== "default" && written?.id && written.committed && !written.deduplicated) {
      if (completed.size >= MAX_PENDING) completed.delete(completed.keys().next().value);
      completed.set(convId, { id: written.id, at: observedAt(userAt) });
    }
    recordSessionPulse(engine, cfg, { convId, written, userText, assistantText });

    // 达阈值自动整理 / 知识体检
    if (spawnWorkers && !maybeSpawnAutoOrganize(engine, cfg)) maybeSpawnAutoKnowledgeAudit(engine, cfg);
    return { ingested: true, layer: "episodic" };
  }

  function extractSessionId(sessionOrId, event) {
    if (typeof sessionOrId === "string" && sessionOrId) return sessionOrId;
    if (sessionOrId && typeof sessionOrId === "object") {
      const id = sessionOrId.id || sessionOrId.sessionId || sessionOrId.header?.id;
      if (typeof id === "string" && id) return id;
    }
    if (typeof event?.sessionId === "string" && event.sessionId) return event.sessionId;
    return "default";
  }

  function isSubagent(session) {
    if (!session || typeof session !== "object") return false;
    const h = session.header || session;
    return h.origin === "subagent" || Number(h.delegationDepth) > 0;
  }

  function normalize(args) {
    if (args.length >= 2 && args[1] && typeof args[1] === "object") {
      return { session: args[0], sessionId: extractSessionId(args[0], args[1]), event: args[1] };
    }
    const a = args[0];
    const event = a?.event && typeof a.event === "object" ? a.event : a;
    return { session: a?.session, sessionId: extractSessionId(a?.session ?? a?.sessionId, event), event };
  }

  /** 事件入口：兼容 DSH 真实签名 (sessionObj, event) 及 (sessionId, event) / (event)；始终返回 undefined。 */
  function handleSessionEvent(...args) {
    try {
      const { session, sessionId, event } = normalize(args);
      if (isSubagent(session)) return undefined;
      if (!event || typeof event !== "object" || seenEvents.has(event)) return undefined;
      seenEvents.add(event);
      const data = event.data;
      if ([event.sessionId, data?.sessionId, data?.message?.sessionId]
        .some(id => typeof id === "string" && id && id !== sessionId)) return undefined;
      if (event.type === "user/message") {
        const pending = pendingBySession.get(sessionId);
        if (pendingBySession.delete(sessionId)) completed.delete(sessionId);
        const src = data?.source ?? data?.message?.source;
        if (src && ((src.kind && src.kind !== "user") || src.form === "relay")) {
          completed.delete(sessionId);
          return undefined;
        }
        const text = extractContentText(data?.message?.content ?? data?.content ?? data?.text);
        if (!text) { completed.delete(sessionId); return undefined; }
        if (pendingBySession.size >= MAX_PENDING && !pendingBySession.has(sessionId)) {
          const oldest = pendingBySession.keys().next().value;
          completed.delete(oldest);
          pendingBySession.delete(oldest);
        }
        const hostUserAt = data?.message?.timestamp ?? event.timestamp;
        const messageId = data?.message?.id ?? data?.messageId;
        const repeated = pending && pending.userText === text && messageId != null && pending.messageId === messageId;
        pendingBySession.set(sessionId, {
          userText: text, messageId,
          userAt: repeated ? pending.userAt : observedAt(hostUserAt),
          hostUserAt: repeated ? pending.hostUserAt : hostUserAt,
          overlap: repeated ? pending.overlap : !!pending,
        });
      } else if (event.type === "assistant/message") {
        const text = extractContentText(data?.message?.content ?? data?.content);
        if (!text || !pendingBySession.has(sessionId)) return undefined;
        const { userText, userAt, messageId, hostUserAt, overlap } = pendingBySession.get(sessionId);
        const replyTo = data?.message?.replyTo ?? data?.replyTo ?? data?.message?.parentId ?? data?.parentId;
        const replyAt = data?.message?.timestamp ?? event.timestamp;
        const hasParent = messageId != null && messageId !== "" && replyTo !== "" &&
          ["string", "number"].includes(typeof replyTo);
        if (hasParent && String(replyTo) !== String(messageId)) return undefined;
        if (replyAt != null && observedAt(replyAt) < userAt) return undefined;
        pendingBySession.delete(sessionId);
        // No parent for two pending users: keep only the known statement.
        const unbound = (overlap || sessionId === "default" || replyTo != null) && !hasParent;
        const assistantText = unbound ? "" : text;
        const origin = {hostUserAt, messageId, responseId:data?.message?.id ?? data?.messageId};
        ingestTurn({ sessionId, userText, assistantText, userAt, replyAt, origin });
        if (unbound) completed.delete(sessionId);
      }
    } catch {}
    return undefined;
  }

  function getLastUserText(sessionId) {
    // Only an outstanding prompt can supply the host's missing user
    // message. Do not replay a previous question after a reply or deletion.
    const pending = sessionId && sessionId !== "default" && pendingBySession.get(sessionId);
    const age = Date.now() / 1000 - pending?.userAt;
    return pending && age >= 0 && age <= continuationSeconds ? pending.userText : "";
  }

  return {
    handleSessionEvent,
    ingestTurn,
    getLastUserText,
    getCompleted(sessionId) {
      const head = completed.get(sessionId);
      if (!head) return;
      const elapsed = Date.now() / 1000 - head.at;
      if (elapsed >= 0 && elapsed <= continuationSeconds) return head;
      completed.delete(sessionId);
    },
    clear: () => { pendingBySession.clear(); completed.clear(); },
  };
}
