// Offline cache, optional search features and small-index accounting. Elapsed time is
// measured with the real clock. All results must describe the same synthetic vault.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createRecallDedupCache } from "../lib/retrieval-enhancements.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";

const size = Math.max(100, Math.min(50000, Math.floor(Number(process.argv[2]) || 10000)));
const samples = Math.max(10, Math.min(500, Math.floor(Number(process.argv[3]) || 60)));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-latency-"));
process.env.LANXI_DATA_DIR = temp;
process.env.LANXI_AZURE_SUITE = "off";
delete process.env.LANXI_SQLITE_VEC_PATH;
globalThis.fetch = () => { throw new Error("Offline benchmark"); };
const { LanxiEngine } = await import("../lib/engine.mjs");
const engine = new LanxiEngine(temp);
const ts = Math.floor(Date.now() / 1000) - 60;

async function measure(args, cached, iterations = samples) {
  const cache = cached ? createRecallDedupCache({ ttlMs: 60000 }) : null;
  let first, correct = 0;
  const times = [];
  for (let i = -1; i < iterations; i++) {
    const start = performance.now();
    const result = await runRecallTool(engine, { query: "keyphrase", detailLevel: "l0", limit: 3, ...args }, cache);
    const ms = performance.now() - start;
    if (i < 0) continue;
    if (i === 0) first = ms;
    times.push(ms);
    if ((result.memories || result)[0]?.id === "goal") correct++;
  }
  times.sort((a, b) => a - b);
  return { samples: times.length, correct, first: +first.toFixed(4),
    p50ms: +times[Math.ceil(times.length / 2) - 1].toFixed(4),
    p95ms: +times[Math.ceil(times.length * 0.95) - 1].toFixed(4) };
}

try {
  const cacheNeedle = "--layout=Proof  --name=luna";
  engine.runInImmediateTransaction(() => {
    for (let i = 0; i < size; i++) {
      const from = i % 1000 === 0 ? ts + 900 : ts;
      const until = i % 901 === 0 ? ts + 1800 : null;
      const id = "noise" + i;
      engine.stmtUpsertNode.run(id, "episodic", "review " + i, "week review", "每周复核缓存情况和更新进度 " + i,
        '["项目:archive"]', "[]", 0.5, 0, 0.8, "active", "unverified", 0, ts, ts, ts, from, until, null, null,
        "assistant", "synthetic", id + ".md", "sample_" + i, '{"project":"archive"}');
      engine.stmtInsertFts.run(id, "week review 更新 缓存 进度 " + i);
    }
  });
  engine.writeMemory({ id: "goal", title: "keyphrase Dry Run", project: "workspace", content:
    "内部讨论。\n".repeat(14000) + "终版 " + cacheNeedle });
  const normal = await measure({}, false);
  const cache = await measure({}, true, Math.max(100, samples));
  const result = { node: process.version, size, normal, cache };
  if (!process.argv.includes("--cache-only")) {
    result.literal = await measure({ query: cacheNeedle, literal: true }, false);
    result.literalScoped = await measure({ query: cacheNeedle, literal: true, project: "workspace", strictProject: true }, false);
    result.alternative = await measure({ query: "模拟出稿", alternatives: ["dry run"] }, false);
  }
  try {
    result.indices = engine.db.prepare(`SELECT name, sum(pgsize) AS bytes FROM dbstat
      WHERE name LIKE 'idx_nodes_%' GROUP BY name ORDER BY name`).all();
  } catch { result.indices = "dbstat unavailable"; }
  console.log(JSON.stringify(result, null, 2));
} finally {
  engine.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
