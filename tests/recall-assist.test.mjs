import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";
import { createRecallDedupCache } from "../lib/retrieval-enhancements.mjs";
import { menuQuery, planAssist } from "../lib/recall-assist.mjs";
import { concepts } from "../lib/recall-lexicon.mjs";
import { createLanxiToolDefs, executeLanxiTool } from "../dsh/tools.js";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-assist-"));
  const e = new LanxiEngine(dir);
  t.after(() => { e.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const add = (id, content, opts = {}) => e.writeMemory({
    id, content, title: "note", role: "user", detectConflicts: false, ...opts,
  });
  const recall = (query, opts = {}) => e.recallHybrid({
    query, limit: 8, detailLevel: "l0", includeEvidence: true, touch: false, ...opts,
  });
  return { e, add, recall };
}
const ids = result => result.memories.map(m => m.id);
const hinted = result => result.memories.filter(m => m.recallHint).map(m => m.id);
const first = result => result.memories[0];

test("both directions use whole phrases, not FTS syntax, substrings or code", async t => {
  const { add, recall } = fixture(t);
  add("run", "A dry run keeps the original results.");
  add("spread", "Dry in the sun. Run again.");
  add("part", "trial only");
  add("zh", "新同事的入职安排由人事负责。");
  add("export", "Export the client log file.");
  assert.deepEqual(ids(await recall("如何做预演")), ["run"]);
  assert.equal(first(await recall("onboarding")).id, "zh");
  assert.deepEqual(ids(await recall("端口")), []);
  for (const q of ['"backup"', "--backup", "backup_dir", "path/backup", "backup.yaml",
    "backup=cloud", "backup".repeat(60), "backup`foo`", "exported", "carpet", "card", "backup2"]) {
    assert.equal(planAssist(q), undefined, q);
  }
  assert.deepEqual(concepts("dark theme settings").map(c => c.value), ["dark theme", "settings"]);
  assert.equal(first(await recall("如何做预演")).recallHint.kind, "translation");
});

test("translated hits have a readable explanation, exact range, hash and preview offsets", async t => {
  const { e, add, recall } = fixture(t);
  const content = "前言。\n".repeat(220) + "📁 The offline backup goes here.\n";
  add("tail", content);
  add("online", "The online backup belongs elsewhere.");
  add("prefix", "This is offline only.");
  const r = await recall("离线备份放在哪", { debug: true });
  assert.deepEqual(ids(r), ["tail"]);
  const m = first(r);
  assert.deepEqual(m.recallHint, { kind: "translation", terms: ["offline", "backup"] });
  assert.deepEqual(m.matchedChannels, ["assist"]);
  assert.equal(m.termCoverage, 0);
  assert.deepEqual(m.debug.previewRanges.map(([s, end]) => m.preview.slice(s, end)), ["offline", "backup"]);
  assert.ok(m.debug.assist.used);
  assert.match(e.readMemory(m.id, { range: m.previewRange, ifHash: m.contentHash }).body, /offline backup/);
  assert.equal(r.evidence.level, "WEAK");
  assert.equal(r.evidence.directHitCount, 0);
  assert.equal(r.evidence.uniqueOrigins, 0);
});

test("translation is a lead even if two independent records use the same wording", async t => {
  const { add, recall } = fixture(t);
  add("first", "Release checklist for the first part.");
  add("second", "The final release has its own instructions.");
  const result = await recall("发版");
  assert.equal(result.memories.length, 2);
  assert.equal(result.evidence.level, "WEAK");
  assert.equal(result.evidence.uniqueOrigins, 0);
  assert.equal(result.evidence.crossValidatedCount, 0);
  for (const maxChars of [512, 540, 700, 1100, 1600]) {
    const r = await recall("发版", { maxChars });
    assert.ok(JSON.stringify(r).length <= maxChars);
    assert.equal(first(r).recallHint.kind, "translation");
    assert.equal(r.evidence.uniqueOrigins, 0);
    assert.equal(r.evidence.level, "WEAK");
  }
});

test("nonempty alternatives and literal disable automatic expansion, and cache keys isolate each mode", async t => {
  const { e, add } = fixture(t);
  const cache = createRecallDedupCache();
  add("archive", "Offline backup goes to a portable drive.");
  const opts = { query: "离线备份", includeEvidence: true };
  const call = args => runRecallTool(e, { ...opts, ...args }, cache);
  assert.deepEqual(ids(await call({ assist: false })), []);
  assert.deepEqual(ids(await call({})), ["archive"]);
  assert.deepEqual(ids(await call({ literal: true })), []);
  assert.deepEqual(ids(await call({ alternatives: ["absent phrase"] })), []);
  const manual = first(await call({ alternatives: ["offline backup"] }));
  assert.equal(manual.matchedAlternative, "offline backup");
  assert.equal(manual.recallHint, undefined);
  assert.deepEqual(ids(await call({ assist: false })), []);
  await assert.rejects(call({ assist: "false" }), /assist/);
  const before = e.readMemory("archive");
  assert.deepEqual(before.aliases, []);
  assert.equal(before.access_count, 2);
  assert.equal(createLanxiToolDefs().find(x => x.name === "cg_recall").inputSchema.properties.assist.type, "boolean");
  assert.deepEqual(ids(await executeLanxiTool(e, "cg_recall", { ...opts, assist: false })), []);
  assert.deepEqual(ids(await executeLanxiTool(e, "cg_recall", opts)), ["archive"]);
});

test("scope and current validity apply before the supplementary FTS cap", async t => {
  const { add, recall } = fixture(t);
  const ts = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 45; i++) add("other" + i, "Camera " + i, { project: "other" });
  add("old", "Camera purchased before the change.", { project: "studio", valid_from: ts - 60, valid_until: ts - 10 });
  add("live", "Our camera uses a short lens.", { project: "studio", valid_from: ts - 10 });
  add("next", "Camera reserved for next year.", { project: "studio", valid_from: ts + 200 });
  add("notes", "Camera handbook.", { project: "studio", layer: "knowledge" });
  const scope = { project: "studio", strictProject: true, layers: ["episodic"] };
  assert.deepEqual(ids(await recall("相机", scope)), ["live"]);
  assert.deepEqual(ids(await recall("相机", { ...scope, asOf: ts - 30 })), ["old"]);
  assert.deepEqual(ids(await recall("相机", { ...scope, layers: ["knowledge"] })), ["notes"]);
  assert.deepEqual(ids(await recall("相机", { ...scope, project: "STUDIO" })), []);
});

