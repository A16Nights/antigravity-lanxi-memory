import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { LanxiEngine } from "../lib/engine.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";
import { assessRecallEvidence, copyRoots, createRecallDedupCache, focusPreview, packRecallBrief, planLocalQuery } from "../lib/retrieval-enhancements.mjs";
import { extractQueryTerms, recallTerms } from "../lib/tokenizer.mjs";
import { filterRecallResults } from "../lib/recall-filter.mjs";
import { formatDynamicRecallBlock } from "../lib/kv-inject.mjs";
import { executeLanxiTool } from "../dsh/tools.js";
import { buildAutoRecallSection, createDshLanxiRuntime } from "../dsh/index.js";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-focused-"));
  const engine = new LanxiEngine(dir);
  t.after(() => { engine.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return engine;
}
const ids = hits => hits.map(h => h.id);
const call = (engine, args) => executeLanxiTool(engine, "cg_recall", args);

test("strict project filters FTS, fallback, graph, alerts and metadata before truncation", async t => {
  const e = fixture(t);
  const project = 'R_% "甲"';
  for (let i = 0; i < 36; i++) {
    e.writeMemory({ id: "other" + i, project: "other", title: "cache", content: "cache " + i, importance: 1 });
  }
  e.writeMemory({ id: "goal", project, title: "datastore", content: "cache and retention" });
  e.writeMemory({ id: "legacy", tags: ["项目:" + project], content: "legacy record" });
  e.writeMemory({ id: "alias", tags: [project], content: "other legacy record" });
  e.writeMemory({ id: "oldTag", project: "moved", tags: ["项目:" + project], content: "cache with old tag" });
  e.writeMemory({ id: "private", project, layer: "intimate", content: "hidden other layer" });
  e.linkMemories("goal", "legacy", "related_to", 0.1);
  e.linkMemories("goal", "alias", "related_to", 0.2);
  e.linkMemories("goal", "private", "related_to", 1);
  e.linkMemories("goal", "other0", "contradicts", 1);
  for (let i = 1; i < 28; i++) e.linkMemories("goal", "other" + i, "related_to", 1);
  const opts = { project, strictProject: true, layers: ["episodic"], touch: false, query: "cache" };
  assert.deepEqual(ids(e.recall({ ...opts, limit: 1 })), ["goal"]);
  const hits = await e.recallHybrid(opts);
  assert.deepEqual(ids(hits).sort(), ["alias", "goal", "legacy"]);
  assert.equal(hits[0].alerts, undefined);
  assert.deepEqual(ids(hits[0].relations).sort(), ["alias", "legacy"]);
  e.db.exec("DELETE FROM nodes_fts WHERE id = 'goal'");
  assert.deepEqual(ids(e.recall({ ...opts, limit: 1 })), ["goal"]);
  assert.deepEqual(e.recall({ ...opts, layers: ["not-a-layer"] }), []);
  await assert.rejects(call(e, { query: "cache", strictProject: true }), /project/);
});

test("identical notes stay separate across projects, but repeat writes in the same project deduplicate", t => {
  const e = fixture(t);
  const note = { title: "明确标题", content: "identical usage policy" };
  const a = e.writeMemory({ ...note, project: "A" });
  const b = e.writeMemory({ ...note, project: "B" });
  assert.notEqual(a.id, b.id);
  assert.equal(e.writeMemory({ ...note, project: "B" }).id, b.id);
  const moved = e.updateMemory(a.id, { project: "C" });
  assert.equal(moved.title, note.title);
  assert.deepEqual(moved.tags, ["项目:C"]);
  assert.deepEqual(e.recall({ query: "policy", project: "A", strictProject: true }), []);
});

test("a future rule is absent from current direct and graph results, exact half-open time boundaries apply", async t => {
  const e = fixture(t);
  const at = Math.floor(Date.now() / 1000) + 3600;
  e.writeMemory({ id: "seed", content: "currentSchedule" });
  e.writeMemory({ id: "future", valid_from: at, valid_until: at + 10, content: "plannedSchedule" });
  e.linkMemories("seed", "future");
  const search = asOf => e.recallHybrid({ query: "currentSchedule", asOf, touch: false });
  assert.deepEqual(ids(await search()), ["seed"]);
  assert.deepEqual((await search())[0].relations, []);
  assert.deepEqual(ids(await search(at)), ["seed", "future"]);
  assert.deepEqual(ids(await search(at + 10)), ["seed"]);
  assert.equal(e.recall({ query: "plannedSchedule", includeHistorical: true, includeExpired: true }).length, 0);
});

test("compound identifiers match as a unit, not by just one subword", async t => {
  const e = fixture(t);
  e.writeMemory({ id: "joined", content: "CacheKeyBuilder is enabled" });
  e.writeMemory({ id: "split", content: "cache_key_builder 替代实现" });
  e.writeMemory({ id: "noise", content: "builder runs with cache and generic key" });
  for (const query of ["cache_key_builder", "CacheKeyBuilder"]) {
    const hits = await e.recallHybrid({ query, touch: false });
    assert.deepEqual(ids(hits).sort(), ["joined", "split"]);
    assert.ok(hits.every(h => h.termCoverage === 1));
  }
  assert.ok(extractQueryTerms("目的", { filterStopwords: true }).includes("目的"));
});

test("focus keeps stored abstract and L2 intact, displays relevant body lines and reaches both hosts", async t => {
  const e = fixture(t);
  const content = "常规交流内容。\n".repeat(40) + "溪桥的灯光方案用微光蓝。\n" + "🌄".repeat(200);
  e.writeMemory({ id: "note", title: "溪桥", content, abstract: "项目背景" });
  const opts = { query: "溪桥 灯光方案", touch: false };
  const [hit] = await e.recallHybrid({ ...opts, detailLevel: "l0" });
  assert.equal(hit.abstract, "项目背景");
  assert.equal(hit.body, undefined);
  assert.ok(hit.preview.length <= 180 && hit.preview.includes("微光蓝"));
  assert.equal(hit.preview.isWellFormed(), true);
  assert.equal(hit.previewLines[0], 41);
  assert.equal(e.recall({ ...opts, detailLevel: "l2" })[0].body, content);
  assert.equal(e.readMemory("note").abstract, "项目背景");
  const items = filterRecallResults([hit], { minScore: 0, pollutionGuard: true });
  assert.match(formatDynamicRecallBlock({ items }), /微光蓝/);
  assert.match(buildAutoRecallSection([hit]).text, /微光蓝/);
  const guard = filterRecallResults([{ ...hit, preview: "I'm sorry, but I cannot assist with that request." }],
    { minScore: 0, pollutionGuard: true });
  assert.equal(guard.length, 0);
  const clean = { body: "anchor " + "other ".repeat(100), preview: "anchor" };
  focusPreview(clean, recallTerms("anchor"));
  assert.equal(clean.previewLines, undefined);
});

test("comparison protects a place for the second clause and explains missing evidence", async t => {
  const e = fixture(t);
  for (let i = 0; i < 7; i++) {
    e.writeMemory({ content: "Dahlia export " + i, importance: 1, session_id: "repeats" });
  }
  e.writeMemory({ id: "ivy", content: "Ivy export", importance: 0.15, session_id: "independent" });
  for (const query of ["Dahlia vs Ivy", "对比 Dahlia 和 Ivy", "比较Dahlia与Ivy", "compare Dahlia and Ivy", "Dahlia与Ivy的区别"]) {
    assert.equal(planLocalQuery(query, extractQueryTerms).isDecomposed, true, query);
    const { memories, evidence } = await e.recallHybrid({ query, limit: 2, touch: false, includeEvidence: true });
    assert.ok(ids(memories).includes("ivy"), query);
    assert.equal(evidence.coveredSubQueries, 2);
    assert.equal(evidence.level, "SUFFICIENT");
  }
  const missing = await e.recallHybrid({ query: "Dahlia export 对比 Cypress export", includeEvidence: true });
  assert.equal(missing.evidence.level, "PARTIAL");
  assert.deepEqual(missing.evidence.missingSubQueries, ["Cypress export"]);
  assert.ok(missing.memories.every(i => !i.matchedSubQueries?.includes("Cypress export")));
});

test("one session, derivation chain, shared file, or graph-only neighbor cannot corroborate itself", () => {
  const hit = (id, opts) => ({ id, title: "cedar", matchedChannels: ["lexical"], ...opts });
  for (const notes of [
    [hit("a", { session_id: "s" }), hit("b", { session_id: "s" })],
    [hit("c", { derived_from: ["b"] }), hit("a"), hit("b", { derived_from: ["a"] })],
    [hit("c", { derived_from: ["root"] }), hit("b", { derived_from: ["root"] })],
    [hit("a", { extra: { source_ref: "x" } }), hit("b", { extra: { source_ref: "x" } })],
    [hit("a", { evidence_files: [{ path: "p" }] }), hit("b", { evidence_files: [{ path: "p" }] })],
    [hit("a"), hit("b", { matchedChannels: ["graph"] })],
  ]) {
    const ev = assessRecallEvidence(notes);
    assert.equal(ev.uniqueOrigins, 1);
    assert.equal(ev.level, "PARTIAL");
  }
  assert.equal(assessRecallEvidence([hit("a"), hit("b")]).level, "SUFFICIENT");
});

test("strict project includes only matching external chunks and no present-day docs at asOf", async t => {
  const e = fixture(t);
  const add = (chunk, doc, text, project) => {
    e.db.prepare(`INSERT INTO external_chunks
      (chunk_id, doc_id, source_id, source_label, file_path, rel_path, title, heading, body, project, updated_at)
      VALUES (?, ?, 'source', 'label', '', ?, 'title', 'heading', ?, ?, 0)`)
      .run(chunk, doc, doc + ".md", text, project);
    e.db.prepare("INSERT INTO external_chunks_fts (chunk_id, search_text) VALUES (?, ?)").run(chunk, text);
  };
  for (let i = 0; i < 28; i++) add("other" + i + "_c0", "other" + i, "needle", "A_legacy");
  add("doc_c0", "doc", "private text", "A_legacy");
  add("doc_c1", "doc", "background ".repeat(40) + "\nneedle answer", "A");
  const args = { query: "needle", project: "A", strictProject: true, includeEvidence: true };
  const result = await call(e, args);
  assert.deepEqual(ids(result.externalHits), ["doc_c1"]);
  assert.match(result.externalHits[0].preview, /needle answer/);
  assert.doesNotMatch(result.externalHits[0].expandedBody, /private/);
  const brief = await call(e, { ...args, maxChars: 900 });
  assert.ok(JSON.stringify(brief).length <= 900);
  assert.ok(brief.externalHits[0].rel_path);
  assert.equal(brief.externalHits[0].body, undefined);
  assert.equal(brief.externalHits[0].expandedBody, undefined);
  const past = await call(e, { ...args, asOf: 123 });
  assert.equal(past.externalHits, undefined);
  assert.equal(past.evidence.level, "NONE");
});

test("briefs charge escaped JSON, retain warnings, and touch exactly the packed hits", async t => {
  const e = fixture(t);
  for (let i = 0; i < 10; i++) e.writeMemory({ id: "record" + i, title: "blueprint " + i,
    content: 'blueprint "plan" \\\\ 🌊 '.repeat(22) + i, verification_state: "doubted" });
  const query = "blueprint";
  const result = await call(e, { query, limit: 10, maxChars: 720, includeEvidence: true });
  assert.ok(JSON.stringify(result).length <= 720);
  assert.ok(result.omitted > 0 && result.memories.length > 0);
  assert.equal(result.omitted + result.memories.length, 10);
  assert.equal(result.evidence.hasAlerts, true);
  assert.equal(result.evidence.level, "PARTIAL");
  for (const item of result.memories) {
    assert.ok(item.alerts.length > 0);
    assert.equal(item.body, undefined);
    assert.equal(item.extra, undefined);
    assert.ok(item.preview.isWellFormed());
  }
  for (let i = 0; i < 10; i++) {
    const row = e.readMemory("record" + i);
    assert.equal(row.access_count, Number(ids(result.memories).includes(row.id)));
  }
  for (const n of [512, 640, 768, 1024, 2099, 32000]) {
    const r = await e.recallHybrid({ query, limit: 10, maxChars: n, touch: false, includeEvidence: true });
    assert.ok(JSON.stringify(r).length <= n);
  }
  for (const bad of [{ maxChars: 10 }, { maxChars: 1e10 }, { maxChars: 900, debug: true }, { maxChars: 900, detailLevel: "l2" }]) {
    await assert.rejects(call(e, { query, ...bad }), /maxChars/);
  }
});

test("a compact response shares space and never credits a clipped or omitted answer", async t => {
  const e = fixture(t);
  for (const id of ["atlas", "delta"]) {
    e.writeMemory({ id, title: "worklog", content: id + " " + "x".repeat(800) });
  }
  const query = "atlas 对比 delta";
  const full = await e.recallHybrid({ query, includeEvidence: true, touch: false });
  assert.equal(full.evidence.level, "SUFFICIENT");
  const result = await call(e, { query, maxChars: 512, includeEvidence: true });
  assert.equal(result.omitted, 0);
  assert.equal(result.evidence.coveredSubQueries, 2);
  assert.equal(result.evidence.level, "SUFFICIENT");
  assert.ok(JSON.stringify(result).length <= 512);
  // Move the only mention past the visible prefix without moving it past the L0 preview.
  e.updateMemory("delta", { content: "x".repeat(100) + " delta " + "y".repeat(700) });
  const clipped = await call(e, { query, maxChars: 512, includeEvidence: true });
  assert.equal(clipped.evidence.coveredSubQueries, 1);
  assert.equal(clipped.evidence.level, "PARTIAL");
  const rows = full.memories.map(item => item.id === "delta" ? { ...item, id: "d".repeat(530) } : item);
  const omitted = packRecallBrief(rows, 512, { subQueries: ["atlas", "delta"], externalHits: [], includeEvidence: true });
  assert.equal(omitted.omitted, 1);
  assert.equal(omitted.evidence.coveredSubQueries, 1);
  assert.equal(omitted.evidence.level, "PARTIAL");
});

test("cg_read context is chronological, same session and project, skips protected content, and does not reinforce", async t => {
  const e = fixture(t);
  const add = (id, created_at, opts = {}) => e.writeMemory({
    id, created_at, session_id: "channel", project: "P", content: "text " + id, ...opts,
  });
  add("first", 100);
  add("second", 101);
  add("offproject", 102, { project: "Q" });
  add("offsession", 103, { session_id: "different" });
  add("hidden", 104, { layer: "intimate" });
  add("center", 105);
  add("tagged", 106, { tags: ["no-organize"] });
  add("expired", 107, { valid_until: 111 });
  add("next", 108);
  add("last", 109);
  add("anon", 110, { session_id: "default" });
  add("anon2", 111, { session_id: "default" });
  const read = (id, neighborWindow) => executeLanxiTool(e, "cg_read", { id, neighborWindow });
  assert.equal((await read("center", 0)).context, undefined);
  const { context } = await read("center", 2);
  assert.deepEqual(ids(context.before), ["first", "second"]);
  assert.deepEqual(ids(context.after), ["next", "last"]);
  assert.equal(context.before[0].body, undefined);
  assert.equal(e.readMemory("first").access_count, 0);
  assert.deepEqual((await read("hidden", 2)).context, { before: [], after: [] });
  assert.deepEqual((await read("anon", 2)).context, { before: [], after: [] });
  e.updateSettings({ quarantinedSessions: ["channel"] });
  assert.deepEqual((await read("center", 2)).context, { before: [], after: [] });
  await assert.rejects(read("center", 4), /neighborWindow/);
});

test("MCP cache observes a second SQLite connection and expiry inside its normal TTL", async t => {
  const e = fixture(t);
  const cache = createRecallDedupCache();
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const start = time / 1000;
  e.writeMemory({ id: "a", content: "synchronizer stable", valid_until: start + 8 });
  e.writeMemory({ id: "b", content: "synchronizer upcoming", valid_from: start + 8 });
  const run = () => runRecallTool(e, { query: "synchronizer" }, cache);
  assert.deepEqual(ids(await run()), ["a"]);
  assert.deepEqual(ids(await run()), ["a"]);
  assert.equal(e.readMemory("a").access_count, 1);
  const other = new DatabaseSync(e.dbPath);
  try {
    other.exec("UPDATE nodes SET title = 'Changed externally' WHERE id = 'a'");
  } finally { other.close(); }
  assert.equal((await run())[0].title, "Changed externally");
  time += 8010;
  assert.deepEqual(ids(await run()), ["b"]);
});

test("MCP exposes compact recall and session window with bounded wire text, preserving normal array output", t => {
  const e = fixture(t);
  for (let i = 1; i <= 6; i++) {
    e.writeMemory({ id: "wire" + i, session_id: "s", created_at: i, content: "wiretopic " + i + " 报告内容".repeat(60) });
  }
  const when = Math.floor(Date.now() / 1000) + 120;
  e.writeMemory({ id: "pending", content: "next report", valid_from: when });
  const requests = [
    ["tools/list", {}],
    ["tools/call", { name: "cg_recall", arguments: { query: "wiretopic", maxChars: 660, includeEvidence: true } }],
    ["tools/call", { name: "cg_recall", arguments: { query: "wiretopic", detailLevel: "l0" } }],
    ["tools/call", { name: "cg_read", arguments: { id: "wire2", neighborWindow: 1 } }],
    ["tools/call", { name: "cg_recall", arguments: { query: "wiretopic 5", literal: true } }],
    ["tools/call", { name: "cg_read", arguments: { id: "wire5", range: [0, 11], padding: 0 } }],
    ["tools/call", { name: "cg_maintain", arguments: { op: "upcoming" } }],
    ["tools/call", { name: "cg_maintain", arguments: { op: "cancel_scheduled", id: "pending" } }],
    ["tools/call", { name: "cg_maintain", arguments: { op: "cancel_scheduled", id: "pending", dryRun: false } }],
    ["tools/call", { name: "cg_maintain", arguments: { op: "upcoming" } }],
  ];
  const input = requests.map(([method, params], index) =>
    JSON.stringify({ jsonrpc: "2.0", method, params, id: index + 1 })).join("\n") + "\n";
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("../mcp-server.mjs", import.meta.url))],
    { env: { ...process.env, LANXI_DATA_DIR: e.dataDir }, input, encoding: "utf8", timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  const [schema, brief, normal, detail, literal, excerpt, list, plan, cancelled, after] = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line).result);
  const props = name => schema.tools.find(t => t.name === name).inputSchema.properties;
  assert.ok(props("cg_read").neighborWindow);
  assert.equal(schema.tools.filter(t => t.name !== "open_lanxi_memory_ui").length, 15);
  assert.equal(props("cg_recall").alternatives.maxItems, 2);
  assert.equal(props("cg_recall").literal.type, "boolean");
  assert.ok(props("cg_read").range && props("cg_read").padding && props("cg_read").ifHash);
  assert.ok(props("cg_maintain").op.enum.includes("upcoming"));
  assert.ok(props("cg_maintain").op.enum.includes("cancel_scheduled"));
  const unpack = result => JSON.parse(result.content[0].text);
  assert.deepEqual(ids(unpack(literal)), ["wire5"]);
  assert.equal(unpack(excerpt).body, "wiretopic 5");
  assert.deepEqual(ids(unpack(list).items), ["pending"]);
  assert.equal(unpack(plan).dryRun, true);
  assert.equal(unpack(cancelled).cancelled, true);
  assert.deepEqual(unpack(after).items, []);
  assert.ok(props("cg_recall").maxChars);
  assert.equal(brief.isError, false);
  assert.ok(brief.content[0].text.length <= 660);
  assert.ok(JSON.parse(brief.content[0].text).omitted > 0);
  assert.ok(Array.isArray(JSON.parse(normal.content[0].text)));
  assert.deepEqual(ids(JSON.parse(detail.content[0].text).context.after), ["wire3"]);
});

