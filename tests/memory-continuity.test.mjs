import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDshLanxiRuntime } from "../dsh/index.js";
import { continuationQuote, openingIntent, openingQuote } from "../lib/turn-continuation.mjs";
import { objectClue } from "../lib/object-evidence.mjs";
import { historyPlan } from "../lib/recall-history.mjs";
import { boundedTurns } from "../lib/decision-thread.mjs";
import { validTurnTime } from "../lib/recall-visibility.mjs";
import { workRequest, earlierWork } from "../lib/work-history.mjs";
import { accountMatch, accountRequest } from "../lib/account-clues.mjs";

function lab(t, settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-continuity-"));
  const rt = createDshLanxiRuntime({ dataDir: dir, autoOpenBrowser: false, spawnWorkers: false, kvSafeRecall: true });
  const e = rt.engine,
    real = Date.now;
  let now = 1780000000;
  const tick = (by = 1) => (now += by);
  Date.now = () => now * 1000;
  t.after(async () => {
    Date.now = real;
    await rt.dispose();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  e.updateSettings({
    autoRecall: true,
    autoIngest: true,
    crossSessionPulse: false,
    captureShortContext: true,
    autoOrganize: false,
    autoKnowledgeAudit: false,
    turnReminderInterval: 0,
    ...settings,
  });
  const post = (id, text, age = 0, extra = {}, opts = {}) => {
    tick();
    const result = e.writeMemory({
      id,
      layer: "episodic",
      source: "auto-ingest",
      role: "user",
      session_id: "archive-" + id,
      content: "**用户问题**：" + text + "\n\n**回应摘要**：助手写下的其他推测。",
      importance: 0.5,
      detectConflicts: false,
      extra: { turn_times: { user: now - age * 86400, user_host: true }, ...extra },
      ...opts,
    });
    assert.equal(result.id, id);
    return id;
  };
  const ask = async (query, sessionId = "live") => {
    const assembly = { sections: [], contexts: [] };
    await rt.autoRecallHook({ message: { content: query }, assembly }, { sessionId });
    return assembly.sections.map((s) => s.text).join("\n");
  };
  const search = async (query, options = {}) =>
    (
      await e.recallHybrid({
        query,
        limit: 8,
        touch: false,
        strictProject: true,
        project: "",
        includeEvidence: true,
        detailLevel: "l0",
        ...options,
      })
    ).memories;
  const save = (text, sid = "live") => {
    tick();
    assert.ok(rt.autoIngestor.ingestTurn({ sessionId: sid, userText: text, assistantText: "我在听。" }).ingested);
    tick();
    return rt.autoIngestor.getCompleted(sid);
  };
  const next = (query, o = {}) =>
    continuationQuote(e, e.loadConfig(), {
      query,
      session: "live",
      previous: rt.autoIngestor.getCompleted("live"),
      ...o,
    });
  const open = (query, options = {}) =>
    openingQuote(e, e.loadConfig(), { query, session: "live", intent: openingIntent(query), ...options });
  const changes = () => e.db.prepare("SELECT total_changes() AS n").get().n;
  return { e, post, tick, save, open, next, ask, search, changes };
}
const history = "我那台XR-63 Pro相机这些年有哪些变化？";
const body = "我的XR-63 Pro相机刚修好了快门。";
const current = "今天我把那台XR63 Pro照相机从柜子里找出来了。";
const camera = "它对焦突然变慢了。";
const ids = (list) => list.map((x) => x.id);

test("Host clocks order genuinely matching models across years. Edits, projects, siblings and summaries stay out", async (t) => {
  const { e, post, search, ask, changes } = lab(t);
  post("last", body, 4);
  post("event", "我的相机型号是XR63 Pro，后来换过镜头。", 1350);
  post("sibling", "我的XR63 Pro Max相机最近换过镜头。", 30);
  post("older", "我那台XR63相机只装了一个老镜头。", 3);
  post("forged", body + "昨日。", 6, { turn_times: { user: "not-a-clock" } });
  post("outside", body + "三月。", 5, { project: "different" });
  post("edited", body + "四月。", 8, { user_edited: true });
  post("first", "我的照相机 XR63 PRO 最初用的是肩带。", 4750);
  const before = changes(),
    rows = await search(history);
  assert.deepEqual(ids(rows), ["first", "event", "last"]);
  assert.deepEqual(ids(await search(history, { limit: 2 })), ["first", "last"]);
  assert.deepEqual(ids(await search(history, { limit: 1 })), ["last"]);
  for (const r of rows) {
    assert.equal(r.recallHint.via, "topic-history");
    assert.equal(r.previewRole, "user");
    const raw = e.db.prepare("SELECT body FROM nodes WHERE id=?").get(r.id).body;
    assert.equal(raw.slice(...r.previewRange), r.preview);
  }
  assert.equal(changes(), before);
  const injected = await ask(history);
  assert.match(injected, /特征相符/);
  assert.doesNotMatch(injected, /助手写下|Max|forged|edited|outside/u);
});

test("A common category does not push a distinctive model off the bounded posting list", async (t) => {
  const { post, search } = lab(t);
  post("first", "我的XR63Pro相机当初带着防尘盖。", 3700);
  for (let i = 0; i < 135; i++) post("junk" + i, "我昨天看了相机展的第" + i + "张海报。", 80);
  post("last", body, 12);
  assert.deepEqual(ids(await search(history)), ["first", "last"]);
});

test("Model suffixes and punctuation never silently drop to a shorter number", () => {
  const key = (text) => {
    const c = objectClue(text);
    return !c?.invalid && c?.key;
  };
  const n = key(body);
  assert.equal(n, key("我的相机型号是XR63 PRO，曾经掉进水里。"));
  for (const other of [
    "XR-63",
    "XR-630 Pro",
    "XR-63 Max",
    "XR-63 Pro Max",
    "XR-63 Pro+",
    "XR-63 Pro.2",
    "XR-63 Pro/XL",
    "XR-63 Pro升级版",
  ])
    assert.notEqual(key("我的相机" + other + "最近送修了。"), n, other);
});

test("Host time can be absent, seconds, milliseconds or ISO, never invalid or after observation", () => {
  const valid = (user) =>
    validTurnTime({ created_at: 1780000000, source: "auto-ingest", role: "user", extra: { turn_times: { user } } });
  for (const t of [undefined, 1779000000, 1779000000000, new Date(1779000000000).toISOString()]) assert.ok(valid(t));
  for (const t of [0, -1, 1780000001, "", "2021-07-20", "unknown"]) assert.ok(!valid(t));
});

test("An adjacent marked object can quote an older variant. A subsequent sale to another owner breaks the link", (t) => {
  const { e, post, save, next, tick, changes } = lab(t);
  post("old", body, 3000);
  post("other", "我的XR63 Max照相机上个星期修好了。", 5);
  save(current);
  const before = changes();
  assert.equal(next(camera)?.id, "old");
  assert.equal(next(camera)?.preview, body);
  assert.equal(next("它旁边那台相机怎么不能对焦了。"), undefined);
  assert.equal(changes(), before);
  post("sold", "我把那台XR63 Pro相机卖给朋友了。", 10);
  tick(80);
  save(current + "嗯。");
  assert.equal(next(camera), undefined);
  e.db.exec("UPDATE nodes SET lifecycle_state='archived' WHERE id='old'");
  assert.equal(next(camera), undefined);
});

test("A same-second competing model narrative cannot establish relative order", async (t) => {
  const { post, open, tick, search } = lab(t);
  const stamp = { turn_times: { user: 1700000000, user_host: true } };
  post("a", body, 0, stamp);
  post("b", "我的XR63 Pro照相机昨天更换过机身。", 0, stamp);
  tick();
  assert.equal(open(current), undefined);
  assert.deepEqual(ids(await search(history)), []);
});

test("A later repair can be part of a marked object, a duplicate purchase cannot", async (t) => {
  const { post, search } = lab(t);
  const q = "我那个带有山茶贴纸的行李箱这些年有哪些变化？";
  post("old", "我的旅行箱上面贴有一张山茶贴纸。", 4100);
  post("fixed", "我的带有山茶贴纸的拉杆箱后来换了两个轮子。", 200);
  post("similar", "我的贴有山茶花贴纸的行李箱又换了拉链。", 80);
  assert.deepEqual(ids(await search(q)), ["old", "fixed"]);
  post("another", "我又买了一个贴有山茶贴纸的行李箱。", 6);
  assert.deepEqual(ids(await search(q)), []);
});

const notebook = "今天我把自己的笔电整理完了。";
const oldNotebook = "我的笔记本电脑是毕业时买的。";
test("A tentative DSH opening stays out of the KV cache and revalidates its source on every call", async (t) => {
  const { e, post, ask, tick, changes } = lab(t);
  post("mine", oldNotebook, 2100);
  post("foreign", "我朋友的笔电也是毕业时买的。", 400);
  tick(3600);
  const initial = changes();
  const one = await ask(notebook);
  assert.match(one, /同类线索/);
  assert.match(one, /毕业时买的/);
  assert.doesNotMatch(one, /其他推测|朋友/u);
  assert.equal(await ask(notebook), one);
  assert.doesNotMatch(await ask("我正想去看星星。"), /毕业时买的/u);
  assert.equal(changes(), initial);
  for (const set of [
    "verification_state='doubted'",
    "valid_until=1700000000",
    "superseded_by='later'",
    "lifecycle_state='archived'",
  ]) {
    e.db.exec("UPDATE nodes SET " + set + " WHERE id='mine'");
    assert.doesNotMatch(await ask(notebook), /毕业时买的/u);
    e.db.exec(
      "UPDATE nodes SET verification_state='unverified',valid_until=NULL,superseded_by=NULL,lifecycle_state='active' WHERE id='mine'"
    );
    assert.equal(await ask(notebook), one);
  }
  e.db.exec("UPDATE nodes SET body='**用户记录**：我准备去听课程。' WHERE id='mine'");
  assert.doesNotMatch(await ask(notebook), /毕业时买的/u);
});

test("A marked opening uses the visible complete source. A transfer or a competing owner is not a match", (t) => {
  const { post, open, tick } = lab(t);
  post("match", body, 8);
  post("bad", body + "今天。", 2, { turn_times: { user: 1900000000 } });
  post("seen", "我爷爷的XR63 Pro相机一直在书架上。", 1);
  tick();
  assert.equal(open(current)?.id, "match");
  assert.equal(open("我把同事的XR63 Pro相机拿出来了。"), undefined);
  post("sale", "我将那台XR63 Pro照相机转让给同学了。", 1);
  tick();
  assert.equal(open(current), undefined);
});

test("Ask about another person, a new purchase or an insufficiently clear alternative and the opening abstains", (t) => {
  const { post, open, tick } = lab(t);
  post("mine", oldNotebook, 700);
  tick();
  assert.equal(open(notebook)?.id, "mine");
  for (const text of [
    "我昨天刚买了一台笔电。",
    "今天我把室友的笔电搬回来了。",
    "今天刚借了一台笔电。",
    "我把我的两台笔电都整理好啦。",
  ])
    assert.equal(open(text), undefined, text);
  post("second", "我家那台笔记本电脑上周换了键盘。");
  assert.equal(open(notebook), undefined);
  tick(3);
  assert.equal(open(notebook), undefined);
});

test("A saturated index cannot prove uniqueness. Do not scan past either budget", (t) => {
  const { e, post, tick, open } = lab(t);
  post("ledger", oldNotebook, 2);
  for (let i = 1; i <= 24; i++) post("r" + i, "我看到笔电维修的广告编号是" + i + "。");
  const at = tick();
  assert.equal(boundedTurns(e.db, ["笔电", "笔记本电脑"], { at }), undefined);
  assert.equal(open(notebook), undefined);
  assert.equal(boundedTurns(e.db, ["笔电", "笔记本电脑"], { at, limit: 32 }).length, 25);
  assert.equal(boundedTurns(e.db, ["笔电", "a*"], { at }), undefined);
  for (let i = 25; i <= 128; i++) post("r" + i, "我看到笔电维修的广告编号是" + i + "。");
  e.db.exec("UPDATE nodes SET lifecycle_state='archived' WHERE id<>'ledger'");
  assert.equal(boundedTurns(e.db, ["笔电", "笔记本电脑"], { at: tick() }), undefined);
});

const bank = "周末又要去水库那边甩竿了。";
const nextStep = "这回一定备足红虫。";
const report = "我初学垂钓时，连浮漂都看不懂。";
test("Disjoint character sets need two adjacent activity cues and one first-person account", async (t) => {
  const { e, post, save, open, next, ask, tick, changes } = lab(t);
  const han = new Set(report.match(/[\u3400-\u9fff]/gu));
  assert.ok([...(bank + nextStep)].every((c) => !han.has(c)));
  post("old", report, 3160);
  post("other", "我朋友钓鱼时把水壶弄丢了。", 6);
  post("near", "我上次在河边散步时掉了一只鞋。", 5);
  post("elsewhere", "我上次钓鱼时带了红虫。", 1, { project: "other" });
  tick(3600);
  assert.equal(open(bank), undefined);
  assert.doesNotMatch(await ask(bank), /连浮漂/);
  const p = save(bank);
  const before = changes(),
    a = next(nextStep);
  assert.equal(a?.id, "old");
  assert.equal(a.preview, report);
  assert.match(a.title, /指代未确认/);
  assert.equal(next(nextStep, { previous: { ...p, id: "replaced" } }), undefined);
  assert.equal(next(nextStep, { previous: { ...p, hash: "different" } }), undefined);
  for (const x of [
    "这次得把帐篷收好。",
    "这次要给别人买红虫。",
    "这次我得给哥哥带红虫。",
    "红虫要准备几条？",
    "这次又要开始复习了。",
  ])
    assert.equal(next(x), undefined, x);
  assert.equal(changes(), before);
  const v = await ask(nextStep);
  assert.match(v, /连浮漂/);
  assert.doesNotMatch(v, /助手写下|朋友|带了红虫/);
  e.db.exec("UPDATE nodes SET verification_state='doubted' WHERE id='old'");
  assert.equal(next(nextStep), undefined);
  e.db.exec("UPDATE nodes SET verification_state='unverified' WHERE id='old'");
  assert.equal(next(nextStep)?.id, "old");
  tick(601);
  assert.equal(next(nextStep), undefined);
});

test("A lead about another person, a topic change, or a second live memory blocks tentative continuity", (t) => {
  const { post, save, next } = lab(t);
  post("old", report, 365);
  for (const first of [
    "我哥周末又要去水库甩竿了。",
    "她又想趁假期去河边甩竿了。",
    "我爷爷又想去江边打窝了。",
    "我听说他们下周要重新去水库甩竿。",
  ]) {
    save(first);
    assert.equal(next(nextStep), undefined, first);
  }
  save(bank);
  assert.equal(next(nextStep)?.id, "old");
  save("这时候窗户外面已经飘起大雪。");
  assert.equal(next(nextStep), undefined);
  post("second", "我上次钓鱼忘记带鱼桶。", 6);
  save(bank);
  assert.equal(next(nextStep), undefined);
});

test("Illustrations, plans, negations and spectators do not establish first-person experience", (t) => {
  const { e, post, save, next } = lab(t);
  save(bank);
  const examples = [
    "我以前拍过垂钓比赛的照片。",
    "我曾经想学钓鱼。",
    "我昨天看过垂钓直播。",
    "我从没钓鱼。",
    "假如我以前学过垂钓就好了。",
    "我上次在钓鱼节目里见过你。",
    "我小时候看爷爷钓鱼。",
    "我喜欢垂钓主题的明信片。",
  ];
  for (const [i, text] of examples.entries()) {
    post("example" + i, text, 10);
    save(bank + "嗯".repeat(i + 1));
    assert.equal(next(nextStep), undefined, text);
    e.db.exec("UPDATE nodes SET lifecycle_state='archived' WHERE id='example" + i + "'");
  }
});

test("Inactive and malformed dates cannot supply an implicit association or an opening", (t) => {
  const { post, save, next } = lab(t);
  post("bad", report, 2, { turn_times: { user: 1900000000 } });
  post("stale", "我上次钓鱼忘了带走鱼护。", 30, {}, { valid_until: 1700000000 });
  post("invalid", "我以前常常去钓鱼。", 18, { turn_times: { user: "last month" } });
  save(bank);
  assert.equal(next(nextStep), undefined);
});

test("Disabled capture, hidden sessions, extra-long input and high confidence thresholds are respected", async (t) => {
  const { post, open, ask, tick, e } = lab(t, { autoRecallMinScore: 0.92 });
  post("note", oldNotebook, 8);
  tick();
  assert.equal(open(notebook)?.id, "note");
  assert.doesNotMatch(await ask(notebook), /同类线索/);
  assert.equal(open(notebook, { session: "default" }), undefined);
  assert.equal(open(notebook, { project: "different" }), undefined);
  assert.equal(openingIntent(notebook.repeat(6)), undefined);
  e.updateSettings({ autoIngest: false });
  assert.equal(open(notebook), undefined);
});

test("A manual gap can only fill a low slot with an exact user span and never when assist is off", async (t) => {
  const { e, post, tick, search } = lab(t);
  const q = "我最近买过什么厨房电器？",
    event = "我上周买了台微波炉，还附送一只烤盘。";
  post("target", event, 80);
  post("relative", "我姐姐买了台微波炉送给妈妈。", 8);
  post("next", "我准备买个新烤箱。", 1);
  post("elsewhere", "我昨天入手了一台新烤箱。", 1, { project: "other" });
  post("hidden", "我昨天买了一个新烤箱。", 1, { user_edited: true });
  post("future", "我上周买了台新烤箱。", 1, { turn_times: { user: 1900000000 } });
  post("echo", "我想问下公交班次。", 1, {}, { content: "**用户问题**：我正在问路。\n\n**回应摘要**：" + event });
  for (let i = 0; i < 12; i++) post("filler" + i, "我想看看厨房电器的导购信息。" + i + " " + q);
  tick();
  const added = (rows) => rows.filter((r) => r.recallHint?.basis === "user-action");
  const result = await search(q),
    probes = added(result);
  assert.equal(result.length, 8);
  assert.deepEqual(ids(probes), ["target"]);
  assert.ok(result.indexOf(probes[0]) >= 2);
  assert.ok(probes[0].recallHint.caution);
  const raw = e.db.prepare("SELECT body FROM nodes WHERE id='target'").get().body;
  assert.equal(raw.slice(...(probes[0].previewRange || probes[0].userRange)), event);
  assert.deepEqual(added(await search(q, { assist: false })), []);
  assert.deepEqual(added(await search(q, { limit: 4 })), []);
  e.db.exec("UPDATE nodes SET lifecycle_state='archived' WHERE id='target'");
  assert.deepEqual(added(await search(q)), []);
});

test("Event words in the wrong action, actor, medium or time do not pass a gap check", () => {
  const fixtures = [
    [
      "What family events have I attended?",
      "I attended my brother's graduation and started thinking about how I might move back home.",
      "My brother told me that I attended my brother's graduation.",
      "I almost attended my brother's graduation.",
    ],
    [
      "我奶奶今年几岁？",
      "我奶奶今天已经七十岁了。",
      "我外婆今年八十岁。",
      "我同学的奶奶今年七十岁。",
      "我奶奶说她的姐姐八十岁了。",
    ],
    [
      "我最近买过什么厨房电器？",
      "我昨天买了台新微波炉。",
      "我妹妹买了台新微波炉。",
      "我想买台洗碗机。",
      "我昨天买了微波炉清洁剂。",
      "我昨天买了烤箱的隔热垫。",
    ],
    [
      "我去过哪几家博物馆？",
      "我昨天去过省博物馆看玉器展。",
      "我在博物馆门口等了一天。",
      "我哥哥去美术馆看展了。",
      "我昨天去了博物馆对面的展厅。",
    ],
    [
      "Which museums did I go to with a friend?",
      "I visited a museum with a friend last year.",
      "I visited a museum with my father.",
      "I went to a friend's house next to the museum.",
      "I walked past a museum with a friend.",
    ],
    [
      "Which streaming service did I use for music?",
      "I listened to jazz on NightCloud.",
      "I listened to the radio on Tuesday.",
      "I listened to music on my way home.",
      "I listened to music on CD.",
      "My grandfather was listening to music on NightCloud.",
    ],
    [
      "How old is my grandma?",
      "My grandma turned 79 last month.",
      "My grandfather is 84.",
      "My grandma is 30 minutes away.",
      "I wish my grandma was 50.",
    ],
    [
      "What time do I usually wake up on Saturday?",
      "I usually wake up at 7:20 on Saturdays.",
      "I wake up at 7:30 on Mondays.",
      "I'm thinking about how I wake up at 8:30 on Saturdays.",
    ],
    [
      "What kitchen appliances did I buy?",
      "I bought a blender last Thursday.",
      "I bought an oven mitt.",
      "I bought a filter for my kettle.",
      "I bought a new oven rack.",
    ],
    [
      "Which concerts did I attend?",
      "I attended an outdoor concert last month.",
      "I watched a video of a concert yesterday.",
      "I saw a concert poster on a wall.",
      "I watched a live broadcast yesterday.",
    ],
    [
      "How many exercise classes do I take each week?",
      "I attend a yoga class every Tuesday.",
      "My wife takes a yoga class every Monday.",
      "I plan to attend a yoga class every week.",
    ],
  ];
  const mistakes = [];
  for (const [q, yes, ...no] of fixtures) {
    const task = accountRequest(q);
    assert.ok(task, q);
    if (!accountMatch(task, yes)) mistakes.push("missed " + yes);
    for (const t of no) if (accountMatch(task, t)) mistakes.push("accepted " + t);
  }
  assert.deepEqual(mistakes, []);
});

test("Completion of a named work may corroborate an earlier start but does not identify a different work", () => {
  const q = "我上周读完的是哪本书？";
  const one = { text: "我终于读完了《蓝色小山谷》。", at: 1720000000 };
  const task = workRequest(q, [one]);
  assert.equal(task?.contextOnly, true);
  assert.ok(earlierWork(task, "我开始读《蓝色小山谷》。"));
  for (const t of [
    "我开始读《蓝色小山谷》的影评。",
    "我准备开始读《蓝色小山谷》。",
    "我开始听《蓝色小山谷》。",
    "我开始读《蓝色小山谷续集》。",
    "我开始玩《蓝色小山谷》。",
  ])
    assert.equal(earlierWork(task, t), undefined, t);
  assert.equal(workRequest("我什么时候读完《另一条小河》这本书？", [one]), undefined);
  assert.equal(workRequest(q, [one, { text: "我读完了《遥远的天空》。", at: 1723000000 }]), undefined);
  assert.equal(workRequest(q, [{ text: "我听完了《蓝色小山谷》。", at: 1720000000 }]), undefined);
  const en = workRequest("Which novel did I finish last week?", [
    { text: 'I finished reading "Small Lantern" by Alice Parker.', at: 100 },
  ]);
  assert.ok(earlierWork(en, 'I started reading "Small Lantern" by Alice Parker.'));
  assert.equal(earlierWork(en, 'I started reading "Small Lantern" by Jean Parker.'), undefined);
  assert.equal(earlierWork(en, 'I started watching "Small Lantern" by Alice Parker.'), undefined);
});

test("Plans, future requests and questions about the assistant or others never request new manual actions", () => {
  for (const query of [
    "我下个月计划买什么厨房电器？",
    "你说我该买什么厨房电器？",
    "我同事去了哪些博物馆？",
    "What kitchen appliances should I buy?",
    "How many flights did my sister take?",
    "Which museum did you visit?",
    "我最喜欢什么厨房电器？",
    "我去过的博物馆里门票多少钱？",
    "What is my favorite streaming service?",
    "Which kitchen appliance did my best friend buy?",
    "Which kitchen appliance did I repair last week?",
    "When will I arrive at work?",
  ])
    assert.equal(accountRequest(query), undefined, query);
});

test("A fixed anchor keeps its exact bytes. Only spare slots can carry a rechecked one-turn suffix", async (t) => {
  const { post, e, tick, ask, save } = lab(t, { recallWindow: 3 });
  e.writeMemory({
    id: "fixed",
    layer: "anchor",
    content: "固定约定要保持原来的字节。",
    importance: 0.96,
    detectConflicts: false,
  });
  post("computer", oldNotebook, 1600);
  post("past", report, 1330);
  tick(7200);
  const normal = await ask("今晚天上有星星吗。");
  assert.match(normal, /#fixed/);
  assert.doesNotMatch(normal, /毕业时|垂钓/);
  const intro = await ask(notebook);
  assert.ok(intro.startsWith(normal + "\n"));
  assert.match(intro, /毕业时买的/);
  assert.equal(await ask("先泡一杯红茶。"), normal);
  e.db.exec("UPDATE nodes SET verification_state='doubted' WHERE id='computer'");
  assert.equal(await ask(notebook), normal);
  save(bank);
  const second = await ask(nextStep);
  assert.ok(second.startsWith(normal + "\n"));
  assert.match(second, /连浮漂/);
  e.db.exec("UPDATE nodes SET lifecycle_state='archived' WHERE id='past'");
  assert.equal(await ask(nextStep), normal);
});

test("An anchor fully consuming the item budget cannot be displaced by a first-turn guess", async (t) => {
  const { post, e, tick, ask } = lab(t, { recallWindow: 1 });
  e.writeMemory({ id: "fixed", layer: "anchor", content: "原来的固定约定。", importance: 0.96, detectConflicts: false });
  post("computer", oldNotebook, 700);
  tick(3000);
  const text = await ask(notebook);
  assert.match(text, /#fixed/);
  assert.doesNotMatch(text, /毕业时买的/);
});

const visit = "我这周末又要去小时候放暑假的地方了。";
const weather = "那里怎么还是这么热。";
const clue = "我小时候放暑假的地方就是外婆家。";
const past = "我从小在外婆家的稻田里捉过青蛙。";

test("A user-supplied place description can connect two distinct original statements without writing a new association", async (t) => {
  const { post, save, open, next, ask, changes, e, tick } = lab(t);
  post("old", past, 3300);
  tick();
  assert.equal(open(visit), undefined);
  post("binding", clue, 900);
  tick();
  assert.equal(open(visit)?.preview, clue);
  const intro = await ask(visit);
  assert.match(intro, /就是外婆家/);
  assert.doesNotMatch(intro, /青蛙/);
  save(visit);
  const before = changes();
  const first = next(weather);
  assert.equal(first?.id, "old");
  assert.equal(first.preview, past);
  assert.equal(first.basisQuote?.id, "binding");
  assert.equal(first.basisQuote.preview, clue);
  assert.equal(next(weather, { excludeIds: new Set(["binding"]) })?.basisQuote, undefined);
  assert.equal(next(weather, { excludeIds: new Set(["old"]) }), undefined);
  assert.equal(next("那里现在新开了一家书店。"), undefined);
  const text = await ask(weather);
  assert.match(text, /#binding.*\n.*#old/u);
  assert.doesNotMatch(text, /其他推测/);
  assert.equal(changes(), before);
  e.db.exec("UPDATE nodes SET verification_state='doubted' WHERE id='binding'");
  assert.equal(next(weather), undefined);
  e.db.exec("UPDATE nodes SET verification_state='unverified' WHERE id='binding'");
  assert.equal(next(weather)?.id, "old");
  e.db.exec("UPDATE nodes SET lifecycle_state='archived' WHERE id='old'");
  assert.equal(next(weather), undefined);
});

test("Two places or two stories, an assistant-only definition, and a non-specific location never trigger a guess", (t) => {
  const { post, save, next, e } = lab(t);
  post("old", past, 3800);
  post("echo", "我以前很爱去旅行。", 700, {}, { content: "**用户问题**：今年去哪玩？\n\n**回应摘要**：" + clue });
  post("other", clue, 300, { project: "separate" });
  save(visit);
  assert.equal(next(weather), undefined);
  post("ok", "我小时候放暑假的地方是外婆家。", 200);
  post("alter", "我小时候放暑假的地方就是白鹤村。", 120);
  save("我周末又想去小时候放暑假的地方了。");
  assert.equal(next(weather), undefined);
  e.db.exec("UPDATE nodes SET lifecycle_state='archived' WHERE id='alter'");
  save("我今天又去小时候放暑假的地方了。");
  assert.equal(next(weather)?.id, "old");
  post("also", "我过去在外婆家种过一排月季花。", 1450);
  save("我下周又要去小时候放暑假的地方。");
  assert.equal(next(weather), undefined);
});

test("A disavowal mentioning the old wording is a veto, never another qualifying memory", (t) => {
  const { post, save, next, tick, open } = lab(t);
  post("original", past, 3300);
  post("definition", clue, 2000);
  post("oldDevice", body, 900);
  post("oldStory", report, 600);
  save(visit);
  assert.equal(next(weather)?.id, "original");
  post("correction", "我说错了，小时候放暑假的地方其实不是外婆家。", 40);
  post("correction2", "我记错了，我的XR63 Pro相机早就已经转卖了。", 3);
  post("correction3", "我说错了，我从来没学过垂钓。", 4);
  tick(20);
  assert.equal(next(weather), undefined);
  assert.equal(open(visit), undefined);
  assert.equal(open(current), undefined);
  save(bank);
  assert.equal(next(nextStep), undefined);
});
test("An intervening retirement in a different session can block an otherwise valid continuation", (t) => {
  const { post, save, next } = lab(t);
  post("earlier", body, 700);
  save(current);
  assert.equal(next(camera)?.id, "earlier");
  post("moved", "我的XR63 Pro相机今天卖掉了。");
  assert.equal(next(camera), undefined);
});

test("Different school years count as competing personal episodes even with an unfamiliar verb", (t) => {
  const { post, save, next } = lab(t);
  post("first", "我大学时去紫荆园碰到过一只小松鼠。", 3200);
  post("nearby", "我在紫荆园对面的车站买了票。", 1500);
  post("binding", "我大学时晨跑的地方就是紫荆园。", 500);
  save("今天又来到大学时晨跑的地方了。");
  assert.equal(next("那里最近变样了吗？")?.id, "first");
  post("unparsed", "大二那年，我在紫荆园采集过植物标本。", 2600);
  save("今天又回到大学时晨跑的地方啦。");
  assert.equal(next("那里最近变样了吗？"), undefined);
});

test("keep a companion question focused on the outing in both searches without changing choices", () => {
  for (const [q, subject] of [
    ["Who did I go with to the pottery workshop last winter?", "pottery"],
    ["Who went with us to the film festival last June?", "festival"],
    ["Whom did we go with to the jazz concert last Friday?", "jazz"],
  ]) {
    const plan = historyPlan(q, null, {});
    assert.equal(plan.decision, false);
    for (const terms of [plan.groups.flat(), plan.passage.terms]) {
      assert.ok(terms.some((x) => x.term === subject));
      assert.ok(!terms.some((x) => ["go", "went", "us", "with"].includes(x.term)));
    }
  }
  assert.equal(historyPlan("Who did I go with to the event last week?", null, {}), undefined);
  const choice = historyPlan("Which printer did I finally go with last summer?", null, {});
  assert.equal(choice.decision, true);
  assert.ok(choice.groups.flat().some((x) => x.term === "printer"));
});