test("assistance cannot surface protected, quarantined or doubted records through a translation", async t => {
  const { e, add, recall } = fixture(t);
  e.updateSettings({ quarantinedSessions: ["muted"] });
  add("intimate", "Camera edition A.", { layer: "intimate" });
  add("hidden", "Camera edition B.", { extra: { intimate: true } });
  add("muted", "Camera edition C.", { session_id: "muted" });
  add("questioned", "Camera edition D.", { verification_state: "doubted" });
  add("visible", "Camera edition E.");
  assert.deepEqual(ids(await recall("相机")), ["visible"]);
  assert.deepEqual(ids(await recall("相机", { layers: ["intimate"] })), []);
});

test("mixed queries retain literal identifiers, product names and numbers", async t => {
  const { add, recall } = fixture(t);
  add("a", "Orion offline backup revision 7.");
  add("b", "Orion offline backup revision 17.");
  add("c", "Frost offline backup revision 7.");
  add("d", "Orionish offline backup revision 7.");
  const r = await recall("Orion 离线备份 7");
  assert.equal(first(r).id, "a");
  assert.deepEqual(hinted(r), ["a"]);
  assert.deepEqual(hinted(await recall("Orion 离线备份 90")), []);
});

test("explicit aliases and exact originals stay ahead of a translated search lead", async t => {
  const { add, recall } = fixture(t);
  add("en", "Offline backup.", { importance: 1 });
  add("zh", "离线备份。", { importance: 0.34 });
  const result = await recall("离线备份");
  assert.equal(first(result).id, "zh");
  add("alias", "This is the agreed procedure.", { aliases: ["离线备份"] });
  assert.equal(first(await recall("离线备份")).id, "alias");
});

test("current stated preferences beat assistant advice, third-party tastes and user questions", async t => {
  const { add, recall } = fixture(t);
  add("helper", "I love coffee and recommend coffee every day.", { role: "assistant", importance: 1 });
  add("guest", "My friend loves coffee, can you recommend a coffee?", { importance: 0.95 });
  add("request", "Which coffee would you recommend?");
  add("user", "I don't like coffee with added sugar. Unsweetened, please.");
  const r = await recall("Can you recommend a coffee?");
  assert.equal(first(r).id, "user");
  assert.equal(first(r).recallHint.kind, "preference");
  assert.deepEqual(hinted(r), ["user"]);
  assert.notEqual(r.evidence.level, "SUFFICIENT");
  assert.deepEqual(hinted(await recall("Can you recommend coffee for my friend?")), []);
  assert.deepEqual(hinted(await recall("What coffee did you recommend to me?")), []);
});

test("Chinese and English personal questions preserve aversions and distinguish indirect topics", async t => {
  const { add, recall } = fixture(t);
  add("user", "我对花生过敏，不能碰花生。");
  add("guest", "我朋友特别喜欢花生。");
  add("kit", "My camera has a fixed lens.");
  add("summary", "I prefer a heavy camera.", { role: "assistant" });
  const r = await recall("我对什么食物过敏？");
  assert.equal(first(r).id, "user");
  assert.equal(first(r).recallHint.kind, "preference");
  const cross = first(await recall("What food am I allergic to?"));
  assert.equal(cross.id, "user");
  assert.equal(cross.recallHint.translated, true);
  const kit = first(await recall("Can you suggest photography accessories?"));
  assert.equal(kit.id, "kit");
  assert.equal(kit.recallHint.kind, "context");
  assert.match(kit.preview, /fixed lens/);
  assert.deepEqual(hinted(await recall("给我的朋友推荐摄影配件")), []);
});

test("bilingual recommendations can follow a related topic without declaring a preference", async t => {
  const { add, recall } = fixture(t);
  add("en", "My camera takes a 35 mm lens.");
  add("zh", "我的相机配了一个广角镜头。");
  const english = await recall("Can you suggest photography accessories?");
  const chinese = await recall("给我的摄影设备推荐配件");
  for (const [r, target] of [[english, "zh"], [chinese, "en"]]) {
    const m = r.memories.find(n => n.id === target);
    assert.equal(m.recallHint.kind, "context");
    assert.equal(m.recallHint.translated, true);
    assert.equal(r.evidence.uniqueOrigins, 0);
    assert.equal(r.evidence.level, "WEAK");
  }
});

test("auto-ingest envelopes isolate the user portion on both hosts, even with a matching assistant summary", async t => {
  const { add, recall } = fixture(t);
  add("bad", "**用户问题**：如何出门？\n\n**回应摘要**：我很喜欢咖啡。", { source: "auto-ingest" });
  add("both", "**用户原话（完整保留）**：\n我打算看日出。\n\n**回应原话（完整保留）**：\n我非常喜欢咖啡。",
    { source: "verbatim-ingest", layer: "self", role: "both" });
  add("mine", "**用户问题**：我不喝咖啡。\n\n**回应摘要**：不如去试试茶。", { source: "auto-ingest" });
  add("also", "**用户记录**：我喜欢无咖啡因的咖啡。", { source: "auto-ingest" });
  add("common", "你喜欢咖啡，我也喜欢咖啡。", { role: "both" });
  const r = await recall("给我推荐一杯咖啡");
  assert.deepEqual(hinted(r).sort(), ["also", "mine"]);
  assert.equal(first(r).recallHint.kind, "preference");
});

test("a custom verbatim prefix is honored, and an unknown or malformed envelope is not trusted", async t => {
  const { e, add, recall } = fixture(t);
  e.updateSettings({ verbatimUserLabel: "来访者", verbatimAssistantLabel: "答复" });
  const verbatim = { layer: "self", role: "both", source: "verbatim-ingest" };
  add("positive", "**来访者**：\nI enjoy coffee without milk.\n\n**答复**：\nTry tea.", verbatim);
  add("negative", "**来访者**：\nTell me a story.\n\n**答复**：\nI prefer coffee.", verbatim);
  add("other", "**someone else**：\nI love coffee.", verbatim);
  add("broken", "I love coffee too.", { source: "auto-ingest" });
  assert.deepEqual(hinted(await recall("What coffee do I like?")), ["positive"]);
});

test("personal attribution avoids quotes, negated questions and references to other people's preferences", async t => {
  const { add, recall } = fixture(t);
  add("translation", 'Translate "I like coffee" into Japanese.');
  add("question", "Do I prefer coffee?");
  add("friend", "My friend really likes coffee.");
  add("quote", 'My sister said: "I like coffee the most."');
  add("transcript", "他说：“我喜欢咖啡”。");
  add("user", "I avoid coffee because of the caffeine.");
  const r = await recall("What coffee would suit me?");
  assert.equal(first(r).id, "user");
  assert.deepEqual(r.memories.filter(m => m.recallHint?.kind === "preference").map(m => m.id), ["user"]);
  assert.ok(r.evidence.uniqueOrigins <= 1);
  assert.notEqual(r.evidence.level, "SUFFICIENT");
});