test("pasted notes from different sessions defer to a complementary hit, preserving changes and raw ranking", async t => {
  const e = fixture(t);
  const body = "handover 修改清单，网关端口 8080，离线部署时只能使用本地路径，导出需要保留原文件。";
  for (const [id, content, importance] of [
    ["a", body, 1], ["b", "转发：" + body, 0.94], ["c", "handover 交接前先记录数据库版本和导出日期。", 0.4],
  ]) e.writeMemory({ id, content, importance, session_id: "session_" + id, title: "handover" });
  const run = coverageMode => e.recallHybrid({ query: "handover", coverageMode, includeEvidence: true, limit: 2, touch: false });
  const ranked = await run("relevance");
  assert.deepEqual(ids(ranked.memories).sort(), ["a", "b"]);
  assert.equal(ranked.evidence.uniqueOrigins, 1);
  assert.equal(ranked.evidence.level, "PARTIAL");
  const diverse = await run("auto");
  assert.ok(ids(diverse.memories).includes("c"));
  assert.equal(diverse.evidence.uniqueOrigins, 2);
  const variant = (id, body) => ({ id, body, project: "same" });
  const versions = [variant("main", body), variant("copy", "转发：" + body),
    variant("not", "取消" + body), variant("version", "v2.0 " + body), variant("port", body.replace("8080", "8181"))];
  assert.deepEqual([...copyRoots(versions)], [["copy", "main"]]);
  assert.equal((await e.recallHybrid({ query: "handover", limit: 3 })).length, 3);
});

