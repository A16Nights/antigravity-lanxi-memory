import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDshLanxiRuntime, extractUserText } from "../dsh/index.js";
import { getCrossSessionPulse } from "../lib/cross-session-pulse.mjs";

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-current-"));
  const r = createDshLanxiRuntime({ dataDir: dir, autoOpenBrowser: false, spawnWorkers: false });
  const e = r.engine;
  e.updateSettings({
    autoIngest: true,
    crossSessionPulse: false,
    autoOrganize: false,
    autoKnowledgeAudit: false,
    turnReminderInterval: 0,
    ...options,
  });
  t.after(async () => {
    await r.dispose();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const file = path.join(dir, "cross-session-pulse.json");
  const peek = (query = "继续", sid = "target", at = Date.now() / 1000) =>
    getCrossSessionPulse(e, e.loadConfig(), { convId: sid, userText: query, nowSec: at, updateLastActive: false }) || "";
  const ask = async (text = "说说山茶信笺的收纳位置", scope = "ask", assembly = { contexts: [], sections: [] }) => {
    await r.autoRecallHook({ message: { content: text }, assembly }, { sessionId: scope });
    return assembly.sections.find((x) => x.id === "lanxi-memory-dsh-recall")?.text || "";
  };
  const post = (text = "山茶信笺的收纳位置是画室的红木抽屉。", extra = {}) =>
    e.writeMemory({
      layer: "episodic",
      role: "user",
      session_id: "source",
      importance: 0.51,
      source: "auto-ingest",
      content: "**用户记录**：" + text,
      ...extra,
    }).id;
  const send = (userText, assistantText, sessionId = "source", times = {}) =>
    r.autoIngestor.ingestTurn({ userText, assistantText, sessionId, ...times });
  return { dir, file, r, e, post, ask, send, peek };
}
function clock(t) {
  const real = Date.now;
  let ts = 1770000000;
  Date.now = () => ts * 1000;
  t.after(() => {
    Date.now = real;
  });
  return (seconds) => (ts += seconds);
}

test("DSH validates only displayed IDs, removes re-used assembly text after a second process deletes a source", async (t) => {
  const { dir, e, ask, post } = fixture(t);
  const id = post();
  const assembly = { contexts: [{ name: "other", text: "keep" }], sections: [{ id: "other", text: "keep" }] };
  const orig = e.recall.bind(e);
  let calls = 0;
  e.recall = (...args) => {
    calls++;
    return orig(...args);
  };
  const first = await ask(undefined, "s", assembly);
  assert.match(first, /红木抽屉/);
  const n = calls;
  post("傍晚在广场上听了一场音乐会。", { session_id: "another" });
  e.updateSettings({ quarantinedSessions: ["unrelated"] });
  assembly.sections[1].text = "host changed a copy";
  assert.equal(await ask("换一种完全不同的说法", "s", assembly), first);
  assert.equal(calls, n);
  const mod = new URL("../lib/engine.mjs", import.meta.url).href;
  execFileSync(
    process.execPath,
    [
      "--no-warnings",
      "--input-type=module",
      "-e",
      `import {LanxiEngine} from ${JSON.stringify(mod)};const e=new LanxiEngine(process.argv[1]);try{e.deleteMemory(process.argv[2]);}finally{e.close();}`,
      dir,
      id,
    ],
    { windowsHide: true, timeout: 15000 }
  );
  assert.equal(await ask(undefined, "s", assembly), "");
  assert.deepEqual(assembly, { contexts: [{ name: "other", text: "keep" }], sections: [{ id: "other", text: "keep" }] });
  assert.ok(calls > n);
});

test("DSH notices in-place title and summary changes even within one timestamp, plus doubt and isolation", async (t) => {
  clock(t);
  const { e, ask, post } = fixture(t, { pollutionGuardEnabled: false });
  const id = post();
  assert.match(await ask(), /红木抽屉/);
  e.updateMemory(id, { title: "山茶信笺的收纳位置已核对", abstract: "新摘要已确认" });
  assert.match(await ask(), /新摘要已确认/);
  e.updateMemory(id, { verification_state: "doubted" });
  assert.equal(await ask(), "");
  e.updateMemory(id, { verification_state: "verified" });
  assert.match(await ask(), /已核对/);
  e.updateSettings({ quarantinedSessions: ["source"] });
  assert.equal(await ask(), "");
  e.updateSettings({ quarantinedSessions: [] });
  assert.match(await ask(), /已核对/);
  e.updateSettings({ ingestIgnoreTemplates: ["新摘要已确认"] });
  assert.equal(await ask(), "");
});

test("Scheduled handover uses the clock without writes or premature KV churn; normal and focused pulses agree", async (t) => {
  const tick = clock(t);
  const { e, ask, post, peek } = fixture(t);
  const id = post();
  const first = await ask();
  assert.match(first, /红木抽屉/);
  const at = tick(0) + 60;
  post("山茶信笺的收纳位置换到了白色铁盒里。", { session_id: "later", supersedes: [id], valid_from: at });
  tick(59);
  assert.equal(await ask("今天天气如何"), first);
  const cfg = { ...e.loadConfig(), crossSessionPulse: true };
  const pulse = (text) => getCrossSessionPulse(e, cfg, { convId: "s", userText: text, updateLastActive: false });
  getCrossSessionPulse(e, cfg, { convId: "another", userText: "继续" });
  for (const text of ["继续", "上个窗口中的山茶信笺"]) {
    assert.match(pulse(text), /红木抽屉/);
    assert.doesNotMatch(pulse(text), /白色铁盒/);
  }
  tick(1);
  const current = await ask();
  assert.match(current, /白色铁盒/);
  assert.doesNotMatch(current, /红木抽屉/);
  for (const text of ["继续", "上个窗口中的山茶信笺"]) {
    assert.doesNotMatch(pulse(text), /红木抽屉/);
    assert.match(pulse(text), /白色铁盒/);
  }
});

test("Untrusted v1 text is discarded, DB errors and source mismatches never fall back to cached wording", (t) => {
  const { file, e, dir, peek, post } = fixture(t, { crossSessionPulse: true });
  const now = Date.now() / 1000;
  const state = {
    version: 1,
    lastActiveConvId: "source",
    lastActiveAt: now,
    sessions: [
      { convId: "source", lastUser: "不再出现旧文本", lastSummary: "旧回复", topics: ["旧主题"], updatedAt: now },
    ],
  };
  fs.writeFileSync(file, JSON.stringify(state));
  assert.equal(peek(), "");
  assert.equal(getCrossSessionPulse(e, e.loadConfig(), { convId: "new", userText: "继续" }), null);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /旧/);
  const id = post();
  fs.writeFileSync(
    file,
    JSON.stringify({
      ...state,
      version: 2,
      sessions: [{ convId: "other", nodeId: id, updatedAt: now, topics: ["旧主题"] }],
    })
  );
  assert.equal(
    getCrossSessionPulse({ dataDir: dir }, {}, { convId: "new", userText: "继续", updateLastActive: false }),
    null
  );
  assert.equal(
    getCrossSessionPulse(
      {
        dataDir: dir,
        db: {
          prepare() {
            throw Error("busy");
          },
        },
      },
      {},
      { convId: "new", userText: "继续", updateLastActive: false }
    ),
    null
  );
  assert.doesNotMatch(peek(), /旧主题/);
  e.deleteMemory(id);
  assert.equal(peek(), "");
});