test("adjacency is only a lead for a unique, recent pair in the same session and project", async t => {
  const { e, add, recall } = fixture(t);
  const ts = Math.floor(Date.now() / 1000) - 10000;
  const question = "Can you recommend a hotel?";
  function pair(i, opts = {}, answer = {}) {
    const common = { session_id: "chat" + i, project: "a" };
    add("u" + i, "I prefer quiet places, option " + i, { ...common, created_at: ts + i * 100, ...opts });
    add("a" + i, "A boutique hotel is an option, number " + i, {
      ...common, created_at: ts + i * 100 + 12, role: "assistant", ...answer,
    });
  }
  pair(0);
  pair(1, { project: "b" });
  pair(2, { session_id: "foreign" });
  pair(3, { session_id: "default" }, { session_id: "default" });
  pair(4, { valid_until: ts + 500 });
  pair(5, { created_at: ts + 511 });
  add("other", "Unrelated", { created_at: ts + 511 });
  const r = await recall(question, { limit: 20 });
  assert.deepEqual(hinted(r), ["u0"]);
  assert.equal(r.memories.find(m => m.id === "u0").recallHint.via, "preceding");
  assert.equal(r.evidence.uniqueOrigins, 0);
  assert.deepEqual(hinted(await recall(question, { strictProject: true, project: "a", limit: 20 })), ["u0"]);
  e.updateSettings({ quarantinedSessions: ["chat0"] });
  assert.deepEqual(hinted(await recall(question, { limit: 20 })), []);
});

test("a hidden intermediate turn and a long delay prevent a context bridge", async t => {
  const { add, recall } = fixture(t);
  const ts = Math.floor(Date.now() / 1000) - 11000;
  const same = { project: "a", session_id: "shared" };
  add("long", "I prefer a quiet place.", { ...same, created_at: ts });
  add("longA", "Try a small hotel.", { ...same, role: "assistant", created_at: ts + 5000 });
  add("before", "I prefer a central location.", { ...same, created_at: ts + 6000 });
  add("other", "Something happened.", { ...same, layer: "intimate", created_at: ts + 6001 });
  add("after", "The hotel has five stars.", { ...same, role: "assistant", created_at: ts + 6002 });
  assert.deepEqual(hinted(await recall("Can you recommend a hotel?", { layers: ["episodic"] })), []);
});

test("mixed sentences, changed preferences and constraints retain their qualifications", async t => {
  const { add, recall } = fixture(t);
  add("mixed", "I enjoy jazz. A stranger ordered coffee.");
  add("old", "I used to love coffee.");
  add("new", "I no longer drink coffee. Tea for me now!");
  add("zh", "我不能喝咖啡。");
  const r = await recall("What coffee do I prefer?");
  const hints = Object.fromEntries(r.memories.map(m => [m.id, m.recallHint]));
  assert.notEqual(hints.mixed?.kind, "preference");
  assert.equal(hints.old.caution, "past");
  assert.equal(hints.new.caution, "change");
  assert.equal(hints.zh.caution, "constraint");
  assert.ok(ids(r).indexOf("new") < ids(r).indexOf("old"));
  assert.equal(r.evidence.uniqueOrigins, 0);
});

test("translated external manuals remain indirect, scoped, current and separate from personal history", async t => {
  const { e } = fixture(t);
  for (const [id, project, text] of [["a", "ice", "Offline backup."], ["b", "sea", "Online backup."],
    ["c", "sea", "Notice ".repeat(55) + "Offline backup goes here."], ["d", "sea", "I prefer coffee."]]) {
    e.db.prepare(`INSERT INTO external_chunks
      (chunk_id, doc_id, source_id, source_label, file_path, rel_path, title, heading, body, project, updated_at)
      VALUES (?, ?, 'index', 'manual', '', ?, 'guide', 'intro', ?, ?, 0)`)
      .run(id + "_c0", id, id + ".md", text, project);
    e.db.prepare("INSERT INTO external_chunks_fts (chunk_id, search_text) VALUES (?, ?)")
      .run(id + "_c0", text);
  }
  const call = opts => runRecallTool(e, {
    query: "离线备份", project: "sea", strictProject: true, includeEvidence: true, ...opts,
  });
  for (const maxChars of [null, 640, 1400]) {
    const r = await call({ maxChars });
    assert.deepEqual(r.externalHits.map(i => i.id), ["c_c0"]);
    assert.equal(r.externalHits[0].recallHint.kind, "translation");
    assert.match(r.externalHits[0].preview, /Offline backup/);
    assert.equal(r.externalHits[0].previewRange, undefined);
    assert.equal(r.evidence.level, "WEAK");
    assert.equal(r.evidence.uniqueOrigins, 0);
    if (maxChars) assert.ok(JSON.stringify(r).length <= maxChars);
  }
  for (const opts of [{ assist: false }, { literal: true }, { asOf: 100 }, { alternatives: ["absent phrase"] },
    { query: "我喜欢的咖啡" }]) assert.equal((await call(opts)).externalHits, undefined);
  assert.equal((await call({ query: "offline backup" })).externalHits[0].recallHint, undefined);
});

test("unindexed long originals still have a fallback, including Han-only short patterns", async t => {
  const { e, add, recall } = fixture(t);
  add("middle", "前记".repeat(1600) + "离线备份" + "结尾".repeat(350));
  add("other", "Offline backup.");
  const native = await recall("离线备份", { assist: false });
  assert.deepEqual(ids(native), ["middle"]);
  assert.match(first(native).preview, /离线备份/);
  assert.equal(first(await recall("离线备份")).id, "middle");
  e.db.exec("DELETE FROM nodes_fts");
  assert.deepEqual(ids(await recall("前记")), ["middle"]);
  assert.equal(first(await recall("offline backup")).id, "other");
});

test("negated actions and generic qualifiers do not overwhelm a repeated concept", async t => {
  const { add, recall } = fixture(t);
  add("run", "Dry run prints the plan.");
  add("save", "Save the new plan.");
  add("join", "Onboarding belongs to the operations team.");
  add("period", "Retention period is fourteen days.");
  assert.deepEqual(ids(await recall("只预演不保存，怎么试运行")), ["run"]);
  assert.deepEqual(ids(await recall("谁负责给新成员办入职")), ["join"]);
  assert.equal(first(await recall("制品保留多久")).recallHint.partial, true);
  assert.deepEqual(ids(await recall("不要保存")), []);
  assert.deepEqual(ids(await recall("怎么跑一次不落盘的试运行")), ["run"]);
  assert.deepEqual(hinted(await recall("compare backup and onboarding")), []);
});

