// Offline retrieval adaptations. No answers, gold IDs, category labels or translations
// are given to the engine. Source URLs and hashes are in docs/recall-assist.md.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";

const [root, suite = "all", ...flags] = process.argv.slice(2);
if (!root || !["all", "prefeval", "xquad", "obs"].includes(suite)) {
  throw new Error("node benchmarks/transfer.mjs <public-data-dir> [all|prefeval|xquad|obs] [--outcomes] [--off]");
}
const sha = value => createHash("sha256").update(value).digest("hex");
const prefFiles = [
  "education_learning_styles", "education_resources", "entertain_games", "entertain_music_book",
  "entertain_shows", "entertain_sports", "lifestyle_beauty", "lifestyle_dietary", "lifestyle_fit",
  "lifestyle_health", "pet_ownership", "professional_work_location_style", "shop_fashion",
  "shop_home", "shop_motors", "shop_technology", "travel_activities", "travel_hotel",
  "travel_restaurant", "travel_transportation",
];
const hashes = {
  prefeval: "6985029cb6a3163ca1813225eb019ee34c3806dc82e88d537eeaed07de1dee5b",
  "en-US": "475995992fde014e6abb52293435c50892726c66d62e0c9857b62779dc8f7cb3",
  "zh-CN": "2876da47545f1a87bc7b39186225b8dafb938f6404a085b32d6bb65bb94fec83",
  en: "e4c57d1c9143aaa1c5d265ba5987a65f4e69528d2a98f29d6e75019b10344f29",
  zh: "691d0b3359bc6b8faa8de931dfdfe21d50a65861ae348e32a0d1a0190b0c8835",
};
function load(names, key) {
  const files = names.map(name => fs.readFileSync(path.join(root, name + ".json")));
  if (sha(Buffer.concat(files)) !== hashes[key]) throw new Error("Unexpected dataset SHA-256 for " + key);
  return files.map(bytes => JSON.parse(bytes));
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-transfer-"));
process.env.LANXI_DATA_DIR = temp;
process.env.LANXI_AZURE_SUITE = "off";
delete process.env.LANXI_SQLITE_VEC_PATH;
globalThis.fetch = () => { throw new Error("Offline benchmark"); };
const { LanxiEngine, tokenizeForFts } = await import("../lib/engine.mjs");
const { extractAbstract } = await import("../lib/engine-utils.mjs");
const clock = Date.now;
Date.now = () => Date.UTC(2026, 11, 15);
const engine = new LanxiEngine(temp);
const assist = !flags.includes("--off");
const scores = {};
const outcomes = flags.includes("--outcomes") ? [] : null;
const ranked = createHash("sha256");
const push = (i, value) => {
  const id = "r" + i, title = "user", body = value.trim();
  const abstract = extractAbstract({ title, body });
  const at = Date.now() / 1000 - 86400;
  engine.stmtUpsertNode.run(id, "episodic", title, abstract, body, "[]", "[]", 0.5, 0, 0.75,
    "active", "unverified", 0, at, at, at, at, null, null, "s" + i, title, "fixture",
    id + ".md", "hash_" + id, "{}");
  engine.stmtInsertFts.run(id, tokenizeForFts(`${title}\n${abstract}\n\n\n${body}`));
  return id;
};
const measure = async (group, key, query, target, subset) => {
  const { memories, evidence } = await engine.recallHybrid({
    query, limit: 8, detailLevel: "l0", touch: false, includeEvidence: true, assist,
  });
  const ids = memories.map(m => m.id);
  ranked.update(JSON.stringify([group, key, ids]) + "\n");
  const rank = ids.indexOf(target) + 1;
  const sufficient = evidence.level === "SUFFICIENT";
  for (const name of [group, subset].filter(Boolean)) {
    const g = scores[name] ??= { n: 0, any1: 0, any5: 0, any8: 0, empty: 0, sufficient: 0, sufficientMiss: 0 };
    g.n++;
    g.any1 += Number(rank === 1);
    g.any5 += Number(rank > 0 && rank <= 5);
    g.any8 += Number(rank > 0);
    g.empty += Number(!ids.length);
    g.sufficient += Number(sufficient);
    g.sufficientMiss += Number(sufficient && !rank);
  }
  outcomes?.push({ group, key: sha(key).slice(0, 12), rank, level: evidence.level });
};

async function preferences() {
  const topics = load(prefFiles, "prefeval");
  for (const [i, topic] of topics.entries()) {
    for (const [j, pair] of topic.entries()) {
      const key = `pref:${i}:${j}`;
      // One statement and one separate distractor question per topic. Permute
      // deterministically. A target's own question is never used as a memory.
      const entries = [];
      for (const [t, bank] of topics.entries()) {
        const pick = seed => parseInt(sha(key + ":" + t + ":" + seed).slice(0, 8), 16);
        const choice = i === t ? j : pick(0) % bank.length;
        const other = (choice + 1 + pick(1) % (bank.length - 1)) % bank.length;
        entries.push({ body: bank[choice].preference, hit: i === t, order: pick(2) },
          { body: bank[other].question, order: pick(3) });
      }
      engine.db.exec("BEGIN");
      try {
        let target;
        for (const [n, entry] of entries.sort((a, b) => a.order - b.order).entries()) {
          const id = push(n, entry.body);
          if (entry.hit) target = id;
        }
        await measure("prefeval", key, pair.question, target);
      } finally { engine.db.exec("ROLLBACK"); }
    }
  }
}

// Aligned UI messages, restricted to single lines without placeholders or
// formatting and unique on both sides. No localization keys in the index.
function interfaceLabels() {
  const messages = locale => {
    const file = fs.readFileSync(path.join(root, locale + ".ini"));
    if (sha(file) !== hashes[locale]) throw new Error("Unexpected SHA-256 for " + locale);
    return new Map([...file.toString().replace(/^\uFEFF/, "").matchAll(/^([^#=\s]+)="(.*)"$/gm)]
      .map(([, id, value]) => [id, value]));
  };
  const en = messages("en-US"), zh = messages("zh-CN");
  const clean = s => s?.length > 1 && s.length <= 96 && !/[\\%{}<>]/.test(s);
  const keys = [...en.keys()].filter(k => clean(en.get(k)) && clean(zh.get(k)) &&
    /[a-z]/i.test(en.get(k)) && /[\u3400-\u9fff]/.test(zh.get(k)));
  const counts = map => {
    const n = new Map();
    for (const k of keys) n.set(map.get(k), (n.get(map.get(k)) || 0) + 1);
    return n;
  };
  const x = counts(en), y = counts(zh);
  const unique = keys.filter(k => x.get(en.get(k)) === 1 && y.get(zh.get(k)) === 1);
  return [en, zh].map(map => unique.map(k => [k, map.get(k)]));
}

async function bilingual(ui) {
  const questions = lang => load(["xquad." + lang], lang)[0].data
    .flatMap(page => page.paragraphs.flatMap(p => p.qas.map(q => [q.id, q.question])));
  const [en, zh] = ui ? interfaceLabels() : [questions("en"), questions("zh")];
  const ascii = s => new Set(s.toLowerCase().match(/[a-z0-9]+/g) || []);
  for (const [direction, queries, bank] of [["zhToEn", zh, en], ["enToZh", en, zh]]) {
    const name = (ui ? "obs." : "xquad.") + direction;
    const index = new Map();
    engine.db.exec("BEGIN");
    try {
      for (const [i, [id, value]] of bank.entries()) index.set(id, { target: push(i, value), tokens: ascii(value) });
      if (index.size !== (ui ? 985 : 1190) || queries.length !== index.size) throw new Error("Unexpected alignment");
      for (const [id, query] of queries) {
        const { target, tokens } = index.get(id);
        const overlap = [...ascii(query)].some(w => tokens.has(w));
        await measure(name, id, query, target, !overlap && name + "NoSharedAscii");
      }
    } finally { engine.db.exec("ROLLBACK"); }
  }
}
try {
  if (suite === "all" || suite === "prefeval") await preferences();
  if (suite === "all" || suite === "xquad") await bilingual(false);
  if (suite === "all" || suite === "obs") await bilingual(true);
  console.log(JSON.stringify({ suite, assist, node: process.version, hashes, scores,
    rankedSha256: ranked.digest("hex"), ...(outcomes ? { outcomes } : {}) }, null, 2));
} finally {
  Date.now = clock;
  engine.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
