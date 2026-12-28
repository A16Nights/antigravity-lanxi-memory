import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";
import { historyPlan, automaticHistory, pastEvents, historyPostings, completeHistory } from "../lib/recall-history.mjs";
import { filterRecallResults } from "../lib/recall-filter.mjs";
import { parseTemporalCue, formatLocalDateStamp } from "../lib/date-recall.mjs";

const local = (day, h = 12, m = 0, s = 0, ms = 0) => new Date(2026, 11, day, h, m, s, ms).getTime() / 1000;
function lab(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-period-"));
  const original = Date.now;
  let at = local(28, 10, 23, 1, 351);
  Date.now = () => Math.round(at * 1000);
  const e = new LanxiEngine(tmp);
  t.after(() => {
    e.close();
    Date.now = original;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  });
  e.updateSettings({
    intimateGuardEnabled: false,
    intimatePatterns: ["蝴蝶纹暗号"],
    quarantinedSessions: ["hide"],
    ingestIgnoreTemplates: ["占位模板"],
  });
  const add = (id, body, sec, more = {}) =>
    e.writeMemory({
      id,
      title: body,
      content: body,
      role: "user",
      layer: "episodic",
      importance: 0.48,
      created_at: sec,
      valid_from: sec,
      session_id: id,
      project: "Aster",
      detectConflicts: false,
      ...more,
    });
  const options = { project: "Aster", limit: 8, detailLevel: "l0", includeEvidence: true };
  const tool = (query, opts = {}, cache) => runRecallTool(e, { ...options, query, ...opts }, cache);
  const auto = (query, extra = {}) => {
    const cue = parseTemporalCue(query);
    const plan = historyPlan(query, cue);
    const hits = e.recall({
      ...options,
      query,
      historyLookup: plan,
      strictness: "strict",
      allowFallback: false,
      skipProjection: true,
      touch: false,
    });
    return automaticHistory(e, plan, hits, { cfg: e.config, project: options.project, ...extra });
  };
  return { e, add, tool, auto, now: () => at, set: (value) => (at = value) };
}
const ids = (items) => items.map((r) => r.id);

test("date expressions preserve word boundaries and distinguish an event date from a record date", () => {
  const when = local(28);
  const parse = (q) => parseTemporalCue(q, when);
  for (const [q, subject] of [
    ["昨天我说的上海地铁", "上海地铁"],
    ["What did we talk about yesterday regarding the animation pipeline?", "animation pipeline"],
    ["下午之前，昨天我提到的 AI assistant", "下午 AI assistant"],
    ["昨天聊过的数据库", "数据库"],
    ["我昨天跟你说的台灯，最后选了哪一款？", "台灯"],
    ["昨天说了什么", ""],
    ["What did I choose for my lamp in our conversation yesterday?", "lamp"],
  ]) {
    assert.equal(parse(q).recordWindow, true, q);
    assert.equal(parse(q).residualQuery, subject, q);
  }
  for (const q of [
    "2022年6月15日的展览有哪些人参加？",
    "Last month he flew to Manila.",
    "昨天他在剧院听了哪首歌？",
    "Which food did we eat yesterday?",
    "5月10号王先生在书店记录下什么？",
  ]) {
    assert.equal(!!parse(q)?.recordWindow, false, q);
  }
  for (const q of [
    "I will return next weekend",
    "2026-12-29晚上我们聊过什么",
    "今天晚上聊过的糖果",
    "2025-02-29的记录",
    "明天早点出发",
    "每天都用这个工具",
    "v2025-03-01",
  ]) {
    assert.equal(parse(q), null, q);
  }
});

test("dual dates select the date of the exchange, not the date mentioned inside it", () => {
  for (const [q, day] of [
    ["前天说了昨天的考试安排吗？", 26],
    ["今天我提过昨天的集市吗？", 28],
    ["昨天说过前天的行程吗？", 27],
    ["Yesterday I told you about last week's train.", "27"],
  ]) {
    const parsed = parseTemporalCue(q, local(28));
    assert.equal(parsed.startSec, local(+day, 0), q);
    assert.ok(parsed.recordWindow);
  }
});