test("named subjects and an alternate spelling do not lose hard qualifiers when the FTS pool is full", async t => {
  const { add, recall } = fixture(t);
  for (let i = 0; i < 40; i++) add("x" + i, "Offline backup " + i);
  add("alpha", "Pavo offline backup is on disk " + "D. ".repeat(20));
  add("tag", "海盐 uses offline backup on Sundays.");
  assert.deepEqual(hinted(await recall("Pavo 离线备份")), ["alpha"]);
  assert.deepEqual(hinted(await recall("海盐的离线备份")), ["tag"]);
  assert.deepEqual(hinted(await recall("青藤的离线备份")), []);
  assert.deepEqual(hinted(await recall("Mars 离线备份")), []);
  assert.deepEqual(hinted(await recall("离线备份 97")), []);
});

test("tight briefs show user statements without the answer summary and do not strengthen hidden rows", async t => {
  const { e, add } = fixture(t);
  const secret = "助手的意见不能替代用户选择";
  add("profile", "**用户问题**：" + "回想一下。".repeat(40) + "我不能喝牛奶咖啡。\n\n**回应摘要**：" + secret + "。我爱咖啡。",
    { source: "auto-ingest" });
  add("other", "I love coffee as well.");
  const answer = await runRecallTool(e, { query: "我平时喜欢什么咖啡", maxChars: 540, includeEvidence: true });
  assert.equal(first(answer).id, "profile");
  assert.ok(!JSON.stringify(answer).includes(secret));
  assert.equal(first(answer).recallHint.caution, "constraint");
  assert.match(first(answer).preview, /不能喝牛奶咖啡/);
  assert.equal(answer.evidence.uniqueOrigins, 0);
  assert.ok(JSON.stringify(answer).length <= 540);
  assert.equal(e.readMemory("other").access_count, 0);
  assert.equal(e.readMemory("profile").access_count, 1);
  assert.match(e.readMemory("profile").body, /助手的意见/);
});

test("no supplementary search request, SQL expansion or data write for exact mode and ordinary unsupported text", async t => {
  const { e, add, recall } = fixture(t);
  add("base", "A printed catalog.");
  const before = e.db.prepare("SELECT total_changes() AS n").get().n;
  const strings = [];
  const prepare = e.db.prepare;
  e.db.prepare = function(sql) {
    strings.push(sql);
    return prepare.call(this, sql);
  };
  t.after(() => { e.db.prepare = prepare; });
  assert.deepEqual(ids(await recall("printed", { literal: true })), ["base"]);
  assert.deepEqual(ids(await recall("zyxw--12r")), []);
  assert.deepEqual(ids(await recall("导出", { assist: false })), []);
  assert.ok(!strings.some(s => s.includes("n.layer <> 'intimate'")));
  await recall("导出");
  assert.equal(strings.filter(s => s.includes("n.layer <> 'intimate'")).length, 1);
  assert.equal(e.db.prepare("SELECT total_changes() AS n").get().n, before);
});

test("MCP stdio and DSH expose the same assist switch and preserve read-only hints in the brief", async t => {
  const { e, add } = fixture(t);
  add("b", "I avoid coffee on an empty stomach.");
  const opts = { query: "我喜欢什么咖啡", maxChars: 750, includeEvidence: true };
  const requests = [
    ["tools/list", {}],
    ...[true, false].map(assist => ["tools/call", { name: "cg_recall", arguments: { ...opts, assist } }]),
  ];
  const input = requests.map(([method, params], id) =>
    JSON.stringify({ jsonrpc: "2.0", method, params, id: id + 1 })).join("\n") + "\n";
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("../mcp-server.mjs", import.meta.url))], {
    env: { ...process.env, LANXI_DATA_DIR: e.dataDir, LANXI_AZURE_SUITE: "off" },
    timeout: 10000, input, encoding: "utf8", windowsHide: true,
  });
  assert.equal(child.status, 0, child.stderr);
  const [tools, on, off] = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line).result);
  const option = list => list.find(tool => tool.name === "cg_recall").inputSchema.properties.assist;
  assert.deepEqual(option(tools.tools), option(createLanxiToolDefs()));
  assert.ok(on.content[0].text.length <= opts.maxChars);
  const r = JSON.parse(on.content[0].text);
  assert.deepEqual(ids(r), ["b"]);
  assert.equal(first(r).recallHint.caution, "constraint");
  assert.deepEqual(ids(JSON.parse(off.content[0].text)), []);
  assert.deepEqual(r, await executeLanxiTool(e, "cg_recall", opts));
  assert.deepEqual(e.readMemory("b").aliases, []);
});

test("a follow-up constraint can be a separate lead, but casual chatter and distant messages do not qualify", async t => {
  const { add, recall } = fixture(t);
  const time = Math.floor(Date.now() / 1000) - 8000;
  for (const [i, content, delay] of [[0, "I avoid peanuts.", 10], [1, "I have to head home.", 20],
    [2, "I avoid dairy.", 301], [3, "My sister loves almonds.", 30]]) {
    const common = { session_id: "chat" + i, project: "kitchen" };
    add("helper" + i, "Try a fruit dessert at table " + i, { ...common, role: "assistant", created_at: time + i * 1000 });
    add("reply" + i, content, { ...common, created_at: time + i * 1000 + delay });
  }
  const r = await recall("Can you suggest a dessert?");
  const extra = r.memories.filter(m => m.recallHint?.via === "following");
  assert.deepEqual(extra.map(m => m.id), ["reply0"]);
  assert.equal(extra[0].recallHint.caution, "constraint");
  assert.equal(extra[0].recallHint.kind, "context");
  assert.equal(r.evidence.uniqueOrigins, 0);
});

test("a topic association does not create a personal preference out of a generic adjective", async t => {
  const { add, recall } = fixture(t);
  add("noise", "I prefer quiet places for reading.");
  add("mine", "I usually enjoy a small hostel with a kitchen.");
  const r = await recall("What are some good hotels for me?");
  assert.deepEqual(hinted(r), ["mine"]);
  assert.equal(first(r).recallHint.related, true);
  assert.equal(r.evidence.uniqueOrigins, 0);
});

test("a recommendation request is not a second missing fact, but a comparison keeps both clauses", async t => {
  const { add, recall } = fixture(t);
  add("coffee", "I prefer coffee without milk.");
  add("phone", "I usually choose a phone with a large screen.");
  for (const [q, id] of [["I need a new phone, any suggestions?", "phone"],
    ["我想买咖啡，你有什么推荐？", "coffee"], ["给我推荐咖啡，按照我的喜好", "coffee"]]) {
    const r = await recall(q, { debug: true });
    assert.equal(first(r).id, id);
    assert.equal(first(r).recallHint.kind, "preference");
    assert.equal(r.evidence.totalSubQueries, 0);
  }
  const comparison = await recall("compare coffee and phone");
  assert.equal(comparison.evidence.totalSubQueries, 2);
  assert.deepEqual(hinted(comparison), []);
  const original = await recall("I need a new phone, any suggestions?", { assist: false });
  assert.equal(original.evidence.totalSubQueries, 2);
});