test("A short fact cannot inherit another topic, its answer or clock; rebuilding preserves turn origin", (t) => {
  const tick = clock(t);
  const { file, e, send, peek } = fixture(t, { crossSessionPulse: true, captureShortContext: true });
  assert.ok(send("风筝藏在海边那棵大树下的木箱里。", "今天在海边捡到了一些贝壳。").ingested);
  tick(5 * 3600);
  assert.equal(peek(), "");
  assert.ok(send("小猫叫雪团", "下一次我们也可以一起去挑选合适的猫粮。").ingested);
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(state.version, 2);
  assert.doesNotMatch(JSON.stringify(state), /风筝|木箱|海边|猫粮|雪团/);
  const id = state.sessions[0].nodeId;
  const times = () => JSON.parse(e.sqliteStore.getNodeById(id).extra_json).turn_times;
  assert.deepEqual(times(), { user: tick(0) });
  e.rebuildIndex();
  assert.deepEqual(times(), { user: tick(0) });
  assert.match(peek(), /雪团/);
  assert.doesNotMatch(peek(), /木箱|猫粮|贝壳/);
  e.deleteMemory(id);
  assert.equal(peek(), "");
});

test("DSH role timestamps do not upgrade a stale user statement; pending messages never cross a session", (t) => {
  const tick = clock(t);
  const { r, e, peek } = fixture(t, { crossSessionPulse: true });
  const a = r.autoIngestor;
  a.handleSessionEvent("remote", { type: "user/message", data: { content: "这次把滑雪板放到门廊的柜子里面。" } });
  assert.equal(a.getLastUserText("another"), "");
  tick(14401);
  a.handleSessionEvent("remote", { type: "assistant/message", data: { content: "好的，我会留意这次说的是滑雪板。" } });
  assert.equal(peek(), "");
  const times = JSON.parse(
    e.db.prepare("SELECT extra_json FROM nodes WHERE session_id='remote'").get().extra_json
  ).turn_times;
  assert.equal(times.assistant - times.user, 14401);
  a.handleSessionEvent("new", { type: "user/message", data: { content: "这次想把新的滑雪护具放在衣帽间。" } });
  a.handleSessionEvent("new", { type: "user/message", data: { source: { kind: "system" }, content: "ignored" } });
  a.handleSessionEvent("new", { type: "assistant/message", data: { content: "unrelated response" } });
  assert.equal(e.db.prepare("SELECT count(*) n FROM nodes WHERE session_id='new'").get().n, 0);
});

