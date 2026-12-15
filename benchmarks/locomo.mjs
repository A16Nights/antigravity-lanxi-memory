// Offline retrieval diagnostic on a user-provided LoCoMo file. No model, generation,
// answer grading, images or external API. The corpus is not bundled with Lanxi.
// Source and license: https://github.com/snap-research/locomo (Maharana et al., ACL 2024).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const [file, split = "all"] = process.argv.slice(2);
if (!file || !["all", "dev", "held"].includes(split)) {
  throw new Error("node benchmarks/locomo.mjs <path/to/locomo10.json> [dev|held|all]");
}
const data = fs.readFileSync(file);
const samples = JSON.parse(data);
const sha256 = createHash("sha256").update(data).digest("hex");
if (samples.length !== 10) throw new Error("Expected the 10-conversation release");
// Freeze the simulated vault clock. Otherwise close recency ties depend on CPU speed.
// Runtime measurements in the retrieval probes use performance.now() independently.
const clock = Date.now;
const instant = Date.UTC(2026, 11, 15);
Date.now = () => instant;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-locomo-"));
process.env.LANXI_DATA_DIR = temp;
process.env.LANXI_AZURE_SUITE = "off";
delete process.env.LANXI_SQLITE_VEC_PATH;
globalThis.fetch = () => { throw new Error("Offline benchmark"); };
const { LanxiEngine, tokenizeForFts } = await import("../lib/engine.mjs");
const { extractAbstract } = await import("../lib/engine-utils.mjs");

// Optional per-question numbers allow a paired comparison without emitting dialogue text.
const outcomes = process.argv.includes("--outcomes") ? [] : null;
const expand = process.argv.includes("--neighbors");
const context = { extraRows: 0, any: 0, all: 0 };
const ranked = createHash("sha256");
const empty = () => ({ n: 0, any1: 0, any5: 0, any8: 0, all8: 0, refs: 0, found8: 0 });
const overall = empty(), byCategory = {}, byConversation = {};
let excludedCategory = 0, excludedEvidence = 0, turns = 0;
try {
  for (const [index, sample] of samples.entries()) {
    if ((split === "dev" && index >= 5) || (split === "held" && index < 5)) continue;
    const engine = new LanxiEngine(path.join(temp, String(index)));
    const ids = new Set();
    const ts = Math.floor(Date.now() / 1000) - 3600;
    try {
      engine.runInImmediateTransaction(() => {
        const sessions = Object.keys(sample.conversation).filter(k => /^session_\d+$/.test(k));
        sessions.sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)));
        for (const session of sessions) {
          for (const { dia_id: id, text, speaker } of sample.conversation[session]) {
            if (!id || ids.has(id)) throw new Error("Missing or duplicate turn identifier");
            ids.add(id);
            const at = ts + ids.size;
            const title = String(speaker || ""), body = String(text || "");
            const abstract = extractAbstract({ title, body });
            // One text turn per episodic memory, uniform importance, synthetic timestamps
            // preserve order without introducing artificial month-long decay.
            engine.stmtUpsertNode.run(id, "episodic", title, abstract, body, "[]", "[]", 0.5, 0,
              0.75, "active", "unverified", 0, at, at, at, at, null, null, session, null, "probe",
              id + ".md", "h_" + id, "{}");
            const tokens = tokenizeForFts(`${title}\n${abstract}\n\n\n${body}`);
            if (tokens) engine.stmtInsertFts.run(id, tokens);
          }
        }
      });
      turns += ids.size;
      for (const { category, evidence, question } of sample.qa) {
        if (category === 5) { excludedCategory++; continue; }
        const expected = [...new Set(evidence || [])];
        if (!expected.length || expected.some(id => !ids.has(id))) { excludedEvidence++; continue; }
        const hits = await engine.recallHybrid({ query: question, limit: 8, touch: false, detailLevel: "l0" });
        ranked.update(JSON.stringify(hits.map(h => h.id)) + "\n");
        const ranks = hits.flatMap((h, i) => expected.includes(h.id) ? [i + 1] : []);
        let extraHits = 0;
        if (expand) {
          const shown = new Set(hits.map(h => h.id));
          if (hits[0]) {
            // This is a separate, more expensive reading strategy, outside the top-eight budget.
            const { before, after } = engine.readMemory(hits[0].id, { neighborWindow: 1 }).context;
            for (const item of [...before, ...after]) {
              if (shown.has(item.id)) continue;
              shown.add(item.id);
              context.extraRows++;
              if (expected.includes(item.id)) extraHits++;
            }
          }
          context.any += Number(ranks.length + extraHits > 0);
          context.all += Number(ranks.length + extraHits === expected.length);
        }
        outcomes?.push([index + 1, category, ranks[0] || 0, expected.length, ranks.length, extraHits]);
        for (const tally of [overall, byCategory[category] ??= empty(), byConversation[index + 1] ??= empty()]) {
          tally.n++;
          tally.any1 += Number(ranks[0] === 1);
          tally.any5 += Number(ranks[0] <= 5);
          tally.any8 += Number(ranks.length > 0);
          tally.all8 += Number(ranks.length === expected.length);
          tally.refs += expected.length;
          tally.found8 += ranks.length;
        }
      }
    } finally { engine.close(); }
  }
  console.log(JSON.stringify({ node: process.version, sqlite: process.versions.sqlite, sha256, split, turns,
    excludedCategory, excludedEvidence, rankingSha256: ranked.digest("hex"), ...(outcomes ? { outcomes } : {}),
    ...(expand ? { context } : {}), overall, byCategory, byConversation }, null, 2));
} finally {
  Date.now = clock;
  fs.rmSync(temp, { recursive: true, force: true });
}
