// Offline, synthetic retrieval probes. Run: node benchmarks/recall.mjs [noise rows] [timed rounds]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

const noise = Math.max(0, Math.min(50000, parseInt(process.argv[2] ?? "1200", 10) || 0));
const rounds = Math.max(1, Math.min(50, parseInt(process.argv[3] ?? "4", 10) || 1));
// Freeze the simulated vault clock. Otherwise close recency ties depend on CPU speed.
// Runtime measurements in the retrieval probes use performance.now() independently.
const clock = Date.now;
const instant = Date.UTC(2026, 11, 15);
Date.now = () => instant;
const aliasEvery = Number(process.argv.find(a => a.startsWith("--alias-every="))?.split("=")[1]) || 0;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-probes-"));
process.env.LANXI_DATA_DIR = temp;
process.env.LANXI_AZURE_SUITE = "off";
delete process.env.LANXI_SQLITE_VEC_PATH;
globalThis.fetch = () => { throw new Error("Offline benchmark"); };
const { LanxiEngine, tokenizeForFts } = await import("../lib/engine.mjs");
const db = new LanxiEngine(temp);
const t = Math.floor(Date.now() / 1000) - 1;

// Populate the same SQLite schema and tokenizer as the vault. Skip Markdown IO and write gates;
// this measures retrieval, not ingestion, model accuracy, or benchmark results on user data.
function add(id, title, body, { project, importance = 0.6, session, from = t, until = null, aliases = [] } = {}) {
  const tags = project ? ["项目:" + project] : [];
  const summary = body.slice(0, 100);
  db.stmtUpsertNode.run(id, "knowledge", title, summary, body, JSON.stringify(tags), JSON.stringify(aliases),
    importance, 0, 0.8, "active", "unverified", 0, t, t, t, from, until, null, session || null, "assistant",
    "probe", id + ".md", "h_" + id, JSON.stringify({ project }));
  db.stmtInsertFts.run(id, tokenizeForFts([title, summary, tags.join(" "), aliases.join(" "), body].join("\n")));
}

const probes = [];
function probe(group, query, target, options = {}, answer = "") {
  probes.push({ group, query, target, options, answer });
}

const topics = ["部署端口", "缓存期限", "索引构建", "数据同步", "字体选择", "发布渠道"];
function seed() {
  for (const [key, text] of [["violet", "紫藤花园"], ["saffron", "客厅配色"], ["entrecote", "烹饪温度"], ["acoustic", "录音房间"]]) {
    add(key, text, key + " 的笔记已确认");
    probe("simple", key, key);
    probe("simple", text, key);
  }
  for (let i = 0; i < noise; i++) {
    const topic = topics[i % topics.length];
    add("n" + i, topic + " 第" + i + "次例会", `本周复查${topic}，暂缓合并。同步周报第${i}版。`,
      { project: "sandbox" + (i % 37), importance: 0.35 + (i % 6) / 10,
        aliases: aliasEvery > 0 && i % aliasEvery === 0 ? ["alternate" + i] : [] });
  }
  topics.forEach((topic, i) => {
    const project = "北岸" + i;
    const key = ["lamprey", "sylvan", "星海鲸落", "枫桥夜泊", "quartzDB", "runner_v3"][i];
    add("goal" + i, project + " · " + topic, `${key} 的${topic}决定记录。详见迁移计划。`, { project });
    probe("project", topic, "goal" + i, { project, strictProject: true });
    probe("mixed", key + " " + topic, "goal" + i);
    const cue = "trace" + i;
    const answer = "LX-" + (2317 + 51 * i);
    add("long" + i, "会话归档 " + i, "例会先讨论路线、日程和复盘安排。\n".repeat(15 + 9 * i)
      + `最终确定 ${cue} 的编号为 ${answer}。\n` + "后续另行整理。\n".repeat(30));
    probe("passage", cue, "long" + i, {}, answer);
    const a = "east" + i, b = "west" + i;
    for (let j = 0; j < 6; j++) add(a + "_" + j, "东侧周报", `${a} 采用本地目录合并。抄送副本 ${j}。`,
      { project, session: "east-session-" + i, importance: 0.9 });
    add(b, "西侧决定", b + " 使用独立清单。", { project, importance: 0.3 });
    probe("compare", a + " 对比 " + b, [a + "_", b], { limit: 2 });
    probe("sameOrigin", a, null);
    probe("missingTerm", topic + " zebramissing" + i, null);
    probe("missingSide", a + " 对比 " + a + " absent" + i, null);
    probe("none", "unrecorded" + i, null);
  });
  for (const [name, other] of [["CacheKeyBuilder", "cache_key_builder"], ["sync_user_policy", "syncUserPolicy"],
    ["readTimeoutLimit", "read_timeout_limit"], ["DailyPlanWriter", "daily-plan-writer"]]) {
    add(name, "接口笔记", name + " 调整记录。");
    probe("identifier", other, name);
  }
  add("today", "当前值", "horizonChange 今日值 A", { from: t - 200, until: t + 50000 });
  add("future", "计划值", "horizonChange 下个季度 B", { from: t + 50000, importance: 1 });
  add("past", "历史值", "horizonChange 昨日值 C", { from: t - 500, until: t - 200 });
  probe("time", "horizonChange", "today");
  probe("time", "horizonChange", "today", { asOf: t - 200 });
  probe("time", "horizonChange", "future", { asOf: t + 50000 });
  probe("time", "horizonChange", "past", { asOf: t - 300 });
}

