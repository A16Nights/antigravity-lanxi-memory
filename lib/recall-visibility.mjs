// Current background only. Historical/manual recall has its own as-of rules.
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { isVerbatimProtectedRow } from "./organizer.mjs";
import { parseNodeExtra, safeJsonParse, sha256Short } from "./engine-utils.mjs";
import { isSessionQuarantined } from "./pollution-guard.mjs";

// A short, stand-alone fact is exempt from consolidation like a menu
// answer, but it can still be cited. Keep all verbatim tags and patterns.
export function restrictedAccount(row, cfg) {
  if (!row || row.source === "verbatim-ingest") return true;
  const tags = row.tags ?? safeJsonParse(row.tags_json, []);
  if (!Array.isArray(tags)) return true;
  if (!tags.includes("short-fact")) return isVerbatimProtectedRow(row, cfg);
  if (cfg.captureShortContext !== true || cfg.verbatimTags?.includes("short-fact")) return true;
  return isVerbatimProtectedRow({ ...row, tags: tags.filter((t) => t !== "short-fact") }, cfg);
}

export function currentBackground(row, cfg, at) {
  return (
    !!row?.id &&
    row.lifecycle_state === "active" &&
    row.verification_state !== "doubted" &&
    Number.isFinite(row.created_at) &&
    row.created_at <= at &&
    (row.valid_from == null || row.valid_from <= at) &&
    (row.valid_until == null || row.valid_until > at) &&
    (!row.superseded_by || row.valid_until > at) &&
    !isSessionQuarantined(row.session_id, cfg.quarantinedSessions) &&
    !isIntimateProtectedRow(row, { ...cfg, intimateGuardEnabled: true })
  );
}

// Accept seconds, milliseconds and unambiguous ISO instants. Missing host
// timestamps fall back to observation time, never to a later session cursor.
function hostInstant(value, ceiling) {
  const t =
    typeof value === "number"
      ? value >= 1e11
        ? value / 1000
        : value
      : typeof value === "string" && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/iu.test(value)
        ? Date.parse(value) / 1000
        : NaN;
  if (Number.isFinite(t) && t > 0 && t <= ceiling) return t;
}
export function observedAt(value, fallback = Date.now() / 1000, ceiling = fallback) {
  return hostInstant(value, ceiling) ?? fallback;
}

// Existing rows may have no host clock. When a timestamp was supplied,
// an invalid or future value is not evidence of chronological order.
export function validTurnTime(row) {
  if (!Number.isFinite(row?.created_at)) return false;
  if (row.source !== "auto-ingest" || row.role !== "user") return true;
  const stamp = parseNodeExtra(row)?.turn_times?.user;
  return stamp == null || Number.isFinite(hostInstant(stamp, row.created_at));
}

export function spokenAt(row) {
  return row.source === "auto-ingest" && row.role === "user"
    ? observedAt(parseNodeExtra(row)?.turn_times?.user, row.created_at)
    : row.created_at;
}

// Persist IDs as short checksums for correlation, never arbitrary host text.
// An omitted clock marker indicates plugin observation, not exact host time.
const idMark = (value) =>
  (typeof value === "string" && value.length > 0 && value.length <= 256) || Number.isSafeInteger(value)
    ? sha256Short(String(value))
    : undefined;
export function turnTimes(
  userAt,
  replyAt,
  hasReply,
  { userStep, stepIndex, hostUserAt, messageId, responseId, unbound } = {}
) {
  const at = Date.now() / 1000;
  const u = observedAt(userAt, at);
  const a = observedAt(replyAt, at);
  const pair = { user: u };
  if (hostInstant(hostUserAt, at) === u) pair.user_host = true;
  const userMark = idMark(messageId);
  if (userMark) pair.user_message = userMark;
  if (Number.isSafeInteger(userStep) && userStep >= 0) pair.user_step = userStep;
  if (hasReply && a >= u) {
    pair.assistant = a;
    if (unbound) pair.assistant_unbound = true;
    if (hostInstant(replyAt, at) === a) pair.assistant_host = true;
    const replyMark = idMark(responseId);
    if (replyMark) pair.assistant_message = replyMark;
    if (Number.isSafeInteger(stepIndex) && stepIndex >= 0) pair.assistant_step = stepIndex;
  }
  return { turn_times: pair };
}
