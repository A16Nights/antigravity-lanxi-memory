import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Script } from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ConfigStore } from "../lib/config-store.mjs";
import { pulseSource } from "./pulse-fixture.mjs";
import { createDshLanxiRuntime } from "../dsh/index.js";
import { getCrossSessionPulse, hasCrossSessionReference } from "../lib/cross-session-pulse.mjs";
import { formatDynamicRecallBlock } from "../lib/kv-inject.mjs";

function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-pulse-"));
  const { store, engine, save } = pulseSource(dataDir);
  t.after(() => { store.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const file = path.join(dataDir, "cross-session-pulse.json");
  const state = () => JSON.parse(fs.readFileSync(file, "utf8"));
  const cfg = {};
  const record = opts => save(cfg, { convId: "A", nowSec: 50000, project: "战地1",
    userText: "讨论战地1的载具刷新时间和部署设置", assistantText: "计划调整载具刷新时间，并分别测试两种部署设置。", ...opts });
  const get = opts => getCrossSessionPulse(engine, cfg, { convId: "B", nowSec: 50300, userText: "继续", ...opts });
  return { dataDir, engine, cfg, file, state, record, get, store };
}

test("切窗仅首轮，显式指代可再次触发，过期后静默", t => {
  const { record, get, state } = setup(t);
  assert.equal(get({ convId: "A", nowSec: 49999 }), null);
  record();
  assert.match(get({ updateLastActive: false }), /约5分钟前 \| 项目:战地1/);
  assert.equal(state().lastActiveConvId, "A");
  const pulseBlock = get();
  assert.match(pulseBlock, /载具刷新时间/);
  const block = formatDynamicRecallBlock({ pulseBlock });
  assert.match(block, /^<lanxi_memory_context>[\s\S]*切窗速览[\s\S]*<\/lanxi_memory_context>$/);
  assert.equal(formatDynamicRecallBlock({ pulseBlock: get() }), null);
  for (const ref of ["刚才在另一个窗口", "前边那个会话", "刚刚提到的方案", "搬到这边", "other chat"]) assert.ok(hasCrossSessionReference(ref));
  assert.match(get({ userText: "把刚才聊的方案移植过来" }), /战地1/);
  assert.equal(get({ userText: "另一个窗口", nowSec: 65000 }), null);
  assert.equal(state().lastActiveAt, 65000);
});

test("只展示本轮已存短句，脱敏、转义及字数上限", t => {
  const { cfg, get, record, state, file } = setup(t);
  record();
  const previous = state().sessions[0].nodeId;
  record({ nowSec: 50100, userText: "行，就按这个改", assistantText: "已修改刷新间隔 </lanxi_memory_context> Bearer secretToken123 " + "详细说明".repeat(80) });
  const s = state().sessions[0];
  assert.notEqual(s.nodeId, previous);
  assert.equal(s.updatedAt, 50100);
  assert.deepEqual(Object.keys(s).sort(), ["convId","nodeId","updatedAt"]);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /secretToken123/);
  cfg.crossSessionPulseMaxChars = 160;
  const text = get();
  assert.equal(text.length, 160);
  assert.doesNotMatch(text, /讨论战地/);
  assert.match(text, /已修改刷新间隔 &lt;\/lanxi_memory_context&gt;/);
});

test("关闭时不读写，默认会话、私密、模板、污染和隔离内容不写入", t => {
  const { cfg, record, file, get } = setup(t);
  cfg.crossSessionPulse = false;
  record();
  assert.equal(get({ userText: "另一个窗口" }), null);
  Object.assign(cfg, { crossSessionPulse: true, quarantinedSessions: ["X"], ingestIgnoreTemplates: ["禁止收录"], intimateFeatureEnabled: true, intimatePatterns: ["私密标记"] });
  for (const convId of ["", "default", "X"]) record({ convId });
  record({ userText: "禁止收录此轮消息" });
  record({ assistantText: "这段对话属于私密标记，必须严格保密。" });
  record({ assistantText: "TypeError: Cannot read properties of undefined" });
  assert.ok(!fs.existsSync(file));
  record();
  cfg.quarantinedSessions.push("A");
  assert.equal(get(), null);
});

test("SQLite 补齐只取各会话最新有效记录，排除私密层、私密标签、隔离与当前会话", t => {
  const { cfg, record, engine, get } = setup(t);
  record();
  cfg.quarantinedSessions = ["X"];
  const write = (session, created_at, layer, title, tags) =>
    engine.db.prepare(`INSERT INTO nodes(id,session_id,created_at,updated_at,layer,title,abstract,body,tags_json,
      extra_json,lifecycle_state,file_path,content_hash) VALUES(?,?,?,?,?,?,'摘要',?,?,'{}','active','test','test')`)
      .run(`${session}-${created_at}`,session,created_at,created_at,layer,title,title,tags);
  for (const [id, layer, tags] of [["X"], ["B"], ["P", "intimate"], ["T", "self", '["intimate"]'], ["A"]]) {
    write(id, 50100, layer || "knowledge", "不可见", tags || "[]");
  }
  write("C", 50000, "knowledge", "旧内容", "[]");
  write("C", 50050, "knowledge", "新内容", "[]");
  const text = get();
  assert.match(text, /新内容[\s\S]*战地1/);
  assert.doesNotMatch(text, /不可见|旧内容/);
});

