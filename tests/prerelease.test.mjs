import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyKnowledgeAuditDecision, countPendingEpisodic, countActiveKnowledge,
  getKnowledgeAuditPreview, planOrganizeClusters } from "../lib/organizer.mjs";
import { extractQueryTerms, tokenizeForFts } from "../lib/tokenizer.mjs";
import { LanxiEngine } from "../lib/engine.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";
import { createRecallDedupCache, packRecallBrief } from "../lib/retrieval-enhancements.mjs";
import { withCompatSchema } from "../dsh/index.js";
import { createLanxiToolDefs, executeLanxiTool } from "../dsh/tools.js";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-ready-"));
  const engine = new LanxiEngine(dir);
  t.after(() => { engine.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return engine;
}
const ids = rows => rows.map(r => r.id);
const call = (engine, args) => executeLanxiTool(engine, "cg_recall", args);

test("literal mode preserves case, double spaces and punctuation beyond 64 KiB without a semantic or graph-only match", async t => {
  const e = fixture(t), needle = 'cache  3.2+ "D:\\Data" %_* 🚲';
  const body = "开头📖\n".repeat(16000) + "答案为 " + needle + "。";
  e.writeMemory({ id: "right", title: "明细", content: body, project: "A" });
  e.writeMemory({ id: "foreign", content: body, project: "B", importance: 1 });
  e.writeMemory({ id: "near", content: needle.toLowerCase(), project: "A", importance: 1 });
  e.writeMemory({ id: "spaced", content: needle.replace("  ", " "), project: "A" });
  e.writeMemory({ id: "later", content: needle, project: "A", valid_from: 9999999999 });
  e.writeMemory({ id: "other", layer: "knowledge", content: needle, project: "A" });
  e.linkMemories("right", "near");
  const args = { query: needle, literal: true, project: "A", strictProject: true, layers: ["episodic"] };
  const result = await call(e, { ...args, debug: true, detailLevel: "l0" });
  assert.deepEqual(ids(result.memories), ["right"]);
  const [hit] = result.memories;
  assert.deepEqual(hit.matchedChannels, ["lexical"]);
  assert.equal(hit.literalField, "body");
  assert.equal(hit.debug.vectorUsed, false);
  assert.equal(hit.debug.queryPlan.literal, true);
  assert.equal(hit.debug.previewRanges.length, 1);
  assert.equal(hit.preview.slice(...hit.debug.previewRanges[0]), needle);
  assert.deepEqual(hit.previewLines, [16001, 16001]);
  assert.equal(result.evidence.uniqueOrigins, 1);
  const range = hit.previewRange, ifHash = hit.contentHash;
  const part = await executeLanxiTool(e, "cg_read", { id: hit.id, range, ifHash });
  assert.equal(part.body, body.slice(...range));
  assert.ok(part.body.includes(needle));
  assert.equal(part.bodyLength, body.length);
  assert.ok(!part.backups && !part.file_path && !part.outgoing && !part.abstract);
  assert.equal(e.readMemory(hit.id).access_count, 1);
  assert.equal(e.readMemory(hit.id).body, body);
  const brief = await call(e, { ...args, maxChars: 800, includeEvidence: true });
  assert.deepEqual(brief.memories[0].previewRange, range);
  assert.equal(brief.memories[0].contentHash, ifHash);
  assert.deepEqual(await call(e, { ...args, query: "NOT FOUND" }), []);
  e.updateMemory(hit.id, { content: "edited" });
  assert.throws(() => e.readMemory(hit.id, { range, ifHash }), /重新召回/);
});

test("literal fields are strings, never JSON separators, fuzzy aliases, or joined words", async t => {
  const e = fixture(t);
  e.writeMemory({ id: "test", title: "🕊文档", content: "flag  Zero", tags: ["hot", "cold  brew"], aliases: ['Y"Y', "Port2"], abstract: "overview #0" });
  const find = query => call(e, { query, literal: true });
  for (const [q, field] of [['Y"Y', "alias"], ["cold  brew", "tag"], ["🕊", "title"], ["lag ", "body"]]) {
    const rows = await find(q);
    assert.equal(rows[0].literalField, field);
  }
  for (const q of ['hot","cold', "cold brew", "#0", "zero", "flag Zero", 'Y\\"Y', "Port2]"]) assert.deepEqual(await find(q), []);
  for (const value of ["", "\0", "x".repeat(129), "\uD800"]) await assert.rejects(find(value), /literal/);
  assert.throws(() => e.readMemory("test", { range: [5, 2] }), /range/);
});

test("range enforces valid UTF-16 bounds and does not change regular reads", async t => {
  const e = fixture(t), body = "ab📖cd" + "z".repeat(4200);
  e.writeMemory({ id: "note", content: body, verification_state: "doubted" });
  for (const range of [[0, 0], [-1, 3], [1], [1, 2, 3], [0, 3], [3, 5], [0, 4097], [5000, 5030], [0.5, 3], "0:3"]) {
    assert.throws(() => e.readMemory("note", { range }), /range/);
  }
  const part = e.readMemory("note", { range: [2, 4] });
  assert.equal(part.body, "📖");
  assert.equal(part.alerts.length, 1);
  assert.deepEqual(e.readMemory("note", { range: [4200, 8200] }).range, [4200, body.length]);
  assert.equal(e.readMemory("note").body, body);
});

test("literal cache keys preserve spacing, scope and mode", async t => {
  const e = fixture(t), cache = createRecallDedupCache();
  e.writeMemory({ id: "double", content: "fast  blue" });
  e.writeMemory({ id: "single", content: "fast blue" });
  const run = (query, literal = true) => runRecallTool(e, { query, literal }, cache);
  assert.deepEqual(ids(await run("fast  blue")), ["double"]);
  assert.deepEqual(ids(await run("fast blue")), ["single"]);
  assert.equal((await run("fast blue", false)).length, 2);
  assert.equal(cache.size(), 3);
  assert.equal((await run("fast blue"))[0].literalField, "body");
});

test("literal external search respects exact paths, projects, snapshots and visible evidence", async t => {
  const e = fixture(t);
  for (const [id, project, text] of [["x", "a", "small file"], ["y", "b", "small  file"], ["z", "a", "small  file"]]) {
    e.db.prepare(`INSERT INTO external_chunks
      (chunk_id, doc_id, source_id, source_label, file_path, rel_path, title, heading, body, project, updated_at)
      VALUES (?, ?, 'source', 'label', '', ?, 'guide', 'section', ?, ?, 0)`)
      .run(id + "_c0", id, id + ".md", text, project);
  }
  const opts = { project: "a", strictProject: true, literal: true, query: "small  file", includeEvidence: true };
  const r = await call(e, opts);
  assert.deepEqual(ids(r.externalHits), ["z_c0"]);
  assert.equal(r.externalHits[0].preview, "small  file");
  assert.equal(r.externalHits[0].previewRange, undefined);
  assert.equal(r.evidence.uniqueOrigins, 1);
  assert.equal((await call(e, { ...opts, asOf: 17 })).externalHits, undefined);
  assert.equal((await call(e, { ...opts, query: "x.md" })).externalHits[0].literalField, "rel_path");
});

test("range padding expands symmetrically within budget and never splits a surrogate pair", async t => {
  const e = fixture(t);
  const content = "🪁".repeat(3000) + "ok" + "🚲".repeat(3000);
  e.writeMemory({ id: "test", content, title: "range" });
  for (const [range, padding] of [[[6000, 6002], 3], [[5500, 9002], 1024], [[0, 4096], 20], [[2, 4], 1024]]) {
    const part = await executeLanxiTool(e, "cg_read", { id: "test", range, padding });
    assert.ok(part.body.length <= 4096 && part.body.isWellFormed());
    assert.equal(part.body, content.slice(...part.range));
    assert.ok(part.range[0] <= range[0] && part.range[1] >= range[1]);
  }
  for (const padding of [1, -1, 1025, 0.1]) assert.throws(() => e.readMemory("test", { padding }), /padding/);
});

test("temporary alternatives rank complete names, respect scope, retain offsets and never create a lasting alias", async t => {
  const e = fixture(t), cache = createRecallDedupCache();
  const content = "background ".repeat(50) + "\nDry run prints a plan without modifying anything.";
  e.writeMemory({ id: "ok", title: "guide", content, project: "mars", aliases: ["simulate"] });
  e.writeMemory({ id: "other", content, project: "venus" });
  e.writeMemory({ id: "incomplete", content: "only dry", project: "mars" });
  e.writeMemory({ id: "later", content: "another dry run", project: "mars", valid_from: 9999999999 });
  const base = { query: "如何试运行", project: "mars", strictProject: true, includeEvidence: true };
  const hints = { ...base, alternatives: ["dry run", "simulate"] };
  const actual = await runRecallTool(e, hints, cache);
  assert.deepEqual(ids(actual.memories), ["ok"]);
  assert.equal(actual.memories[0].matchedAlternative, "dry run");
  assert.match(actual.memories[0].preview, /Dry run/);
  assert.deepEqual(actual.memories[0].previewLines, [2, 2]);
  assert.equal(actual.evidence.level, "PARTIAL");
  assert.equal(actual.evidence.uniqueOrigins, 0);
  assert.deepEqual((await runRecallTool(e, { ...base, assist: false }, cache)).memories, []);
  const translated = await e.recallHybrid({ ...base, touch: false });
  assert.deepEqual(ids(translated.memories), ["ok"]);
  assert.equal(translated.memories[0].recallHint.kind, "translation");
  assert.equal(translated.memories[0].matchedAlternative, undefined);
  assert.equal(translated.evidence.uniqueOrigins, 0);
  assert.deepEqual((await runRecallTool(e, { ...base, alternatives: ["nonexistent"] }, cache)).memories, []);
  assert.equal(e.readMemory("ok").access_count, 1);
  assert.deepEqual(e.readMemory("ok").aliases, ["simulate"]);
  const compact = await call(e, { ...hints, maxChars: 600 });
  assert.equal(compact.memories[0].matchedAlternative, "dry run");
  const debug = await call(e, { ...base, alternatives: ["Dry run", "dry  run"], debug: true, detailLevel: "l0" });
  assert.deepEqual(debug.memories[0].debug.queryPlan.alternatives, ["dry run"]);
  assert.equal(debug.memories[0].debug.previewRanges.length, 2);
  for (const alt of ["term", [false], ["x"], ["  "], ["!!!"], ["x".repeat(97)], ["aa", "bb", "cc"]]) {
    await assert.rejects(call(e, { ...base, alternatives: alt }), /alternatives/);
  }
  await assert.rejects(call(e, { ...hints, literal: true }), /alternatives/);
  await assert.rejects(call(e, { ...hints, query: " " }), /alternatives/);
});

test("alternative-only support cannot imply corroboration, even with two sources or no original search terms", async t => {
  const e = fixture(t);
  e.writeMemory({ id: "a", content: "Simulate maintains no files." });
  e.writeMemory({ id: "b", content: "Simulate prints the plan." });
  for (const query of ["预演模式", "怎么办", "怎么"]) {
    const result = await call(e, { query, alternatives: ["simulate"], includeEvidence: true });
    assert.equal(result.memories.length, 2);
    assert.equal(result.evidence.level, "PARTIAL");
    assert.equal(result.evidence.uniqueOrigins, 0);
  }
});

test("three shared properties receive separate seats and distinct missing subject reports", async t => {
  const e = fixture(t);
  const names = ["燕麦", "麻薯", "荔枝"];
  const queries = ["燕麦、麻薯和荔枝各用什么颜色？", "燕麦、麻薯、荔枝的颜色有什么区别", "请问燕麦，麻薯与荔枝分别选用哪种颜色"];
  for (const [i, project] of names.entries()) {
    e.writeMemory({ id: "decoy" + i, project, content: "尺寸均为 " + i, importance: 1 });
    if (i !== 1) e.writeMemory({ id: "match" + i, project, content: "颜色暂定为 " + i });
  }
  for (const query of queries) {
    const r = await call(e, { query, limit: 3, includeEvidence: true, maxChars: 640 });
    assert.equal(r.evidence.level, "PARTIAL");
    assert.deepEqual(r.evidence.missingSubQueries, ["麻薯 颜色"]);
  }
  e.writeMemory({ id: "match1", project: "麻薯", content: "颜色采用半透明银白。", importance: 0.3 });
  for (const query of queries) {
    const r = await call(e, { query, limit: 8, includeEvidence: true, maxChars: 640 });
    assert.ok(JSON.stringify(r).length <= 640);
    assert.equal(r.evidence.coveredSubQueries, 3);
    assert.equal(r.evidence.level, "SUFFICIENT");
    assert.deepEqual(ids(r.memories).slice(0, 3).sort(), ["match0", "match1", "match2"]);
  }
});

const maintain = (engine, args) => executeLanxiTool(engine, "cg_maintain", args);
const upcoming = (engine, options = {}) => maintain(engine, { op: "upcoming", ...options });
const cancel = (engine, id, options = {}) => maintain(engine, { op: "cancel_scheduled", id, ...options });

test("upcoming is read-only, scoped, time ordered and hides protected sessions", async t => {
  const e = fixture(t), at = Math.floor(Date.now() / 1000) + 60;
  for (const [id, delta, project, layer] of [["b", 20, "alpha"], ["a", 2, "alpha"], ["c", 1, "Alpha"],
    ["private", 1, "alpha", "intimate"], ["early", -120, "alpha"]]) {
    e.writeMemory({ id, content: "test " + id, project, layer, valid_from: at + delta, detectConflicts: false });
  }
  assert.deepEqual(ids((await upcoming(e)).items), ["c", "a", "b"]);
  const page = await upcoming(e, { project: "alpha", limit: 1 });
  assert.equal(page.hasMore, true);
  assert.deepEqual(ids(page.items), ["a"]);
  assert.equal(e.readMemory("a").access_count, 0);
  await assert.rejects(cancel(e, "early"), /尚未生效/);
  await assert.rejects(cancel(e, "missing"), /尚未生效/);
  assert.equal((await cancel(e, "a")).cancelled, false);
  assert.equal((await cancel(e, "a", { dryRun: false })).cancelled, true);
  assert.deepEqual(ids((await upcoming(e, { project: "alpha" })).items), ["b"]);
});

test("cancel restores original deadlines, survives rebuild, preserves later edits and can be undone as one batch", async t => {
  const e = fixture(t), at = Math.floor(Date.now() / 1000) + 3600;
  const write = (id, fields) => e.writeMemory({ id, content: id + " policy", project: "site", ...fields });
  write("old", {});
  write("short", { valid_until: at - 10 });
  write("long", { valid_until: at + 500 });
  const plan = { valid_from: at, supersedes: ["old", "short", "long"] };
  write("future", plan);
  assert.equal(write("future", plan).deduplicated, true);
  assert.throws(() => write("future", { ...plan, supersedes: ["unknown"] }), /替换目标不同/);
  e.updateMemory("old", { content: "old policy, refined after the plan", addAliases: ["legacy"] });
  e.updateMemory("future", { title: "revised" });
  assert.throws(() => e.updateMemory("future", { project: "elsewhere" }), /定时替换/);
  assert.throws(() => e.updateMemory("old", { valid_until: null }), /定时替换/);
  assert.throws(() => e.forgetMemory("future"), /cancel_scheduled/);
  assert.throws(() => e.deleteMemory("future", { override: true }), /cancel_scheduled/);
  e.rebuildIndex();
  const item = (await upcoming(e)).items[0];
  assert.deepEqual(item.supersedes, ["long", "old", "short"]);
  assert.equal(e.readMemory("future").outgoing.filter(x => x.relation === "supersedes").length, 3);
  assert.equal(e.readMemory("old").extra.scheduled_change, undefined);
  const preview = await cancel(e, "future");
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.restore, [
    { id: "long", title: e.readMemory("long").title, valid_until: at + 500 },
    { id: "old", title: e.readMemory("old").title, valid_until: null },
    { id: "short", title: e.readMemory("short").title, valid_until: at - 10 },
  ]);
  assert.equal(e.readMemory("old").valid_until, at);
  const result = await cancel(e, "future", { dryRun: false });
  assert.equal(result.cancelled, true);
  e.rebuildIndex();
  assert.equal(e.readMemory("future").lifecycle_state, "archived");
  assert.equal(e.readMemory("future").outgoing.length, 0);
  assert.equal(e.readMemory("short").valid_until, at - 10);
  assert.equal(e.readMemory("long").valid_until, at + 500);
  assert.equal(e.readMemory("old").valid_until, null);
  assert.equal(e.readMemory("old").superseded_by, null);
  assert.match(e.readMemory("old").body, /refined after/);
  assert.deepEqual(e.readMemory("old").aliases, ["legacy"]);
  assert.deepEqual(ids(e.recall({ query: "policy", asOf: at, touch: false })).sort(), ["long", "old"]);
  assert.equal(e.rollbackBatch(result.journalBatchId).restoredCount, 4);
  e.rebuildIndex();
  assert.deepEqual(ids(e.recall({ query: "policy", asOf: at, touch: false })), ["future"]);
  assert.deepEqual((await cancel(e, "future")).restore, preview.restore);
});