test("scheduled cutover keeps the original live until the exact start, survives reindex and respects snapshots", async t => {
  const e = fixture(t);
  const at = Math.floor(Date.now() / 1000) + 3600;
  let clock = (at - 60) * 1000;
  t.mock.method(Date, "now", () => clock);
  const write = (id, content, args = {}) => executeLanxiTool(e, "cg_write", {
    id, content, layer: "knowledge", project: "central", ...args,
  });
  await write("old", "handoff 接入端口为 7301");
  const result = await write("new", "handoff 改用端口 7402", { valid_from: at, supersedes: ["old"] });
  assert.equal(result.conflictActions[0].validUntil, at);
  const run = asOf => e.recallHybrid({ query: "handoff", asOf, touch: false });
  const matches = await run();
  assert.deepEqual(ids(matches), ["old"]);
  assert.equal(matches[0].superseded_by, null);
  assert.equal(matches[0].alerts, undefined);
  assert.doesNotMatch(e.buildProjectBriefing("central").text, /7402/);
  assert.match(e.buildProjectBriefing("central").text, /7301/);
  e.rebuildIndex();
  assert.deepEqual(ids(await run(at - 0.01)), ["old"]);
  assert.deepEqual(ids(await run(at)), ["new"]);
  assert.equal(e.readMemory("old").valid_until, at);
  clock = at * 1000;
  assert.deepEqual(ids(await run()), ["new"]);
  assert.deepEqual(ids(await run(at - 10)), ["old"]);
  assert.match(e.buildProjectBriefing("central").text, /7402/);
  assert.doesNotMatch(e.buildProjectBriefing("central").text, /7301/);
  assert.deepEqual(ids(e.recall({ query: "handoff", includeHistorical: true, touch: false })).sort(), ["new", "old"]);
  assert.equal(e.rollbackBatch(result.conflictActions[0].batchId).rolledBack, true);
  assert.equal(e.readMemory("old").valid_until, null);
});

