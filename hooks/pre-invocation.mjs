import { continuationQuote, currentNames, previousTurn } from "../lib/turn-continuation.mjs";
import { getCrossSessionPulse } from "../lib/cross-session-pulse.mjs";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import {
  cleanRecallQuery,
  shouldRunAutoRecall,
  filterRecallResults,
  isPersonaMemoryDisabled,
} from "../lib/recall-filter.mjs";
import { formatDynamicRecallBlock } from "../lib/kv-inject.mjs";
import { accountList, automaticHistory, historyPlan, sessionChoice, sessionChoiceQuestion } from "../lib/recall-history.mjs";
import { parseTemporalCue } from "../lib/date-recall.mjs";
import { detectPollution, isSessionQuarantined, RecallDedupStore } from "../lib/pollution-guard.mjs";
import { detectIntimateContent, isIntimateProtectedRow } from "../lib/intimate-guard.mjs";

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

function extractProjectName(input) {
  const raw = (Array.isArray(input?.workspacePaths) && input.workspacePaths[0]) || input?.cwd || "";
  const trimmed = String(raw || "").trim().replace(/[\\/]+$/, "");
  if (!trimmed || /^[A-Za-z]:$/.test(trimmed)) return "";
  const base = path.basename(trimmed);
  return base.length >= 2 ? base : "";
}

function buildAutoRecallBlock(engine, cfg, userText, project, { convId = "", turnCount = 1, previous } = {}) {
  const maxInjectChars = Math.max(
    200,
    Number(cfg.maxInjectChars || cfg.autoRecallMaxChars || cfg.recallMaxChars || 2800)
  );
  const rawTemporalCue = parseTemporalCue(userText);
  const sessionOnly = sessionChoiceQuestion(userText);
  const ordinary = historyPlan(userText,rawTemporalCue,cfg);
  const history = (!sessionOnly && accountList(userText,rawTemporalCue,ordinary)) || ordinary;
  const focused = rawTemporalCue?.recordWindow || history || sessionOnly;
  const pulseBlock = focused ? "" : getCrossSessionPulse(engine, cfg, { convId, userText });
  const boundaryMode = cfg.contextBoundaryMode || "neutral";
  const pulseOnly = () => formatDynamicRecallBlock({ items: [], extHits: [], pulseBlock, maxInjectChars, boundaryMode });
  if (!cfg.autoRecall) return pulseOnly();
  const dedupTurns = Number(cfg.recallDedupTurns ?? 4);
  const dedupStore = new RecallDedupStore(engine.dataDir);
  if (dedupStore.shouldReset(turnCount, userText)) {
    dedupStore.resetSession(convId);
  }

  const gate = shouldRunAutoRecall(userText);
  // A very short, explicit question can only use an exact optional short
  // note here. A miss must not turn into unrestricted ambient retrieval.
  const briefOnly = !gate.allow && !sessionOnly && !!history?.brief;
  const allowContinuation = previous && !focused && !rawTemporalCue && !pulseBlock;
  const dependentOnly = !gate.allow && !sessionOnly && !briefOnly && !history?.list && !history?.timeline;
  if (dependentOnly && !allowContinuation) return pulseOnly();

  let cleanedQuery = gate.cleaned || cleanRecallQuery(userText);
  if (rawTemporalCue?.recordWindow) cleanedQuery = userText;
  else if (rawTemporalCue && !parseTemporalCue(cleanedQuery)) {
    cleanedQuery = `${rawTemporalCue.matched} ${cleanedQuery}`.trim();
  }
  const strictness = cfg.recallStrictness || "strict";
  const window = cfg.recallWindow || 6;
  const pollutionGuard = cfg.pollutionGuardEnabled !== false;
  const quarantinedSessions = Array.isArray(cfg.quarantinedSessions) ? cfg.quarantinedSessions : [];
  const excludeIds = dedupStore.getRecentIds(convId, turnCount, dedupTurns, { skipResetCheck: true });

  // 当存在冷却去重 ID 或开启防污染过滤时，对上游 recall 做过采样，避免事后剔除造成 Top-K 召回空洞
  const fetchLimit =
    excludeIds.size > 0 || pollutionGuard
      ? Math.min(30, window + excludeIds.size + 4)
      : window;

  let hits = briefOnly || dependentOnly || history?.list || history?.timeline ? [] : sessionOnly ? sessionChoice(engine,cfg,convId,project||"",undefined,excludeIds) : engine.recall({
    historyLookup:history,
    query: cleanedQuery,
    layers: ["structural", "knowledge", "episodic", "goals", "unresolved"],
    project,
    allowFallback: false,
    strictness,
    limit: fetchLimit,
    touch: false,
    // Keep full metadata in-process for the intimate/verbatim and pollution checks.
    // Only filterRecallResults' bounded output reaches the prompt.
    skipProjection: true,
  });

  if (history) hits=automaticHistory(engine,briefOnly ? {brief:history.brief,briefOnly:true} : history,hits,{cfg,project,excludeIds,limit:window});

  const idHits = focused || dependentOnly ? [] : engine
    .recall({
      query: cleanedQuery,
      layers: ["anchor", "self"],
      project,
      allowFallback: false,
      strictness,
      limit: 2,
      touch: false,
      detailLevel: "l2",
    })
    .filter((h) => {
      const qLower = cleanedQuery.toLowerCase();
      return (
        String(h.title || "").toLowerCase().includes(qLower) ||
        (h.tags || []).some((t) => qLower.includes(String(t).toLowerCase()))
      );
    });

  const seenIds = new Set();
  const merged = [];
  // 仅当亲密分类总开关开启、守卫开启且当前用户输入命中自定义亲密规则时，才按需召回 intimate 层
  const allowIntimateRecall =
    cfg.intimateFeatureEnabled === true &&
    cfg.intimateGuardEnabled !== false &&
    detectIntimateContent(userText, cfg.intimatePatterns).matched;
  if (!focused && !dependentOnly && allowIntimateRecall) {
    const intimateHits = engine.recall({
      query: cleanedQuery,
      layers: ["intimate"],
      project,
      allowFallback: false,
      strictness,
      limit: 2,
      touch: false,
      detailLevel: "l2",
    });
    if (Array.isArray(intimateHits) && intimateHits.length > 0) {
      hits.push(...intimateHits);
    }
  }
  const allowName = !focused && currentNames(engine, cfg);
  for (const item of [...idHits, ...(Array.isArray(hits) ? hits : [])]) {
    if (!item || !item.id || seenIds.has(item.id)) continue;
    if (item.verification_state === "doubted" || isSessionQuarantined(item.session_id, quarantinedSessions)) continue;
    if (!allowIntimateRecall && isIntimateProtectedRow(item, cfg)) continue;
    if (allowName && !allowName(item)) continue;
    seenIds.add(item.id);
    merged.push(item);
  }
  const filter = {
    minScore: typeof cfg.autoRecallMinScore === "number" ? cfg.autoRecallMinScore : 0.55,
    maxChars: maxInjectChars,
    maxItems: window,
    query: cleanedQuery,
    pollutionGuard,
    quarantinedSessions,
    excludeIds,
    verbatimTags: cfg.verbatimTags,
  };
  let kept = filterRecallResults(merged, filter);

  // Also search incremental-synced external knowledge sources (if configured)
  const rawExtHits = focused || dependentOnly ? [] : engine.searchExternalKnowledge(cleanedQuery, { project, limit: 2 });
  const extHits = pollutionGuard
    ? (Array.isArray(rawExtHits) ? rawExtHits : []).filter(
        (h) => !detectPollution(String(h?.preview || h?.abstract || ""), { title: h?.title || "" }).polluted
      )
    : rawExtHits;

  // Never replace an ordinary hit, a focused lookup, or a window switch.
  if (allowContinuation && !kept.length && !extHits?.length) {
    const quote = continuationQuote(engine, cfg, { session: convId, project, query: userText, previous, excludeIds });
    if (quote) {
      const basis = quote.basisQuote;
      const items = filterRecallResults(basis ? [basis, quote] : [quote], filter);
      if (!basis || items[0]?.id === basis.id) kept = items;
    }
  }

  const block = formatDynamicRecallBlock({
    items: kept,
    extHits,
    maxInjectChars,
    boundaryMode,
    pulseBlock,
    verbatimTags: cfg.verbatimTags,
  });

  if (block && kept.length > 0 && dedupTurns > 0) {
    dedupStore.recordInjected(
      convId,
      turnCount,
      kept.map((k) => k.id)
    );
  }

  return block;
}