test("a cancellation failed halfway restores SQLite, journal, Markdown and FTS state", async t => {
  const e = fixture(t), at = Math.floor(Date.now() / 1000) + 120;
  for (const id of ["first", "second"]) e.writeMemory({ id, content: "current " + id });
  e.writeMemory({ id: "next", content: "scheduled", valid_from: at, supersedes: ["first", "second"] });
  const snapshot = () => ["first", "second", "next"].map(id => {
    const node = e.readMemory(id);
    return [node.valid_until, node.lifecycle_state, node.superseded_by, fs.readFileSync(node.file_path, "utf8")];
  });
  const before = snapshot(), batches = e.countJournalBatches();
  const persist = e.persistNodeToDisk.bind(e);
  const mock = t.mock.method(e, "persistNodeToDisk", (row, ...args) => {
    if (row.id === "second") throw new Error("simulated write interruption");
    return persist(row, ...args);
  });
  await assert.rejects(cancel(e, "next", { dryRun: false }), /interruption/);
  mock.mock.restore();
  assert.deepEqual(snapshot(), before);
  assert.equal(e.countJournalBatches(), batches);
  e.rebuildIndex();
  assert.deepEqual(ids(e.recall({ query: "scheduled", asOf: at, touch: false })), ["next"]);
  assert.deepEqual(ids(e.recall({ query: "current", asOf: at, touch: false })), []);
});

