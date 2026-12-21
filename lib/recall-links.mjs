// Optional 96-bit English word signatures. One immutable, offline vocabulary.
// No document vectors, query cache, history writes or additional index.
import { readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";

const count = 8000;
const digest = "d374bf61dfc387a60fb934b6123da80d4b5ec378626cdc61f4804102a1e20819";
let index;
function load() {
  const file = new URL("recall-links.txt", import.meta.url);
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 216 * 1024) return null;
    const raw = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    if (createHash("sha256").update(raw).digest("hex") !== digest) return null;
    const terms = [], ids = new Map();
    const bits = Buffer.alloc(count * 12);
    // The digest pins both the vocabulary and the layout. Do not retain
    // thousands of small Buffer objects or an extra copy of the encoded data.
    for (const row of raw.matchAll(/^([a-z]{3,20})\t([A-Za-z0-9+/]{16})$/gm)) {
      const n = terms.length;
      if (n >= count || bits.write(row[2], n * 12, 12, "base64") !== 12) return null;
      terms.push(row[1]);
      ids.set(row[1], n);
    }
    if (ids.size === count) return { ids, terms, codes: new Uint32Array(bits.buffer, bits.byteOffset, count * 3) };
  } catch { /* Missing local data is a supported configuration. */ }
  return null;
}

const generic = new Set(`
  feel feeling know improve comes later lately ways worth useful professional personal effective
  someone thing things creative suggestions alternatives activities advice helpful examples example
  avoid again because away might should could have making using looking exciting everyday familiar
  common tips good best great hoping starting make worth tell easy maybe kind options better getting
  sometimes feels often even simply matter something anyone quick interesting real thanks wondering
`.trim().split(/\s+/));

function root(word) {
  if (generic.has(word)) return;
  const ids = index.ids;
  return ids.get(word) ?? ids.get(word.replace(/ies$/, "y")) ??
    ids.get(word.replace(/(?:s|ing|ed)$/, "")) ?? ids.get(word.replace(/(?:ing|ed)$/, "e")) ??
    ids.get(word.replace(/(?:es|ly)$/, ""));
}

// Count differing signs. The score is the cosine of two equal-length
// {-1, +1} vectors. Bit order within the packed words has no effect.
function countBits(value) {
  value -= value >>> 1 & 0x55555555;
  value = (value & 0x33333333) + (value >>> 2 & 0x33333333);
  return Math.imul((value + (value >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function similarity(codes, a, b) {
  const diff = countBits(codes[a] ^ codes[b]) + countBits(codes[a + 1] ^ codes[b + 1]) +
    countBits(codes[a + 2] ^ codes[b + 2]);
  return 1 - diff / 48;
}

// Keep the original surface words for evidence. Inflected forms share a
// vote and repeated terms cannot inflate the similarity of a passage.
function encode(text, limit) {
  const ids = [], words = [];
  for (const m of text.matchAll(/[a-z]{3,}/g)) {
    const word = m[0], id = root(word);
    if (id === undefined || ids.includes(id * 3)) continue;
    ids.push(id * 3);
    words.push(word);
    if (ids.length === limit) break;
  }
  if (!ids.length) return;
  let norm = ids.length;
  for (let i = 0; i < ids.length; i++) for (let j = 0; j < i; j++) {
    norm += 2 * similarity(index.codes, ids[i], ids[j]);
  }
  if (norm > 1e-6) return { ids, words, norm: Math.sqrt(norm) };
}

export function topicVector(text) {
  if (index === undefined) index = load();
  if (index) return encode(text, 10);
}

// Reuse vacant slots of the supplementary FTS pass. Only the small public
// word table is scanned. No user rows are read by this function.
export function associates(topic, claimed, slots) {
  if (!topic || !index || !Number.isInteger(slots) || slots <= 0) return [];
  slots = Math.min(slots, 20);
  const { codes, terms } = index;
  const order = [], scores = [];
  const ids = topic.ids, scale = 0.75 / topic.norm;
  for (let i = 0; i < count; i++) {
    let total = 0, peak = -1;
    for (let j = 0; j < ids.length; j++) {
      const score = similarity(codes, ids[j], i * 3);
      total += score;
      if (score > peak) peak = score;
    }
    const score = scale * total + peak * 0.50;
    if (peak <= 0.18 || score < 0.35 || (order.length === slots && score <= scores[slots - 1])) continue;
    const word = terms[i];
    if (word.length < 4 || generic.has(word) || claimed.has(word) || ids.includes(i * 3)) continue;
    let at = scores.length;
    while (at && scores[at - 1] < score) at--;
    scores.splice(at, 0, score);
    order.splice(at, 0, word);
    if (order.length > slots) { order.pop(); scores.pop(); }
  }
  return order;
}

export function affinity(topic, text) {
  if (!topic) return;
  const doc = encode(text.slice(0, 1400), 24);
  if (!doc) return;
  let total = 0, peak = -1, term;
  for (const a of topic.ids) for (let i = 0; i < doc.ids.length; i++) {
    const score = similarity(index.codes, a, doc.ids[i]);
    total += score;
    if (score > peak) { peak = score; term = doc.words[i]; }
  }
  const mean = total / (topic.norm * doc.norm);
  const score = 0.75 * mean + 0.5 * peak;
  return { term, score, peak, mean, size: doc.ids.length };
}