test("invalid schedules are rejected without expiring the original or leaving an orphan after reindex", t => {
  const e = fixture(t);
  const at = Math.floor(Date.now() / 1000) + 3600;
  e.writeMemory({ id: "before", content: "old output", project: "primary" });
  assert.throws(() => e.writeMemory({ id: "invalid", content: "bad timing", valid_from: at, valid_until: at }), /valid_until/);
  assert.throws(() => e.writeMemory({ id: "after", content: "new output", project: "other",
    valid_from: at, supersedes: ["before"] }), /同一项目/);
  e.rebuildIndex();
  assert.equal(e.readMemory("before").superseded_by, null);
  assert.equal(e.readMemory("after"), null);
  assert.equal(e.readMemory("invalid"), null);
});

test("port is distinct from export in scores, comparison evidence and focused passages", async t => {
  const e = fixture(t);
  for (const content of ["export status one", "export status two"]) e.writeMemory({ content });
  const hits = e.recall({ query: "port status", touch: false });
  assert.ok(hits.length === 2 && hits.every(h => h.termCoverage === 0.5));
  assert.deepEqual(e.recall({ query: "port", touch: false }), []);
  assert.deepEqual(e.recall({ query: "port status", strictness: "strict", touch: false }), []);
  const result = await e.recallHybrid({ query: "port 对比 export", includeEvidence: true, touch: false });
  assert.equal(result.evidence.level, "PARTIAL");
  assert.deepEqual(result.evidence.missingSubQueries, ["port"]);
  const item = { preview: "export", body: "export ".repeat(60) + "\nHTTPServerPort 是 4317" };
  focusPreview(item, recallTerms("port"));
  assert.match(item.preview, /4317/);
  e.writeMemory({ id: "sdk", content: "HTTPServerPort 配置" });
  e.writeMemory({ id: "mixed", content: "export, port, serverPort" });
  const [mixed] = (await e.recallHybrid({ query: "port", debug: true, touch: false })).filter(i => i.id === "mixed");
  assert.deepEqual(mixed.debug.previewRanges, [[8, 12], [20, 24]]);
  assert.deepEqual(ids(e.recall({ query: "http_server_port", strictness: "strict", allowFallback: false })), ["sdk"]);
});