test("local calendar includes subsecond edges, clamps today and recognizes named weekdays across years", () => {
  const now = local(28, 10, 0, 0, 201);
  for (const [q, d1, d2] of [
    ["昨晚聊了什么", 27, 27],
    ["上上周六讨论的相册", 19, 19],
    ["last Friday we discussed music", 25, 25],
    ["上周末的门票", 26, 27],
    ["两周前谈过的钢琴", 14, 20],
    ["三天前我们说的事情", 25, 25],
    ["What did we discuss on December 3?", 3, 3],
    ["昨天上午聊过什么", 27, 27],
  ]) {
    const cue = parseTemporalCue(q, now);
    assert.equal(formatLocalDateStamp(cue.startSec), formatLocalDateStamp(local(d1)), q);
    assert.equal(formatLocalDateStamp(cue.endSec), formatLocalDateStamp(local(d2)), q);
  }
  assert.equal(parseTemporalCue("昨天聊了什么", now).endSec, local(27, 23, 59, 59, 999));
  assert.equal(parseTemporalCue("今天说过啥", now).endSec, now);
  assert.equal(parseTemporalCue("昨天上午说过的橘子", now).startSec, local(27, 5));
  assert.equal(parseTemporalCue("昨天下午说过的橘子", now).endSec, local(27, 17, 59, 59, 999));
  assert.equal(formatLocalDateStamp(parseTemporalCue("两个月前讨论的预算", local(36)).startSec), "2026-11-01");
  assert.equal(formatLocalDateStamp(parseTemporalCue("上周末讨论的事", local(36)).endSec), "2027-01-03");
});

test("a calendar lookup doesn't use last turn's cache, a newer external file or reinforcement", async (t) => {
  const { e, add, tool, set } = lab(t);
  add("day1", "航拍器的调试记录。", local(27, 13));
  add("day2", "航拍器的野外测试。", local(28, 7));
  let cacheCalls = 0;
  const cache = {
    getVersion() {
      return 0;
    },
    get() {
      cacheCalls++;
    },
    set() {
      cacheCalls++;
    },
  };
  e.searchExternalKnowledge = () => {
    throw Error("a file cannot represent an earlier conversation");
  };
  const before = e.db.prepare("SELECT total_changes() AS n").get().n;
  const q = "昨天聊的航拍器";
  assert.deepEqual(ids((await tool(q, {}, cache)).memories), ["day1"]);
  set(local(29, 0, 0, 0, 2));
  assert.deepEqual(ids((await tool(q, {}, cache)).memories), ["day2"]);
  assert.deepEqual(ids((await tool(q, { maxChars: 700 }, cache)).memories), ["day2"]);
  assert.equal(cacheCalls, 0);
  assert.equal(e.db.prepare("SELECT total_changes() AS n").get().n, before);
});

test("a strict single-word lookup and manual recall keep the same day and project", async (t) => {
  const { e, add, tool, now } = lab(t);
  const end = local(27, 23, 59, 59, 999);
  add("good", "银杏树", end);
  const rows = [
    { project: "Other" },
    { session_id: "hide" },
    { layer: "intimate" },
    { tags: ["intimate"] },
    { extra: { intimate: true } },
    { valid_from: now() + 10 },
    { valid_until: now() - 1 },
  ];
  for (const [i, r] of rows.entries())
    add("blocked" + i, "银杏树，不该出现" + i, end - 10 * i, { importance: 0.99, ...r });
  add("outside", "银杏树昨天的材料。", local(26, 23, 59, 59, 999), { importance: 0.99 });
  add("today", "银杏树另一天。", local(28, 0));
  add("polluted", "占位模板 银杏树", end - 33);
  const query = "昨天提过的银杏树";
  const strict = e.recall({
    query,
    project: "Aster",
    allowFallback: false,
    strictness: "strict",
    skipProjection: true,
    touch: false,
  });
  assert.deepEqual(ids(strict), ["good"]);
  const result = await tool(query);
  assert.deepEqual(ids(result.memories), ["good"]);
  assert.equal(result.memories[0].temporalMatch.date, "2026-12-27");
  assert.deepEqual((await tool("昨晚说过的湖畔旅馆")).memories, []);
  assert.deepEqual((await tool(query, { layers: ["knowledge"] })).memories, []);
});