test("protected changes require explicit override and linked plans unwind in reverse order", async t => {
  const e = fixture(t), at = Math.floor(Date.now() / 1000) + 600;
  e.writeMemory({ id: "v1", content: "version one", protected: true });
  e.writeMemory({ id: "v2", content: "version two", valid_from: at, supersedes: ["v1"] });
  e.writeMemory({ id: "v3", content: "version three", valid_from: at + 10, supersedes: ["v2"] });
  await assert.rejects(cancel(e, "v2"), /v3/);
  assert.equal((await cancel(e, "v3", { dryRun: false })).cancelled, true);
  assert.equal((await cancel(e, "v2")).requiresOverride, true);
  await assert.rejects(cancel(e, "v2", { dryRun: false }), /override/);
  const done = await cancel(e, "v2", { dryRun: false, override: true });
  assert.equal(done.cancelled, true);
  assert.equal(e.readMemory("v1").valid_until, null);
  assert.equal(e.readMemory("v1").protected, true);
});

test("default FTS samples the tail within its old token ceiling and leaves an explicit prefix limit intact", async t => {
  const dense = Array.from({ length: 3600 }, (_, i) => String.fromCharCode(0x4e00 + i)).join("");
  const note = "firstToken " + dense + "\nFinalStepV2";
  const terms = tokenizeForFts(note).split(" ");
  assert.ok(terms.length <= 2400);
  assert.ok(terms.includes("firsttoken") && terms.includes("finalstepv2"));
  assert.ok(!tokenizeForFts(note, 2500).includes("finalstepv2"));
  const e = fixture(t);
  const content = "背景说明。\n".repeat(18000) + "请用 --report-mode=Color_5 生成样本。";
  e.writeMemory({ id: "actual", content, importance: 0.25 });
  e.writeMemory({ id: "approx", content: "report mode Color_5", importance: 0.95 });
  e.writeMemory({ id: "misspelled", content: "choose --report-mode=color_5", importance: 0.9 });
  const run = () => call(e, { query: "--report-mode=Color_5", debug: true });
  for (const rebuild of [false, true]) {
    if (rebuild) e.rebuildIndex();
    const hit = await run();
    assert.equal(hit.memories[0].id, "actual");
    assert.ok(hit.memories[0].preview.includes("--report-mode=Color_5"));
    assert.equal(hit.memories[0].previewLines[0], 18001);
    assert.ok(hit.memories[0].debug.verbatimWeight > 1);
    assert.equal(hit.evidence.uniqueOrigins, 1);
    assert.equal(hit.evidence.level, "PARTIAL");
  }
});