test("a user-added alias survives competing notes, preserves old aliases and respects project scope", async t => {
  const e = fixture(t);
  const q = "怎么跑一次不落盘的试运行";
  const args = { query: q, detailLevel: "l0", limit: 3, touch: false };
  e.writeMemory({ id: "dry", title: "CLI 参数", project: "tool", content: "Dry run writes no output.", aliases: ["dry_run"] });
  assert.equal((await e.recallHybrid({ ...args, assist: false })).length, 0);
  const byGlossary = (await e.recallHybrid(args))[0];
  assert.equal(byGlossary.id, "dry");
  assert.equal(byGlossary.recallHint.kind, "translation");
  assert.equal(byGlossary.matchedAlias, undefined);
  const indexCount = () => e.db.prepare(`SELECT count(*) AS n FROM nodes INDEXED BY idx_nodes_named
    WHERE aliases_json <> '[]' AND lifecycle_state = 'active'`).get().n;
  assert.equal(indexCount(), 1);
  const saved = await executeLanxiTool(e, "cg_update", { id: "dry", addAliases: ["试运行", " 试运行 ", ""] });
  assert.equal(saved.title, "CLI 参数");
  assert.deepEqual(saved.aliases, ["dry_run", "试运行"]);
  assert.equal((await e.recallHybrid(args))[0].matchedAlias, "试运行");
  for (let i = 0; i < 200; i++) e.writeMemory({ title: "运行记录", content: "试运行后已导出，运行一次 " + i, importance: 0.7 });
  assert.equal((await e.recallHybrid(args))[0].id, "dry");
  assert.equal((await e.recallHybrid({ ...args, query: "试运行" }))[0].id, "dry");
  assert.equal((await e.recallHybrid({ ...args, query: "dry_run" }))[0].id, "dry");
  assert.deepEqual(await e.recallHybrid({ ...args, strictProject: true, project: "different" }), []);
  e.rebuildIndex();
  assert.equal((await e.recallHybrid(args))[0].id, "dry");
  assert.equal(indexCount(), 1);
  e.updateMemory("dry", { aliases: [] });
  assert.equal(indexCount(), 0);
  assert.ok(!(await e.recallHybrid({ ...args, assist: false })).some(m => m.id === "dry"));
  assert.ok(!(await e.recallHybrid(args)).some(m => m.matchedAlias === "试运行"));
});