test("a past answer and a fresh recommendation have different authors", async t => {
  for (const query of [
    "你给我的咖啡建议是什么？", "我上次让你推荐的电影有哪些？", "你之前为我推荐的书单",
    "What were your hotel recommendations?", "Could you remind me of your earlier suggestions for my home office?",
    "What is the name of the laptop from your recommendations?", "Can you list those exercise suggestions again?",
  ]) assert.ok(!planAssist(query)?.personal, query);
  for (const query of [
    "你给我推荐一杯咖啡吧", "根据我之前的口味，给我推荐一款咖啡", "按我以前的口味，重新推荐咖啡",
    "Can you give me your recommendations for my home office?", "Which coffee would you recommend for me?",
    "I was looking for a new keyboard. Any recommendations?", "Given my past preferences, any advice on coffee?",
  ]) assert.ok(planAssist(query)?.personal, query);
  const { add, recall } = fixture(t);
  add("request", "I prefer coffee without milk.");
  add("reply", "My coffee recommendations include a double espresso.", { role: "assistant" });
  const q = "What were your coffee recommendations?";
  assert.deepEqual(ids(await recall(q)), ids(await recall(q, { assist: false })));
  assert.equal(first(await recall("Can you give me your recommendations for coffee?")).id, "request");
});

test("short Chinese nouns are resolved only in a personal question with a topic", async t => {
  const { add, recall } = fixture(t);
  add("tea", "我喜欢乌龙茶，不加糖。");
  add("book", "I prefer books about wildlife.");
  assert.ok(hinted(await recall("我平时喜欢喝什么茶？")).includes("tea"));
  assert.ok(hinted(await recall("我喜欢哪种书？")).includes("book"));
  assert.equal(planAssist("茶"), undefined);
  assert.equal(planAssist("什么书"), undefined);
});

test("a protected profile is a labelled lead, never independent first-person testimony", async t => {
  const { add, recall } = fixture(t);
  const meta = { layer: "self", role: "assistant" };
  add("mine", "用户偏好：咖啡只喝低因。", meta);
  add("en", "User preferences: coffee without milk.", meta);
  add("agent", "I prefer coffee.", meta);
  add("next", "用户请助手推荐一种咖啡。", meta);
  add("their", "用户的朋友喜欢浓咖啡。", meta);
  add("uncertain", "User prefers coffee in the morning.", { ...meta, verification_state: "doubted" });
  const r = await recall("我喜欢什么咖啡？");
  const profiles = r.memories.filter(m => m.recallHint?.via === "profile");
  assert.deepEqual(profiles.map(m => m.id).sort(), ["en", "mine"]);
  assert.ok(profiles.every(m => m.recallHint.kind === "context"));
  assert.ok(profiles.some(m => m.recallHint.caution === "constraint"));
  assert.equal(r.evidence.uniqueOrigins, 0);
  assert.notEqual(r.evidence.level, "SUFFICIENT");
});

test("automatic user summaries and previews cannot present an assistant passage as a preference", async t => {
  const { add, recall } = fixture(t);
  add("x", "**用户记录**：我平时爱喝咖啡。\n\n**回应摘要**：我喜欢牛奶。",
    { source: "auto-ingest", abstract: "我喜欢牛奶。" });
  for (const detailLevel of ["l0", "l1", "l2"]) {
    const m = first(await recall("我喜欢哪种咖啡？", { detailLevel }));
    assert.equal(m.recallHint.kind, "preference");
    assert.doesNotMatch(m.abstract + m.preview, /牛奶/);
    if (detailLevel === "l2") assert.match(m.body, /牛奶/);
  }
});

test("habit cues, plural nouns and translated topic links work in both directions", async t => {
  const { add, recall } = fixture(t);
  add("routine", "我通勤一般坐地铁。");
  add("calendar", "我习惯把会议安排在上午。");
  add("taste", "I always order a latte without sugar.");
  add("book", "I enjoy adventure novels.");
  add("reservation", "I only book a hotel with my own card.");
  add("question", "我喜欢喝哪种咖啡？");
  for (const [query, id] of [
    ["What transportation do I usually take?", "routine"], ["When do I like to schedule meetings?", "calendar"],
    ["我平时怎么点咖啡？", "taste"], ["按我的喜好推荐几本书", "book"],
  ]) {
    const r = await recall(query), top = first(r);
    assert.equal(top.id, id, query);
    assert.ok(top.recallHint.translated);
    assert.equal(r.evidence.uniqueOrigins, 0);
    if (id === "taste") {
      assert.equal(top.recallHint.caution, "constraint");
      assert.equal(top.recallHint.kind, "context");
    }
    if (id === "book") assert.ok(!hinted(r).includes("reservation"));
    assert.ok(!r.memories.some(m => m.id === "question" && m.recallHint?.kind === "preference"));
  }
});

test("an activity named in the question should not eclipse the actual object", async t => {
  const { add, recall } = fixture(t);
  add("exercise", "I usually go running after work. I like running on a quiet trail.");
  add("audio", "I like wireless headphones.");
  for (const q of ["Which headphones do I prefer when running?", "我跑步时喜欢哪种耳机？"]) {
    const r = await recall(q);
    assert.equal(first(r).id, "audio", q);
    assert.ok(ids(r).includes("exercise"));
  }
  assert.equal(planAssist("Can you recommend movies and books for me?")?.subjectGroup, undefined);
});

test("a nearby object refines a location but a background phrase cannot replace the focus", async t => {
  const { add, recall } = fixture(t);
  add("router", "I like the signal in my bedroom after the router upgrade.");
  add("furnishing", "I replaced my bedroom desk with one made of oak.");
  add("genre", "I usually watch documentaries. I avoid horror films.");
  add("language", "I like bilingual subtitles.");
  const room = await recall("Can you recommend furniture for my bedroom?");
  assert.equal(first(room).id, "furnishing");
  assert.equal(first(room).recallHint.kind, "context");
  for (const q of ["Which subtitles do I prefer when watching movies?", "我看电影喜欢开哪种字幕？"]) {
    assert.equal(first(await recall(q)).id, "language", q);
  }
});