test("speaker hints prefer the requested author without turning a graph-only clue into a direct fact", async t => {
  const e = fixture(t);
  e.writeMemory({ id: "me", role: "user", content: "camera lens 定焦 50mm" });
  e.writeMemory({ id: "agent", role: "assistant", content: "camera lens 定焦 35mm" });
  e.writeMemory({ id: "graph", role: "user", content: "next vacation" });
  e.linkMemories("graph", "agent");
  for (const [query, who] of [["my camera lens", "me"], ["我的 camera lens", "me"],
    ["the camera lens you suggested", "agent"], ["你上次推荐 camera lens", "agent"]]) {
    const out = await call(e, { query, debug: true });
    assert.equal(out.memories[0].id, who);
    assert.ok(out.memories[0].debug.roleWeight > 1);
    assert.equal(out.memories.find(m => m.id === "graph").debug.roleWeight, 1);
  }
  assert.deepEqual(extractQueryTerms("Can you recommend some cameras for me?", { filterStopwords: true }), ["cameras"]);
  assert.deepEqual(extractQueryTerms("给我推荐一款相机", { filterStopwords: true }), ["相机"]);
  assert.ok(extractQueryTerms("推荐系统", { filterStopwords: true }).includes("推荐"));
});

test("cache window crosses start and end exactly, ignores stale intervals after invalidation or clock reversal", async t => {
  const e = fixture(t), cache = createRecallDedupCache();
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const start = time / 1000;
  e.writeMemory({ id: "a", content: "calendar alpha", valid_from: start - 50, valid_until: start + 1 });
  e.writeMemory({ id: "b", content: "calendar beta", valid_from: start + 1, valid_until: start + 3 });
  const read = async seconds => {
    time = (start + seconds) * 1000;
    return ids(await runRecallTool(e, { query: "calendar" }, cache));
  };
  assert.deepEqual(await read(0), ["a"]);
  assert.deepEqual(await read(0.2), ["a"]);
  assert.deepEqual(await read(0.9), ["a"]);
  assert.deepEqual(await read(1), ["b"]);
  assert.deepEqual(await read(2.5), ["b"]);
  assert.deepEqual(await read(3), []);
  assert.deepEqual(await read(0.5), ["a"]);
  cache.invalidate();
  e.writeMemory({ id: "c", content: "calendar gamma", valid_from: start + 1.5 });
  assert.deepEqual(await read(0.9), ["a"]);
  assert.deepEqual(await read(1.2), ["b"]);
  assert.deepEqual((await read(1.5)).sort(), ["b", "c"]);
});