test("short comparison labels beat generic notes, detached digits do not stand for an option", async t => {
  const e = fixture(t);
  for (let i = 0; i < 32; i++) e.writeMemory({ content: "方案 摘要 测试 " + i, importance: 0.97 });
  for (const [id, content] of Object.entries({
    a: "方案A 红色", b: "方案B 蓝色", c: "甲路线 红色", d: "乙路线 蓝色", e: "方案 1 紫色", f: "方案2 白色",
  })) e.writeMemory({ id, content, importance: 0.14 });
  for (const [query, expected] of [
    ["A vs B", ["a", "b"]], ["方案A 和 方案B 有什么区别", ["a", "b"]], ["方案 A 与方案 B 的区别", ["a", "b"]],
    ["甲和乙的区别", ["c", "d"]], ["比较甲与乙", ["c", "d"]], ["方案1对比方案2", ["e", "f"]],
  ]) {
    const { memories, evidence } = await e.recallHybrid({ query, limit: 2, touch: false, includeEvidence: true });
    assert.deepEqual(ids(memories).sort(), expected, query);
    assert.equal(evidence.coveredSubQueries, 2, query);
  }
  const partial = await e.recallHybrid({ query: "方案2对比方案3", limit: 2, touch: false, includeEvidence: true });
  assert.deepEqual(partial.evidence.missingSubQueries, ["方案3"]);
});

