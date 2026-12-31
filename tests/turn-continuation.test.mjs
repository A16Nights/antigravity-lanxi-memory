import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDshLanxiRuntime } from "../dsh/index.js";
import { continuationCue, continuationQuote, previousTurn } from "../lib/turn-continuation.mjs";
import { explicitName } from "../lib/user-names.mjs";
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

test("a different expression needs a compatible action, one owner, and an active source", (t) => {
  const { post, send, quote, e, tick, counter } = lab(t);
  const id = post("我的移动电源是参加冬季活动时抽到的。");
  post("朋友的充电宝上面贴着一朵红花。", { session_id: "friend" });
  post("我的移动电源保护套买回来两年了。", { session_id: "case" });
  tick(86400 * 180);
  assert.ok(send("出门前我把包里的充电宝翻出来了。").ingested);
  const query = "它怎么又发热了。";
  const before = counter();
  assert.equal(quote({ query })?.id, id);
  assert.equal(quote({ query: "我的手表也变热了。" }), undefined);
  assert.equal(quote({ query: "它又在舔爪子了。" }), undefined);
  assert.equal(quote({ query: "它是指另外一块电池。" }), undefined);
  assert.equal(quote({ query, excludeIds: new Set([id]) }), undefined);
  assert.equal(counter(), before);
  e.db.prepare("UPDATE nodes SET verification_state='doubted' WHERE id=?").run(id);
  assert.equal(quote({ query }), undefined);
});
test("separate accounts of two similar objects cannot be merged by their kind", (t) => {
  const { post, send, quote, tick } = lab(t);
  post("我那辆脚踏车是夏天收到的礼物。");
  post("我的自行车是高中时买的。", { session_id: "another" });
  tick(7200);
  assert.ok(send("今天我又推着那辆单车出门了。").ingested);
  assert.equal(quote({ query: "它的轮子又漏气了。" }), undefined);
});
test("an old explicit nickname may resolve the previous turn; a duplicate or owner mismatch blocks it", (t) => {
  const { e, post, send, quote, tick } = lab(t);
  const id = post("我给小猫取名叫奶黄包。");
  const other = post("我的小狗名字叫奶黄包。", { session_id: "dog" });
  tick(86400 * 80);
  assert.ok(send("今天我把奶黄包抱到沙发上了。").ingested);
  const query = "它现在又在舔自己的爪子。";
  assert.equal(quote({ query }), undefined);
  e.db.prepare("UPDATE nodes SET lifecycle_state='archived' WHERE id=?").run(other);
  assert.equal(quote({ query })?.id, id);
  assert.equal(quote({ query: "它的开关怎么坏了。" }), undefined);
  e.db.prepare("UPDATE nodes SET valid_until=1 WHERE id=?").run(id);
  assert.equal(quote({ query }), undefined);
});
test("an inferred name or synonym must not be obtained from an assistant, a quoted name, a project, or a proposed name", (t) => {
  const { post, send, quote, tick } = lab(t);
  post("我想给小猫取名叫糖豆。");
  post("我给小猫取名叫糖豆。", { session_id: "private", extra: { project: "pet" } });
  post("我给小猫起名叫糖豆。", { session_id: "a", role: "assistant" });
  post("我给小猫取名叫糖豆。", {
    session_id: "b",
    content: "**用户问题**：早饭吃什么？\n\n**回应摘要**：我给小猫取名叫糖豆。",
  });
  tick(6800);
  assert.ok(send("我把糖豆抱到了新买的窝里。").ingested);
  assert.equal(quote({ query: "它现在又在舔自己的爪子。" }), undefined);
});
test("a natural switch or second object keeps the continuation quiet", (t) => {
  const { post, send, quote, tick } = lab(t);
  post("我的小狗以前住在草原上。");
  tick(7000);
  assert.ok(send("我又带那只汪星人和另外一只猫出门了。").ingested);
  assert.equal(quote({ query: "它又在摇尾巴了。" }), undefined);
  assert.ok(send("今天我帮同事家的汪星人洗了澡。").ingested);
  assert.equal(quote({ query: "它又在摇尾巴了。" }), undefined);
});
test("an invalidated weak initial match does not poison a future KV-safe section", async (t) => {
  const { post, send, ask, tick } = lab(t, { kvSafeRecall: true });
  post("我的移动电源曾经在海边丢过一次。");
  post("我开学时曾经买过一套新的文具。", { session_id: "misc" });
  tick(86400);
  const first = "出门前我把自己的充电宝翻出来了。";
  const start = await ask(first);
  assert.ok(!start.includes("文具"));
  assert.ok(send(first).ingested);
  const linked = await ask("它还是一点电都充不进去。");
  assert.match(linked, /海边丢过/u);
  assert.match(linked, /指代未确认/u);
  assert.doesNotMatch(await ask("我想去下一个城市看看风景。"), /指代未确认/u);
});