test("pending and expired notes are excluded from auto-organization and audit without hiding the active predecessor from recall", async t => {
  const e = fixture(t), time = Math.floor(Date.now() / 1000);
  const add = (id, opts = {}) => e.writeMemory({ id, project: "lab", content: id + " model", detectConflicts: false, ...opts });
  for (const layer of ["episodic", "knowledge", "goals"]) {
    add(layer + "_live", { layer });
    add(layer + "_past", { layer, valid_from: time - 100, valid_until: time - 10 });
    add(layer + "_old", { layer });
    add(layer + "_next", { layer, valid_from: time + 100, supersedes: [layer + "_old"] });
  }
  assert.deepEqual(ids(e.getMaintenanceQueue().recentEpisodic), ["episodic_live"]);
  assert.deepEqual(ids(e.listGoals()).sort(), ["goals_live", "goals_old"]);
  assert.equal(countPendingEpisodic(e), 1);
  assert.equal(countActiveKnowledge(e), 1);
  assert.equal(getKnowledgeAuditPreview(e).totalKnowledge, 1);
  assert.equal(planOrganizeClusters(e).selectedCount, 1);
  assert.equal(planOrganizeClusters(e, { sourceIds: ["episodic_old", "episodic_next"] }).selectedCount, 0);
  assert.throws(() => applyKnowledgeAuditDecision(e, { status: "merge", keepId: "knowledge_live",
    archiveIds: ["knowledge_old"], mergedSummary: "rewrite one" }), /排期/);
  assert.equal(e.readMemory("knowledge_live").body, "knowledge_live model");
  assert.ok(e.readMemory("knowledge_next").alerts.some(msg => msg.includes("尚未生效")));
  const old = e.readMemory("knowledge_old");
  assert.ok(old.alerts.some(msg => msg.includes("当前仍有效")));
  assert.ok(!old.alerts.some(msg => msg.includes("已被新记忆取代")));
  const hits = await call(e, { query: "model", layers: ["knowledge"] });
  assert.deepEqual(ids(hits).sort(), ["knowledge_live", "knowledge_old"]);
});