test("Antigravity selects the response and step inside the last user boundary, with no stale fallback", (t) => {
  const { e, dir, peek } = fixture(t, { crossSessionPulse: true });
  const transcriptPath = path.join(dir, "example.jsonl");
  function stop(session, user, steps) {
    fs.writeFileSync(transcriptPath, steps.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("\n") + "\n");
    execFileSync(process.execPath, ["--no-warnings", fileURLToPath(new URL("../hooks/stop.mjs", import.meta.url))], {
      input: JSON.stringify({ conversationId: session, lastUserInput: user, transcriptPath }),
      windowsHide: true,
      timeout: 12000,
      env: { ...process.env, LANXI_DATA_DIR: dir, LANXI_AZURE_SUITE: "off" },
    });
    return e.db.prepare("SELECT * FROM nodes WHERE session_id=?").get(session);
  }
  const stale = { source: "MODEL", step_index: 2, content: "只属于上一轮的气球活动。" };
  const question = "我晚上打算整理以前的航海笔记。";
  const at = Date.now() - 360000;
  const head = { source: "USER", step_index: 3, content: question, timestamp: new Date(at).toISOString() };
  const rec = stop("fresh", question, [
    stale,
    head,
    { source: "MODEL", step_index: 4, content: "这一轮的海图已找到。", timestamp: at + 120000 },
    { source: "TOOL", step_index: 5 },
  ]);
  const meta = JSON.parse(rec.extra_json);
  assert.equal(meta.source_ref, "fresh#4");
  assert.equal(meta.turn_times.user, at / 1000);
  assert.equal(meta.turn_times.user_host, true);
  assert.equal(meta.turn_times.assistant_host, true);
  assert.equal(meta.turn_times.user_step, 3);
  assert.equal(meta.turn_times.assistant_step, 4);
  assert.equal(meta.turn_times.assistant, (at + 120000) / 1000);
  assert.match(peek(), /约6分钟前.*航海笔记.*约4分钟前.*海图/u);
  assert.doesNotMatch(peek(), /气球/);
  const unpaired = stop("broken", question, [stale, head]);
  assert.doesNotMatch(unpaired.body, /气球/);
  const mismatch = stop("mismatch", "刚刚收到朋友送来的另一张邮票。", [head, stale]);
  assert.doesNotMatch(mismatch.body, /气球/);
  const next = "我的长笛盒子昨天留在排练室了。";
  const delayed = stop("out-of-order", next, [{ ...head, content: next }, stale]);
  assert.doesNotMatch(delayed.body, /气球/);
  assert.equal(JSON.parse(delayed.extra_json).source_ref, "out-of-order#3");
  const partial = stop("torn", "上周我报名了周日的铁人三项训练营。", [stale, '{"source":"USER","content":']);
  assert.doesNotMatch(partial.body, /气球/);
  const late = "我找到上次丢的那张合唱团演出票了。";
  const time = stop("time", late, [
    { ...head, content: late },
    { ...stale, step_index: 4, timestamp: at - 120000 },
  ]);
  assert.doesNotMatch(time.body, /气球/);
  const noLink = stop("unknown", "我决定下周再去那家河边的咖啡馆。", [stale, { ...stale, step_index: 3 }]);
  assert.doesNotMatch(noLink.body, /气球/);
  const parent = stop("wrong", "老师上周把合奏的乐谱发给了我。", [
    { ...head, content: "老师上周把合奏的乐谱发给了我。", id: "new" },
    { ...stale, step_index: 4, replyTo: "old" },
  ]);
  assert.doesNotMatch(parent.body, /气球/);
  const foreign = "今天傍晚我准备去练习水彩写生。";
  const other = stop("foreign", foreign, [
    { ...head, content: foreign, conversation_id: "foreign" },
    { ...stale, step_index: 4, conversationId: "different" },
  ]);
  assert.doesNotMatch(other.body, /气球/);
  const user = "这次去火车站时我找到了丢失的耳机。";
  const legacy = stop("one", user, [stale]);
  assert.match(legacy.body, /气球/);
  assert.equal(JSON.parse(legacy.extra_json).turn_times.assistant_unbound, true);
  const checked = peek("另一个窗口里说的火车站");
  assert.match(checked, /耳机/);
  assert.doesNotMatch(checked, /气球/);
  fs.unlinkSync(path.join(dir, "cross-session-pulse.json"));
  const fallback = peek("另一个窗口里说的火车站");
  assert.match(fallback, /耳机/);
  assert.doesNotMatch(fallback, /气球/);
});
test("Changing one anchor invalidates a KV snapshot even if its query is unchanged", async (t) => {
  const { e, ask } = fixture(t);
  const id = e.writeMemory({ layer: "anchor", importance: 0.95, content: "山茶信笺需要装入旧款松木匣。" }).id;
  assert.match(await ask(), /松木匣/);
  e.updateMemory(id, { content: "山茶信笺需要改为放进合金盒。", override: true });
  assert.match(await ask(), /合金盒/);
  assert.doesNotMatch(await ask(), /松木匣/);
  e.updateMemory(id, { verification_state: "doubted", override: true });
  assert.doesNotMatch(await ask(), /合金盒/);
});