test("plain pet naming excludes ordinary verbs and ungrounded speakers", () => {
  assert.deepEqual(explicitName("我家小猫叫松饼。"), { topic: "小猫", name: "松饼" });
  for (const t of [
    "我家小猫叫醒我。",
    "我家小猫叫个不停。",
    "我的仓鼠叫了一声。",
    "我家的小狗叫得很响。",
    "我的小猫叫我起床。",
    "我家的小猫叫声好大。",
    "我哥的小猫叫松饼。",
    "我想给小猫取名叫松饼。",
    "我家小猫以前叫松饼。",
    "我家的钟叫醒我。",
    "朋友说我家小猫叫松饼。",
  ])
    assert.equal(explicitName(t), undefined, t);
});
test("a new name without the former name invalidates a short-turn link", (t) => {
  const { e, post, send, quote, tick } = lab(t);
  const id = post("我家的小狗叫南瓜。");
  const revised = post("我的小狗改名叫云朵了。", { session_id: "change" });
  tick(86400);
  assert.ok(send("我刚刚把南瓜带到江边公园里。").ingested);
  const query = "它又开始摇尾巴啦。";
  assert.equal(quote({ query }), undefined);
  e.db.prepare("UPDATE nodes SET lifecycle_state='archived' WHERE id=?").run(revised);
  assert.equal(quote({ query })?.id, id);
  assert.ok(send("今天我刚刚把南瓜放进烤箱了。").ingested);
  assert.equal(quote({ query }), undefined);
});
test("one pair, washer and facility require matching actions and cannot bridge a component", (t) => {
  const { post, send, quote, tick } = lab(t);
  const a = post("我的洗衣机是搬进新家时买的。");
  const b = post("我的运动鞋是跑马拉松时穿的。", { session_id: "pair" });
  const c = post("我那年在图书馆借了三本书。", { session_id: "library" });
  tick(86400);
  for (const [first, query, id] of [
    ["我在家里用滚筒那台洗衣服了。", "它一脱水就乱晃。", a],
    ["今天我刚买了一支滚筒刷。", "它一脱水就乱晃。"],
    ["我又穿上那双球鞋出门了。", "它的鞋底好像磨平了。", b],
    ["这两双球鞋我今天都试过了。", "它的鞋底好像磨平了。"],
    ["我刚才又经过以前那座藏书楼了。", "那里现在还有阅览室吗？", c],
    ["刚才经过以前那座藏书楼和咖啡厅。", "那里现在还有阅览室吗？"],
  ]) {
    assert.ok(send(first).ingested, first);
    assert.equal(quote({ query })?.id, id, first);
  }
});

test("short names need opt-in, survive as original evidence only and disappear when disabled", (t) => {
  const { e, send, quote, tick } = lab(t);
  const fact = "我家的小猫叫松饼。";
  assert.ok(!send(fact, "off").ingested);
  e.updateSettings({ captureShortContext: true });
  assert.ok(!send("我家的小猫叫声好大。", "action").ingested);
  assert.ok(!send("我想给小猫取名叫松饼。", "plan").ingested);
  assert.ok(send(fact, "old").ingested);
  tick(86400 * 365);
  assert.ok(send("我刚才把松饼抱到了阳台上。").ingested);
  const query = "它又在舔自己的爪子了。";
  assert.equal(quote({ query })?.preview, fact);
  e.updateSettings({ captureShortContext: false });
  assert.equal(quote({ query }), undefined);
});