test("scheduled preview detects changes, paging works and stale journal entries cannot undo later edits", async t => {
  const e = fixture(t), time = Math.floor(Date.now() / 1000);
  e.writeMemory({ id: "a", content: "rule 1" });
  const b = e.writeMemory({ id: "b", content: "rule 2", valid_from: time + 20, supersedes: ["a"] });
  e.writeMemory({ id: "c", content: "rule 3", valid_from: time + 100 });
  assert.deepEqual(ids((await upcoming(e, { limit: 1, offset: 1 })).items), ["c"]);
  assert.throws(() => e.rollbackBatch(b.conflictActions[0].batchId), /cancel_scheduled/);
  const { planHash } = await cancel(e, "b");
  e.updateMemory("b", { title: "different" });
  await assert.rejects(cancel(e, "b", { planHash, dryRun: false }), /重新预览/);
  const latest = await cancel(e, "b");
  const result = await cancel(e, "b", { dryRun: false, planHash: latest.planHash });
  assert.throws(() => e.rollbackBatch(b.conflictActions[0].batchId), /倒序/);
  e.updateMemory("a", { content: "rule edited" });
  assert.throws(() => e.rollbackBatch(result.journalBatchId), /覆盖后续编辑/);
  assert.equal(e.readMemory("a").body, "rule edited");
  assert.equal(e.readMemory("b").lifecycle_state, "archived");
});

