// Conventional episodic text only. The verbatim and private channels keep
// their own policy. Both hosts should store the same spelling and line breaks.
import { sanitizeIngestSnippet } from "./pollution-guard.mjs";
import { offersChoice, choicePrompt } from "./decision-reference.mjs";
import { relativeTurnDay } from "./user-trail.mjs";
import { decisionSignal } from "./decision-signals.mjs";

// A filtered turn can include a new question or an entirely different
// menu. Record only the loss of continuity in the existing dedup state.
export function skippedTurn(engine, session, user, assistant, trivial) {
  if (!session || session === "default") return;
  if (changesContext(assistant) || /[?？]/u.test(user) || (!trivial && !decisionSignal(user))) {
    engine.sqliteStore.interruptIngestSequence(session);
  }
}

function changesContext(text) {
  return !!text && (/[?？]/u.test(text) || offersChoice(text));
}

// Repeating the question with *different* visible alternatives is not a
// retry. A short choice still only stores user text, never its hidden reply.
export function prepareTurn(engine, session, user, body, reply, shortKind, userAt) {
  const visible = body.split("**回应摘要**")[1];
  const day = shortKind === "short-fact" && relativeTurnDay(user, userAt);
  const key = day ? JSON.stringify([user,day]) :
    visible && choicePrompt(body) ? JSON.stringify([user, visible]) : user;
  const { shouldIngest, contextGap } = engine.shouldIngestAndMark(session, key);
  const after = (!visible || (visible.endsWith("…") && !changesContext(visible))) && changesContext(reply);
  if (!shouldIngest) {
    if (after) engine.sqliteStore.interruptIngestSequence(session);
    return { shouldIngest };
  }
  const gap = contextGap ? (after ? "both" : "before") : after ? "after" : null;
  return { shouldIngest, decisionGap: gap };
}

export function capIngestText(text, cap = 60000) {
  if (text.length <= cap) return text;
  return (
    text
      .slice(0, cap - 1)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd() + "…"
  );
}

export function formatCleanIngestText(rawText, maxChars = 0, { assistant = false, guard = true } = {}) {
  const raw = String(rawText || "");
  const cap =
    Number.isFinite(Number(maxChars)) && Number(maxChars) > 0
      ? Math.min(60000, Math.max(200, Math.floor(Number(maxChars))))
      : 60000;
  // Retain the configured short-summary path. Check one extra character
  // so a future reader can recognize the cut and avoid quoting a fragment.
  if (assistant && guard && cap <= 400) return capIngestText(sanitizeIngestSnippet(raw, cap + 1), cap);
  const cleaned = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => {
      // Keep main's plain-text cleanup even with the optional pollution
      // filter disabled. Do not trim the lines that actually get stored.
      const t = line.trim();
      if (/^at\s+(?:async\s+)?[\w$.<>]+\s+\([^)]+:\d+:\d+\)/.test(t)) return false;
      return !/^(?:FullyQualifiedErrorId|CategoryInfo)\s*:/i.test(t);
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return capIngestText(cleaned, cap);
}