test("event records written later stay eligible when the question is not about conversation time", async (t) => {
  const { add, tool } = lab(t);
  add("later", "2025年12月15日的展览由市立博物馆策划。", local(27));
  const { memories } = await tool("2025年12月15日的展览由谁策划？");
  assert.ok(memories.some((x) => x.id === "later"));
  const restricted = await tool("2025年12月15日我们聊过的展览");
  assert.deepEqual(restricted.memories, []);
});

test("dated choices bind the adjacent response to the same window in both recall routes", async (t) => {
  const { add, tool, auto } = lab(t);
  const cue = "昨天我们聊过的台灯最后选了哪个？";
  const row = { source: "auto-ingest", session_id: "lamp" };
  add("proposal", "**用户问题**：书房需要台灯，列两款。\n\n**回应摘要**：1. 瓷白 2. 玄青", local(27, 23, 58), row);
  add("picked", "**用户记录**：第二个。", local(27, 23, 59), row);
  add("change", "**用户记录**：我改主意了，换成第一个。", local(28, 0, 2), row);
  const result = await tool(cue);
  const linked = result.memories.find((x) => x.id === "proposal").decisionContext.replies;
  assert.deepEqual(ids(linked), ["picked"]);
  assert.equal(linked[0].option.excerpt, "玄青");
  assert.deepEqual(ids(auto(cue)).sort(), ["picked", "proposal"]);
  assert.doesNotMatch(JSON.stringify(auto(cue)), /我改主意了/);
  assert.ok(!(await tool("昨天上午说过的台灯选了哪个？")).memories.length);
});

test("history completion preserves the first half, spends no extra result slots and prioritizes original accounts", async (t) => {
  const { e, add, tool, auto } = lab(t);
  add("met", "我在四月十日第一次看到小狗北辰。", local(3));
  add("took", "我在五月二日把北辰接回家了。", local(8));
  const query = "我第一次看到北辰，后来把它接回家隔了几天？";
  for (let i = 0; i < 18; i++)
    add("m" + i, "我第一次看到北辰后来把它接回家隔了几天？助手猜的 " + i, local(12, i), { role: "assistant" });
  const baseline = await tool(query, { assist: false });
  const before = e.db.prepare("SELECT total_changes() AS n").get().n;
  const results = await tool(query);
  assert.equal(results.memories.length, 8);
  assert.deepEqual(ids(results.memories).slice(0, 4), ids(baseline.memories).slice(0, 4));
  assert.ok(["met", "took"].every((id) => ids(results.memories).includes(id)));
  const selected = filterRecallResults(auto(query), { query, maxItems: 2, maxChars: 550, pollutionGuard: true });
  assert.deepEqual(ids(selected).sort(), ["met", "took"]);
  assert.equal(e.db.prepare("SELECT total_changes() AS n").get().n, before);
  e.db.exec("UPDATE nodes SET protected=1, verification_state='verified' WHERE role='assistant'");
  assert.ok((await tool(query)).memories.every((row) => row.id.startsWith("m")));
});

