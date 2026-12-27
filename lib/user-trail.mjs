// Optional cg_read context projection. No preference inference and no writes.
// Keep only information attributable to a user-labelled portion of a record.
// The anchor is still handled by the normal full/range read and hash checks.
import { redactSecrets } from "./ai-client.mjs";
import { sanitizeUntrustedContext } from "./kv-inject.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { detectPollution, matchesIgnoreTemplate } from "./pollution-guard.mjs";

export function trailEligible(row, cfg, at) {
  return row.layer === "episodic" && row.lifecycle_state === "active" &&
    row.verification_state !== "doubted" && !row.superseded_by &&
    (row.valid_from == null || row.valid_from <= at) &&
    (row.valid_until == null || row.valid_until > at) &&
    Number.isFinite(row.created_at) && row.created_at <= at &&
    !isIntimateProtectedRow(row, { ...cfg, intimateGuardEnabled: true });
}

function userText(row) {
  if (row.role !== "user" || typeof row.body !== "string" || row.source === "verbatim-ingest") return "";
  const body = row.body;
  // Avoid treating partial or malformed envelopes as ordinary user statements.
  if (row.source === "auto-ingest") {
    const asked = /^\*\*用户问题\*\*[：:]/.exec(body);
    const note = /^\*\*用户记录\*\*[：:]/.exec(body);
    if (!asked && !note) return "";
    const end = body.indexOf("**回应摘要**");
    if (asked && end < 0) return "";
    return body.slice((asked || note)[0].length, end < 0 ? body.length : end).trim();
  }
  if (/\*\*(?:用户问题|用户记录|回应摘要|回应原话[^*]{0,20})\*\*|(?:^|\n)\s*(?:助手|助理|assistant|system)\s*[:：]/i.test(body)) return "";
  return body.trim();
}

export function userExcerpt(row, cfg, at) {
  if (!trailEligible(row, cfg, at)) return;
  const text = userText(row);
  if (!text || detectPollution(text).polluted || matchesIgnoreTemplate(text, cfg.ingestIgnoreTemplates).matched) return;
  const safe = sanitizeUntrustedContext(redactSecrets(text)).trim();
  if (!safe) return;
  const excerpt = safe.length <= 240 ? safe : safe.slice(0, 240).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  if (!excerpt) return;
  return { id: row.id, created_at: row.created_at, role: "user", excerpt,
    clipped: excerpt.length < safe.length, filtered: text !== safe, verification_state: row.verification_state };
}