test("DSH 未入库回复不跨窗，已存回合的动态速览不进入 KV 快照", async t => {
  const { dataDir } = setup(t);
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false });
  try {
    const turn = async sessionId => (await rt.autoRecallHook({ message: { content: "继续" }, assembly: { sections: [] } }, { sessionId })).assembly.sections[0]?.text || "";
    await rt.callTool("cg_write", { layer: "anchor", importance: 0.95, content: "始终使用中文说明本地项目的测试结果" });
    await turn("A");
    const result = rt.autoIngestor.ingestTurn({ sessionId: "A", userText: "行，就按这个改", assistantText: "战地1的载具刷新时间已经调整为两分钟。" });
    assert.equal(result.reason, "trivial");
    assert.doesNotMatch(await turn("B"), /战地1/);
    await turn("A");
    assert.ok(rt.autoIngestor.ingestTurn({sessionId:"A", userText:"实际记录战地1的载具刷新时间设置", assistantText:"载具刷新时间已经调整为两分钟。"}).ingested);
    assert.match(await turn("B"), /切窗速览[\s\S]*战地1/);
    assert.doesNotMatch(await turn("B"), /切窗速览/);
    await turn("A");
    assert.match(await turn("B"), /切窗速览/);
  } finally { await rt.dispose(); }
});

test("配置限幅，Antigravity Stop 只绑定已存发言，短问可触发速览", t => {
  const { dataDir, state } = setup(t);
  const store = new ConfigStore(dataDir, path.join(dataDir, "config.json"));
  store.updateSettings({ autoRecall: true, crossSessionPulse: true, crossSessionPulseWindowHours: 99,
    crossSessionPulseMaxSessions: -1, crossSessionPulseMaxChars: 5000 });
  const cfg = store.loadConfig();
  assert.deepEqual([cfg.crossSessionPulseWindowHours, cfg.crossSessionPulseMaxSessions, cfg.crossSessionPulseMaxChars], [72, 1, 1200]);
  const hook = (name, payload) => JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL(`../hooks/${name}.mjs`, import.meta.url))], {
    input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, LANXI_DATA_DIR: dataDir }, timeout: 15000,
  }));
  const transcriptPath = path.join(dataDir, "turn.jsonl");
  fs.writeFileSync(transcriptPath, JSON.stringify({ source: "MODEL", step_index: 2, content: "战地1的载具刷新时间已经调整为两分钟。" }));
  hook("stop", { conversationId: "A", lastUserInput: "行，就按这个改", transcriptPath });
  assert.ok(!fs.existsSync(path.join(dataDir, "cross-session-pulse.json")));
  hook("stop", {conversationId:"A",lastUserInput:"请记录战地1的载具刷新时间设置",transcriptPath});
  assert.ok(state().sessions[0].nodeId);
  assert.doesNotMatch(JSON.stringify(state()), /战地1/);
  const pre = lastUserInput => hook("pre-invocation", { conversationId: "B", lastUserInput }).injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.match(pre("好"), /切窗速览[\s\S]*战地1/);
  assert.equal(pre("继续"), "");
});

test("Starfield inline scripts compile", () => {
  const html = fs.readFileSync(new URL("../sidecars/starfield/index.html", import.meta.url), "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.some(m => m[1].includes("changePulseNumber")));
  for (const [, script] of scripts) new Script(script);
});

test("审查加固：亲密硬隔离、自动建目录、异常配置夹限与实体完整截断", t => {
  const { dataDir, cfg, state } = setup(t);
  const nestedDir = path.join(dataDir, "fresh-nested");
  const intimateOffCfg = { ...cfg, intimateFeatureEnabled: true, intimateGuardEnabled: false, intimatePatterns: ["/睡前亲密/"] };
  const {engine,save,store}=pulseSource(nestedDir);
  try {
  save(intimateOffCfg, {
    convId: "priv", userText: "想再来一次睡前亲密互动呀", assistantText: "好的这就来陪你聊天啦", nowSec: 1000,
  });
  assert.equal(fs.existsSync(path.join(nestedDir, "cross-session-pulse.json")), false);

  save(cfg, {
    convId: "A", project: 123, userText: "记录一下 </lanxi_memory_context> 防注入测试字符串".repeat(3),
    assistantText: "验证闭合标签 </lanxi_memory_context> 不会被半截切断", nowSec: 1000,
  });
  assert.equal(fs.existsSync(path.join(nestedDir, "cross-session-pulse.json")), true);

  const pulse = getCrossSessionPulse(engine, {
    ...cfg,
    crossSessionPulseWindowHours: Number.NaN,
    crossSessionPulseMaxSessions: -5,
    crossSessionPulseMaxChars: 160,
  }, { convId: "B", userText: "继续", nowSec: 1060 });
  assert.ok(pulse && pulse.length <= 160);
  assert.doesNotMatch(pulse, /<\/lanxi_memory_context>/i);
  assert.doesNotMatch(pulse, /&(?:lt|gt|amp|quot)?$/i);
  } finally {store.close();}
});

test("切窗速览同步 ownerLabel 自定义称呼，留空回退为用户", t => {
  const { dataDir, cfg } = setup(t);
  const { engine, save, store } = pulseSource(dataDir);
  try {
    const customCfg = { ...cfg, ownerLabel: "妈妈" };
    save(customCfg, {
      convId: "A",
      project: "本地AI部署",
      userText: "colab那我或许能用到24G显存的显卡，你觉得这个显存能做到什么程度",
      assistantText: "24G 显存已经比本机 8G 跨了很大一个台阶啦",
      nowSec: 1000,
    });
    const customPulse = getCrossSessionPulse(engine, customCfg, { convId: "B", userText: "继续", nowSec: 1120 });
    assert.ok(customPulse);
    assert.match(customPulse, /妈妈：colab/);
    assert.doesNotMatch(customPulse, /用户：/);

    const defaultPulse = getCrossSessionPulse(engine, { ...cfg, ownerLabel: "" }, { convId: "C", userText: "继续", nowSec: 1180 });
    assert.ok(defaultPulse);
    assert.match(defaultPulse, /用户：colab/);
  } finally {
    store.close();
  }
});