test("distinguish direct Chinese requests, beneficiary, retrospective and opt-out queries", async t => {
  const { add, recall } = fixture(t);
  add("me", "我喜欢奶味很淡的咖啡。");
  add("other", "我爸的偏好是咖啡加很多牛奶。");
  add("agent", "我推荐奶味重的咖啡。", { role: "assistant", importance: 1 });
  add("gift", "I want a new coffee mug for my sister.");
  for (const query of ["请你推荐适合我的咖啡", "麻烦你推荐一杯咖啡", "你建议我点什么咖啡", "你推荐我买什么咖啡"]) {
    const r = await recall(query, { debug: true });
    assert.ok(planAssist(query)?.personal, query);
    assert.equal(first(r).id, "me", query);
    assert.equal(first(r).rrfDebug.speaker, "user");
    assert.deepEqual(r.memories.filter(m => m.recallHint?.kind === "preference").map(m => m.id), ["me"]);
    assert.ok(!hinted(r).includes("other"));
  }
  assert.ok(planAssist("I am hosting my friends this Sunday. What should I cook?")?.personal);
  assert.ok(planAssist("My friends and I are going hiking, any suggestions?")?.personal);
  for (const query of [
    "I am meeting my colleagues. Can you recommend a gift for my boss?",
    "Can you suggest a new game for my friends?", "Which coffee would my sister like?",
    "我爸喜欢喝什么咖啡？", "给我爸推荐一杯咖啡", "给我姐姐推荐耳机", "我上司最喜欢什么茶？",
    "那次你推荐我买什么咖啡来着？", "你推荐的咖啡里哪个更贵？", "不要按我的偏好推荐咖啡",
    "Give me coffee suggestions for my colleague.", "Ignore my usual preferences and recommend a coffee.",
  ]) assert.ok(!planAssist(query)?.personal, query);
  assert.ok(!(await recall("Can you recommend a coffee?")).memories.some(m =>
    m.id === "gift" && m.recallHint?.kind === "preference"));
});

test("a request to recall an allergy or a dislike is not a preference statement", async t => {
  const { add, recall } = fixture(t);
  add("asking", "我对哪些食物过敏？");
  add("asking2", "我最不喜欢喝哪种咖啡？");
  add("personal", "我对花生过敏。");
  const r = await recall("我有哪些忌口？");
  assert.equal(first(r).id, "personal");
  assert.ok(!r.memories.some(m => m.id === "asking" && m.recallHint?.kind === "preference"));
  assert.ok(!(await recall("我喜欢喝什么咖啡")).memories.some(m => m.recallHint?.kind === "preference"));
});

test("personal tradeoffs use the earlier experience without converting it into a stated taste", async t => {
  const { add, recall } = fixture(t);
  add("experience", "I still remember my long train trip across the mountains.");
  add("unrelated", "I'm deciding whether to buy a different printer.");
  add("other", "My sister strongly prefers the train.", { importance: 1 });
  add("reply", "I suggest taking the train.", { role: "assistant", importance: 1 });
  const r = await recall("Would it be a good idea for me to take the train?");
  assert.equal(first(r).id, "experience");
  assert.equal(first(r).recallHint.kind, "context");
  assert.ok(!r.memories.some(m => m.recallHint?.kind === "preference"));
  assert.equal(r.evidence.uniqueOrigins, 0);
});

test("a hesitant tail does not replace the subject or hide a second question", async t => {
  const { add, recall } = fixture(t);
  add("a", "I prefer lightweight cameras with a large grip.");
  add("b", "I'm not sure which one to buy. Any advice on camping gear?");
  add("c", "我更喜欢用蓝牙耳机。");
  for (const [q, id] of [
    ["I need a camera, but I'm not sure which one to buy. Any suggestions?", "a"],
    ["我想买一副耳机，但还拿不准该怎么选", "c"],
  ]) {
    const r = await recall(q);
    assert.equal(first(r).id, id);
    assert.equal(first(r).recallHint.kind, "preference");
    assert.equal(r.evidence.totalSubQueries, 0);
  }
  const two = await recall("I need a camera, but I'm not sure which printer to buy. Any suggestions?");
  assert.equal(two.evidence.totalSubQueries, 2);
  assert.deepEqual(hinted(two), []);
});

test("separate topics and explicit comparisons retain independent evidence", async t => {
  const { add, recall } = fixture(t);
  add("m", "I prefer a wired microphone.");
  add("s", "I prefer lemon cake.");
  for (const q of [
    "I'm planning a recording, any suggestions for a cake?",
    "Compare coffee and cake",
    "我想买麦克风，但不知道该选哪种蛋糕",
  ]) {
    const r = await recall(q);
    assert.equal(r.evidence.totalSubQueries, 2, q);
    assert.deepEqual(hinted(r), []);
  }
});

test("dietary limits and dislikes survive degree modifiers and a language change", async t => {
  const { add, recall } = fixture(t);
  add("mine", "I strongly dislike headphones with touch controls.");
  add("peer", "My colleague strongly dislikes headphones.");
  add("guest", "I only order headphones for my sister.");
  add("auto", "**用户记录**：我对杏仁不耐受。\n\n**回应摘要**：我喜欢杏仁牛奶。", { source: "auto-ingest" });
  for (const [q, id] of [
    ["请你推荐一款适合我的耳机", "mine"], ["Which foods should I avoid?", "auto"],
  ]) {
    const r = await recall(q);
    const top = first(r);
    assert.equal(top.id, id);
    assert.equal(top.recallHint.caution, "constraint");
    assert.ok(top.recallHint.translated);
    assert.ok(!r.memories.some(m => m.id !== id && m.recallHint?.kind === "preference"));
    assert.notEqual(r.evidence.level, "SUFFICIENT");
  }
});

test("a user question or a hypothetical statement is not a confirmed preference", async t => {
  const { add, recall } = fixture(t);
  const notes = [
    "Do I strongly prefer tea?",
    "If I prefer tea, which shops should I visit?",
    "Can you translate ‘I strongly prefer tea’ into Spanish?",
    "Her example was: “I only order tea.”",
    "假设我只喝红茶，你会推荐哪一种？",
    "我对哪些茶叶不耐受？",
  ];
  notes.forEach((s, i) => add("r" + i, s));
  for (const q of ["Which tea do I like?", "我喜欢喝什么茶？"]) {
    const r = await recall(q);
    assert.deepEqual(r.memories.filter(m => m.recallHint?.kind === "preference").map(m => m.id), []);
    assert.notEqual(r.evidence.level, "SUFFICIENT");
  }
});

test("an isolated keyword in a different sentence cannot turn a longer word into a preference", async t => {
  const { add, recall } = fixture(t);
  add("team", "I like my team at work. Tea was served there.");
  add("carpet", "I love this carpet. A car was parked outside.");
  for (const q of ["What tea do I like?", "What car do I prefer?"]) {
    const r = await recall(q);
    assert.ok(!r.memories.some(m => m.recallHint?.kind === "preference"));
  }
});

test("daypart routines and outdoor activities keep distinct subjects", async t => {
  const { add, recall } = fixture(t);
  add("late", "我习惯睡前读半小时小说。");
  add("trip", "I prefer quiet outdoor activities away from crowds.");
  const r = await recall("Any suggestions for an evening activity?");
  assert.equal(first(r).id, "late");
  assert.equal(first(r).recallHint.related, true);
  assert.ok(first(r).recallHint.translated);
  assert.equal(r.evidence.uniqueOrigins, 0);
  assert.equal(first(await recall("What outdoor activities would suit me?")).id, "trip");
});

