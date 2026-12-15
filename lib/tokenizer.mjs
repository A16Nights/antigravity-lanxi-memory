// Zero-dependency CJK + code-identifier tokenizer using Node 22 built-in Intl.Segmenter

const ZH_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "word" })
    : null;

const QUERY_STOPWORDS_RE =
  /(?:不需要的|不需要|有没有|做一做|看一看|试一试|先试试|主要是|主要|发现|稍微|调查|一下吧|一下|哪些|可能|原因|导致|导致的|试试|先试|然后|或者|以及|如果|因为|所以|但是|不过|其实|已经|现在|刚才|目前|之前|之后|可以|怎么|什么|这个|那个|这些|那些|我们|你们|他们|它们|咱们|自己|这里|那里|需要|认为|觉得|应该|是不是|能不能|要不要|好不好|没有|还是|就是|不是|帮我|给我|看看|好呀|好的|谢谢|只保留|保留|关掉|打开|开启|关闭|设置|独立|按钮|时候|地方|问题|情况|内容|方式|方法|[把被让给在从向往对跟和与或但而且只都也还又再先后就才那这也没不])/g;

const IDENT_RE = /^[A-Za-z0-9_]+$/;
const CJK_RUN_RE = /[\u4e00-\u9fff\u3400-\u4dbf]+/g;
const WORD_OR_CJK_RE = /[A-Za-z0-9_]+|[\u4e00-\u9fff\u3400-\u4dbf]+/g;

function segmentZhWords(cjkRun) {
  if (!ZH_SEGMENTER) return [];
  const words = [];
  for (const seg of ZH_SEGMENTER.segment(cjkRun)) {
    if (seg.isWordLike && seg.segment.length >= 2) {
      words.push(seg.segment);
    }
  }
  return words;
}

function splitCamelParts(ident) {
  return String(ident || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_]+/)
    .map((p) => p.toLowerCase())
    .filter((p) => p.length >= 2);
}

/**
 * Index-time tokenizer for SQLite FTS5.
 * Combines:
 * - Lowercased alphanumeric / snake_case / camelCase identifiers (+ split sub-parts)
 * - Intl.Segmenter('zh') multi-char words
 * - Overlapping CJK bigrams
 *
 * Design trade-off:
 * - Single-char CJK tokens are intentionally omitted for runs of length >= 2 to keep the
 *   FTS index compact and preserve tail terms in long Chinese documents (single-char queries
 *   fall back to SQL LIKE automatically).
 * - Document-level frequency capping (`docCounts`, max 3 occurrences per token) preserves
 *   BM25 TF signal for repeated title/body keywords while preventing repeated template
 *   headings or log prefixes from exhausting the 2400-token budget before reaching the tail.
 */
export function tokenizeForFts(text, maxChars) {
  // Preserve the opening and sample a small closing passage for final decisions.
  // Explicit maxChars remains a hard prefix limit. Never concatenate two words.
  const raw = String(text || "");
  let input = raw.slice(0, maxChars ?? 2500);
  if (maxChars == null && raw.length > 2500) {
    input = raw.length <= 2884 ? raw : input + "\n" + raw.slice(-384);
  }
  const tokens = [];
  const docCounts = new Map();
  const MAX_TOKEN_REPEAT = 3;
  const pushDocCapped = (tok) => {
    if (!tok) return;
    const prev = docCounts.get(tok) || 0;
    if (prev >= MAX_TOKEN_REPEAT) return;
    docCounts.set(tok, prev + 1);
    tokens.push(tok);
  };

  let m;
  WORD_OR_CJK_RE.lastIndex = 0;
  while ((m = WORD_OR_CJK_RE.exec(input)) !== null) {
    const seg = m[0];
    if (IDENT_RE.test(seg)) {
      const lower = seg.toLowerCase();
      pushDocCapped(lower);
      const parts = splitCamelParts(seg);
      for (const part of parts) {
        if (part !== lower) pushDocCapped(part);
      }
    } else {
      const chars = Array.from(seg);
      if (chars.length === 1) {
        pushDocCapped(chars[0]);
      } else {
        for (const w of segmentZhWords(seg)) {
          pushDocCapped(w);
        }
        for (let i = 0; i + 1 < chars.length; i++) {
          pushDocCapped(chars[i] + chars[i + 1]);
        }
      }
    }
    if (tokens.length >= 2400 && maxChars != null) break;
  }
  if (tokens.length > 2400) {
    if (maxChars == null && raw.length > 2500) {
      return tokens.slice(0, 2080).concat(tokens.slice(-320)).join(" ");
    }
    tokens.length = 2400;
  }
  return tokens.join(" ");
}

/**
 * Query-time term extractor aligned with tokenizeForFts.
 * Lifts the old 24-term hard cutoff to 48 and prioritizes identifiers & segmented words
 * so long queries do not silently drop trailing keywords or error names.
 */