test("smallest brief keeps the first ID, a readable clue and a warning before optional fields", () => {
  const id = "mem_" + "b".repeat(60);
  const long = '🌘"\n\\'.repeat(84);
  const rows = [{ id, title: long, project: long, matchedAlias: long, layer: "episodic",
    preview: "entry " + long, previewLines: [701, 703], alerts: [long], matchedChannels: ["lexical"] }];
  const context = { externalHits: [], includeEvidence: true, subQueries: ["entry", "absent" + long] };
  for (const maxChars of [512, 550, 720, 1024]) {
    const result = packRecallBrief(rows, maxChars, context);
    const hit = result.memories[0];
    assert.equal(hit.id, id);
    assert.ok(hit.preview.isWellFormed() && hit.preview.includes("entry"));
    assert.ok(hit.alerts?.length);
    assert.equal(result.evidence.hasAlerts, true);
    assert.ok(JSON.stringify(result).length <= maxChars);
  }
  context.subQueries = ["entry", "needle"];
  assert.deepEqual(packRecallBrief(rows, 3000, context).evidence.missingSubQueries, ["needle"]);
});

test("DSH builds a focused section from active allowed notes and never touches automatic matches", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-section-"));
  const runtime = createDshLanxiRuntime({ dataDir: dir, autoOpenBrowser: false, spawnWorkers: false });
  t.after(async () => { await runtime.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  const e = runtime.engine;
  const future = Math.floor(Date.now() / 1000) + 900;
  e.updateSettings({ quarantinedSessions: ["muted"] });
  e.writeMemory({ id: "safe", title: "notes", abstract: "a general summary", content: "intro ".repeat(70) + "\npaintjob shows mint" });
  e.writeMemory({ id: "now", layer: "anchor", content: "standing rule", importance: 0.9 });
  for (const [id, extra] of Object.entries({
    muted: { session_id: "muted" }, sensitive: { layer: "intimate" }, privateTag: { tags: ["no-organize"] },
    scheduled: { valid_from: future }, plannedRule: { layer: "structural", valid_from: future },
    privateRule: { layer: "anchor", tags: ["no-organize"] }, mutedRule: { layer: "self", session_id: "muted" },
  })) e.writeMemory({ id, content: "paintjob withheld " + id, importance: 0.9, ...extra });
  const result = await runtime.autoRecallHook({ contexts: [], message: "paintjob" }, { sessionId: "reader" });
  assert.equal(result.contexts.length, 1);
  const text = result.contexts[0].text;
  assert.match(text, /standing rule/);
  assert.match(text, /paintjob shows mint/);
  assert.doesNotMatch(text, /withheld/);
  assert.equal(e.readMemory("safe").access_count, 0);
});

test("same-session turns can complement each other without supplying two independent sources", async t => {
  const e = fixture(t);
  for (const [id, content] of [["first", "bindport saves to the config file"], ["next", "bindport restarts the service"]]) {
    e.writeMemory({ id, session_id: "one", title: "bindport", content, importance: 0.98 });
  }
  e.writeMemory({ id: "other", session_id: "other", content: "another mention of bindport", importance: 0.2 });
  const search = coverageMode => e.recallHybrid({ query: "bindport", coverageMode, limit: 2, includeEvidence: true, touch: false });
  const { memories, evidence } = await search("auto");
  assert.deepEqual(ids(memories).sort(), ["first", "next"]);
  assert.equal(evidence.uniqueOrigins, 1);
  assert.equal(evidence.level, "PARTIAL");
  assert.ok(ids((await search("diverse")).memories).includes("other"));
});

test("English question variants improve discovery without changing exact code lookups or confirming by stemming", async t => {
  const e = fixture(t);
  e.writeMemory({ id: "print", content: "printed on recycled paper" });
  e.writeMemory({ id: "again", content: "printed by the office" });
  const query = "Where did we print it?";
  const { memories, evidence } = await e.recallHybrid({ query, includeEvidence: true, touch: false });
  assert.deepEqual(ids(memories).sort(), ["again", "print"]);
  assert.equal(evidence.level, "PARTIAL");
  for (const literal of ["print", 'Where did we "print" it?', "Which PrintQueue?", "What is print_job?"]) {
    assert.deepEqual(e.recall({ query: literal, touch: false }), []);
  }
  e.writeMemory({ id: "routes", content: "route passed the final checkpoint" });
  assert.deepEqual(ids(e.recall({ query: "Which routes?", touch: false })), ["routes"]);
});

test("briefings keep the live goal after completed goals and honor mixed-case project names", t => {
  const e = fixture(t);
  const project = "北岸-UX";
  for (let i = 0; i < 4; i++) {
    e.writeMemory({ id: "closed" + i, project, layer: "goals", importance: 1,
      content: "finished " + i, extra: { status: "completed" }, detectConflicts: false });
  }
  e.writeMemory({ id: "live", project, layer: "goals", importance: 0.4, content: "draw cover", detectConflicts: false });
  e.writeMemory({ id: "translated", tags: ["项目:École"], layer: "knowledge", content: "épreuve" });
  e.writeMemory({ id: "tag", tags: ["项目:北岸-ux"], layer: "knowledge", content: "guide" });
  assert.deepEqual(ids(e.buildProjectBriefing("éCOLE").sections.knowledge), ["translated"]);
  const block = e.buildProjectBriefing("北岸-uX");
  assert.deepEqual(ids(block.sections.goals), ["live"]);
  assert.deepEqual(ids(block.sections.knowledge), ["tag"]);
  assert.doesNotMatch(block.text, /finished/);
  assert.deepEqual(e.recall({ query: "guide", project, strictProject: true }), []);
});

test("Antigravity hook subprocesses show the focused passage and only eligible startup rules", t => {
  const e = fixture(t);
  e.updateSettings({ autoSessionStart: true, autoRecall: true, autoRecallMinScore: 0, quarantinedSessions: ["muted"] });
  const future = Math.floor(Date.now() / 1000) + 3600;
  const project = "booklet";
  const topic = "纸张排版字体约定";
  e.writeMemory({ project, title: "排版记录", content: "背景讨论。\n".repeat(70) + topic + "使用思源宋体。", abstract: "复盘" });
  e.writeMemory({ project, layer: "anchor", content: "startup live rule" });
  e.writeMemory({ project, layer: "knowledge", content: "A5 project cue" });
  for (const [id, extra] of Object.entries({
    hidden: { layer: "anchor", tags: ["no-organize"] }, planned: { layer: "self", valid_from: future },
    muted: { layer: "goals", session_id: "muted" }, scheduled: { layer: "goals", valid_from: future },
    plan: { layer: "knowledge", valid_from: future }, private: { layer: "knowledge", tags: ["no-organize"] },
    excluded: { layer: "knowledge", session_id: "muted" }, secret: { layer: "intimate" },
  })) e.writeMemory({ id, project, content: topic + " withheld " + id, detectConflicts: false, ...extra });
  const run = name => {
    const input = JSON.stringify({ conversationId: "reader", lastUserInput: "请说明" + topic, cwd: path.join(e.dataDir, project) });
    const child = spawnSync(process.execPath, [fileURLToPath(new URL(`../hooks/${name}.mjs`, import.meta.url))],
      { env: { ...process.env, LANXI_DATA_DIR: e.dataDir, LANXI_AZURE_SUITE: "off" }, input, encoding: "utf8", timeout: 10000 });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout).injectSteps?.[0]?.systemMessage?.systemMessage || "";
  };
  const opening = run("session-start");
  assert.match(opening, /startup live rule/);
  assert.match(opening, /A5 project cue/);
  assert.doesNotMatch(opening, /withheld/);
  const dynamic = run("pre-invocation");
  assert.match(dynamic, /使用思源宋体/);
  assert.doesNotMatch(dynamic, /withheld/);
});

