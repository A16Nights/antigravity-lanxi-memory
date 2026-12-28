import { parseTemporalCue } from "./date-recall.mjs";
import { checkUnixSeconds } from "./engine-utils.mjs";
import { literalTerm } from "./tokenizer.mjs";
import { normalizeAlternatives, withAlternatives } from "./retrieval-enhancements.mjs";

// Only the first repeat in an unchanged interval needs a scan. A fresh database
// commit, a local tool write or a clock moving backwards invalidates the bound.
const windows = new WeakMap();
function sameInterval(cache, db, dataVersion, since, now) {
  if (now < since) return false;
  const epoch = cache.getVersion();
  const prior = windows.get(cache);
  if (prior?.db === db && prior.dataVersion === dataVersion && prior.epoch === epoch &&
      since >= prior.start && since < prior.end) return now < prior.end;

  // No persistent time index or background sweep. The existing validity index
  // covers the second MIN. Read both boundaries from the same SQLite snapshot.
  const next = db.prepare(`SELECT
    (SELECT MIN(valid_from) FROM nodes NOT INDEXED WHERE lifecycle_state = 'active' AND valid_from > ?) AS starts,
    (SELECT MIN(valid_until) FROM nodes WHERE lifecycle_state = 'active' AND valid_until > ?) AS expires`)
    .get(since, since);
  const end = Math.min(next.starts ?? Infinity, next.expires ?? Infinity);
  windows.set(cache, { db, dataVersion, epoch, start: since, end });
  return now < end;
}

// Keep Antigravity and DSH on the same retrieval contract. Only MCP supplies a dedup cache.
export async function runRecallTool(engine, args, cache) {
  if (args.asOf != null) checkUnixSeconds(args.asOf, "asOf");
  if (args.assist !== undefined && typeof args.assist !== "boolean") throw new Error("assist 需要布尔值");
  if (args.phoneticNames !== undefined && typeof args.phoneticNames !== "boolean") {
    throw new Error("phoneticNames 需要布尔值");
  }
  const options = {
    // Include the explicit opt-in in the same key as all other retrieval settings.
    ...(args.phoneticNames === true ? { phoneticNames: true } : {}),
    assist: args.assist !== false,
    literal: args.literal === true,
    alternatives: normalizeAlternatives(args.query, args.alternatives, args.literal === true),
    query: args.literal === true ? literalTerm(args.query).term : String(args.query || "").trim().replace(/\s+/g, " "),
    layers: args.layers,
    project: String(args.project || "").trim(),
    strictProject: Boolean(args.strictProject),
    limit: args.limit ?? 8,
    includeExpired: Boolean(args.includeExpired),
    includeHistorical: Boolean(args.includeHistorical || args.includeSuperseded),
    asOf: Number.isFinite(args.asOf) ? args.asOf : null,
    detailLevel: args.detailLevel || "l1",
    coverageMode: args.coverageMode || "auto",
    includeEvidence: Boolean(args.includeEvidence || args.debug),
    debug: Boolean(args.debug),
    maxChars: args.maxChars,
  };
  if (options.strictProject && !options.project) throw new Error("strictProject 需要指定 project");
  if (options.maxChars != null) {
    if (!Number.isInteger(options.maxChars) || options.maxChars < 512 || options.maxChars > 32000) {
      throw new Error("maxChars 需要 512 到 32000 之间的整数");
    }
    if (options.debug || String(options.detailLevel).trim().toLowerCase() === "l2") {
      throw new Error("精简召回 maxChars 不能与 debug 或 l2 完整正文一起使用");
    }
  }
  let key;
  const ts = Date.now() / 1000;
  const dateCue=!options.literal && !options.alternatives.length && options.asOf===null && parseTemporalCue(options.query,ts);
  // A cached "yesterday" changes at midnight even without a database write.
  if (cache && !options.debug && !dateCue) {
    // data_version changes on commits from other connections (hooks, Starfield, DSH).
    const version = engine.db.prepare("PRAGMA data_version").get().data_version;
    key = JSON.stringify([cache.getVersion(), version, options]);
    const hit = cache.get(key);
    if (hit && (options.asOf !== null || sameInterval(cache, engine.db, version, hit.ts, ts))) {
      return structuredClone(hit.response);
    }
  }

  // External chunks have no historical versions. Never present today's file as a past fact.
  const externalHits = options.query && options.asOf === null && !dateCue?.recordWindow
    ? withAlternatives(options.alternatives, (q = options.query) => engine.searchExternalKnowledge(q, {
        project: options.project, strictProject: options.strictProject, limit: 3,
        assist: options.assist && !options.alternatives.length,
        literal: options.literal, neighborWindow: options.maxChars || options.literal ? 0 : 1, coverageMode: options.coverageMode,
      }), 3)
    : [];
  // Inspecting another date or an expired version should not reinforce it
  // for present-day recall, even in compact mode.
  const inspectTime = options.asOf !== null || options.includeHistorical || options.includeExpired;
  const result = await engine.recallHybrid({ ...options, externalHits, touch: !inspectTime });
  const response = !options.maxChars && externalHits.length
    ? { ...(options.includeEvidence ? result : { memories: result }), externalHits }
    : result;
  if (key) cache.set(key, { ts, response: structuredClone(response) });
  return response;
}
