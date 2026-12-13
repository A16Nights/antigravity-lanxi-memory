import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import { extractQueryTerms } from "../lib/engine-utils.mjs";
import { parseChunkId } from "../lib/external-sources.mjs";
import { planLocalQuery, hasCoverageIntent, applyDiversitySelection, createRecallDedupCache } from "../lib/retrieval-enhancements.mjs";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-retrieval-"));
  const engine = new LanxiEngine(dir);
  t.after(() => {
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return engine;
}

const plan = query => planLocalQuery(query, extractQueryTerms);

test("query planning preserves normalized primary and avoids weak splits", () => {
  assert.deepEqual(plan("  XCOM2   潜行修复 ").queries, ["XCOM2 潜行修复"]);
  assert.equal(plan("alpha, beta gamma").isDecomposed, false);
  assert.deepEqual(plan("alpha delta，beta gamma").subQueries, ["alpha delta", "beta gamma"]);
  assert.equal(plan("alpha beta; beta alpha; alpha beta gamma").isDecomposed, false);
  const common = "one two three four five six seven eight nine ten eleven twelve";
  assert.equal(plan(`${common} alpha;${common} beta`).isDecomposed, false);
});

test("strong separators, query cap and coverage intent", () => {
  for (const sep of ["；", ";", "以及", "同时", "并且", "还有", "对比", "区别", "VS."]) {
    const p = plan(`alpha ${sep} beta; gamma`);
    assert.deepEqual(p.subQueries, ["alpha", "beta"]);
    assert.equal(p.queries.length, 3);
    assert.equal(p.primaryQuery, p.queries[0]);
  }
  assert.deepEqual(plan("alpha与beta的关系").subQueries, ["alpha", "beta"]);
  for (const q of ["汇总", "所有", "对比", "All   docs", "every doc", "COMPARE"]) {
    assert.ok(hasCoverageIntent(q));
    assert.equal(plan(q).suggestedCoverageMode, "diverse");
  }
  assert.equal(plan("alpha").suggestedCoverageMode, "relevance");
});

test("diversity prioritizes origins, fills in order and leaves short lists untouched", () => {
  const items = ["a1", "a2", "a3", "b1", "b2"];
  const opts = { limit: 3, keyFn: x => x[0], mode: "diverse" };
  assert.deepEqual(applyDiversitySelection(items, opts), ["a1", "b1", "a2"]);
  assert.deepEqual(applyDiversitySelection(items, { ...opts, mode: "relevance" }), items.slice(0, 3));
  assert.deepEqual(applyDiversitySelection(items, { ...opts, limit: 5 }), items);
});

function seedExternal(engine) {
  const insert = engine.db.prepare(`INSERT INTO external_chunks
    (chunk_id, doc_id, source_id, source_label, file_path, rel_path, title, heading, body, project, updated_at)
    VALUES (?, ?, 'source', 'label', '', ?, 'title', ?, ?, ?, 0)`);
  const fts = engine.db.prepare("INSERT INTO external_chunks_fts (chunk_id, search_text) VALUES (?, ?)");
  function add(doc, index, body) {
    const id = `${doc}_c${index}`;
    insert.run(id, doc, doc, `heading ${index}`, body, doc);
    fts.run(id, body);
  }
  ["before", "needle first", "needle second", "after", "needle third"].forEach((body, i) => add("aa", i, body));
  add("bb", 0, "needle fourth");
}

test("external clusters keep ordered seeds and expand only on request", t => {
  const engine = fixture(t);
  seedExternal(engine);
  assert.equal(parseChunkId("invalid"), null);
  assert.deepEqual(parseChunkId("doc_1_c23"), { docId: "doc_1", index: 23 });
  const search = opts => engine.searchExternalKnowledge("needle", { project: "aa", ...opts });
  const hits = search({ neighborWindow: 0 });
  assert.equal(hits.length, 3);
  const seed = hits.find(x => x.seedCount === 2);
  assert.deepEqual(seed.chunkRange, [1, 2]);
  assert.equal(seed.body, "needle first\n\nneedle second");
  assert.equal(seed.expandedBody, undefined);
  const expanded = search({ neighborWindow: 1 }).find(x => x.id === seed.id);
  assert.deepEqual(expanded.expandedRange, [0, 3]);
  assert.equal(expanded.neighborAdded, 2);
  assert.equal(expanded.expandedBody, `before\n\n${seed.body}\n\nafter`);
  assert.equal(expanded.body, seed.body);
  assert.equal(expanded.preview, seed.preview);
  const tight = search({ neighborWindow: 1, maxExpandedChars: seed.body.length }).find(x => x.id === seed.id);
  assert.equal(tight.expandedBody, seed.body);
  assert.equal(tight.neighborAdded, 0);
});

test("document_coverage reserves a place for a second document", t => {
  const engine = fixture(t);
  seedExternal(engine);
  const docs = coverageMode => engine.searchExternalKnowledge("needle", { limit: 2, project: "aa", coverageMode }).map(x => x.doc_id);
  assert.deepEqual(docs("relevance"), ["aa", "aa"]);
  assert.deepEqual(docs("document_coverage"), ["aa", "bb"]);
});

test("hybrid query uses both lexical subqueries without extra touches", async t => {
  const engine = fixture(t);
  const themes = ["XCOM2 潜行修复", "苍蓝星瞳 反风控"];
  const ids = themes.map(content => engine.writeMemory({ content }).id);
  const counts = ids.map(id => engine.readMemory(id).access_count);
  const query = themes.join(" 以及 ");
  const { memories, evidence } = await engine.recallHybrid({ query, debug: true, includeEvidence: true });
  assert.equal(evidence.coveredSubQueries, 2);
  assert.equal(evidence.level, "SUFFICIENT");
  ids.forEach((id, i) => {
    const hit = memories.find(x => x.id === id);
    assert.deepEqual(hit.matchedChannels, ["lexical"]);
    assert.ok(hit.matchedSubQueries.includes(themes[i]));
    assert.deepEqual(hit.debug.queryPlan.subQueries, themes);
    assert.equal(engine.readMemory(id).access_count, counts[i] + 1);
  });
  const basic = await engine.recallHybrid({ query, decompose: false, touch: false, debug: true });
  assert.equal(basic[0].debug.queryPlan.isDecomposed, false);
});

test("graph-only neighbor stays below direct hit even with high importance", async t => {
  const engine = fixture(t);
  const direct = engine.writeMemory({ content: "quartzindex", importance: 0.1 });
  const neighbor = engine.writeMemory({ content: "unrelated", importance: 1 });
  engine.linkMemories(direct.id, neighbor.id, "related_to", 1);
  const hits = await engine.recallHybrid({ query: "quartzindex", debug: true, detailLevel: "l0", touch: false });
  assert.deepEqual(hits.map(x => x.id), [direct.id, neighbor.id]);
  assert.deepEqual(hits[0].matchedChannels, ["lexical"]);
  assert.deepEqual(hits[1].debug.matchedChannels, ["graph"]);
  assert.ok(hits[1].score < 0.35);
});

test("diverse hybrid selection covers multiple projects", async t => {
  const engine = fixture(t);
  for (const [project, importance] of [["red", 1], ["red", 0.9], ["blue", 0.1]]) {
    engine.writeMemory({ content: `quartzindex ${importance}`, project, importance });
  }
  const projects = async coverageMode => (await engine.recallHybrid({ query: "quartzindex", touch: false, coverageMode, limit: 2 })).map(x => x.project);
  assert.deepEqual(await projects("relevance"), ["red", "red"]);
  assert.deepEqual(await projects("diverse"), ["red", "blue"]);
});

test("evidence needs independent support, full clause coverage and no alerts", t => {
  const engine = fixture(t);
  const assess = (items, ctx) => engine.retrieval.assessEvidence(items, ctx);
  const a = { id: "a", score: 0.02, matchedChannels: ["lexical"], title: "alpha" };
  const b = { id: "b", score: 0.01, body: "beta" };
  assert.equal(assess([]).level, "NONE");
  assert.equal(assess([{ ...a, matchedChannels: ["graph"] }]).level, "WEAK");
  assert.equal(assess([a]).level, "PARTIAL");
  assert.equal(assess([a, b]).level, "SUFFICIENT");
  assert.equal(assess([a, b], { subQueries: ["alpha", "missing"] }).level, "PARTIAL");
  assert.equal(assess([a, b], { subQueries: ["alpha", "beta"] }).level, "SUFFICIENT");
  assert.equal(assess([{ ...a, termCoverage: 0.9, matchedChannels: ["lexical", "vector"] }]).level, "SUFFICIENT");
  assert.equal(assess([{ ...a, termCoverage: 0.34, matchedChannels: ["lexical", "graph"] }]).crossValidatedCount, 0);
  for (const alert of [{ verification_state: "doubted" }, { alerts: ["冲突"] }]) {
    assert.equal(assess([a, { ...b, ...alert }]).level, "PARTIAL");
  }
  const externalHits = [{ doc_id: "doc" }, { doc_id: "doc" }];
  assert.equal(assess([], { externalHits }).uniqueOrigins, 1);
  assert.equal(assess([a], { externalHits }).level, "SUFFICIENT");
});

test("dedup cache expires lazily, evicts FIFO and invalidates by version", t => {
  let now = 100;
  t.mock.method(Date, "now", () => now);
  const cache = createRecallDedupCache({ ttlMs: 20, maxEntries: 2 });
  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("a"), 1);
  cache.set("c", 3);
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.size(), 2);
  now += 21;
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.size(), 0);
  cache.set("d", 4);
  const version = cache.getVersion();
  cache.invalidate();
  assert.equal(cache.getVersion(), version + 1);
  assert.equal(cache.get("d"), undefined);
});