test("shared properties must match both comparison subjects even with compact project-only labels", async t => {
  const e = fixture(t);
  const queries = [
    "落纸和风铃各用什么纸张", "落纸和风铃分别用的是什么纸张？", "落纸、风铃各自的纸张是什么",
    "落纸和风铃的纸张有何区别", "对比落纸和风铃的纸张",
  ];
  for (const query of queries) {
    assert.deepEqual(planLocalQuery(query, extractQueryTerms).subQueries, ["落纸 纸张", "风铃 纸张"]);
  }
  for (const [x, y] of [["甲", "乙"], ["A", "B"]]) {
    assert.deepEqual(planLocalQuery(x + "和" + y + "各用什么纸张", extractQueryTerms).subQueries, [x + " 纸张", y + " 纸张"]);
  }
  e.writeMemory({ id: "paper", project: "落纸", content: "纸张确定为 A5。" });
  e.writeMemory({ id: "font", project: "风铃", content: "字体为思源黑体。", importance: 1 });
  const search = (query, maxChars) => call(e, { query, maxChars, limit: 2, includeEvidence: true });
  for (const query of queries) {
    for (const n of [undefined, 1200]) {
      const { evidence } = await search(query, n);
      assert.equal(evidence.level, "PARTIAL", query);
      assert.equal(evidence.coveredSubQueries, 1, query);
      assert.deepEqual(evidence.missingSubQueries, ["风铃 纸张"], query);
    }
  }
  e.writeMemory({ id: "poster", project: "风铃", content: "纸张采用 A3。", importance: 0.3 });
  for (const query of queries) {
    const { memories, evidence } = await search(query, 1200);
    assert.deepEqual(ids(memories).sort(), ["paper", "poster"]);
    assert.equal(evidence.level, "SUFFICIENT", query);
  }
});