test("DSH ignores delayed answers and wrong parent IDs without consuming the correct pending user", (t) => {
  const { r, e, peek } = fixture(t, { crossSessionPulse: true });
  const now = Date.now();
  const say = (type, message) =>
    r.autoIngestor.handleSessionEvent("paper", { type: type + "/message", data: { message } });
  say("user", { id: "a", timestamp: now - 180000, content: "上次说的选纸实验先放一下。" });
  say("user", { id: "b", timestamp: now - 120000, content: "我打算把剩下的枫叶放进相册保存。" });
  say("assistant", { replyTo: "a", timestamp: now - 60000, content: "纸张尺寸只能选十六开。" });
  say("assistant", { replyTo: "b", timestamp: now - 160000, content: "去买一盒荧光颜料就行。" });
  assert.equal(e.db.prepare("SELECT count(*) n FROM nodes WHERE session_id='paper'").get().n, 0);
  say("assistant", { parentId: "b", timestamp: now - 30000, content: "好，枫叶风干以后再夹进相册。" });
  assert.match(peek(), /枫叶.*风干/);
  assert.doesNotMatch(peek(), /荧光|十六开/);
  const ptr = r.autoIngestor.getCompleted("paper");
  assert.equal(e.sqliteStore.getNodeById(ptr.id).session_id, "paper");
  say("user", { source: { kind: "system" }, content: "" });
  assert.equal(r.autoIngestor.getLastUserText("paper"), "");
  assert.equal(r.autoIngestor.getCompleted("paper"), undefined);
});

