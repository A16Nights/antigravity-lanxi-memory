// Local retrieval-only adaptation of the LongMemEval S cleaned split.
// Index all turns, without gold labels or original IDs. Score after retrieval.
// Official data and task: https://github.com/xiaowu0162/LongMemEval
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const [file, split = "all"] = process.argv.slice(2);
if (!file || !["all", "dev", "held"].includes(split)) {
  throw new Error("node benchmarks/longmemeval.mjs <path/to/longmemeval_s_cleaned.json> [dev|held|all] [--outcomes] [--neighbors]");
}
const sha = value => createHash("sha256").update(value).digest("hex");
const raw = fs.readFileSync(file);
const digest = sha(raw);
if (digest !== "d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442") {
  throw new Error("Expected the pinned S cleaned release. Verify the input SHA-256.");
}
const samples = JSON.parse(raw);
const selected = samples.filter(s => {
  const dev = parseInt(sha(s.question_id).slice(0, 8), 16) % 5 === 0;
  return split === "all" || (split === "dev") === dev;
});

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-longmem-"));
process.env.LANXI_DATA_DIR = temp;
process.env.LANXI_AZURE_SUITE = "off";
delete process.env.LANXI_SQLITE_VEC_PATH;
globalThis.fetch = () => { throw new Error("Offline benchmark"); };
const { LanxiEngine, tokenizeForFts } = await import("../lib/engine.mjs");
const { extractAbstract } = await import("../lib/engine-utils.mjs");
const clock = Date.now;
Date.now = () => Date.UTC(2026, 11, 15);
const engine = new LanxiEngine(temp);
const outcomes = process.argv.includes("--outcomes") ? [] : null;
const neighbors = process.argv.includes("--neighbors");
const newGroup = () => ({ n: 0, any1: 0, any5: 0, any8: 0, all8: 0, sessionAny8: 0, sessionAll8: 0,
  sufficient: 0, sufficientNoTurn8: 0, sufficientNoSession8: 0, marked: 0, found8: 0 });
const overall = newGroup(), byType = {};
const abstention = { n: 0, sufficient: 0 };
const expanded = { extra: 0, any: 0, all: 0 };
const ranked = createHash("sha256");
let turns = 0, sessions = 0, unmarked = 0;
try {
  for (const s of selected) {
    const ref = new Set(), source = new Map();
    const start = Date.now() / 1000 - 86400;
    // Roll back each case rather than sharing a cross-user index or writing
    // the benchmark messages to a Markdown vault. Timestamps encode order only.
    engine.db.exec("BEGIN");
    try {
      let k = 0;
      for (const [i, conversation] of s.haystack_sessions.entries()) {
        sessions++;
        for (const [j, turn] of conversation.entries()) {
          const id = "s" + i + "t" + j;
          const title = turn.role, body = String(turn.content || "").trim();
          const abstract = extractAbstract({ title, body });
          const at = start + ++k;
          engine.stmtUpsertNode.run(id, "episodic", title, abstract, body, "[]", "[]", 0.5, 0, 0.75,
            "active", "unverified", 0, at, at, at, at, null, null, "s" + i, title, "fixture",
            id + ".md", "hash_" + id, "{}");
          const text = tokenizeForFts(`${title}\n${abstract}\n\n\n${body}`);
          if (text) engine.stmtInsertFts.run(id, text);
          turns++;
          source.set(id, s.haystack_session_ids[i]);
          if (turn.has_answer === true) ref.add(id);
        }
      }
      const { memories, evidence } = await engine.recallHybrid({
        query: s.question, detailLevel: "l0", limit: 8, touch: false, includeEvidence: true,
      });
      const ids = memories.map(m => m.id);
      const key = sha(s.question_id).slice(0, 12);
      ranked.update(JSON.stringify([key, ids]) + "\n");
      const sufficient = Number(evidence.level === "SUFFICIENT");
      if (s.question_id.endsWith("_abs")) {
        abstention.n++;
        abstention.sufficient += sufficient;
        outcomes?.push({ key, abstain: true, level: evidence.level });
        continue;
      }
      if (!ref.size || !s.answer_session_ids.length) { unmarked++; continue; }
      const goldSessions = new Set(s.answer_session_ids);
      const seenSessions = new Set(ids.map(id => source.get(id)).filter(x => goldSessions.has(x)));
      const hits = ids.filter(id => ref.has(id));
      const rank = hits.length ? ids.indexOf(hits[0]) + 1 : 0;
      const group = byType[s.question_type] ??= newGroup();
      for (const m of [overall, group]) {
        m.n++;
        m.any1 += Number(rank === 1);
        m.any5 += Number(rank > 0 && rank <= 5);
        m.any8 += Number(rank > 0);
        m.all8 += Number(hits.length === ref.size);
        m.sessionAny8 += Number(seenSessions.size > 0);
        m.sessionAll8 += Number(seenSessions.size === goldSessions.size);
        m.sufficient += sufficient;
        m.sufficientNoTurn8 += sufficient * Number(!rank);
        m.sufficientNoSession8 += sufficient * Number(!seenSessions.size);
        m.marked += ref.size;
        m.found8 += hits.length;
      }
      if (neighbors && ids.length) {
        const near = engine.retrieval.sessionContext(engine.sqliteStore.getNodeById(ids[0]), 1);
        const plus = new Set([...ids, ...near.before.map(n => n.id), ...near.after.map(n => n.id)]);
        const found = [...ref].filter(id => plus.has(id));
        expanded.extra += plus.size - ids.length;
        expanded.any += Number(found.length > 0);
        expanded.all += Number(found.length === ref.size);
      }
      outcomes?.push({ key, type: s.question_type, level: evidence.level, rank, found: hits.length, refs: ref.size,
        sessions: seenSessions.size, goldSessions: goldSessions.size });
    } finally {
      engine.db.exec("ROLLBACK");
    }
  }
  console.log(JSON.stringify({ dataset: "LongMemEval S cleaned", sha256: digest, split, node: process.version,
    records: selected.length, turns, sessions, unmarked, overall, byType, abstention,
    rankedSha256: ranked.digest("hex"), ...(neighbors ? { expanded } : {}), ...(outcomes ? { outcomes } : {}) }, null, 2));
} finally {
  Date.now = clock;
  engine.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