export function extractQueryTerms(query, { filterStopwords = false, maxTerms = 48 } = {}) {
  let raw = String(query || "").trim();
  if (!raw) return [];
  if (filterStopwords) {
    // Remove connective language before generating overlapping CJK bigrams. Preserve
    // literal identifiers (including underscores) and non-question technical searches.
    raw = raw.replace(/^(?:麻烦|请|可以|能否|能不能|帮我|给我)*(?:推荐|建议|找找|查找)(?:一下|几个|几家|一些|一款|个|款)/, "")
      .replace(/(?:对比|比较|分别|哪款|哪个|哪种|哪家|来着|多少|什么时候)/g, " ")
      .replace(QUERY_STOPWORDS_RE, " ");
    const request = /^(?:(?:can|could|would|will) you (?:please )?|please )(?:recommend|suggest|give me|find me|help me find)\b/i;
    if (request.test(raw)) {
      const topic = raw.replace(request, "").replace(/\b(?:some|any|a|an|the|my|I|that|might|would|can|you|your|me|with|around|find|for|to|or|are|is|at|in|on|have|current|upcoming|recent|good|interesting|help)\b/gi, " ");
      if (/[a-z]{3,}/i.test(topic)) raw = topic;
    }
    if (/\b(?:what|where|when|why|which|who|how|does|did|could|would)\b/i.test(raw)) {
      raw = raw.replace(/\b(?:what|where|when|why|which|who|how|do|does|did|would|could|is|are|was|were|the|an|my|we|our|me|to|and|in|on|at|she|her|him|he|it|for|of|that|with|from|his|their|they|by|about|been|has|have|had)\b/gi, " ");
    }
  }
  // A shared comparison property produces short clauses such as "甲 纸张" or "A 纸张".
  const shortLabel = /^(?:[A-Z0-9]\s+[\u3400-\u9fff]|[\u3400-\u9fff]\s+[A-Za-z0-9\u3400-\u9fff])/.test(raw);
  const limit = Math.max(8, Math.min(64, Number(maxTerms) || 48));
  const primary = [];
  const bigrams = [];
  const seen = new Set();

  const pushUnique = (bucket, term) => {
    if (!term || seen.has(term)) return;
    seen.add(term);
    bucket.push(term);
  };

  let m;
  WORD_OR_CJK_RE.lastIndex = 0;
  while ((m = WORD_OR_CJK_RE.exec(raw)) !== null) {
    const seg = m[0];
    if (IDENT_RE.test(seg)) {
      const lower = seg.toLowerCase();
      // Keep labels in "方案 A" / "版本 2" and standalone comparison clauses.
      if (filterStopwords && lower.length < 2 && !(shortLabel && m.index === 0) && raw.trim() !== seg &&
          !/[\u3400-\u9fff]\s*$/.test(raw.slice(Math.max(0, m.index - 3), m.index))) continue;
      pushUnique(primary, lower);
    } else {
      // Multi-char words from Intl.Segmenter go into primary bucket
      for (const w of segmentZhWords(seg)) {
        pushUnique(primary, w);
      }
      const chars = Array.from(seg);
      if (chars.length === 1) {
        if (!filterStopwords || (shortLabel && m.index === 0)) pushUnique(bigrams, chars[0]);
      } else {
        for (let i = 0; i + 1 < chars.length; i++) {
          // A segmented word such as 目的 is already in primary. Avoid promoting
          // a coincidental bridge such as 铃的 in 风铃的正文 over the subject itself.
          if (filterStopwords && (chars[i] === "的" || chars[i + 1] === "的")) continue;
          pushUnique(bigrams, chars[i] + chars[i + 1]);
        }
      }
    }
  }

  // Merge primary terms first (identifiers + segmented words), then fill with bigrams
  const merged = [];
  for (const t of primary) {
    if (merged.length >= limit) break;
    merged.push(t);
  }
  for (const t of bigrams) {
    if (merged.length >= limit) break;
    merged.push(t);
  }
  return merged;
}

// Expand ordinary English questions locally, keeping quoted literals and code lookups exact.
// Each word has at most four forms. An inflection helps ranking, not corroboration.
function englishForms(word) {
  const forms = new Set([word]);
  const add = form => { if (form.length >= 4) forms.add(form); };
  if (/(ies|ied)$/.test(word)) add(word.slice(0, -3) + "y");
  else if (/(ches|shes|xes|sses)$/.test(word)) add(word.slice(0, -2));
  else if (/s$/.test(word)) {
    if (!/(ss|is|us|ics)$/.test(word)) add(word.slice(0, -1));
  } else if (/(ing|ed)$/.test(word)) {
    const stem = word.replace(/(ing|ed)$/, "");
    add(stem);
    add(stem + "e");
    if (/([bdgmnprt])\1$/.test(stem)) add(stem.slice(0, -1));
  } else {
    add(word + "s");
    add(word + (word.endsWith("e") ? "d" : "ed"));
    add(word.replace(/e$/, "") + "ing");
  }
  return [...forms];
}

