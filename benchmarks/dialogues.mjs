// Local adaptation of PrefEval's persona-driven conversations. Query strings
// overlap with PrefEval explicit; the indexed multi-turn histories are different.
// Do not infer a particular gold turn from a paraphrase. Count exact statements
// separately, and only use the actual dialogue text to construct the index.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const [root, split = "all", ...flags] = process.argv.slice(2);
if (!root || !["dev", "held", "all"].includes(split)) {
  throw new Error("node benchmarks/dialogues.mjs <persona-dir> [dev|held|all] [--outcomes]");
}
const sha = text => createHash("sha256").update(text).digest("hex");
const raw = fs.readdirSync(root).filter(n => n.endsWith(".json")).sort().map(n => fs.readFileSync(path.join(root, n)));
const sha256 = sha(Buffer.concat(raw));
if (sha256 !== "6d6ffdc759204bf4a4f2f20028fb3739a309c722493a619f01ef4c70d51ba5ab") throw new Error("Unexpected persona corpus");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-dialogues-"));
process.env.LANXI_DATA_DIR = dir;
process.env.LANXI_AZURE_SUITE = "off";
delete process.env.LANXI_SQLITE_VEC_PATH;
globalThis.fetch = () => { throw new Error("Offline benchmark"); };
const { LanxiEngine, tokenizeForFts } = await import("../lib/engine.mjs");
const { extractAbstract } = await import("../lib/engine-utils.mjs");
const clock = Date.now;
Date.now = () => Date.UTC(2026, 11, 15);
const e = new LanxiEngine(dir);
const ts = Date.now() / 1000 - 86400;
const outcomes = flags.includes("--outcomes") ? [] : null;
const metrics = {};
const ranked = createHash("sha256");
const rank = (name, ids, predicate) => {
  const group = metrics[name] ??= { n: 0, any1: 0, any5: 0, any8: 0 };
  const at = ids.findIndex(predicate) + 1;
  group.n++;
  group.any1 += Number(at === 1);
  group.any5 += Number(at > 0 && at <= 5);
  group.any8 += Number(at > 0);
  return at;
};
let turns = 0;
try {
  const topics = raw.map(bytes => JSON.parse(bytes).map(pair => ({
    query: pair.question,
    turns: Object.values(pair.conversation).flatMap(turn => ["user", "assistant"].map(role => {
      const body = turn[role].trim();
      const summary = extractAbstract({ title: role, body });
      const text = tokenizeForFts(`${role}\n${summary}\n\n\n${body}`);
      return { body, role, summary, text, exact: role === "user" && body.includes(pair.preference) };
    })),
  })));
  for (const [i, topic] of topics.entries()) {
    for (const [j, pair] of topic.entries()) {
      const key = sha(`dialogue:${i}:${j}`).slice(0, 12);
      const dev = parseInt(key.slice(0, 8), 16) % 5 === 0;
      if (split !== "all" && (split === "dev") !== dev) continue;
      const pick = topics.map((bank, t) => ({
        sample: i === t ? pair : bank[parseInt(sha(key + ":" + t).slice(0, 8), 16) % bank.length],
        order: sha(key + "/order/" + t),
      })).sort((a, b) => a.order.localeCompare(b.order, "en"));
      e.db.exec("BEGIN");
      try {
        const target = new Set(), user = new Set(), verbatim = new Set();
        for (const [s, { sample }] of pick.entries()) {
          for (const [k, turn] of sample.turns.entries()) {
            const id = "s" + s + "t" + k, at = ts + s * 3600 + k;
            const { body, role, summary, text } = turn;
            e.stmtUpsertNode.run(id, "episodic", role, summary, body, "[]", "[]", 0.5, 0, 0.75,
              "active", "unverified", 0, at, at, at, at, null, null, "s" + s, role,
              "fixture", id + ".md", "h_" + id, "{}");
            e.stmtInsertFts.run(id, text);
            turns++;
            if (sample !== pair) continue;
            target.add(id);
            if (role === "user") user.add(id);
            if (turn.exact) verbatim.add(id);
          }
        }
        const items = await e.recallHybrid({ query: pair.query, detailLevel: "l0", touch: false, limit: 8 });
        const ids = items.map(m => m.id);
        ranked.update(JSON.stringify([key, ids]) + "\n");
        const session = rank("session", ids, id => target.has(id));
        const userTurn = rank("userInSession", ids, id => user.has(id));
        const exact = verbatim.size ? rank("verbatim", ids, id => verbatim.has(id)) : null;
        outcomes?.push({ key, session, userTurn, exact });
      } finally { e.db.exec("ROLLBACK"); }
    }
  }
  console.log(JSON.stringify({ node: process.version, sha256, split, turns, metrics,
    rankedSha256: ranked.digest("hex"), ...(outcomes ? { outcomes } : {}) }, null, 2));
} finally {
  e.close();
  Date.now = clock;
  fs.rmSync(dir, { recursive: true, force: true });
}