test("assistant-only fragments, altered or otherwise ineligible rows do not become personal evidence", (t) => {
  const { e, add, now } = lab(t);
  const query = "你记得我之前在哪散步吗？";
  const plan = historyPlan(query);
  assert.ok(plan);
  const seed = "我以前常去运河边散步。";
  for (const [i, params] of [
    { role: "assistant" },
    { project: "Wrong" },
    { tags: ["intimate"] },
    { source: "fixture-import" },
    { valid_until: now() - 1 },
    { session_id: "hide" },
    { extra: { pending_conflict: true } },
    { extra: { user_edited: true } },
    { source: "verbatim-ingest" },
  ].entries()) {
    add("row" + i, seed + i, local(10, i), params);
  }
  add("spoof", "**用户问题**：我不清楚。\n\n**回应摘要**：我在小河边散步。", local(19), { source: "auto-ingest" });
  add("broken", "**用户问题**：我在水边散步。**回应摘要**：噢。", local(20), { source: "auto-ingest" });
  add("clean", seed, local(6));
  const rows = pastEvents(e.retrieval, plan, {
    scope: { sql: "", args: [] },
    project: "Aster",
    at: now(),
    cfg: e.config,
  });
  assert.deepEqual(
    rows.map((x) => x.item.id),
    ["clean"]
  );
  for (const task of [
    "请翻译我以前喜欢散步吗？",
    "How should I choose my first camera?",
    "夏天的树真绿",
    "那是个好主意",
    "What did I choose?",
  ]) {
    assert.equal(historyPlan(task), undefined, task);
  }
});

test("a rare proper noun in the middle of a saturated posting list remains reachable", (t) => {
  const { e, now } = lab(t);
  const at = now() - 3000;
  e.db.exec("BEGIN");
  try {
    for (let i = 0; i < 1200; i++) {
      const special = i === 524,
        name = special ? "zirconium" : "sky";
      e.stmtUpsertNode.run(
        "s" + i,
        "episodic",
        "garden",
        "garden",
        "garden " + name,
        "[]",
        "[]",
        0.42,
        0,
        0.75,
        "active",
        "unverified",
        0,
        at + i,
        at + i,
        at + i,
        at + i,
        null,
        null,
        "s",
        "user",
        "fixture",
        "f" + i + ".md",
        "h" + i,
        "{}"
      );
      e.stmtInsertFts.run("s" + i, "garden " + name);
    }
    const plan = historyPlan("What did I decide about the zirconium garden?");
    const rows = historyPostings(e.db, '"garden" OR "zirconium"', plan, { sql: "", args: [] }, 20);
    assert.ok(rows.some((r) => r.id === "s524"));
  } finally {
    e.db.exec("ROLLBACK");
  }
});

test("a choice made on a date differs from picking something for a dated trip", () => {
  for (const q of [
    "2025-09-11我选的车身颜色是哪款？",
    "我昨天选的台灯是哪一款？",
    "Which lamp did I choose yesterday?",
    "Yesterday, what lamp did I pick?",
  ]) {
    const cue = parseTemporalCue(q, local(28));
    assert.equal(cue?.recordWindow, true, q);
    assert.equal(cue?.choice, true, q);
  }
  for (const q of [
    "What do I have to do this week?",
    "What do we have today?",
    "What did I choose for yesterday?",
    "Which hotel did I choose for the trip on 2025-09-11?",
    "我选的2025年9月11日那场音乐会是哪一场？",
    "2025-09-11他选的车身颜色是哪款？",
  ]) {
    assert.ok(!parseTemporalCue(q, local(28))?.recordWindow, q);
  }
});

