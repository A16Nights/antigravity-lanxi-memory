export const COVERAGE_INTENT_RE = /每个|所有|全部|分别|汇总|对比|比较|列出|总览|各个|逐一|盘点|all\s+docs|every\s+doc|compare/i;

export function hasCoverageIntent(query) {
  return COVERAGE_INTENT_RE.test(String(query ?? ""));
}

function normalize(text) {
  return String(text ?? "").trim().replace(/\s+/g, " ");
}

function redundant(a, b) {
  let shared = 0;
  for (const term of a) if (b.has(term)) shared++;
  return shared === Math.min(a.size, b.size) || shared / (a.size + b.size - shared) >= 0.85;
}

export function planLocalQuery(query, extractQueryTermsFn) {
  const primaryQuery = normalize(query);
  const suggestedCoverageMode = hasCoverageIntent(query) ? "diverse" : "relevance";
  const result = {
    primaryQuery,
    subQueries: [],
    queries: [primaryQuery],
    isDecomposed: false,
    suggestedCoverageMode,
  };
  const parts = primaryQuery
    .replace(/与([^；;,，]+?)的关系/g, ";$1")
    .split(/[；;]|以及|还有|同时|并且|对比|区别|\bvs\b\.?/i);
  if (parts.length === 1 && !/[,，]/.test(primaryQuery)) return result;

  function clause(text) {
    const terms = extractQueryTermsFn(text, { filterStopwords: true });
    return { text, terms: new Set(terms.map(t => normalize(t).toLowerCase()).filter(Boolean)) };
  }

  const selected = [];
  for (const part of parts) {
    const text = part.trim().replace(/^[,，]+|[,，]+$/g, "").trim();
    if (!text) continue;
    let clauses = text.split(/[,，]/).map(s => clause(s.trim()));
    if (clauses.length > 1 && clauses.some(c => c.terms.size < 2)) {
      clauses = [clause(text)];
    }
    for (const candidate of clauses) {
      if (!candidate.terms.size) continue;
      const duplicate = selected.findIndex(c => redundant(c.terms, candidate.terms));
      if (duplicate < 0) selected.push(candidate);
      else if (candidate.terms.size > selected[duplicate].terms.size) selected[duplicate] = candidate;
      if (selected.length === 2) break;
    }
    if (selected.length === 2) break;
  }
  // A single surviving clause is just a restatement of the primary query.
  if (selected.length < 2) return result;
  const subQueries = selected.map(c => c.text);
  return { ...result, subQueries, queries: [primaryQuery, ...subQueries], isDecomposed: true };
}

export function applyDiversitySelection(items, { limit, keyFn, mode = "relevance" }) {
  if (mode !== "diverse" || items.length <= limit || limit <= 0) return items.slice(0, limit);
  const seen = new Set();
  const selected = [];
  const deferred = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) {
      deferred.push(item);
      continue;
    }
    seen.add(key);
    selected.push(item);
    if (selected.length === limit) return selected;
  }
  return selected.concat(deferred.slice(0, limit - selected.length));
}

function covers(item, query) {
  if (item.matchedSubQueries?.includes(query)) return true;
  const text = `${item.title ?? ""} ${item.body ?? item.preview ?? ""}`.toLowerCase();
  const words = normalize(query).toLowerCase().split(" ");
  return words.every(word => word && text.includes(word));
}

export function assessRecallEvidence(items, {
  subQueries = [], externalHits = [], vectorUsed = false,
} = {}) {
  const all = [...items, ...externalHits];
  const origins = new Set();
  let directHitCount = externalHits.length;
  let crossValidatedCount = 0;
  let highCoverage = false;
  for (const item of items) {
    if (item.id != null) origins.add(`memory:${item.id}`);
    const channels = item.matchedChannels;
    const lexical = channels?.includes("lexical");
    const vector = channels?.includes("vector");
    if (lexical || vector || (!channels && item.score > 0)) {
      directHitCount++;
      if (item.termCoverage >= 0.85) highCoverage = true;
    }
    if ((lexical && vector) ||
        ((lexical || vector) && channels.includes("graph") && item.termCoverage >= 0.35)) {
      crossValidatedCount++;
    }
  }
  for (const hit of externalHits) {
    const origin = hit.doc_id || hit.rel_path || hit.id;
    if (origin) origins.add(`external:${origin}`);
    if (hit.termCoverage >= 0.85) highCoverage = true;
  }
  const hasAlerts = all.some(item => item.alerts?.length > 0 || item.verification_state === "doubted");
  const multi = subQueries.length > 1;
  const coveredSubQueries = multi
    ? subQueries.filter(q => all.some(item => covers(item, q))).length
    : 0;
  const incomplete = multi && coveredSubQueries < subQueries.length;
  const corroborated = crossValidatedCount > 0 || origins.size >= 2;
  let level;
  let reason;
  if (!all.length) {
    level = "NONE";
    reason = "没有检索结果";
  } else if (!directHitCount) {
    level = "WEAK";
    reason = "仅有间接线索，缺少直接命中";
  } else if (!hasAlerts && !incomplete && corroborated &&
             (directHitCount >= 2 || (!multi && highCoverage))) {
    level = "SUFFICIENT";
    reason = "直接命中且有多通道或多来源佐证";
  } else {
    level = "PARTIAL";
    reason = hasAlerts ? "存在冲突、过时或存疑告警"
      : incomplete ? "部分子查询缺少证据" : "直接命中或独立佐证不足";
  }
  return {
    level,
    reason,
    directHitCount,
    crossValidatedCount,
    uniqueOrigins: origins.size,
    coveredSubQueries,
    totalSubQueries: subQueries.length,
    hasAlerts,
    vectorUsed,
  };
}

export function createRecallDedupCache({ ttlMs = 20000, maxEntries = 32 } = {}) {
  const entries = new Map();
  let version = 0;

  // Fixed TTL and insertion order allow lazy expiry without a background timer.
  function expire(now) {
    for (const [key, entry] of entries) {
      if (entry.expiresAt > now) break;
      entries.delete(key);
    }
  }

  return {
    get(key) {
      expire(Date.now());
      return entries.get(key)?.value;
    },
    set(key, value) {
      if (maxEntries <= 0 || ttlMs <= 0) return;
      const now = Date.now();
      expire(now);
      entries.delete(key);
      entries.set(key, { value, expiresAt: now + ttlMs });
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    },
    invalidate() {
      version++;
      entries.clear();
    },
    getVersion() {
      return version;
    },
    size() {
      expire(Date.now());
      return entries.size;
    },
  };
}