test("MCP cache preserves arrays, skips touches, bypasses debug and expires on writes", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-mcp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const recall = options => ["cg_recall", { query: "quartzindex", ...options }];
  const calls = [
    ["cg_write", { content: "quartzindex first" }], recall(), recall({ query: " quartzindex " }),
    recall({ debug: true }), recall({ includeEvidence: true }), recall({ includeEvidence: true }),
    ["cg_write", { content: "quartzindex second" }], recall(),
  ];
  const input = calls.map(([name, args], id) => JSON.stringify({
    jsonrpc: "2.0", id: id + 1, method: "tools/call", params: { name, arguments: args },
  })).join("\n") + "\n";
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("../mcp-server.mjs", import.meta.url))], {
    input, encoding: "utf8", timeout: 15000, env: { ...process.env, LANXI_DATA_DIR: dir },
  });
  assert.equal(child.status, 0, child.stderr);
  const results = child.stdout.trim().split(/\r?\n/).map(line => {
    const { result } = JSON.parse(line);
    assert.equal(result.isError, false, result.content[0].text);
    return JSON.parse(result.content[0].text);
  });
  const [, first, cached, debug, evidence, repeated, , afterWrite] = results;
  assert.ok(Array.isArray(first));
  assert.deepEqual(cached, first);
  assert.equal(debug.memories[0].access_count, first[0].access_count + 1);
  assert.ok(debug.evidence);
  assert.ok(evidence.evidence);
  assert.deepEqual(repeated, evidence);
  assert.equal(afterWrite.length, 2);
});