function main(input) {
  const engine = new LanxiEngine();
  try {
    const cfg = engine.loadConfig();
    const convId = input.conversationId || "default";
    const userText = String(input.lastUserInput || "").trim();

    const previous = cfg.autoRecall && cfg.autoIngest ? previousTurn(engine, convId, userText) : null;
    const turnState = engine.recordTurnAndCheck(convId, userText);
    if (!turnState.isNewUserTurn) {
      return {};
    }

    const parts = [];

    try {
      const personaState = isPersonaMemoryDisabled(input, cfg.memoryDisabledPersonas, undefined, { config: cfg });
      if (personaState.disabled) {
        return {};
      }
      if (cfg.autoRecall || cfg.crossSessionPulse !== false) {
        const block = buildAutoRecallBlock(engine, cfg, userText, extractProjectName(input), {
          convId,
          turnCount: turnState.turnCount,
          previous,
        });
        if (block) parts.push(block);
      }
    } catch {
      // fail-open：召回链任何异常都不影响主流程
    }

    const interval = Number(cfg.turnReminderInterval ?? 10);
    if (interval > 0 && turnState.turnCount > 0 && turnState.turnCount % interval === 0) {
      parts.push(
        `【蓝汐长会话归档提醒（第 ${turnState.turnCount} 轮）】如有新的用户偏好、项目决策或关键结论尚未入库，请适时调用 cg_write / cg_reflect 归档。`
      );
    }

    if (parts.length === 0) return {};

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: parts.join("\n\n"),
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