// Query-side alternatives use phrases, not a bag of subwords. This lets cache_key_builder
// match CacheKeyBuilder in existing indexes without making "builder" a hit on its own.
export function recallTerms(query, terms = extractQueryTerms(query, { filterStopwords: true })) {
  // A one-character comparison target (甲 vs 乙) can still be a literal LIKE hit.
  if (!terms.length && /^[\u3400-\u9fff]$/.test(String(query).trim())) terms = [query.trim()];
  // In a short label clause, a detached digit elsewhere in the note is not "方案2".
  const label = /^([\u3400-\u9fff]{2,8})\s*([a-z0-9])$/i.exec(String(query).trim());
  const natural = /^(what|when|where|who|why|which|how|can you|could you|would you)\b/i.test(query) && !/[`"_\\/:=]/.test(query);
  const variants = new Map();
  for (const word of String(query || "").match(/[a-z0-9_]+/gi) || []) {
    const key = word.toLowerCase();
    if (!terms.includes(key) || word.length > 120) continue;
    const parts = splitCamelParts(word);
    if (parts.length > 1 && parts.length <= 8 && parts.join("") === key.replaceAll("_", "")) {
      variants.set(key, parts);
    }
  }
  return terms.map(term => {
    if (label && term === label[2].toLowerCase()) {
      return { term, forms: [label[1] + term, label[1] + " " + term], fts: `"${term}"` };
    }
    if (natural && /^[a-z]{4,22}$/.test(term) && query.includes(term)) {
      const forms = englishForms(term);
      if (forms.length > 1) {
        return { term, forms, inflected: true, fts: "(" + forms.map(f => `"${f}"`).join(" OR ") + ")" };
      }
    }
    const parts = variants.get(term);
    const forms = parts ? [...new Set([term, ...["", " ", "_", "-"].map(s => parts.join(s))])] : [term];
    const fts = parts ? `("${term}" OR "${parts.join(" ")}")` : `"${term}"`;
    return { term, forms, fts };
  });
}

// Literal mode is opt-in. Preserve internal spaces and punctuation exactly, with
// one bounded, case-sensitive substring and no FTS syntax or query expansion.
export function literalTerm(query) {
  const term = String(query ?? "").trim();
  if (!term || term.length > 128 || term.includes("\0") || !term.isWellFormed()) {
    throw new Error("literal 需要 1–128 个有效字符，不能含空字符");
  }
  return { term, forms: [term], literal: true };
}

// Retain original offsets and camel-case boundaries. "port" is a term in ServerPort,
// server_port and 服务port, but not in export or port2. CJK bigrams remain substrings.
export function recallMatcher(text) {
  const lower = text.replace(/[A-Z]+/g, word => word.toLowerCase());
  function boundary(i) {
    if (i <= 0 || i >= text.length) return true;
    const left = text[i - 1], right = text[i];
    if (!/[a-z0-9]/i.test(left) || !/[a-z0-9]/i.test(right)) return true;
    return /[A-Z]/.test(right) && (/[a-z0-9]/.test(left) || /[a-z]/.test(text[i + 1] || ""));
  }
  function find(form, from = 0) {
    let at = lower.indexOf(form, from);
    const start = /^[a-z0-9_]/.test(form), end = /[a-z0-9_]$/.test(form);
    while (at >= 0) {
      if ((!start || boundary(at)) && (!end || boundary(at + form.length))) break;
      at = lower.indexOf(form, at + 1);
    }
    return at;
  }
  return { find, has: t => t.forms.some(f => find(f) >= 0) };
}

/**
 * Extract 2-char CJK chunks for short-query LIKE fallback when FTS5 yields no hits.
 */
export function extractShortCjkTerms(query) {
  const raw = String(query || "").trim();
  if (!raw) return [];
  const out = [];
  const seen = new Set();
  let m;
  CJK_RUN_RE.lastIndex = 0;
  while ((m = CJK_RUN_RE.exec(raw)) !== null) {
    const seg = m[0];
    if (seg.length >= 2 && seg.length <= 4 && !seen.has(seg)) {
      seen.add(seg);
      out.push(seg);
    }
    const chars = Array.from(seg);
    for (let i = 0; i + 1 < chars.length; i++) {
      const bg = chars[i] + chars[i + 1];
      if (!seen.has(bg)) {
        seen.add(bg);
        out.push(bg);
      }
    }
    if (out.length >= 6) break;
  }
  return out.slice(0, 6);
}

export function buildFtsQuery(query, options = {}) {
  const terms = extractQueryTerms(query, options);
  if (terms.length === 0) return "";
  return terms.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}