test("new, borrowed and retired objects defeat even an exact noun but a part can change", (t) => {
  const { post, send, tick, quote } = lab(t);
  const original = post("我的自行车是上学时买的。");
  tick(86400 * 8);
  const query = "它的车胎又开始漏气了。";
  for (const first of [
    "我们家这周新添了一辆自行车。",
    "我今天刚刚买了一辆单车。",
    "今天我临时借了一辆单车。",
    "家里那辆单车今天换了新的。",
    "我在路上捡到一辆自行车。",
  ]) {
    assert.ok(send(first).ingested, first);
    assert.equal(quote({ query }), undefined, first);
  }
  assert.ok(send("我家那辆单车今天换了新的链条。").ingested);
  assert.equal(quote({ query })?.id, original);
  post("我的自行车早就已经卖掉了。", { session_id: "retired" });
  tick(7200);
  assert.ok(send("我又把我的自行车推到了大街上。").ingested);
  assert.equal(quote({ query }), undefined);
});

test("a shared destination alone cannot identify the object of a movement", (t) => {
  const { e, post, send, quote, tick } = lab(t);
  const proof = post("我的录音机名字叫青鸟。");
  post("我之前在卧室里听了很久的音乐。", { session_id: "place" });
  tick(3600);
  assert.ok(send("我把青鸟放到卧室的柜子上了。").ingested);
  const query = "它怎么按键都没反应了。";
  assert.equal(quote({ query })?.id, proof);
  e.db.prepare("UPDATE nodes SET lifecycle_state='archived' WHERE id=?").run(proof);
  assert.equal(quote({ query }), undefined);
});

test("an origin shared by unrelated possessions cannot identify them; neither can a second outing", (t) => {
  const { post, send, tick, quote } = lab(t);
  post("我收藏的手工画册放在书架上。");
  post("我上次露营时忘记带防雨布了。", { session_id: "trip" });
  post("我第一次野营时被小猫偷走了点心。", { session_id: "second" });
  tick(7200);
  for (const first of ["我把那副耳机从书架上拿下来了。", "我刚从书架上翻出来那副耳机。"]) {
    assert.ok(send(first).ingested);
    assert.equal(quote({ query: "它怎么左耳突然没了声音。" }), undefined);
  }
  assert.ok(send("我周末又想再去山里露营两天。").ingested);
  assert.equal(quote({ query: "这次要把装备检查清楚。" }), undefined);
});

test("a long proposed or denied name cannot bypass the name check as a literal match", (t) => {
  const { post, send, quote, tick } = lab(t);
  for (const text of [
    "我给我的小提琴取名叫青花瓷。",
    "我给家里的小提琴起名叫青花瓷。",
    "我们家的小提琴名叫青花瓷。",
    "我给那把小提琴起名字叫青花瓷。",
    "我的小提琴上个月取名叫青花瓷。",
  ])
    assert.deepEqual(explicitName(text), { topic: "小提琴", name: "青花瓷" }, text);
  const statements = [
    "我没有给小提琴取名叫青花瓷。",
    "我还没有给小提琴起名叫青花瓷。",
    "我从未给小提琴取名叫青花瓷。",
    "我想给小提琴起名叫青花瓷。",
    "我同学的小提琴名字叫青花瓷。",
    "我朋友给小提琴起名叫青花瓷。",
    "我的小提琴现在叫青花瓷了。",
  ];
  for (const [i, text] of statements.entries()) {
    assert.equal(explicitName(text), undefined, text);
    post(text, { session_id: "test-" + i });
  }
  tick(86400);
  assert.ok(send("我刚才把青花瓷带到了院子里。").ingested);
  assert.equal(quote({ query: "它的侧边又裂了。" }), undefined);
});

test("a short first-person change with no former name is ingested only when opted in", async (t) => {
  const { e, send, tick, quote } = lab(t);
  const revised = "我的小提琴现在叫晚霞了";
  assert.ok(!send(revised, "off").ingested);
  e.updateSettings({ captureShortContext: true });
  for (const [i, text] of [
    "我的小狗现在叫醒我",
    "我的小猫现在叫得很响",
    "我的小猫现在叫个不停",
    "我没有给小船取名叫白云",
    "我的小狗想改名叫小白",
    "朋友的乌龟现在叫竹叶了",
  ].entries())
    assert.ok(!send(text, "action-" + i).ingested, text);
  const old = "我给小提琴取名叫青花瓷。";
  assert.ok(send(old, "old").ingested);
  tick(86400);
  const first = "我刚才把青花瓷带到了院子里。";
  assert.ok(send(first).ingested);
  const query = "它的侧边又裂了。";
  assert.equal(quote({ query })?.preview, old);
  assert.ok(send(revised, "change").ingested);
  assert.equal(quote({ query }), undefined);
  tick(86400 * 365);
  assert.ok(send("青花瓷后来又换了一套新琴弦。", "later").ingested);
  const results = await e.recallHybrid({
    query: "我的小提琴这些年有哪些变化？",
    limit: 6,
    includeEvidence: true,
    touch: false,
  });
  assert.ok(!results.memories.some((x) => x.recallHint?.basisId));
});