const search = p => db.recallHybrid({ query: p.query, detailLevel: "l0", touch: false,
  includeEvidence: true, limit: 5, ...p.options });
// Same queries, same candidate pool, no touches. Isolate response size from timing.
async function measureContext() {
  const totals = {};
  for (const [name, options] of Object.entries({
    l1: { detailLevel: "l1" }, l0: { detailLevel: "l0" }, brief: { maxChars: 1600 },
  })) {
    const stats = totals[name] = { requests: 0, chars: 0, longest: 0, hits: 0, targetsPresent: 0, answersInPreview: 0 };
    for (const p of probes.filter(p => p.target)) {
      const result = await db.recallHybrid({ query: p.query, limit: 5, touch: false,
        includeEvidence: true, ...p.options, ...options });
      const { memories } = result;
      const length = JSON.stringify(result, null, options.maxChars ? 0 : 2).length;
      stats.requests++;
      stats.chars += length;
      stats.longest = Math.max(stats.longest, length);
      stats.hits += memories.length;
      if (Array.isArray(p.target) ? p.target.every(prefix => memories.some(m => m.id.startsWith(prefix)))
        : memories.some(m => m.id === p.target)) stats.targetsPresent++;
      if (p.answer && memories.some(m => m.id === p.target && m.preview.includes(p.answer))) stats.answersInPreview++;
    }
  }
  return totals;
}

// Measure the project block separately from recall and MCP overhead.
function measureBriefings() {
  const times = [];
  let correct = 0;
  for (const p of probes.filter(p => p.group === "project")) {
    const name = p.options.project;
    for (let i = 0; i < rounds + 1; i++) {
      const start = performance.now();
      const block = db.buildProjectBriefing(name);
      if (i > 0) {
        times.push(performance.now() - start);
        correct += Number(block.project === name && block.nodeCount === 8 &&
          block.sections.knowledge.length === 3 && block.sections.knowledge.every(row => row.extra.project === name));
      }
    }
  }
  times.sort((a, b) => a - b);
  return { samples: times.length, correct, p50ms: +times[Math.ceil(times.length / 2) - 1].toFixed(3) };
}

// Optional SQLite page accounting. Some Node builds omit the dbstat virtual table.
function aliasCost() {
  const entries = db.db.prepare("SELECT count(*) AS n FROM nodes WHERE lifecycle_state = 'active' AND aliases_json <> '[]'").get().n;
  try {
    const pages = db.db.prepare("SELECT count(*) AS pages, sum(pgsize) AS bytes FROM dbstat WHERE name='idx_nodes_named'").get();
    return { entries, ...pages };
  } catch { return { entries, dbstat: "unavailable" }; }
}

const groups = {};
const timings = [];
const misses = [];
try {
  db.runInImmediateTransaction(seed);
  for (const p of probes) {
    const { memories, evidence } = await search(p);
    const ids = memories.map(x => x.id);
    const g = groups[p.group] ??= { n: 0, pass: 0 };
    g.n++;
    let pass;
    if (p.target === null) {
      pass = p.group === "none" ? evidence.level === "NONE" : evidence.level !== "SUFFICIENT";
    } else if (Array.isArray(p.target)) {
      pass = p.target.every(prefix => ids.some(id => id.startsWith(prefix)));
    } else {
      const rank = ids.indexOf(p.target) + 1;
      g.top1 = (g.top1 || 0) + Number(rank === 1);
      g.top5 = (g.top5 || 0) + Number(rank > 0);
      pass = rank === 1 && (!p.answer || memories[0].preview.includes(p.answer));
      if (p.group === "time") pass &&= ids.length === 1;
    }
    if (pass) g.pass++;
    else misses.push({ query: p.query, ids, level: evidence.level });
  }
  for (let i = 0; i < rounds; i++) {
    for (const p of probes) {
      const start = performance.now();
      await search(p);
      timings.push(performance.now() - start);
    }
  }
  timings.sort((a, b) => a - b);
  const pct = q => +timings[Math.ceil(timings.length * q) - 1].toFixed(3);
  console.log(JSON.stringify({ node: process.version, sqlite: process.versions.sqlite, noise, rounds,
    rows: db.db.prepare("SELECT COUNT(*) AS n FROM nodes").get().n, probes: probes.length, groups,
    samples: timings.length, p50ms: pct(0.5), p95ms: pct(0.95),
    ...(process.argv.includes("--alias-cost") ? { aliasIndex: aliasCost() } : {}),
    ...(process.argv.includes("--briefing") ? { briefings: measureBriefings() } : {}),
    ...(process.argv.includes("--size") ? { context: await measureContext() } : {}),
    ...(process.argv.includes("--verbose") ? { misses } : {}) }, null, 2));
} finally {
  db.close();
  Date.now = clock;
  fs.rmSync(temp, { recursive: true, force: true });
}