test("neighbor titles must respect the record date, project, privacy and quarantine filters", async (t) => {
  const { add, e, tool } = lab(t);
  add("anchor", "蓝陶碗的包装盒。", local(27));
  const extras = [{ project: "other" }, { tags: ["intimate"] }, { session_id: "hide" }, {}, {}];
  for (const [i, opts] of extras.entries()) {
    const title = i === 4 ? "同日佐证" : "越界内容" + i;
    add("linked" + i, title, local(i === 3 ? 26 : 27, 13, i), opts);
    e.db
      .prepare("INSERT INTO edges(source_id,target_id,relation,weight,created_at) VALUES (?,?,?,?,?)")
      .run("anchor", "linked" + i, "contradicts", 0.9, local(27, 15));
  }
  const q = "昨天提过的蓝陶碗";
  for (const items of [
    (await tool(q, { detailLevel: "l2" })).memories,
    e.recall({ query: q, project: "Aster", detailLevel: "l2", touch: false }),
  ]) {
    assert.ok(items.some((x) => x.id === "anchor"));
    assert.match(JSON.stringify(items), /同日佐证/);
    assert.doesNotMatch(JSON.stringify(items), /越界内容|linked[0-3]/);
  }
});

test("dated recall keeps projected project and tags on both first/last mentions", async (t) => {
  const { add, tool } = lab(t);
  for (const [i, day] of [7, 14, 21].entries())
    add("stamp" + day, "我提到了旧码头的手绘地图，第" + i + "次。", local(day), { tags: ["旅行"], aliases: ["纸质图"] });
  const r = await tool("我最早和最后一次提到旧码头分别是什么时候？", { detailLevel: "l2", strictProject: true });
  for (const id of ["stamp7", "stamp21"]) {
    const row = r.memories.find((item) => item.id === id);
    assert.equal(row?.project, "Aster");
    assert.ok(row.tags.includes("旅行"));
    assert.ok(row.aliases.includes("纸质图"));
    assert.equal(row.recallHint?.bounded, true);
  }
});

test("personal history uses an empty result position before removing a matched reply", (t) => {
  const { e, add, now } = lab(t);
  for (const [i, id] of ["A", "B", "C"].entries()) {
    add(id, "Alderwick guide " + i, local(8, 9 + i), { role: "assistant" });
  }
  add("visit", "On April 3, I visited Alderwick.", local(1));
  const rows = ["A", "B", "C", "visit"].map((id) => e.sqliteStore.getNodeById(id));
  const ctx = { scope: { sql: "", args: [] }, project: "Aster", at: now(), cfg: e.config };
  const plan = historyPlan("When did I visit Alderwick?");
  const selected = rows.slice(0, 3);
  for (const limit of [4, 5, 8]) {
    const completed = completeHistory(e.retrieval, selected, rows, plan, ctx, limit);
    assert.deepEqual(ids(completed), ["A", "B", "C", "visit"]);
    assert.deepEqual(ids(selected), ["A", "B", "C"]);
  }
});

test("an assistant-only session favors a matching dated account, never an identically named session in another project", (t) => {
  const { e, add, now } = lab(t);
  add("head", "Route map", local(12), { role: "assistant" });
  add("reply", "Alderwick guide", local(13), { role: "assistant", session_id: "trip" });
  add("other", "On April 1, I visited Alderwick.", local(1), { session_id: "unrelated" });
  add("source", "On April 2, I visited Alderwick.", local(2), { session_id: "trip" });
  const ctx = { scope: { sql: "", args: [] }, project: "", at: now(), cfg: e.config };
  const plan = historyPlan("When did I visit Alderwick?");
  const rows = ["head", "reply", "other", "source"].map((id) => e.sqliteStore.getNodeById(id));
  const read = (anchor) => {
    const ordered = [rows[0], anchor, rows[2], rows[3]];
    return ids(completeHistory(e.retrieval, ordered.slice(0, 2), ordered, plan, ctx, 2));
  };
  assert.deepEqual(read(rows[1]), ["head", "source"]);
  assert.deepEqual(read({ ...rows[1], extra: { project: "Different" } }), ["head", "other"]);
  assert.deepEqual(read({ ...rows[1], session_id: "default" }), ["head", "other"]);
  assert.deepEqual(read({ ...rows[1], protected: 1 }), ["head", "reply"]);
});