test("a three-way, tiny comparison never skips an otherwise deliverable first warning", () => {
  const label = '⚙️"\\'.repeat(20);
  const items = ["a", "b", "c"].map(id => ({
    id: "mem_" + id.repeat(62), layer: "episodic", project: label, matchedAlternative: label,
    preview: "first clue " + label, title: label, alerts: ["verify " + label], matchedChannels: ["lexical"],
  }));
  for (const maxChars of [512, 513, 640, 768, 1024]) {
    const r = packRecallBrief(items, maxChars, {
      subQueries: ["a first", "b second", "c third"], externalHits: [], includeEvidence: true,
    });
    assert.equal(r.memories[0].id, items[0].id);
    assert.ok(r.memories[0].alerts.length > 0 && r.evidence.hasAlerts);
    assert.ok(JSON.stringify(r).length <= maxChars);
    assert.equal(r.memories.length + r.omitted, items.length);
  }
});

test("DSH defineTool renders compact JSON on the wire and preserves the new parameter definitions", async t => {
  const e = fixture(t);
  const defs = createLanxiToolDefs(e);
  const get = name => withCompatSchema(defs.find(d => d.name === name), def => def);
  const tool = get("cg_recall");
  assert.equal(tool.parameters.alternatives.maxItems, 2);
  assert.equal(tool.parameters.literal.type, "boolean");
  assert.equal(get("cg_read").parameters.range.minItems, 2);
  assert.ok(get("cg_maintain").parameters.op.enum.includes("cancel_scheduled"));
  for (let i = 0; i < 9; i++) {
    e.writeMemory({ id: "article" + i, title: "设计稿 " + i, content: "budget line " + i + '  "x"🪁'.repeat(60) });
  }
  for (const maxChars of [512, 800, 1200]) {
    const out = await tool.execute({ query: "budget", maxChars, includeEvidence: true });
    const rendered = tool.output.render(out);
    assert.ok(rendered.length <= maxChars);
    assert.equal(rendered, JSON.stringify(JSON.parse(rendered)));
    assert.ok(JSON.parse(rendered).memories.length);
  }
  assert.ok((await tool.execute({ query: "budget" })).text.includes("\n"));
});