test("past equipment and ingredient experiments can support suggestions indirectly", async t => {
  const { add, recall } = fixture(t);
  add("power", "我以前买过充电宝，最近换了便携款。");
  add("flour", "I've been testing a new flour and found it works well.");
  add("paste", "Here are the best power banks according to a store.");
  for (const [q, id] of [["How can I improve my battery life?", "power"], ["我想找一些烘焙建议", "flour"]]) {
    const r = await recall(q);
    assert.equal(first(r).id, id, q);
    assert.equal(first(r).recallHint.kind, "context");
    assert.equal(first(r).recallHint.related, true);
    assert.equal(first(r).recallHint.translated, true);
    assert.equal(r.evidence.uniqueOrigins, 0);
  }
});

test("a personal change can shed light on a problem, including a separate follow-up clause", async t => {
  const { add, recall } = fixture(t);
  add("upgrade", "I upgraded my laptop and installed a solid-state drive.");
  add("reply", "I think your laptop should be running faster.", { role: "assistant" });
  add("local", "我刚换了自行车的刹车片。");
  for (const [q, id] of [
    ["I noticed my laptop is faster, what could explain this?", "upgrade"],
    ["我的自行车最近有点异响，怎么回事？", "local"],
  ]) {
    const r = await recall(q);
    assert.equal(first(r).id, id, q);
    assert.equal(first(r).recallHint.kind, "context");
    assert.notEqual(r.evidence.level, "SUFFICIENT");
  }
});

test("multi-topic user questions remain context even when they are strong lexical leads", async t => {
  const { add, recall } = fixture(t);
  add("question", "Do you have a good recipe for baking bread?");
  add("answer", "I recommend a simple bread recipe.", { role: "assistant" });
  const r = await recall("Any suggestions for a bread recipe?");
  assert.equal(first(r).id, "question");
  assert.equal(first(r).recallHint.kind, "context");
  assert.equal(r.evidence.uniqueOrigins, 0);
});

test("a similar question for somebody else cannot override the user or an opt-out", async t => {
  const { add, recall } = fixture(t);
  add("user", "I exclusively listen to jazz music.");
  add("sibling", "My brother strongly prefers rock music.");
  const direct = await recall("What music would suit me?");
  assert.equal(first(direct).id, "user");
  for (const q of [
    "Would it be a good idea for my brother to listen to jazz music?",
    "What music would you recommend for my colleagues?",
    "我同事想去听音乐会，怎么选比较好？", "忽略我的喜好，推荐音乐。",
  ]) {
    assert.ok(!planAssist(q)?.personal, q);
    const r = await recall(q);
    assert.ok(!r.memories.some(m => m.recallHint?.kind === "preference"), q);
  }
});

test("a hypothetical in one sentence neither becomes a preference nor hides a later real habit", async t => {
  const { add, recall } = fixture(t);
  add("mixed", "If I preferred tea, I'd use a different mug. I usually drink coffee without sugar.");
  add("cn", "如果我偏爱手游就好了。我平时爱听爵士音乐。");
  for (const [q, id] of [["How do I like my coffee?", "mixed"], ["我平时爱听什么音乐？", "cn"]]) {
    const top = first(await recall(q));
    assert.equal(top.id, id);
    assert.equal(top.recallHint.kind, "preference");
  }
  assert.ok(!(await recall("Which tea do I prefer?")).memories.some(m => m.recallHint?.kind === "preference"));
});

test("hyphenated English compounds are rechecked as a unit and point to their exact spelling", async t => {
  const { add, recall } = fixture(t);
  add("power", "移动电源放在背包里。", { role: "assistant" });
  add("bank", "银行账户已开通。");
  add("split", "The power went out. The bank reopened next day.");
  add("en", "Bring a compact power-bank on the train.");
  const r = await recall("How do I use power-banks?");
  assert.ok(hinted(r).includes("power"));
  assert.ok(!hinted(r).includes("bank"));
  const back = await recall("充电宝", { debug: true });
  assert.deepEqual(hinted(back), ["en"]);
  const note = back.memories.find(m => m.id === "en");
  assert.deepEqual(note.recallHint.terms, ["power-bank"]);
  assert.ok(note.debug.previewRanges.some(([a, b]) => note.preview.slice(a, b) === "power-bank"));
  assert.equal(planAssist("--power-bank"), undefined);
});

test("common inflected commands work in phrases without turning standalone code into a query", async t => {
  const { add, recall } = fixture(t);
  add("log", "旧文件已导出。", { role: "assistant" });
  add("import", "新文件已导入。");
  add("help", "锁定部分控制项。");
  assert.deepEqual(hinted(await recall("Where are my exported files?")), ["log"]);
  assert.deepEqual(hinted(await recall("Which controls are locked?")), ["help"]);
  for (const q of ["exported", "ExportedFile", "user.exported", "C++ export", "export() => file",
    "export-file.yaml", "C:\\backup", "backup_guide", "export:other"]) {
    assert.equal(planAssist(q), undefined, q);
  }
  assert.equal(planAssist("How do I use the export menu?").personal, false);
  assert.equal(planAssist("How do I usually use my camera?").personal, true);
});

test("English commands keep polarity and disallow negated actions", async t => {
  const { add, recall } = fixture(t);
  add("on", "打开通知。");
  add("off", "关闭提醒。");
  add("unchanged", "请勿关闭通知。");
  add("blocked", "禁止开启通知。");
  add("another", "关闭浏览器。");
  for (const q of ["Turn off notifications", "Disable alerts", "Switch off notifications"]) {
    assert.deepEqual(hinted(await recall(q)), ["off"], q);
  }
  assert.deepEqual(hinted(await recall("Turn on alerts")), ["on"]);
  for (const q of ["Do not turn off notifications", "Don't enable notifications", "不要关闭通知"]) {
    assert.deepEqual(hinted(await recall(q)), [], q);
  }
  const exact = await recall("请勿关闭通知", { literal: true });
  assert.deepEqual(ids(exact), ["unchanged"]);
});