test("a new name in a different project does not revoke the local subject", (t) => {
  const { e, post, send, quote, tick } = lab(t);
  const id = post("我给家里的这艘小船起名叫白月光。");
  post("我的小船现在叫晚霞了。", { session_id: "remote", extra: { project: "other" } });
  tick(86400);
  assert.ok(send("我刚才把白月光推到了河岸边。").ingested);
  const query = "它的桨怎么又断了。";
  assert.equal(quote({ query })?.id, id);
  const changed = post("我的小船从今天起就叫远航了。", { session_id: "other" });
  assert.equal(quote({ query }), undefined);
  e.db.prepare("UPDATE nodes SET lifecycle_state='archived' WHERE id=?").run(changed);
  assert.equal(quote({ query })?.id, id);
});

test("a unique explicitly used name needs host order to distinguish earlier names for the same noun", (t) => {
  const { e, post, send, tick, quote } = lab(t);
  const at = (user, exact = true) => ({ turn_times: { user, user_host: exact } });
  const earlier = "我给旧吉他取名叫琥珀。";
  const latest = "我给我的旧吉他起名叫月桂。";
  const old = post(earlier, { extra: at(1760000000) });
  const current = post(latest, { extra: at(1770000000), session_id: "second" });
  tick(86400);
  const query = "它的琴弦又断了一根。";
  assert.ok(send("今天我把月桂带到了音乐教室。").ingested);
  assert.equal(quote({ query })?.id, current);
  const update = e.db.prepare("UPDATE nodes SET extra_json=? WHERE id=?");
  for (const clock of [at(1770000000), at(1770000010), at(1760000000, false), {}, at(1990000000)]) {
    update.run(JSON.stringify(clock), old);
    assert.equal(quote({ query }), undefined);
  }
  update.run(JSON.stringify(at(1760000000)), old);
  assert.equal(quote({ query })?.id, current);
  assert.ok(send("今天我把琥珀带到了音乐教室。").ingested);
  assert.equal(quote({ query }), undefined);
  post("我给另一把吉他也取名叫月桂。", { session_id: "third", extra: at(1750000000) });
  assert.ok(send("晚上我把月桂放回了琴盒中。").ingested);
  assert.equal(quote({ query }), undefined);
});

test("a second session can invalidate a named KV source without editing the first row", async (t) => {
  const { e, ask, send, tick, counter } = lab(t, { kvSafeRecall: true });
  e.updateSettings({ captureShortContext: true });
  const initial = "我给小船取名叫白月光";
  const first = "我刚才把白月光推到了河岸边。";
  assert.ok(send(initial, "source").ingested);
  tick(86400);
  const original = await ask(first);
  assert.match(original, /白月光/u);
  const count = counter();
  assert.equal(await ask("今天我换了眼镜。"), original);
  assert.equal(counter(), count);
  assert.ok(send("我给小猫取名叫小花。", "other").ingested);
  assert.equal(await ask("我想继续聊天。"), original);
  const body = () => e.db.prepare("SELECT id, content_hash, body FROM nodes WHERE session_id='source'").get();
  const unchanged = body();
  assert.ok(send("我的小船现在叫晚霞了", "revision").ingested);
  assert.deepEqual(body(), unchanged);
  assert.doesNotMatch(await ask(first), /白月光/u);
  assert.doesNotMatch(await ask(first, "new"), /白月光/u);
  const timeline = await ask("我的小船这些年有哪些变化？");
  assert.ok(timeline.indexOf("白月光") >= 0 && timeline.indexOf("晚霞") > timeline.indexOf("白月光"));
  e.db.prepare("UPDATE nodes SET lifecycle_state='archived' WHERE session_id='revision'").run();
  assert.match(await ask(first, "restored"), /白月光/u);
  e.updateSettings({ captureShortContext: false });
  assert.doesNotMatch(await ask(first, "restored"), /白月光/u);
});
