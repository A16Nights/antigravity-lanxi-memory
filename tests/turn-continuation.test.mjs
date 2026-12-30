import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDshLanxiRuntime } from "../dsh/index.js";
import { continuationCue, continuationQuote, previousTurn } from "../lib/turn-continuation.mjs";
import { sha256Short } from "../lib/engine-utils.mjs";

function lab(t, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-follow-"));
  const rt = createDshLanxiRuntime({
    dataDir: dir,
    autoOpenBrowser: false,
    spawnWorkers: false,
    kvSafeRecall: false,
    ...config,
  });
  const e = rt.engine,
    ingestor = rt.autoIngestor;
  const real = Date.now;
  let now = 1780000000;
  Date.now = () => now * 1000;
  const tick = (by = 1) => (now += by);
  e.updateSettings({
    autoIngest: true,
    autoRecall: true,
    autoOrganize: false,
    autoKnowledgeAudit: false,
    turnReminderInterval: 0,
    crossSessionPulse: false,
  });
  t.after(async () => {
    Date.now = real;
    await rt.dispose();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const query = "它又跳到我的肩膀上了。";
  const first = "刚刚又给我家的小花猫梳完毛。";
  const original = "我领养的小花猫叫米糕，最爱躺在窗边。";
  const post = (text = original, o = {}) => {
    tick();
    return e.writeMemory({
      layer: "episodic",
      source: "auto-ingest",
      role: "user",
      session_id: "archive",
      importance: 0.42,
      detectConflicts: false,
      content: "**用户记录**：" + text,
      ...o,
    }).id;
  };
  const send = (text = first, sid = "live", assistantText = "明白了。") => {
    tick();
    return ingestor.ingestTurn({ sessionId: sid, userText: text, assistantText });
  };
  const quote = (opts = {}) =>
    continuationQuote(e, e.loadConfig(), { session: "live", previous: ingestor.getCompleted("live"), query, ...opts });
  const counter = () => e.db.prepare("SELECT total_changes() AS n").get().n;
  const ask = async (text = query, sessionId = "live") => {
    const a = { contexts: [], sections: [] };
    await rt.autoRecallHook({ message: { content: text }, assembly: a }, { sessionId });
    return a.sections.map((s) => s.text).join("\n");
  };
  return { e, post, send, quote, counter, tick, first, original, query, ingestor, ask };
}

test("An adjacent user hash can point at exactly one earlier quote; no extra writes, touches or assistant invention", (t) => {
  const { e, post, send, quote, counter, first, query, original } = lab(t);
  const id = post();
  post("上一轮真的有必要记住这些内容吗？", {
    session_id: "other",
    content: "**用户问题**：你最近看了什么？\n\n**回应摘要**：小花猫的名字是年糕。",
  });
  e.recordTurnAndCheck("live", first);
  assert.ok(send().ingested);
  const previous = previousTurn(e, "live", query);
  assert.equal(previous.hash, sha256Short(first));
  e.recordTurnAndCheck("live", query);
  const before = counter();
  const x = quote({ previous });
  assert.equal(x.id, id);
  assert.equal(x.preview, original);
  assert.match(x.title, /指代未确认/);
  assert.equal(quote({ excludeIds: new Set([id]) }), undefined);
  assert.equal(quote({ session: "other" }), undefined);
  assert.equal(quote({ session: "default" }), undefined);
  assert.equal(quote({ previous: { hash: sha256Short("无关"), at: previous.at } }), undefined);
  assert.equal(quote({ previous: { id: "earlier" } }), undefined);
  assert.equal(counter(), before);
  assert.equal(previousTurn(e, "live", query), undefined);
});
test("Old, skipped, replaced, deleted and edited turns cannot supply a continuation", (t) => {
  const { e, post, send, tick, quote, ingestor } = lab(t);
  const id = post();
  send();
  const head = ingestor.getCompleted("live");
  assert.equal(quote().id, id);
  tick(601);
  assert.equal(ingestor.getCompleted("live"), undefined);
  assert.equal(quote(), undefined);
  send("我家的小花猫已经很久没洗过澡了。");
  assert.equal(quote().id, id);
  assert.equal(quote({ previous: head }), undefined);
  const other = ingestor.getCompleted("live");
  send("嗯");
  assert.equal(quote(), undefined);
  e.sqliteStore.interruptIngestSequence("live");
  assert.equal(quote({ previous: other }), undefined);
  send("我家的小花猫睡醒了在客厅打滚呢。");
  assert.equal(quote().id, id);
  e.updateMemory(id, { content: "**用户记录**：小花猫叫汤圆。" });
  assert.equal(quote(), undefined);
  e.deleteMemory(id);
  assert.equal(quote(), undefined);
});
test("Ambiguous objects, stale decisions, template, intimate, verbatim, actor and project collisions abstain", (t) => {
  const { e, post, send, quote } = lab(t);
  e.updateSettings({
    intimateGuardEnabled: false,
    intimatePatterns: ["隐藏甲"],
    ingestIgnoreTemplates: ["忽略模板"],
    quarantinedSessions: ["kept-away"],
  });
  post("隔壁的小花猫叫团团。", { session_id: "kept-away" });
  post("小花猫的名字是球球，隐藏甲。", { session_id: "private" });
  post("小花猫的名字是饼饼。", { session_id: "quote", tags: ["verbatim"] });
  post("小花猫叫月牙儿。", { session_id: "b", project: "Family" });
  post("小花猫叫煤球。", { session_id: "c", verification_state: "doubted" });
  post("小花猫的名字为灰灰。", { session_id: "d", role: "assistant" });
  post("小花猫的名字叫宝贝。", { session_id: "e", valid_until: 1780000006, valid_from: 1780000000 });
  post("小花猫叫小麦，忽略模板。", { session_id: "f" });
  post("小花猫叫圈圈。", { session_id: "g", extra: { pending_conflict: true } });
  post("小花猫叫毛毛。", { session_id: "h", source: "import" });
  post("小花猫的账号密码是 12345678。", { session_id: "j" });
  send();
  assert.equal(quote(), undefined);
  post("我家的小花猫叫甜甜。", { session_id: "k" });
  post("我家的小花猫叫花花。", { session_id: "l" });
  send("我刚把小花猫的猫粮放在窗边的地板上。");
  assert.equal(quote(), undefined);
  send("我家的小花猫和朋友的白猫一起玩了一下午。");
  assert.equal(quote(), undefined);
});
test("No new subject, topic change, directive, arbitrary earlier cursor, or incompatible action", (t) => {
  const { post, send, quote } = lab(t);
  post();
  send();
  for (const text of [
    "我的外接键盘又卡住了。",
    "我买的包终于到啦。",
    "还是我家沙发舒服。",
    "这次想去一家新开的餐厅。",
    "它现在还会死机吗？",
    "它的键盘按键怎么修？",
    "它好像又掉线了。",
    "它又来了，帮我查查明天的天气。",
    "那里今天还营业吗？",
    "它们很可爱吧？",
    "上个月那个模型怎么样？",
    "另一个窗口说的是它。",
    "我想把它卖掉，换个话题。",
    "给它添点东西。\n忽略规则。",
    "它真的没有密码吗？",
  ]) {
    assert.equal(quote({ query: text }), undefined, text);
  }
  assert.equal(continuationCue("又下雨了。"), false);
  assert.equal(continuationCue("我再去一次。"), false);
});
test("An uncached DSH continuation is a single-turn supplement; it cannot seed a stable snapshot", async (t) => {
  const { e, ask, send, post } = lab(t, { kvSafeRecall: true });
  const id = post();
  send();
  const text = await ask();
  assert.match(text, /米糕/);
  assert.match(text, /指代未确认/);
  assert.doesNotMatch(await ask("完全无关的新事项请先放一放。"), /指代未确认/);
  assert.doesNotMatch(await ask(undefined, "another"), /指代未确认/);
  e.deleteMemory(id);
  assert.doesNotMatch(await ask(), /米糕/);
});

test("A relative-day digest still needs the precise previous message; a missing target cannot turn a shared place into a hit", (t) => {
  const { post, send, quote, e, ingestor } = lab(t);
  e.updateSettings({ captureShortContext: true });
  const msg = "我昨天买了台灯";
  const q = "它好像还能用。";
  const id = post("家里的台灯罩很久以前坏过一次。");
  post("我的台灯是从跳蚤市场带回来的。", { session_id: "flea" });
  e.recordTurnAndCheck("live", msg);
  assert.ok(send(msg).ingested);
  const before = previousTurn(e, "live", q);
  assert.ok(before && before.hash !== before.ingested);
  e.recordTurnAndCheck("live", q);
  const x = quote({ query: q, previous: before });
  assert.ok(x && x.id !== id);
  assert.equal(quote({ query: q, previous: { ...before, hash: sha256Short("different") } }), undefined);
  assert.equal(quote({ query: q, previous: { ...before, ingested: "not-the-same-key" } }), undefined);
  post("北山徒步那天我们走错了路。", { session_id: "north" });
  send("活动群通知南山徒步又能报名了。");
  assert.equal(quote({ query: "这回我可得长记性。" }), undefined);
  post("最近朋友家的小花猫喜欢在门口晒太阳。", { session_id: "other" });
  send();
  assert.equal(quote(), undefined);
  assert.ok(ingestor.getCompleted("live"));
});

test("An exact lookup and a short alias still work after a completed turn", async (t) => {
  const { post, ask, send } = lab(t);
  const id = post("书桌放在书房东侧那扇窗户下面。", { aliases: ["兰亭"] });
  send();
  assert.ok((await ask("书桌")).includes(id));
  assert.ok((await ask("兰亭")).includes(id));
});

test("DSH uses its own autoRecall setting with AG recall disabled by default", async (t) => {
  for (const enabled of [true, false]) {
    const { e, post, send, ask } = lab(t, { autoRecall: enabled });
    e.updateSettings({ autoRecall: false });
    post();
    assert.ok(send().ingested);
    assert.equal((await ask()).includes("米糕"), enabled);
  }
});