test("SessionStart and the project briefing exclude doubted records even after an earlier read", (t) => {
  const { e, dir } = fixture(t, { autoSessionStart: true, atlasEnabled: false, projectBriefing: true });
  const prefix = "百合工坊";
  const show = (sid) =>
    execFileSync(
      process.execPath,
      ["--no-warnings", fileURLToPath(new URL("../hooks/session-start.mjs", import.meta.url))],
      {
        input: JSON.stringify({ conversationId: sid, cwd: path.join(dir, prefix) }),
        encoding: "utf8",
        env: { ...process.env, LANXI_DATA_DIR: dir, LANXI_AZURE_SUITE: "off" },
        windowsHide: true,
        timeout: 12000,
      }
    );
  const items = [
    ["anchor", "薄荷饼干"],
    ["goals", "古典舞排练"],
    ["structural", "瓷碗托架"],
    ["knowledge", "纯白幕布"],
  ];
  const ids = items.map(
    ([layer, title]) =>
      e.writeMemory({
        layer,
        title,
        content: title + "的固定位置在一楼储藏室。",
        session_id: "room",
        project: prefix,
        importance: 0.81,
        detectConflicts: false,
      }).id
  );
  const before = show("one");
  for (const [, title] of items) assert.ok(before.includes(title), title);
  for (const id of ids) e.updateMemory(id, { verification_state: "doubted", override: true });
  const after = show("two");
  assert.ok(JSON.parse(after).injectSteps);
  for (const [, title] of items) assert.ok(!after.includes(title));
  assert.equal(e.buildProjectBriefing(prefix).nodeCount, 0);
});

test("The pulse honors verbatim patterns and tags during the SQLite fallback", (t) => {
  const { e, peek, post } = fixture(t, {
    crossSessionPulse: true,
    verbatimTags: ["only-me"],
    verbatimPatterns: ["不外带代号"],
  });
  post("附近公园的湖里今天多了两只天鹅。", { session_id: "a" });
  post("我的抽屉里藏着一枚橄榄石戒指。", { tags: ["only-me"], session_id: "b" });
  post("不外带代号，稿子会放在纸箱里面。", { session_id: "c" });
  post("这份签名的影印本将妥善保管。", { session_id: "d", extra: { verbatim: true } });
  getCrossSessionPulse(e, e.loadConfig(), { convId: "last", userText: "继续" });
  assert.match(peek(), /天鹅/);
  assert.doesNotMatch(peek(), /纸箱|戒指|签名/);
});

test("Two pending prompts with no parent cannot donate assistant text to each other", (t) => {
  const { r, e, peek } = fixture(t, { crossSessionPulse: true });
  const say = (type, message) =>
    r.autoIngestor.handleSessionEvent("mixed", { type: type + "/message", data: { message } });
  say("user", { id: "raw-private-first", content: "我上周在植物园买了一盆凤仙花。" });
  say("user", { id: "raw-private-second", content: "昨天的合唱比赛秘密口号是冲鸭。" });
  say("assistant", { id: "answer", content: "这盆花记得每周给它浇水。" });
  const [row] = e.db.prepare("SELECT * FROM nodes WHERE session_id='mixed'").all();
  assert.match(row.body, /冲鸭/);
  assert.doesNotMatch(row.body, /凤仙花|浇水|摘要/);
  assert.doesNotMatch(peek(), /凤仙花|浇水/);
  assert.doesNotMatch(row.extra_json, /raw-private/);
  const meta = JSON.parse(row.extra_json).turn_times;
  assert.match(meta.user_message, /^[a-f0-9]{16}$/u);
  assert.equal(meta.assistant_message, undefined);
  assert.equal(meta.assistant, undefined);
  assert.equal(r.autoIngestor.getCompleted("mixed"), undefined);
});
test("A pre-midnight short statement is dated by its own user message, including after a rebuild", async (t) => {
  const tick = clock(t);
  const day = new Date(2026, 8, 23, 0, 0, 15).getTime() / 1000;
  tick(day - tick(0));
  const { r, e, ask } = fixture(t, { captureShortContext: true, autoRecall: true });
  const say = (type, message) =>
    r.autoIngestor.handleSessionEvent("midnight", { type: type + "/message", data: { message } });
  say("user", { id: 1, timestamp: day - 45, content: "我今天很开心" });
  say("assistant", { id: 2, timestamp: day, replyTo: 1, content: "今晚做个好梦。" });
  const row = e.db.prepare("SELECT * FROM nodes WHERE session_id='midnight'").get();
  const times = JSON.parse(row.extra_json).turn_times;
  assert.equal(times.user, day - 45);
  assert.equal(times.user_host, true);
  assert.equal(times.assistant, undefined);
  assert.ok(row.created_at >= day);
  for (const rebuild of [false, true]) {
    if (rebuild) e.rebuildIndex();
    const daily = async (query) =>
      (await e.recallHybrid({ query, touch: false, limit: 8 })).filter((x) => x.recallHint?.via === "short-statement");
    assert.equal((await daily("我今天心情怎么样？")).length, 0);
    assert.equal((await daily("我昨天心情怎么样？"))[0].id, row.id);
    assert.match(await ask("我昨天心情怎么样？"), /我今天很开心/);
  }
  // A retry and a second day's true occurrence have identical spelling.
  const again = (at) =>
    r.autoIngestor.ingestTurn({ sessionId: "midnight", userText: "我今天很开心", assistantText: "好呀", userAt: at })
      .ingested;
  assert.equal(again(day - 45), false);
  tick(1);
  assert.equal(again(day + 1), true);
  assert.equal(again(day + 1), false);
  assert.equal(e.db.prepare("SELECT COUNT(*) n FROM nodes").get().n, 2);
});

