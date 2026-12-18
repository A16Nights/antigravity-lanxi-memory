// Warm, uncached recallHybrid timings, alternating the order of on/off within
// each pair. The unchanged release ignores the assist option. No Markdown I/O.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { performance } from "node:perf_hooks";
const size = Math.min(50000, Math.max(100, Number.parseInt(process.argv[2], 10) || 10000));
const samples = Math.min(300, Math.max(10, Number.parseInt(process.argv[3], 10) || 40));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-assist-speed-"));
process.env.LANXI_DATA_DIR = dir;
process.env.LANXI_AZURE_SUITE = "off";
delete process.env.LANXI_SQLITE_VEC_PATH;
globalThis.fetch = () => { throw new Error("Offline benchmark"); };
const { LanxiEngine, tokenizeForFts } = await import("../lib/engine.mjs");
const clock = Date.now;
Date.now = () => Date.UTC(2026, 11, 15);
const e = new LanxiEngine(dir);
const ts = Date.now() / 1000 - 600;
const tests = [
  ["ordinary", "cedarfield", "exact"],
  ["preference", "Can you recommend a coffee?", "pref"],
  ["combined", "我平时喜欢什么咖啡？", "pref"],
  ["zhToEn", "离线备份放在哪", "en"],
  ["enToZh", "dark theme", "zh"],
  ["scoped", "离线备份", "en", { project: "work", strictProject: true }],
  ["unmatched", "火星海底通信站", null],
];
const results = Object.fromEntries(tests.map(([key]) => [key, { on: [], off: [] }]));
const add = (id, text, role = "assistant", project = "work") => {
  e.stmtUpsertNode.run(id, "episodic", role, text, text, "[]", "[]", 0.5, 0, 0.75,
    "active", "unverified", 0, ts, ts, ts, ts, null, null, null, role, "synthetic",
    id + ".md", "hash_" + id, JSON.stringify({ project }));
  e.stmtInsertFts.run(id, tokenizeForFts(role + "\n" + text + "\n" + text));
};
const report = arr => {
  const ms = arr.map(x => x.ms).sort((a, b) => a - b);
  const pct = n => +ms[Math.ceil(ms.length * n) - 1].toFixed(3);
  return { samples: arr.length, correct: arr.filter(x => x.hit).length, p50ms: pct(0.5), p95ms: pct(0.95) };
};
try {
  e.runInImmediateTransaction(() => {
    for (let i = 0; i < size; i++) {
      const message = i % 20 === 0 ? "Weekly backup report" : i % 20 === 1 ? "I recommend a coffee sampler." :
        i % 20 === 2 ? "普通浅色主题示例" : "记录迭代进度与日常工作";
      add("f" + i, message + " " + i, i % 7 ? "assistant" : "user", "archive");
    }
    add("pref", "I always prefer coffee without milk.", "user");
    add("en", "The offline backup lives on removable media.");
    add("zh", "编辑器启用深色主题。");
    add("exact", "Check the cedarfield decision.");
  });
  for (let i = -4; i < samples; i++) {
    for (const [key, query, target, args] of tests) {
      for (const assist of i % 2 ? [false, true] : [true, false]) {
        const start = performance.now();
        const items = await e.recallHybrid({ query, touch: false, limit: 8, detailLevel: "l0", assist, ...args });
        const ms = performance.now() - start;
        const hit = target ? items[0]?.id === target : items.length === 0;
        if (i >= 0) results[key][assist ? "on" : "off"].push({ ms, hit });
      }
    }
  }
  const metrics = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { on: report(v.on), off: report(v.off) }]));
  console.log(JSON.stringify({ node: process.version, distractors: size, samples, metrics }, null, 2));
} finally {
  Date.now = clock;
  e.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