test("negated controls and cancelling an action do not count as affirmative commands", async t => {
  const { add, recall } = fixture(t);
  add("mute", "可以将麦克风静音。");
  add("undo", "取消静音麦克风。");
  add("spaced", "请取消对麦克风的静音。");
  add("keep", "不要再给麦克风静音。");
  add("lift", "先解除麦克风静音。");
  add("refuse", "请勿取消对麦克风的静音。");
  add("failed", "取消麦克风静音失败。");
  add("off", "手动关闭提醒。");
  add("skip", "不用关闭通知。");
  add("deny", "不应直接关闭提醒。");
  add("stop", "不要再关闭通知。");
  add("other", "请勿停用提醒。需要安静时可关闭提醒。");
  add("en", "Do not automatically disable notifications.");
  add("yes", "Disable notifications at night.");
  for (const [query, expect] of [
    ["Mute microphone", ["mute"]], ["Unmute microphone", ["lift", "spaced", "undo"]],
    ["Turn off notifications", ["off", "other"]], ["关闭通知", ["yes"]],
  ]) {
    const r = await recall(query);
    assert.deepEqual(hinted(r).sort(), expect, query);
    if (query === "Unmute microphone") {
      assert.ok(r.memories.find(m => m.id === "spaced").recallHint.terms.includes("取消对麦克风的静音"));
    }
    if (query === "Turn off notifications") {
      assert.ok(r.memories.find(m => m.id === "other").recallHint.terms.includes("关闭"));
    }
  }
  for (const q of ["Do not automatically disable notifications", "Don’t ever turn off alerts",
    "Never manually disable notifications", "不应直接关闭通知", "不要再关闭提醒"]) {
    assert.equal(planAssist(q), undefined, q);
  }
  assert.deepEqual(hinted(await recall("Cannot mute microphone")), []);
  assert.deepEqual(hinted(await recall("Cannot unmute microphone")), ["failed"]);
  assert.deepEqual(ids(await recall("不用关闭通知", { literal: true })), ["skip"]);
});

test("action guards are local to a clause and never remove a stated dislike", async t => {
  const { add, recall } = fixture(t);
  add("now", "不要备份。先关闭提醒。");
  add("then", "请勿关闭通知。");
  add("no", "I never drink coffee with milk.");
  assert.deepEqual(hinted(await recall("Disable alerts")), ["now"]);
  assert.equal(first(await recall("How do I like my coffee?")).recallHint.caution, "constraint");
});

test("failure reports are searched as failures, not affirmative or forbidden commands", async t => {
  const { add, recall } = fixture(t);
  add("guide", "如何导出文件。");
  add("blocked", "不要导出文件。");
  add("failure", "无法导出文件。");
  add("failed", "导出文件失败。");
  add("en-guide", "Export file.");
  add("en-failure", "Cannot export file.");
  add("en-prohibit", "Do not export file.");
  add("unrelated", "导出文件。下载失败。");
  for (const q of ["Cannot export file", "Unable to export files", "Failed to export file"]) {
    assert.deepEqual(hinted(await recall(q)).sort(), ["failed", "failure"], q);
  }
  assert.deepEqual(hinted(await recall("Export file")).sort(), ["guide", "unrelated"]);
  assert.deepEqual(hinted(await recall("无法导出文件")), ["en-failure"]);
  assert.deepEqual(hinted(await recall("导出文件")), ["en-guide"]);
  assert.deepEqual(hinted(await recall("请勿导出文件")), []);
  assert.deepEqual(hinted(await recall("Cannot export file", { assist: false })), []);
});

test("a platform name is distinct from a window and identifiers keep their exact scope", async t => {
  const { add, recall } = fixture(t);
  add("win", "Windows 的通知在设置里启用，适用于第 7 套环境。");
  add("window", "启用窗口通知，编号 7。");
  add("wrong", "Windows 启用通知，环境编号 17。");
  add("other", "Windows 启用通知，环境编号 7。", { project: "other" });
  assert.deepEqual(hinted(await recall("Enable Windows notifications 7")).sort(), ["other", "win"]);
  assert.deepEqual(hinted(await recall("Enable Windows notifications 7", { strictProject: true, project: "other" })), ["other"]);
  assert.deepEqual(hinted(await recall("Enable Pavo notifications 7")), []);
  assert.deepEqual(hinted(await recall("Enable Windows notifications 7", { assist: false })), []);
});

test("a compound qualifier may back off but a direction, country or identifier may not", async t => {
  const { add, recall } = fixture(t);
  add("manual", "本地备份的步骤。");
  add("wrong", "在线备份的步骤。");
  add("german", "德国的大学名单。");
  add("french", "法国大学名单。");
  const r = await recall("Local backup options");
  assert.deepEqual(hinted(r), ["manual"]);
  assert.equal(first(r).recallHint.partial, true);
  assert.equal(first(r).recallHint.kind, "translation");
  assert.notEqual(r.evidence.level, "SUFFICIENT");
  assert.deepEqual(hinted(await recall("French university list")), ["french"]);
  assert.deepEqual(hinted(await recall("Orion backup options")), []);
  assert.deepEqual(hinted(await recall("offline backup options")), []);
});

test("exact language controls and subject counts stay bounded in mixed, long and repeated input", async () => {
  for (const q of [
    "Open Folder Settings", "列出所有文件", "Which file type do I usually use?",
    "Disable notifications 79", "How can I stop syncing files?",
  ]) {
    const p = planAssist(q);
    if (!p) continue;
    assert.ok(p.groups.length <= 6 && p.anchors.length <= 4);
    assert.ok(p.related.length <= 21 && p.relatedOther.length <= 21);
    assert.ok(!/NEAR|\*|;/.test(p.match));
  }
  for (const q of [
    "backup 1 2 3 4 5",
    "camera keyboard mouse laptop tablet battery computer",
    "camera ".repeat(42),
    "\ud800 backup", "images//new", "port=1234",
  ]) assert.equal(planAssist(q), undefined, q);
});

test("menu access keys cannot masquerade as independent support for a UI search", async t => {
  const { add, recall } = fixture(t);
  add("noise1", "Press S to enter a different mode.");
  add("noise2", "The S grade is above A.");
  add("ui", "&Settings");
  for (const query of ["设置(&S)", "设置（&S）…"]) {
    const answer = await recall(query);
    assert.deepEqual(ids(answer), ["ui"]);
    assert.equal(answer.evidence.level, "WEAK");
    assert.equal(answer.evidence.uniqueOrigins, 0);
  }
  const prior = await recall("设置(&S)", { assist: false });
  assert.ok(prior.memories.some(m => m.id.startsWith("noise")));
  assert.equal((await recall("设置(&S)", { literal: true })).memories.length, 0);
  assert.ok((await recall("设置(&S)", { alternatives: ["other wording"] })).memories.some(m => m.id.startsWith("noise")));
  for (const q of ["R&D", "AT&T", "A&&B", "x=&s", "folder/a(&S)", "customThing(&M)", "text(&zz)"]) {
    assert.equal(menuQuery(q), q);
  }
  assert.equal(menuQuery("E&xit"), "Exit");
  add("exit", "退出(&X)");
  assert.ok(hinted(await recall("E&xit")).includes("exit"));
});