test("Anonymous DSH events cannot supply a remembered query or borrow an unbound reply", (t) => {
  const { r, e } = fixture(t);
  const a = r.autoIngestor;
  a.handleSessionEvent({ type: "user/message", data: { content: "我把去年买的相框放在右边的抽屉。" } });
  assert.equal(a.getLastUserText(""), "");
  assert.equal(a.getLastUserText("default"), "");
  assert.equal(a.getLastUserText("named"), "");
  a.handleSessionEvent({ type: "assistant/message", data: { content: "这是另外一个窗口的回答。" } });
  const [row] = e.db.prepare("SELECT body FROM nodes WHERE session_id='default'").all();
  assert.match(row.body, /相框/);
  assert.doesNotMatch(row.body, /另一个窗口/);
});

test("A system assembly, another speaker, stale user or conflicting session cannot supply a DSH query", async (t) => {
  const { r, e, post } = fixture(t);
  const question = "山茶信笺的收纳位置";
  post();
  assert.equal(extractUserText({ sections: [{ id: "system", text: question }] }), "");
  assert.equal(
    extractUserText({
      message: { role: "assistant", content: question },
      messages: [{ role: "user", content: "真问题" }],
    }),
    "真问题"
  );
  const read = async (payload, ctx) => {
    await r.autoRecallHook(payload, ctx);
    return payload.sections
      .filter((x) => x.id === "lanxi-memory-dsh-recall")
      .map((x) => x.text)
      .join("");
  };
  const scope = { scope: { id: "same-workspace" } };
  assert.match(await read({ sections: [], text: question }, scope), /红木抽屉/);
  const sections = [{ id: "system", text: question }];
  assert.equal(await read({ sections }, scope), "");
  assert.equal(await read({ sections }, { sessionId: "B" }), "");
  const a = { sessionId: "A", sections: [], message: { role: "user", content: question } };
  assert.match(await read(a, { session: { header: { id: "A" } } }), /红木抽屉/);
  assert.equal(await read(a, { sessionId: "B" }), "");
  const ingestor = r.autoIngestor;
  ingestor.handleSessionEvent("A", { type: "user/message", sessionId: "B", data: { content: question } });
  assert.equal(ingestor.getLastUserText("A"), "");
  ingestor.handleSessionEvent("A", { type: "user/message", data: { message: { id: "A-1", content: question } } });
  assert.equal(ingestor.getLastUserText("A"), question);
  ingestor.handleSessionEvent("A", { type: "assistant/message", data: { parentId: "B-1", content: "另一边的回复" } });
  assert.equal(ingestor.getLastUserText("A"), question);
  ingestor.handleSessionEvent("A", { type: "assistant/message", data: { parentId: "A-1", content: "好的。" } });
  assert.equal(ingestor.getLastUserText("A"), "");
  ingestor.handleSessionEvent("A", {
    type: "user/message",
    data: { message: { timestamp: Date.now() - 601000, content: question } },
  });
  assert.equal(ingestor.getLastUserText("A"), "");
  assert.equal(e.db.prepare("SELECT COUNT(*) n FROM nodes WHERE session_id='A' AND body LIKE '%另一边%'").get().n, 0);
});

