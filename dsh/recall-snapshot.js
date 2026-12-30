// Keep the KV prefix exactly stable while its displayed sources are current.
// No source text or configuration secrets are kept in the dependency map.
import { memoryProject, parseNodeExtra, safeJsonParse, sha256Short } from "../lib/engine-utils.mjs";
import { currentBackground } from "../lib/recall-visibility.mjs";

export function sectionPolicy(cfg, limit, maxChars) {
  // Session quarantine is checked per row; unrelated quarantines do not evict.
  return sha256Short(
    JSON.stringify([
      limit,
      maxChars,
      cfg.intimateFeatureEnabled,
      cfg.intimateGuardEnabled,
      cfg.intimatePatterns,
      cfg.intimateTags,
      cfg.pollutionGuardEnabled,
      cfg.ingestTemplateFilterEnabled,
      cfg.ingestIgnoreTemplates,
      cfg.verbatimTags,
    ])
  );
}

export function sectionSource(row) {
  const hash = row.content_hash || sha256Short(`${row.layer}\n${row.body}`);
  const extra = parseNodeExtra(row);
  // A scheduled replacement changes updated_at, valid_until and bookkeeping
  // immediately. It does not change the current statement until that instant.
  return sha256Short(
    JSON.stringify([
      row.id,
      hash,
      row.layer,
      row.role,
      row.source,
      row.session_id,
      row.created_at,
      row.title,
      row.abstract,
      row.importance,
      !!row.protected,
      row.verification_state,
      memoryProject(row),
      extra?.source_ref,
      extra?.turn_times,
      row.tags ?? safeJsonParse(row.tags_json, []),
      row.aliases ?? safeJsonParse(row.aliases_json, []),
    ])
  );
}

export function reusableSection(engine, cfg, sources, at) {
  if (!sources.size || engine.sqliteStore?.schemaVersionMismatch) return false;
  // Cross-process writes and a time boundary with no intervening write both
  // matter. Batch only the IDs that survived the final character budget.
  const ids = Array.from(sources.keys());
  const rows = engine.db
    .prepare(
      `SELECT id, content_hash, layer, role, source, session_id, created_at,
    title, abstract, importance, protected, verification_state, lifecycle_state,
    valid_from, valid_until, superseded_by, tags_json, aliases_json, extra_json
    FROM nodes WHERE id IN (${ids.map(() => "?").join(",")})`
    )
    .all(...ids);
  return (
    rows.length === ids.length &&
    rows.every((row) => currentBackground(row, cfg, at) && sectionSource(row) === sources.get(row.id))
  );
}