test("a three-node schedule can be cancelled and reinstated in sequence, including after reindexing", async t => {
  const e = fixture(t);
  const start = Math.floor(Date.now() / 1000);
  let clock = start * 1000;
  t.mock.method(Date, "now", () => clock);
  const write = (id, opts) => e.writeMemory({ id, content: id + " season", project: "calendar", ...opts });
  write("winter", {});
  write("spring", { supersedes: ["winter"], valid_from: start + 300 });
  write("summer", { supersedes: ["spring"], valid_from: start + 600 });
  assert.throws(() => write("today", { supersedes: ["winter"] }), /未来排期/);
  assert.throws(() => e.resolveConflict("winter", "summer"), /未来排期/);
  const third = await cancel(e, "summer", { dryRun: false });
  clock += 1000;
  e.rebuildIndex();
  const second = await cancel(e, "spring", { dryRun: false });
  assert.throws(() => e.rollbackBatch(third.journalBatchId), /倒序/);
  clock += 1000;
  assert.ok(e.rollbackBatch(second.journalBatchId).rolledBack);
  e.rebuildIndex();
  clock += 1000;
  assert.ok(e.rollbackBatch(third.journalBatchId).rolledBack);
  for (const [delta, id] of [[299, "winter"], [300, "spring"], [599, "spring"], [600, "summer"]]) {
    const hits = e.recall({ query: "season", asOf: start + delta, touch: false });
    assert.deepEqual(ids(hits), [id]);
  }
  assert.deepEqual(ids((await upcoming(e)).items), ["spring", "summer"]);
  assert.equal(e.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
});

test("local Markdown edits are not overwritten when cancelling an appointment or restoring the batch", async t => {
  const e = fixture(t), at = Math.floor(Date.now() / 1000) + 300;
  e.writeMemory({ id: "a", content: "first writing" });
  e.writeMemory({ id: "b", content: "scheduled writing", valid_from: at, supersedes: ["a"] });
  const file = e.readMemory("a").file_path;
  fs.appendFileSync(file, "external annotation\n");
  await assert.rejects(cancel(e, "b", { dryRun: false }), /先重建索引/);
  assert.match(fs.readFileSync(file, "utf8"), /annotation/);
  e.rebuildIndex();
  const receipt = await cancel(e, "b", { dryRun: false });
  fs.appendFileSync(file, "newer edit\n");
  assert.throws(() => e.rollbackBatch(receipt.journalBatchId), /不能直接覆盖/);
  assert.match(fs.readFileSync(file, "utf8"), /newer edit/);
  assert.equal(e.readMemory("b").lifecycle_state, "archived");
});


test("guarded excerpts reject stale vault text, including same-length edits before reindex", async t => {
  const e = fixture(t);
  const { filePath } = e.writeMemory({ id: "proof", content: "封面📖\n印刷批次 87654321" });
  const opts = { query: "87654321", literal: true, maxChars: 900 };
  const [hit] = (await call(e, opts)).memories;
  assert.ok(hit.contentHash && hit.previewRange);
  const read = () => e.readMemory(hit.id, { range: hit.previewRange, ifHash: hit.contentHash });
  assert.ok(read().body.includes("87654321"));
  const before = fs.readFileSync(filePath, "utf8");
  const after = before.replace(/87654321(\s*)$/, "12345678$1");
  assert.notEqual(before, after);
  fs.writeFileSync(filePath, after);
  assert.throws(read, /重建索引/);
  assert.equal(fs.readFileSync(filePath, "utf8"), after);
  e.rebuildIndex();
  assert.throws(read, /变化/);
  const [fresh] = (await call(e, { ...opts, query: "12345678" })).memories;
  const current = () => e.readMemory(fresh.id, { range: fresh.previewRange, ifHash: fresh.contentHash });
  assert.ok(current().body.includes("12345678"));
  fs.renameSync(filePath, filePath + ".moved");
  assert.throws(current, /重建索引/);
});

test("ifHash rejects stale file_path outside current vault layer directory", t => {
  const e = fixture(t);
  const { id } = e.writeMemory({ id: "stale_path_node", content: "跨目录迁移校验样例文本", layer: "knowledge" });
  const row = e.sqliteStore.getNodeById(id);
  const outsideFile = path.join(e.dataDir, "outside.md");
  fs.copyFileSync(row.file_path, outsideFile);
  e.db.prepare("UPDATE nodes SET file_path = ? WHERE id = ?").run(outsideFile, id);
  assert.throws(
    () => e.readMemory(id, { range: [0, 6], ifHash: row.content_hash }),
    /数据目录不一致|重建索引/
  );
});


test("broad lexical recall builds summaries only for the selected window without changing ties or touches", t => {
  const e = fixture(t);
  for (let i = 0; i < 24; i++) {
    e.writeMemory({ id: "group" + i, content: "本期版式校样 proofsheet " + (60 + i), project: "海报",
      created_at: 1760000000, importance: i === 2 ? 1 : 0.5 });
  }
  const summary = t.mock.method(e.retrieval, "formatNodeSummary");
  const opts = { query: "proofsheet", detailLevel: "l0", annotate: false };
  const hits = e.recall({ ...opts, limit: 3, touch: false });
  assert.equal(hits.length, 3);
  assert.equal(hits[0].id, "group2");
  assert.equal(summary.mock.callCount(), 3);
  const all = e.recall({ ...opts, limit: 24, touch: false });
  assert.deepEqual(ids(hits), ids(all.slice(0, 3)));
  assert.deepEqual(ids(e.recall({ ...opts, limit: 3 })), ids(hits));
  for (const row of all) {
    assert.equal(e.sqliteStore.getNodeById(row.id).access_count, Number(ids(hits).includes(row.id)));
  }
});