test("AG Stop pairs real USER_EXPLICIT/USER_INPUT and PLANNER_RESPONSE while skipping GENERIC tool outputs and hydrating transcript_full", (t) => {
  const { dir, e } = fixture(t, { crossSessionPulse: true, autoRecall: false });
  const logsDir = path.join(dir, "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  const compactPath = path.join(logsDir, "transcript.jsonl");
  const fullPath = path.join(logsDir, "transcript_full.jsonl");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const run = (rel, payload) =>
    JSON.parse(
      execFileSync(process.execPath, [path.join(root, rel)], {
        input: JSON.stringify(payload),
        env: { ...process.env, LANXI_DATA_DIR: dir },
        encoding: "utf8",
      }) || "{}"
    );

  const longUser = "请帮我核对这次星海面板的最终配色与夜间阅读字号方案：" + "细节记录".repeat(60);
  const fullReply = "已经完成星海面板夜间配色核对，尾段确认字号固定为 13px 并保留全部细节：" + "完整校验通过".repeat(80);
  const t1 = new Date(Date.now() - 40000).toISOString();
  const t2 = new Date(Date.now() - 30000).toISOString();
  const t3 = new Date(Date.now() - 10000).toISOString();
  const t4 = new Date(Date.now() - 5000).toISOString();

  const compactRows = [
    { step_index: 1, source: "USER_EXPLICIT", type: "USER_INPUT", created_at: t1, content: "<USER_REQUEST>\n帮我查一下昨天的旧日志\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal\n</ADDITIONAL_METADATA>" },
    { step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", created_at: t2, content: "昨天的旧日志已经查完。" },
    {
      step_index: 3,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: t3,
      content: `<USER_REQUEST>\n${longUser.slice(0, 80)}...`,
      truncated_fields: ["content"],
    },
    { step_index: 4, source: "MODEL", type: "PLANNER_RESPONSE", created_at: t3, content: "先读取配置", tool_calls: [{ name: "read_file" }] },
    { step_index: 5, source: "MODEL", type: "GENERIC", created_at: t3, content: "Created At: 2026-12-30\nTool output should never be paired as reply" },
    { step_index: 6, source: "MODEL", type: "GENERIC", created_at: t3, content: "Created At: 2026-12-30\nSecond tool output" },
    {
      step_index: 7,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      created_at: t4,
      content: fullReply.slice(0, 48) + "...",
      truncated_fields: ["content"],
    },
  ];
  const fullRows = [
    ...compactRows.slice(0, 2),
    {
      step_index: 3,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: t3,
      content: `<USER_REQUEST>\n${longUser}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-30.\n</ADDITIONAL_METADATA>`,
    },
    ...compactRows.slice(3, 6),
    {
      step_index: 7,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      created_at: t4,
      content: fullReply,
    },
  ];
  fs.writeFileSync(compactPath, compactRows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  fs.writeFileSync(fullPath, fullRows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");

  run("hooks/stop.mjs", {
    conversationId: "ag-real-A",
    cwd: path.join(dir, "Demo"),
    lastUserInput: longUser,
    transcriptPath: compactPath,
  });

  const row = e.db.prepare("SELECT body, extra_json FROM nodes WHERE session_id='ag-real-A'").get();
  assert.ok(row, "real Antigravity turn should be ingested");
  assert.match(row.body, /尾段确认字号固定为 13px/);
  assert.doesNotMatch(row.body, /Tool output should never be paired/);
  const extra = JSON.parse(row.extra_json || "{}");
  assert.equal(extra.turn_times?.assistant_unbound, undefined, "matched USER_EXPLICIT must bind the reply");
  assert.equal(extra.turn_times?.user_step, 3);
  assert.equal(extra.turn_times?.assistant_step, 7);

  const pre = run("hooks/pre-invocation.mjs", {
    conversationId: "ag-real-B",
    cwd: path.join(dir, "Demo"),
    lastUserInput: "继续",
  });
  const pulseMsg = pre?.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.match(pulseMsg, /星海面板/);
  assert.match(pulseMsg, /已经完成星海面板夜间配色核对/);
  assert.doesNotMatch(pulseMsg, /Tool output should never be paired/);
});
