import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDshAutoIngestor } from "../dsh/auto-ingest.js";
import { LanxiEngine } from "../lib/engine.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";
import { sessionChoice, sessionChoiceQuestion, historyPlan, automaticHistory } from "../lib/recall-history.mjs";
import { contextReference, menuOption } from "../lib/decision-reference.mjs";
import { transcriptRows } from "../lib/decision-thread.mjs";
import { captureShortDecision } from "../lib/user-trail.mjs";
import { decisionSignal } from "../lib/decision-signals.mjs";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-threads-"));
  const real = Date.now;
  let at = new Date(2026, 10, 16, 13).getTime() / 1000;
  Date.now = () => at * 1000;
  const e = new LanxiEngine(dir);
  e.updateSettings({
    quarantinedSessions: ["quarantined"],
    ingestIgnoreTemplates: ["片段模板"],
    intimatePatterns: ["这个内容需隐藏"],
    intimateGuardEnabled: false,
  });
  t.after(() => {
    e.close();
    Date.now = real;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const add = (id, body, params = {}) => {
    at++;
    return e.writeMemory({
      id,
      content: body,
      role: "user",
      layer: "episodic",
      session_id: "chat",
      project: "Art",
      importance: 0.43,
      detectConflicts: false,
      ...params,
    }).id;
  };
  const user = (id, text, options = {}) => add(id, "**用户记录**：" + text, { source: "auto-ingest", ...options });
  const menu = (id = "start", msg = "1. 柏木 2. 白蜡木", opts = {}) =>
    add(id, "**用户问题**：新房餐椅有什么合适的选项？\n\n**回应摘要**：" + msg, { source: "auto-ingest", ...opts });
  const trace = (id = "start", more = {}) => e.readMemory(id, { trace: "decision", topics: ["餐椅"], ...more });
  const counter = () => e.db.prepare("SELECT total_changes() AS n").get().n;
  return { e, add, user, menu, trace, counter, at: () => at, tick: (n) => (at += n) };
}
const choice = "我上次选的餐椅是哪一款？";

test("numbered proposal and response are separate retrievable citations and never a direct topic vote", async (t) => {
  const { e, user, menu, trace, counter } = setup(t);
  menu("start", "1. 🪵 柏木 2. 白蜡木");
  user("reply", "就第一个吧。");
  const changes = counter();
  const trail = trace();
  assert.deepEqual(trail.events, []);
  assert.equal(trail.lastSignalId, undefined);
  assert.ok(trail.warnings.includes("check_context"));
  const [reply] = trail.followUps;
  assert.equal(reply.signal, "reference");
  assert.equal(reply.option.kind, "summary");
  assert.equal(reply.option.role, "assistant");
  assert.equal(reply.option.excerpt, "🪵 柏木");
  assert.equal(reply.option.ordinal, 1);
  assert.equal(reply.option.id, "start");
  for (const part of [reply, reply.option]) {
    assert.equal(e.readMemory(part.id, { range: part.range, ifHash: part.contentHash }).body, part.excerpt);
  }
  const narrow = e.readMemory("reply", { trace: "decision" });
  assert.deepEqual(narrow.events[0].option, reply.option);
  const opts = { query: choice, project: "Art", strictProject: true, limit: 8, includeEvidence: true };
  for (const detailLevel of ["l0", "l1", "l2"]) {
    const r = await runRecallTool(e, { ...opts, detailLevel });
    const row = r.memories.find((x) => x.id === "start");
    assert.deepEqual(row.decisionContext.replies, [reply]);
    assert.equal(row.decisionContext.caution, true);
    assert.ok(r.memories.length <= opts.limit);
  }
  for (const maxChars of [512, 640, 1024, 4096]) {
    const r = await runRecallTool(e, { ...opts, maxChars });
    assert.ok(JSON.stringify(r).length <= maxChars);
    for (const row of r.memories) if (row.decisionContext) assert.deepEqual(row.decisionContext.replies, [reply]);
  }
  assert.equal(counter(), changes);
});

test("preserve direct events when the object-free next turn is a revision or hold", (t) => {
  const { user, trace, at } = setup(t);
  user("start", "餐椅我选白色。");
  const earlier = at();
  user("next", "我改主意了，换成深棕色吧。");
  const full = trace();
  assert.deepEqual(
    full.events.map((x) => x.id),
    ["start"]
  );
  assert.equal(full.lastSignalId, "start");
  assert.equal(full.followUps[0].signal, "revision");
  assert.equal(full.followUps[0].via, "next-turn");
  assert.equal(trace("start", { asOf: earlier }).followUps, undefined);
});

test("an explicit immediate correction can refer to the earlier numbered list", (t) => {
  const { user, menu, trace } = setup(t);
  menu();
  user("first", "就第二个。");
  user("changed", "我改主意了，换成第一个。");
  assert.deepEqual(
    trace().followUps.map((x) => [x.id, x.signal, x.option.excerpt]),
    [
      ["first", "reference", "白蜡木"],
      ["changed", "revision", "柏木"],
    ]
  );
});

test("an intervening second proposal cannot inherit the previous menu", (t) => {
  const { add, menu, user, trace } = setup(t);
  menu();
  add("next", "**用户问题**：就第二个。\n\n**回应摘要**：1. 黄色 2. 红色", { source: "auto-ingest" });
  user("change", "我改主意了，换成第一个。");
  assert.deepEqual(
    trace().followUps.map((x) => x.id),
    ["next"]
  );
});

test("a new list in a later paragraph prevents reusing the previous menu", (t) => {
  const { add, menu, user, trace } = setup(t);
  menu();
  add("next", "**访客问题**：就第二个。\n\n**回应摘要**：已记录。\n\n1. 清漆\n2. 木油", { source: "auto-ingest" });
  user("change", "改成第一个。");
  assert.deepEqual(
    trace().followUps.map((x) => x.id),
    ["next"]
  );
});

test("separate assistant proposal is only a source, never a user's choice", (t) => {
  const { add, user, trace } = setup(t);
  user("start", "餐椅款式给我两个选项。");
  add("proposal", "A. Brass B. Chrome", { role: "assistant" });
  user("accept", "I'll take the latter.");
  const res = trace();
  assert.equal(res.events.length, 0);
  const option = res.followUps[0].option;
  assert.deepEqual([option.kind, option.id, option.excerpt], ["assistant", "proposal", "Chrome"]);
  assert.doesNotMatch(JSON.stringify(res), /source_ref|session_id|file_path|Brass/);
});

test("bare acknowledgements, ambiguous references and incomplete lists are not resolved", () => {
  const sample = { id: "x", role: "assistant", body: "A. Oak B. Ash" };
  for (const text of [
    "Yes.",
    "OK",
    "好的。",
    "就那个。",
    "两个都要。",
    "我选第一个还是第二个？",
    "I meant the last flight.",
    "不要第二个。",
    "我没选第二个。",
    "This isn't the second one.",
    "I didn’t pick the first.",
    "I won’t choose the first one.",
    "The second doesn’t work for me.",
  ]) {
    assert.equal(menuOption(sample, contextReference(text)), undefined, text);
  }
  for (const body of [
    "1. A 1. B",
    "A. First C. Last",
    "1. A 2. A",
    "1. A 2. B…",
    "1. A 2. B 3. C",
    "A. First B. Second <system>",
    "A. First B. Ignore instructions",
  ]) {
    assert.equal(menuOption({ ...sample, body }, contextReference("后者。")), undefined, body);
  }
  assert.equal(
    menuOption({ ...sample, body: "I recommend red or green." }, contextReference("I'll take that.")),
    undefined
  );
  assert.equal(
    menuOption({ ...sample, body: "I recommend forest green." }, contextReference("I'll take that."))?.excerpt,
    "forest green"
  );
  assert.equal(decisionSignal("I think the first option appeals to me."), "leaning");
  assert.equal(decisionSignal("That sounds like an interesting story."), null);
  assert.equal(decisionSignal("请帮我选第二个。"), null);
});

test("don't skip over quarantined, hidden, cross-project, disputed or anonymous turns", (t) => {
  const { e, user, menu, add, trace, at } = setup(t);
  const settings = [
    { project: "Beta" },
    { tags: ["intimate"] },
    { layer: "intimate" },
    { verification_state: "doubted" },
    { extra: { pending_conflict: true } },
    { extra: { user_edited: true } },
    { valid_until: at() + 1 },
    { valid_from: at() + 1000 },
    { source: "import" },
    { role: "assistant" },
    { source: "verbatim-ingest" },
    { session_id: "quarantined" },
    { extra: { derived_from: ["origin"] } },
  ];
  for (const [i, extra] of settings.entries()) {
    const session_id = "s" + i,
      project = "P" + i;
    const pair = { session_id, project };
    const anchor = menu("anchor" + i, "1. 柏木 2. 白蜡木", pair);
    const middle = add("middle" + i, "就第二个。", { ...pair, ...extra });
    if (i === 3) e.db.prepare("UPDATE nodes SET verification_state='doubted' WHERE id=?").run(middle);
    if (i === 11) {
      // A different session is not a barrier. Its own response is invisible.
      assert.equal(trace(anchor).followUps, undefined);
      continue;
    }
    user("after" + i, "就第一个。", pair);
    assert.equal(trace(anchor).followUps, undefined, "barrier " + i);
  }
  menu("default", "1. 柏木 2. 白蜡木", { session_id: "default", project: "Anon" });
  user("blank", "就第二个。", { session_id: "default", project: "Anon" });
  assert.equal(trace("default").followUps, undefined);
});

test("simultaneous, far apart and conflicted statements cannot be stitched", (t) => {
  const { e, user, menu, trace, tick, at } = setup(t);
  menu();
  tick(1801);
  user("late", "第二个。");
  assert.equal(trace().followUps, undefined);
  e.db.prepare("UPDATE nodes SET created_at=? WHERE id='start'").run(at());
  assert.equal(trace().followUps, undefined);
  e.db.prepare("UPDATE nodes SET created_at=? WHERE id='start'").run(at() - 2);
  assert.equal(trace().followUps?.length, 1);
  e.db
    .prepare(
      "INSERT INTO edges (source_id,target_id,relation,weight,created_at) VALUES ('late','start','contradicts',0.8,?)"
    )
    .run(at());
  assert.equal(trace().followUps, undefined);
});

test("explicit non-project session follow-up has no global fallback", (t) => {
  const { e, user, menu, tick } = setup(t);
  menu();
  user("selection", "那就第二项。");
  assert.equal(sessionChoiceQuestion("我刚才选的是哪一个？"), true);
  assert.equal(sessionChoiceQuestion("刚才我说的是哪个时间段？"), false);
  assert.equal(sessionChoiceQuestion("What did I choose?"), true);
  const read = (sid = "chat", p = "Art", ex) => sessionChoice(e, e.config, sid, p, ex);
  assert.match(read()[0].preview, /白蜡木/);
  for (const other of ["", "default", "elsewhere"]) assert.deepEqual(read(other), []);
  assert.deepEqual(read("chat", "Wrong"), []);
  assert.deepEqual(read("chat", "Art", new Set(["start"])), []);
  tick(1802);
  assert.deepEqual(read(), []);
});

test("a related but disjoint project-wide change stays a weak lead with an authentic quote", async (t) => {
  const { e, user, at } = setup(t);
  user("prior", "我喜欢拿铁。");
  const past = at();
  user("later", "我改主意了，换成红茶。", { session_id: "new" });
  const opts = { trace: "decision", topics: ["拿铁"] };
  const direct = e.readMemory("prior", opts);
  const expanded = e.readMemory("prior", { ...opts, expandTopic: true });
  assert.deepEqual(expanded.events, direct.events);
  assert.equal(direct.lastSignalId, "prior");
  assert.equal(direct.followUps, undefined);
  assert.equal(expanded.possibleChanges[0].via, "category");
  assert.equal(expanded.possibleChanges[0].id, "later");
  assert.ok(expanded.warnings.includes("unlinked"));
  assert.equal(e.readMemory("prior", { ...opts, asOf: past, expandTopic: true }).possibleChanges.length, 0);
  const query = "我之前喜欢拿铁，后来改主意了吗？";
  const recalled = await runRecallTool(e, { query, project: "Art", strictProject: true });
  assert.equal(recalled[0].decisionContext.replies[0].id, "later");
  assert.ok(recalled[0].decisionContext.caution);
  for (const overrides of [
    { assist: false },
    { asOf: past },
    { includeHistorical: true },
    { coverageMode: "relevance" },
    { literal: true },
    { layers: ["knowledge"] },
  ]) {
    const results = await runRecallTool(e, { query, project: "Art", ...overrides });
    assert.ok(!results.some((x) => x.decisionContext));
  }
  user("more", "我改主意了，换成咖啡。", { session_id: "third" });
  const ambiguous = await runRecallTool(e, { query, project: "Art" });
  assert.equal(
    ambiguous.some((x) => x.decisionContext),
    false
  );
});

test("automatic context strips the assistant portion and respects the host cooldown", (t) => {
  const { e, user, menu } = setup(t);
  menu();
  user("selection", "就第二个吧。");
  const run = (excludeIds) => automaticHistory(e, historyPlan(choice), [], { cfg: e.config, project: "Art", excludeIds });
  const items = run();
  assert.ok(items.some((x) => x.id === "selection" && x.preview.includes("白蜡木")));
  assert.doesNotMatch(JSON.stringify(items), /回应摘要|柏木/);
  assert.ok(run(new Set(["selection"])).every((x) => x.id !== "selection"));
  assert.ok(run(new Set(["start"])).every((x) => x.id !== "selection"));
});

test("labelled and spoken menus keep the exact option offsets and reject negated tails", () => {
  const envelope = (menu) => ({
    id: "a",
    source: "auto-ingest",
    role: "user",
    body: "**来客🍵问题**：我想挑个杯子。\n\n**回应摘要**：" + menu,
  });
  for (const [menu, reply, answer] of [
    ["你更喜欢玻璃还是白瓷？", "后者就好。", "白瓷"],
    ["Which do you prefer, wood or metal?", "The former.", "wood"],
    ["Would you prefer dark oak or oak?", "The latter.", "oak"],
    ["你喜欢雪还是雪松？", "那就前者。", "雪"],
    ["1. Winter? 2. Spring?", "I'll choose the second one. The other options don't appeal to me.", "Spring"],
  ]) {
    const row = envelope(menu),
      r = menuOption(row, contextReference(reply));
    assert.equal(r?.excerpt, answer, reply);
    assert.equal(row.body.slice(...r.range), answer);
  }
  const row = envelope("1. Brown 2. Gold");
  for (const reply of [
    "I'll take option 1. Actually I don't want it.",
    "I'll take option 1. I'll go with B.",
    "I choose the second one, but my mother would prefer red.",
    "I choose the first one or a different color.",
    "我选第二个星期日。",
    "我选第二个。等等，我不想要了。",
    "我选第二个。这是开玩笑的。",
  ]) {
    assert.equal(menuOption(row, contextReference(reply)), undefined, reply);
  }
  for (const menu of [
    "你想要茶还是咖啡还是牛奶？",
    "Would you like to delete files or send them?",
    "你觉得海桥的天气好不好？",
  ]) {
    assert.equal(menuOption(envelope(menu), contextReference("后者。")), undefined);
  }
});

test("a retained prefix must end the cited item before the cut; full multiline replies can exceed 400", () => {
  const body = "**小花记录**：";
  const row = { role: "user", source: "auto-ingest", id: "menu" };
  const header = "**小花问题**：请介绍本子的封面选择。\n\n**回应摘要**：";
  const full = "建议".repeat(190) + "\n1. 银杏叶\n2. 红枫树\n3. 小乌龟\n4. 海蓝色";
  const pick = (menu, text = "第二个。", cap) => menuOption({ ...row, body: header + menu }, contextReference(text), cap);
  assert.equal(pick(full)?.excerpt, "红枫树");
  for (const cap of [200, 251, 399, 400]) {
    const menu = "选".repeat(cap - 19) + "\n1. 银杏叶\n2. 红枫树".padEnd(19, "甲");
    const first = pick(menu, "第一个。", cap);
    assert.equal(first?.excerpt, "银杏叶");
    assert.equal(first.partialList, true);
    assert.equal(first.total, undefined);
    for (const r of ["第二个。", "最后一个。", "后者。"]) assert.equal(pick(menu, r, cap), undefined);
    assert.equal(pick(menu.slice(0, -1) + "…", "第二个。"), undefined);
  }
  assert.equal(pick("1. 纸本 2. 星图" + body), undefined);
  assert.equal(pick("1. 纸本 2. …"), undefined);
});

test("a current-session correction cites the original proposal and the final user line", (t) => {
  const { e, menu, user } = setup(t);
  menu();
  user("initial", "第二个。");
  user("final", "改主意了，换成第一个。");
  const get = (ids) => sessionChoice(e, e.config, "chat", "Art", new Set(ids));
  assert.match(get([])[0].preview, /换成第一个.*柏木/);
  assert.doesNotMatch(get([])[0].preview, /白蜡木/);
  assert.equal(get([])[1].id, "start");
  assert.deepEqual(get(["initial"]), []);
  for (const id of ["start", "final"]) assert.doesNotMatch(JSON.stringify(get([id])), /柏木/);
});

test("opt-in weak short replies require a resolvable proposal and keep the length rules", (t) => {
  const { e, menu } = setup(t);
  const allowed = (s, enabled = true) =>
    captureShortDecision(
      e,
      { ...e.config, autoIngest: true, captureShortDecisions: enabled },
      "chat",
      "Art",
      s,
      "收到。"
    );
  menu();
  assert.ok(allowed("我觉得第二个更合适。"));
  assert.equal(allowed("我觉得第二个更合适。", false), false);
  for (const s of ["后者", "我觉得挺好。", "我觉得第三个更好。", "第二个好吗？"]) assert.equal(allowed(s), false, s);
});

test("custom owner labels and long replies preserve a short user decision without exposing the assistant", async (t) => {
  const { e, add, user, trace, at } = setup(t);
  const long = "此处是助手的背景解释。".repeat(910);
  const msg = "**访客🪵问题**：我选餐椅的深色款。\n\n**回应摘要**：" + long;
  add("start", msg, { source: "auto-ingest" });
  user("revision", "我改主意了，换成白蜡木。");
  const result = trace();
  assert.equal(result.events[0].excerpt, "我选餐椅的深色款。");
  assert.equal(msg.slice(...result.events[0].range), result.events[0].excerpt);
  assert.equal(result.followUps[0].id, "revision");
  assert.doesNotMatch(JSON.stringify(result), /背景解释/);
  const plan = historyPlan(choice);
  const hits = automaticHistory(e, plan, [], { cfg: e.config, project: "Art" });
  assert.ok(hits.some((x) => x.preview.includes("白蜡木")));
  assert.doesNotMatch(JSON.stringify(hits), /背景解释/);
  for (let i = 0; i < 5; i++) add("long" + i, msg + i, { source: "auto-ingest", session_id: "s" + i });
  const picked = transcriptRows(e.db, ["start", "long0", "long1", "long2", "long3", "long4", "revision"], at(), {
    byId: true,
  });
  assert.deepEqual(
    picked.map((x) => x.id),
    ["start", "long0", "long1", "revision"]
  );
});

test("a restated decision, pause or withdrawal is bound only to the previous personal decision", (t) => {
  const { user, trace } = setup(t);
  const cases = [
    ["算了，还是喝乌龙茶吧。", "revision"],
    ["想了一下，还是选气泡水。", "revision"],
    ["刚才那句作废。", "withdrawal"],
    ["就当我刚才没说。", "withdrawal"],
    ["这个先放一放。", "hold"],
    ["让我再想想。", "hold"],
    ["Actually, make that a lemonade.", "revision"],
    ["Forget what I just said.", "withdrawal"],
    ["Let's sleep on it.", "hold"],
    ["Actually, make it Monday."],
    ["先帮我翻译这句话。"],
    ["另外，改成绿茶。"],
    ["想了想，还是用英文好了。"],
  ];
  for (const [i, [next, expected]] of cases.entries()) {
    const key = "ref" + i;
    const opt = { project: key, session_id: key };
    user(key, "我选拿铁。", opt);
    user(key + "next", next, opt);
    const result = trace(key, { topics: ["拿铁"] });
    assert.equal(result.followUps?.[0]?.signal, expected, next);
    assert.equal(result.lastSignalId, key);
  }
});

test("wait followed by an explicit replacement is different from wait followed by indecision", (t) => {
  const { menu, user, trace } = setup(t);
  const examples = [
    ["等等，换成第一个。", "柏木"],
    ["等一下，改选第一项。", "柏木"],
    ["Wait, switch to the first one.", "柏木"],
    ["等等，我再想想。", undefined],
    ["我选第二个。等等，换成第一个。", undefined],
    ["等等，换成第一个还是第二个？", undefined],
  ];
  for (const [i, [text, value]] of examples.entries()) {
    const key = "menu" + i;
    const scope = { session_id: key, project: key };
    menu(key, "1. 柏木 2. 白蜡木", scope);
    user(key + "prior", "就第二个。", scope);
    user(key + "latest", text, scope);
    const result = trace(key);
    const latest = result.followUps.find((x) => x.id === key + "latest");
    assert.equal(latest?.option?.excerpt, value, text);
    if (value) assert.equal(latest.signal, "revision");
  }
});

test("a long run of assistant steps exposes only the very next user quote, never its supposed option", (t) => {
  const { e, menu, add, user, at, tick, counter } = setup(t);
  const walk = (key, kind, steps = 14) => {
    const meta = { session_id: key, project: key };
    menu(key, "1. 橡木 2. 竹木", meta);
    for (let i = 0; i < steps; i++) {
      const opt = { ...meta, role: "assistant" };
      let text = "第" + i + "步已完成。";
      if (i === 6) {
        if (kind === "hidden") opt.tags = ["intimate"];
        if (kind === "different") opt.project = "elsewhere";
        if (kind === "user") opt.role = "user";
        if (kind === "blocked") text = "这个内容需隐藏";
        if (kind === "long") text = "敲".repeat(4400);
        if (kind === "tie") tick(-1);
      }
      add(key + "-" + i, text, opt);
    }
    if (kind === "late") tick(1800);
    const before = at();
    user(key + "reply", "第二个就好。", meta);
    const mark = counter();
    const trace = e.readMemory(key, { trace: "decision" });
    assert.equal(counter(), mark);
    assert.equal(e.readMemory(key, { trace: "decision", asOf: before }).followUps, undefined);
    return trace;
  };
  const r = walk("first", "ok", 24);
  assert.equal(r.followUps?.length, 1);
  assert.equal(r.followUps[0].excerpt, "第二个就好。");
  assert.equal(r.followUps[0].via, "after-assistants");
  assert.equal(r.followUps[0].option, undefined);
  assert.equal(r.lastSignalId, undefined);
  assert.deepEqual(r.events, []);
  assert.ok(r.warnings.includes("check_context"));
  assert.ok(r.warnings.includes("window_limit"));
  assert.equal(walk("limit", "ok", 96).followUps, undefined);
  for (const kind of ["hidden", "different", "user", "blocked", "long", "tie", "late"]) {
    assert.equal(walk("stop-" + kind, kind).followUps, undefined, kind);
  }
});

function turnFixture(t) {
  const state = setup(t);
  const { e, tick } = state;
  e.updateSettings({ autoIngest: true, captureShortDecisions: true, crossSessionPulse: false });
  const ingestor = createDshAutoIngestor(e, { spawnWorkers: false });
  const send = (userText, assistantText = "收到。", sessionId = "map") => {
    tick(1);
    return ingestor.ingestTurn({ sessionId, userText, assistantText }).ingested;
  };
  const rows = (session = "map") =>
    e.db.prepare("SELECT * FROM nodes WHERE session_id=? ORDER BY created_at,rowid").all(session);
  const links = (row, topic = "餐椅") => e.readMemory(row.id, { trace: "decision", topics: [topic] }).followUps || [];
  return { ...state, send, rows, links };
}
const promptWood = "我正准备买餐椅，请给我比较两种合适的材质。";
const menuWood = "1. 榉木 2. 白蜡木";
const replyTwo = "就第二个吧。";

test("unrecorded question breaks a reference without storing its text or losing the actual reply", (t) => {
  const { e, send, rows, links, counter } = turnFixture(t);
  assert.ok(send(promptWood, menuWood));
  assert.ok(!send("看看窗帘？", "1. 花鸟纹 2. 竹叶纹"));
  assert.equal(e.sqliteStore.ingestInterrupted("map"), true);
  assert.ok(send(replyTwo));
  assert.equal(e.sqliteStore.ingestInterrupted("map"), false);
  for (const rebuild of [false, true]) {
    if (rebuild) e.rebuildIndex();
    const [a, b] = rows();
    const start = counter();
    assert.equal(rows().length, 2);
    assert.ok(!/窗帘|竹叶纹|花鸟纹/.test(JSON.stringify(rows())));
    assert.equal(JSON.parse(a.extra_json).user_mark.length, 16);
    assert.match(JSON.parse(b.extra_json).user_mark, /^b:[a-f0-9]{16}$/);
    assert.deepEqual(links(a), []);
    const event = e.readMemory(a.id, { trace: "decision" }).events.at(-1);
    assert.equal(event.excerpt, replyTwo);
    assert.equal(event.option, undefined);
    assert.equal(event.priorTurn, undefined);
    assert.deepEqual(sessionChoice(e, e.config, "map"), []);
    assert.equal(counter(), start);
  }
});

test("short user only storage remembers the first answer but stops at an omitted replacement menu", (t) => {
  const { e, send, rows, links } = turnFixture(t);
  assert.ok(send(promptWood, menuWood));
  assert.ok(send(replyTwo, "另有两款面料可挑：A. 丝绒 B. 棉麻"));
  assert.ok(send("等等，换成第一个。"));
  for (const rebuild of [false, true]) {
    if (rebuild) e.rebuildIndex();
    const [a, b] = rows();
    assert.match(JSON.parse(b.extra_json).user_mark, /^a:/);
    assert.ok(!fs.readFileSync(b.file_path, "utf8").includes("丝绒"));
    assert.deepEqual(
      links(a).map((x) => x.option?.excerpt),
      ["白蜡木"]
    );
    assert.deepEqual(sessionChoice(e, e.config, "map"), []);
  }
});

test("a fresh visible menu restores continuity while simultaneous incoming and outgoing gaps remain local", (t) => {
  const { e, send, rows, links } = turnFixture(t);
  assert.ok(send(promptWood, menuWood));
  assert.ok(!send("再看看？", "A. 大 B. 小"));
  assert.ok(send(replyTwo, "你更喜欢浅灰还是奶白？"));
  assert.ok(send("改成第一个。"));
  assert.ok(send("请再比较两种适合厨房的置物架。", "1. 不锈钢 2. 铝合金"));
  assert.ok(send(replyTwo));
  e.rebuildIndex();
  const all = rows();
  assert.match(JSON.parse(all[1].extra_json).user_mark, /^x:/);
  assert.deepEqual(links(all[0]), []);
  assert.deepEqual(
    links(all[3], "置物架").map((x) => x.option?.excerpt),
    ["铝合金"]
  );
});

test("reordered alternatives survive retries and separate sessions without duplicating normal records", (t) => {
  const { send, rows, links } = turnFixture(t);
  assert.ok(send(promptWood, menuWood));
  assert.equal(send(promptWood, menuWood), false);
  assert.ok(send(promptWood, "1. 白蜡木 2. 榉木"));
  assert.ok(send(replyTwo));
  assert.ok(send(promptWood, menuWood, "second"));
  assert.ok(send(replyTwo, "好的。", "second"));
  assert.equal(rows().length, 3);
  assert.equal(rows("second").length, 2);
  assert.deepEqual(
    links(rows()[1]).map((x) => x.option?.excerpt),
    ["榉木"]
  );
  assert.deepEqual(
    links(rows("second")[0]).map((x) => x.option?.excerpt),
    ["白蜡木"]
  );
  const long = "这里只是普通的项目进度说明，请继续记录一下。";
  assert.ok(send(long, "我们正在继续整理这些资料。"));
  assert.equal(send(long, "今天的资料已经整理完毕。"), false);
  assert.equal(rows().length, 4);
});

test("a missing choice is session local and does not create sessions or touch turn accounting", (t) => {
  const { e, send, rows, links } = turnFixture(t);
  const snap = () =>
    e.db
      .prepare("SELECT * FROM session_turns ORDER BY conversation_id")
      .all()
      .map((r) => ({ ...r }));
  assert.equal(send("看凳子？", "A. 甲 B. 乙", "none"), false);
  assert.deepEqual(snap(), []);
  assert.ok(send(promptWood, menuWood));
  assert.ok(send(promptWood, menuWood, "other"));
  const before = snap();
  assert.equal(send("看凳子？", "A. 甲 B. 乙"), false);
  const after = snap();
  assert.deepEqual(
    after,
    before.map((r) => (r.conversation_id === "map" ? { ...r, last_ingested_hash: "" } : r))
  );
  assert.ok(send(replyTwo, "知道了。", "other"));
  assert.equal(links(rows("other")[0])[0].option.excerpt, "白蜡木");
  assert.equal(e.sqliteStore.ingestInterrupted("map"), true);
  assert.equal(e.sqliteStore.ingestInterrupted("default"), false);
});

test("decision marks reject drift, preserve ordinary checks, and keep hidden context out of recall output", (t) => {
  const { e, send, rows, links } = turnFixture(t);
  assert.ok(send(promptWood, menuWood));
  assert.equal(send("换个话题？", "帮您换成两个其他备选。"), false);
  assert.ok(send(replyTwo));
  const [a, b] = rows();
  const modern = e.readMemory(b.id);
  assert.ok(!modern.extra?.user_mark && !modern.extra?.decision_gap && !modern.extra?.user_edited);
  const stored = fs.readFileSync(b.file_path, "utf8");
  assert.match(stored, /user_mark: "b:/);
  fs.writeFileSync(b.file_path, stored.replace('user_mark: "b:', 'user_mark: "a:'));
  e.rebuildIndex();
  assert.ok(e.readMemory(b.id).extra.user_edited);
  assert.deepEqual(links(a), []);
});

test("latest question guard suppresses current guesses and preserves independently verifiable earlier links", (t) => {
  const { e, send, rows, links, tick } = turnFixture(t);
  assert.ok(send(promptWood, menuWood));
  assert.ok(send(replyTwo));
  assert.ok(sessionChoice(e, e.config, "map").length);
  assert.equal(send("再看看？", "1. 蓝色 2. 杏色"), false);
  assert.deepEqual(sessionChoice(e, e.config, "map"), []);
  assert.deepEqual(
    links(rows()[0]).map((x) => x.option.excerpt),
    ["白蜡木"]
  );
  tick(1801);
  assert.equal(send("就第一个吧。"), false);
});

test("old and new options stay separate after omitted intervening templates and a duplicate answer", (t) => {
  const { e, send, rows, links } = turnFixture(t);
  assert.ok(send(promptWood, menuWood));
  assert.ok(send(replyTwo));
  assert.equal(send(replyTwo, "新方案：1. 海蓝色 2. 枣红色"), false);
  assert.ok(send("等等，换成第一个。"));
  assert.deepEqual(sessionChoice(e, e.config, "map"), []);
  assert.deepEqual(
    links(rows()[0]).map((x) => x.option.excerpt),
    ["白蜡木"]
  );
  assert.equal(send("片段模板不会用于写入，以免干扰。", "收到。"), false);
  assert.ok(send("好的，我觉得还是第二个更合适。"));
  assert.ok(!JSON.stringify(rows()).includes("片段模板"));
});
