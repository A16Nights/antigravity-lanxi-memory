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
export function tokenizeForFts(text, maxChars = 2500) {
  const input = String(text || "").slice(0, maxChars);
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
    if (tokens.length >= 2400) break;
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
    raw = raw.replace(QUERY_STOPWORDS_RE, " ");
  }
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
      if (filterStopwords && lower.length < 2) continue;
      pushUnique(primary, lower);
    } else {
      // Multi-char words from Intl.Segmenter go into primary bucket
      for (const w of segmentZhWords(seg)) {
        pushUnique(primary, w);
      }
      const chars = Array.from(seg);
      if (chars.length === 1) {
        if (!filterStopwords) pushUnique(bigrams, chars[0]);
      } else {
        for (let i = 0; i + 1 < chars.length; i++) {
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
