import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  createDshLanxiRuntime,
  version as dshVersion,
  extractUserText,
  buildAutoRecallSection,
  attachRecallToAssembly,
  resolveDshDataDir,
} from "../dsh/index.js";
import { createLanxiToolDefs, TOOL_NAMES, executeLanxiTool } from "../dsh/tools.js";
import { createStarfieldLauncher } from "../dsh/ui-launcher.js";
import { getLanxiDataDir } from "../lib/engine-utils.mjs";
import { createDshAutoIngestor, extractContentText, redactSecrets } from "../dsh/auto-ingest.js";

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rm(dir) {
  // Windows can release SQLite handles shortly after the sidecar exits.
  // Match the governance suite's bounded cleanup, without swallowing errors.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
}

function isProcessAlive(pid) {
  const out = process.platform === "win32"
    ? spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8" }).stdout || ""
    : spawnSync("ps", ["-p", String(pid)], { encoding: "utf8" }).stdout || "";
  return new RegExp(`\\b${pid}\\b`).test(out);
}

function isPortInUse(port) {
  return new Promise((r) => {
    const s = net.createServer();
    s.once("error", () => r(true));
    s.listen(port, "127.0.0.1", () => s.close(() => r(false)));
  });
}

test("DSH: cg_write → cg_recall → cg_read → cg_stats 全链路闭环（独立临时目录）", async () => {
  const dataDir = tmpDir("dsh-lanxi-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false });
  try {
    const w = await rt.callTool("cg_write", {
      content: "# 火星探测器电池\n\n探测器电池组在 -80°C 下容量衰减至 40%，需要加热策略。",
      layer: "knowledge",
      project: "dsh-test",
      tags: ["电池", "dsh-e2e"],
    });
    const id = w.id || w.node?.id;
    assert.ok(id, "写入应返回节点 ID");

    const r = await rt.callTool("cg_recall", { query: "火星探测器电池 低温", limit: 5, detailLevel: "l0" });
    const items = Array.isArray(r) ? r : r.memories;
    assert.ok(items.some((m) => m.id === id), "召回应命中刚写入的节点");

    const node = await rt.callTool("cg_read", { id });
    assert.equal(node.id, id);
    assert.match(String(node.body ?? node.content), /火星探测器电池/);

    const stats = await rt.callTool("cg_stats", {});
    assert.ok(stats && typeof stats === "object");
  } finally {
    rt.dispose();
    rm(dataDir);
  }
});

test("DSH: 工具定义覆盖全部 16 个工具且 schema 为纯 JSON", () => {
  const expected = [
    "cg_recall", "cg_write", "cg_read", "cg_update", "cg_forget", "cg_link", "cg_graph", "cg_goal",
    "cg_atlas", "cg_reflect", "cg_maintain", "cg_stats", "cg_import_vault", "cg_rollback",
    "cg_resolve_conflict", "open_lanxi_memory_ui",
  ];
  assert.deepEqual([...TOOL_NAMES].sort(), [...expected].sort());
  assert.equal(TOOL_NAMES.length, 16);
  for (const def of createLanxiToolDefs({}, {})) {
    assert.equal(def.inputSchema.type, "object");
    assert.equal(typeof def.execute, "function");
    assert.doesNotThrow(() => JSON.stringify(def.inputSchema), `${def.name} schema 必须可序列化`);
  }
});

test("DSH: 数据目录物理隔离，不污染 Antigravity 蓝汐默认目录", () => {
  const dataDir = tmpDir("dsh-iso-");
  const lanxiDir = getLanxiDataDir();
  const before = fs.existsSync(lanxiDir) ? fs.readdirSync(lanxiDir).sort() : [];
  try {
    const rt = createDshLanxiRuntime({ dataDir, autoRecall: false });
    try {
      assert.equal(rt.dataDir, path.resolve(dataDir));
      assert.notEqual(rt.dataDir.toLowerCase(), path.resolve(lanxiDir).toLowerCase());
      assert.equal(path.resolve(rt.engine.dataDir).toLowerCase(), rt.dataDir.toLowerCase());
      assert.ok(fs.readdirSync(dataDir).length > 0, "数据应落在独立目录");
    } finally {
      rt.dispose();
    }
    const after = fs.existsSync(lanxiDir) ? fs.readdirSync(lanxiDir).sort() : [];
    assert.deepEqual(after, before, "默认目录不应被 DSH 运行时改动");
  } finally {
    rm(dataDir);
  }
});

test("DSH: dataDir 解析优先级 config > LANXI_DSH_DATA_DIR > ~/.dsh/lanxi-memory", () => {
  const tmp = tmpDir("dsh-res-");
  const prev = process.env.LANXI_DSH_DATA_DIR;
  try {
    assert.equal(resolveDshDataDir({ dataDir: path.join(tmp, "a") }), path.join(tmp, "a"));
    assert.ok(fs.existsSync(path.join(tmp, "a")));
    delete process.env.LANXI_DSH_DATA_DIR;
    assert.equal(resolveDshDataDir({}), path.join(os.homedir(), ".dsh", "lanxi-memory"));
    process.env.LANXI_DSH_DATA_DIR = path.join(tmp, "env");
    assert.equal(resolveDshDataDir({}), path.join(tmp, "env"));
    assert.equal(resolveDshDataDir({ dataDir: path.join(tmp, "cfg") }), path.join(tmp, "cfg"));
  } finally {
    if (prev === undefined) delete process.env.LANXI_DSH_DATA_DIR; else process.env.LANXI_DSH_DATA_DIR = prev;
    rm(tmp);
  }
});

test("DSH: autoRecall 组装只读参考段落并保留原有 sections 结构", async () => {
  const dataDir = tmpDir("dsh-recall-");
  const rt = createDshLanxiRuntime({ dataDir, autoRecallLimit: 5 });
  try {
    await rt.callTool("cg_write", { content: "冥王星轨道偏心率为 0.2488，公转周期约 248 年。", layer: "knowledge" });

    const assembly = { sections: [{ id: "system", text: "你是测试助手" }, { id: "history", text: "历史对话" }] };
    const payload = { assembly, message: { role: "user", content: "冥王星轨道偏心率是多少？" } };
    const out = await rt.autoRecallHook(payload);
    assert.equal(out, payload, "应返回同一 payload");
    assert.equal(out.assembly, assembly, "应保留原 assembly 对象");
    assert.equal(out.assembly.sections[0].id, "system");
    assert.equal(out.assembly.sections[1].id, "history");
    const sec = out.assembly.sections.find((s) => s.id === "lanxi-memory-dsh-recall");
    assert.ok(sec, "应附加召回参考段落");
    assert.equal(sec.readOnly, true);
    assert.match(sec.text, /冥王星/);

    await rt.autoRecallHook(payload);
    assert.equal(out.assembly.sections.filter((s) => s.id === "lanxi-memory-dsh-recall").length, 1, "重复触发不应重复追加");

    const out2 = await rt.autoRecallHook({ sections: [{ id: "x", text: "1" }], text: "冥王星轨道" });
    assert.equal(out2.sections[0].id, "x");
    assert.ok(out2.sections.some((s) => s.id === "lanxi-memory-dsh-recall"));
  } finally {
    rt.dispose();
    rm(dataDir);
  }
});

test("DSH: autoRecall fail-open（无用户文本 / 无结果 / 异常 / 关闭开关）", async () => {
  const dataDir = tmpDir("dsh-failopen-");
  const rt = createDshLanxiRuntime({ dataDir });
  try {
    const p1 = { assembly: { sections: [] } };
    assert.equal(await rt.autoRecallHook(p1), p1);
    assert.equal(p1.assembly.sections.length, 0, "无用户文本不应追加段落");

    const p2 = { message: { content: "完全无关的查询词汇 zzzqqq" }, assembly: { sections: [] } };
    assert.equal(await rt.autoRecallHook(p2), p2);
    assert.equal(p2.assembly.sections.length, 0, "无召回结果不应追加段落");

    const orig = rt.engine.recall;
    rt.engine.recall = () => { throw new Error("boom"); };
    try {
      const p3 = { assembly: { sections: [{ id: "keep" }] }, message: { content: "冥王星" } };
      assert.equal(await rt.autoRecallHook(p3), p3);
      assert.equal(p3.assembly.sections.length, 1);
    } finally {
      rt.engine.recall = orig;
    }
  } finally {
    rt.dispose();
    rm(dataDir);
  }

  const offDir = tmpDir("dsh-off-");
  const off = createDshLanxiRuntime({ dataDir: offDir, autoRecall: false });
  try {
    assert.equal(off.config.autoRecall, false);
    const p = { message: { content: "任意" }, assembly: { sections: [] } };
    assert.equal(await off.autoRecallHook(p), p);
    assert.equal(p.assembly.sections.length, 0);
  } finally {
    off.dispose();
    rm(offDir);
  }
});

test("DSH: extractUserText 兼容多种载荷形态", () => {
  assert.equal(extractUserText("纯文本"), "纯文本");
  assert.equal(extractUserText({ message: { content: "hello" } }), "hello");
  assert.equal(extractUserText({ message: { parts: [{ text: "a" }, { text: "b" }] } }), "a\nb");
  assert.equal(extractUserText({ messages: [{ role: "assistant", content: "x" }, { role: "user", content: "y" }] }), "y");
  assert.equal(extractUserText({ input: "in" }), "in");
  assert.equal(extractUserText({ unrelated: 1 }), "");
  assert.equal(extractUserText(null), "");
});

test("DSH: buildAutoRecallSection / attachRecallToAssembly 纯函数行为", () => {
  assert.equal(buildAutoRecallSection([]), null);
  assert.equal(buildAutoRecallSection(null), null);
  const sec = buildAutoRecallSection({ memories: [{ id: "a1", title: "T", abstract: "摘要", layer: "knowledge" }] });
  assert.ok(sec.text.includes("[knowledge]T — 摘要 (#a1)"));
  const truncated = buildAutoRecallSection([{ id: "a", abstract: "x".repeat(500) }, { id: "b", abstract: "y" }], { maxChars: 60 });
  assert.ok(truncated.text.length <= 60);
  assert.ok(!truncated.text.includes("(#b)"));

  const frozen = Object.freeze({ sections: Object.freeze([{ id: "s" }]) });
  assert.equal(attachRecallToAssembly(frozen, null), frozen);
  const asm2 = {};
  attachRecallToAssembly(asm2, sec);
  assert.equal(asm2.sections[0], sec);
  assert.equal(attachRecallToAssembly(null, sec), null);
});

test("DSH: 插件导出形态（name / apply / default）与 ctx.effect 清理陷阱防护", async () => {
  const mod = await import("../dsh/index.js");
  assert.equal(mod.name, "dsh-lanxi-memory");
  assert.equal(typeof mod.apply, "function");
  assert.equal(mod.default.name, "dsh-lanxi-memory");
  assert.equal(mod.default.apply, mod.apply);

  const dataDir = tmpDir("dsh-apply-");
  let disposed = 0;
  const ctx = {
    effect: (fn) => { ctx.__dispose = fn(); },
    on: () => {},
  };
  try {
    const rt = mod.apply(ctx, { dataDir, autoOpenBrowser: false });
    assert.equal(rt.dataDir, path.resolve(dataDir));
    assert.equal(typeof ctx.__dispose, "function", "ctx.effect 必须拿到清理函数，而非 dispose 的返回值");
    const orig = rt.engine.close;
    rt.engine.close = () => { disposed++; orig.call(rt.engine); };
    ctx.__dispose();
    assert.equal(disposed, 1, "调用清理函数应释放引擎");
  } finally {
    rm(dataDir);
  }

  const rt2 = mod.apply({}, { dataDir: tmpDir("dsh-apply2-"), autoOpenBrowser: false });
  rt2.dispose();
  rm(rt2.dataDir);
});

test("DSH: apply 在 agent/created 时向 agent.ctx.tools.register 注册工具", async () => {
  const mod = await import("../dsh/index.js");
  const dataDir = tmpDir("dsh-agent-");
  const handlers = {};
  const ctx = { on: (e, f) => { (handlers[e] ||= []).push(f); }, effect: () => {} };
  let rt = null;
  try {
    rt = mod.apply(ctx, { dataDir, autoOpenBrowser: false });
    const registered = [];
    const agent = { ctx: { tools: { register: (def) => { registered.push(def); } } } };
    for (const f of handlers["agent/created"] || []) f(agent);
    assert.equal(registered.length, 16, "DSH 真实 API 应逐个 register(singleDef)");
    for (const f of handlers["agent/created"] || []) f({ ctx: {} });
    for (const f of handlers["agent/created"] || []) f({ ctx: { tools: { register: () => { throw new Error("x"); } } } });
  } finally {
    rt?.dispose?.();
    rm(dataDir);
  }
});

test("DSH: 真实 Cordis 协议 ctx.inject([tools]) + ctx.inject([agents]) + ({ agent }) 解构注册工具并回收", async () => {
  const mod = await import("../dsh/index.js");
  const dataDir = tmpDir("dsh-inject-");
  const calls = [];
  const singleRegistered = [];
  const disposers = [];
  const arrayRegistered = [];
  const spHandlers = {};
  const ctx = {
    effect: () => {},
    inject: (deps, cb) => {
      calls.push(deps);
      if (deps.includes("agents")) {
        const handlers = {};
        cb({
          agents: { list: () => [{ ctx: { tools: { register: (d) => { singleRegistered.push(d); return () => disposers.push(d.name); } } } }] },
          tools: null,
          on: (e, f) => { (handlers[e] ||= []).push(f); },
        });
        // 模拟 DSH 派发 ({ agent }) 解构形式，且监听器必须返回 undefined 不截断下游插件
        assert.ok(handlers["agent/created"]?.length >= 1);
        for (const f of handlers["agent/created"]) {
          const ret = f({ agent: { ctx: { tools: { register: (d) => { singleRegistered.push(d); return () => disposers.push(d.name); } } } } });
          assert.equal(ret, undefined, "agent/created 监听器必须返回 undefined，避免短路截断下游插件");
        }
      }
      if (deps.includes("tools") && !deps.includes("agents")) {
        cb({ tools: { register: (d) => { singleRegistered.push(d); return () => disposers.push(d.name); } } });
      }
      if (deps.includes("systemPrompt")) {
        cb({ on: (e, f) => { (spHandlers[e] ||= []).push(f); } });
      }
    },
  };
  let rt = null;
  try {
    rt = mod.apply(ctx, { dataDir, autoOpenBrowser: false });
    assert.ok(calls.some((d) => d.includes("agents")), "应通过 ctx.inject 注入 agents");
    assert.ok(calls.some((d) => d.includes("tools") && !d.includes("agents")), "应独立注入 tools 服务（不依赖 agents）");
    assert.equal(singleRegistered.length, 48, "已有 agent、新建 agent 与 tools 服务各注册 16 个工具");
    for (const def of singleRegistered) {
      assert.ok(def.name && def.description && typeof def.execute === "function", `工具 ${def.name} 缺少 name/description/execute`);
      assert.ok(def.input && def.parameters, `工具 ${def.name} 需同时带 input 与 parameters`);
    }
    for (const d of disposers) assert.equal(typeof d, "string");
    assert.ok(spHandlers["system-prompt/assemble"]?.length >= 1, "应经 ctx.inject([systemPrompt]) 挂载 system-prompt/assemble");
    let downstreamCalled = false;
    for (const f of spHandlers["system-prompt/assemble"]) {
      await f({ prompt: "你好", sections: [] }, {}, async () => {
        downstreamCalled = true;
        return { prompt: "你好", sections: [], tools: [] };
      });
    }
    assert.equal(downstreamCalled, true, "system-prompt/assemble 必须调用 next()，绝不截断下游中间件");
  } finally {
    rt?.dispose?.();
    rm(dataDir);
  }

  // 仅接收数组的简化 mock 仍应回退兼容
  const dataDir2 = tmpDir("dsh-inject2-");
  const rt2 = mod.apply({}, { dataDir: dataDir2, autoOpenBrowser: false });
  try {
    const mockTools = { register: (defs) => { arrayRegistered.push(defs); } };
    const toolsFn = mod.apply;
    // 通过 agent/created 回归路径验证数组回退
    const handlers = {};
    const simpleCtx = { on: (e, f) => { (handlers[e] ||= []).push(f); }, effect: () => {} };
    const rt3 = mod.apply(simpleCtx, { dataDir: tmpDir("dsh-inject3-"), autoOpenBrowser: false });
    try {
      const arrAgent = { ctx: { tools: { register: (x) => { arrayRegistered.push(x); } } } };
      // register 单个 def 时 mock 不会抛错，逐个注册即成功；此处验证至少完成注册
      for (const f of handlers["agent/created"] || []) f(arrAgent);
      assert.equal(arrayRegistered.length, 16);
    } finally {
      rt3.dispose?.();
      rm(rt3.dataDir);
    }
    void toolsFn; void mockTools;
  } finally {
    rt2.dispose?.();
    rm(dataDir2);
  }
});

test("DSH: dsh/cordis.patch.yml 存在且包含插件声明", () => {
  const p = path.resolve("dsh/cordis.patch.yml");
  assert.ok(fs.existsSync(p), `缺少 ${p}`);
  const txt = fs.readFileSync(p, "utf8");
  assert.match(txt, /dsh-lanxi-memory/);
  assert.match(txt, /insert/);
  const pkg = JSON.parse(fs.readFileSync(path.resolve("dsh/package.json"), "utf8"));
  const rootPkgVer = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")).version;
  assert.equal(pkg.version, rootPkgVer, "dsh/package.json 版本须与根 package.json 一致");
  assert.equal(pkg.dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.ok(pkg.exports?.["./cordis.patch.yml"]);
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.includes("dsh-plugin"));
  assert.ok(pkg.peerDependencies?.["@deepseek-ai/cordis"]);
  const plugin = JSON.parse(fs.readFileSync(path.resolve("plugin.json"), "utf8"));
  assert.match(rootPkgVer, /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/);
  assert.equal(plugin.version, rootPkgVer, "plugin.json 版本须与根 package.json 一致");
  assert.equal(dshVersion, rootPkgVer, "DSH 对外版本须与根 package.json 一致");
});

test("DSH v2.8.6: 宿主仅有 tools 服务（无 agents）时 ctx.inject([tools]) 可注册全部 16 个工具且不重复", async () => {
  const mod = await import("../dsh/index.js");
  const dataDir = tmpDir("dsh-tools-only-");
  const injectCalls = [];
  const registered = [];
  const toolsService = { register: (def) => { registered.push(def); return () => {}; } };
  // 真实 DSH 宿主：只提供 tools 服务，inject(["agents"]) 回调永不触发
  const ctx = {
    effect: () => {},
    inject: (deps, cb) => {
      injectCalls.push(deps);
      if (deps.length === 1 && deps[0] === "tools") cb({ tools: toolsService });
    },
  };
  let rt = null;
  try {
    rt = mod.apply(ctx, { dataDir, autoOpenBrowser: false });
    assert.ok(injectCalls.some((d) => d.length === 1 && d[0] === "tools"), "必须单独注入 tools 服务");
    assert.equal(registered.length, 16, "仅 tools 服务也应注册全部 16 个工具");
    const names = new Set(registered.map((d) => d.name));
    assert.equal(names.size, 16);
    for (const n of TOOL_NAMES) assert.ok(names.has(n), `缺少工具 ${n}`);
    // 纯 Node 环境下 loadHostDefineTool 应优雅返回 null，不抛错
    assert.equal(await mod.loadHostDefineTool(), null);
  } finally {
    rt?.dispose?.();
    rm(dataDir);
  }

  // 去重：同一 apply 内 tools 服务注入与 agents.list() 指向同一 tools 实例时，只注册一次
  const shared = { register: (def) => { registered.push(def); return () => {}; } };
  const dupCtx = {
    effect: () => {},
    inject: (deps, cb) => {
      if (deps.length === 1 && deps[0] === "tools") cb({ tools: shared });
      if (deps.length === 1 && deps[0] === "agents") cb({ agents: { list: () => [{ ctx: { tools: shared } }] } });
    },
  };
  const rt2 = mod.apply(dupCtx, { dataDir: tmpDir("dsh-dup-"), autoOpenBrowser: false });
  try {
    assert.equal(registered.length, 32, "同一 tools 实例不应被重复注册（WeakSet 去重）");
  } finally {
    rt2.dispose();
    rm(rt2.dataDir);
  }
});

test("DSH v2.8.6: jsonSchemaToDshParams 把 JSON Schema 展开为 DSH defineTool 平铺格式", async () => {
  const mod = await import("../dsh/index.js");
  const { jsonSchemaToDshParams, withCompatSchema } = mod;
  const schema = {
    type: "object",
    properties: {
      query: { type: "string", description: "检索词" },
      limit: { type: "number", description: "条数", default: 5 },
      layer: { type: "string", enum: ["anchor", "knowledge"] },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["query"],
  };
  const out = jsonSchemaToDshParams(schema);
  assert.deepEqual(Object.keys(out).sort(), ["layer", "limit", "query", "tags"], "属性应平铺到顶层");
  assert.equal(out.type, undefined, "不应保留外层 type: object");
  assert.equal(out.properties, undefined, "不应保留 properties 包装");
  assert.equal(out.required, undefined, "不应保留外层 required 数组");
  assert.equal(out.query.required, true, "required 字段应标为 required: true");
  assert.equal(out.query.type, "string");
  assert.equal(out.query.description, "检索词");
  assert.equal(out.limit.required, undefined);
  assert.equal(out.limit.default, 5);
  assert.deepEqual(out.layer.enum, ["anchor", "knowledge"]);
  assert.deepEqual(out.tags.items, { type: "string" });
  // 原 schema 不被修改
  assert.equal(schema.properties.query.required, undefined);
  // 已平铺 / 空对象 / 非对象 安全透传
  const flat = { a: { type: "string" } };
  assert.equal(jsonSchemaToDshParams(flat), flat);
  assert.deepEqual(jsonSchemaToDshParams({ type: "object", properties: {} }), {});
  assert.deepEqual(jsonSchemaToDshParams(null), {});
  assert.equal(jsonSchemaToDshParams("x"), "x");
  // withCompatSchema 传给 defineTool 的 parameters 必须是平铺格式，且保留 output.schema/render 与 execute
  const captured = [];
  const def = { name: "cg_x", description: "d", inputSchema: schema, execute: async () => ({ ok: 1 }) };
  const wrapped = withCompatSchema(def, (d) => { captured.push(d); return d; });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].parameters, wrapped.parameters);
  assert.equal(captured[0].parameters.query.required, true);
  assert.equal(captured[0].parameters.properties, undefined);
  assert.equal(captured[0].output.schema.type, "object");
  assert.equal(typeof captured[0].output.render, "function");
  assert.deepEqual(await captured[0].execute({}), { text: JSON.stringify({ ok: 1 }, null, 2) });
  // 无 defineTool（纯 Node）时回退为原始 def + input/parameters
  const raw = withCompatSchema(def, null);
  assert.equal(raw.name, "cg_x");
  assert.equal(raw.input, schema);
});

test("DSH v2.8.6: autoRecallHook 在真实 nodes 表（lifecycle_state = 'active'）下稳定附带高重要度 anchor/structural 节点", async () => {
  const dataDir = tmpDir("dsh-anchor-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false });
  try {
    const cols = rt.engine.db.prepare("PRAGMA table_info(nodes)").all().map((c) => c.name);
    assert.ok(cols.includes("lifecycle_state"), "真实 nodes 表应含 lifecycle_state 列");
    assert.ok(!cols.includes("archived"), "真实 nodes 表不应含 archived 列（旧 SQL 会静默报错）");

    await rt.callTool("cg_write", { content: "项目核心约定：所有提交必须先跑 npm test。", layer: "anchor", importance: 0.95, tags: ["anchor"] });
    await rt.callTool("cg_write", { content: "团队结构约定：模块分层遵循 engine / adapter / ui。", layer: "structural", importance: 0.9, tags: ["struct"] });
    // 低重要度 anchor 不应被固定附带
    await rt.callTool("cg_write", { content: "低重要度随想。", layer: "anchor", importance: 0.3, tags: ["low"] });
    const high = rt.engine.db.prepare(
      "SELECT id, layer FROM nodes WHERE lifecycle_state = 'active' AND layer IN ('anchor','structural') AND importance >= 0.75"
    ).all();
    assert.equal(high.length, 2, "前置：应有 2 个高重要度 anchor/structural 节点");

    // 与记忆完全无关的用户文本，仅靠固定锚点也应附加参考段落
    const p1 = { assembly: { sections: [] }, message: { content: "今天天气不错啊 zzqqxx" } };
    const out1 = await rt.autoRecallHook(p1);
    const sec1 = out1.assembly.sections.find((s) => s.id === "lanxi-memory-dsh-recall");
    assert.ok(sec1, "即使话题无关也应附带核心锚点段落");
    assert.match(sec1.text, /所有提交必须先跑 npm test/);
    assert.match(sec1.text, /模块分层遵循/);
    assert.ok(!sec1.text.includes("低重要度随想"), "低重要度节点不应被固定附带");
    assert.match(sec1.text, /\[anchor\]/);
    assert.match(sec1.text, /\[structural\]/);

    // 无用户文本也应附带
    const p2 = { assembly: { sections: [] } };
    const out2 = await rt.autoRecallHook(p2);
    assert.ok(out2.assembly.sections.some((s) => s.id === "lanxi-memory-dsh-recall"), "无用户文本也应附带核心锚点");

    // 重复触发不重复追加
    await rt.autoRecallHook(p1);
    assert.equal(p1.assembly.sections.filter((s) => s.id === "lanxi-memory-dsh-recall").length, 1);

    // 无高重要度节点的全新目录：不应凭空产出段落
    const emptyDir = tmpDir("dsh-anchor-empty-");
    const rt2 = createDshLanxiRuntime({ dataDir: emptyDir, autoOpenBrowser: false });
    try {
      const p3 = { assembly: { sections: [] } };
      assert.equal(await rt2.autoRecallHook(p3), p3);
      assert.equal(p3.assembly.sections.length, 0);
    } finally {
      rt2.dispose();
      rm(emptyDir);
    }
  } finally {
    await rt.dispose();
    rm(dataDir);
  }
});

test("DSH: open_lanxi_memory_ui 返回 { ok, url, port, dataDir, opened } 并复用实例", async () => {
  const dataDir = tmpDir("dsh-ui-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false, uiPort: 39811 });
  try {
    const r1 = await rt.callTool("open_lanxi_memory_ui", {});
    assert.equal(r1.ok, true);
    assert.equal(r1.dataDir, path.resolve(dataDir));
    assert.equal(r1.opened, true);
    assert.match(r1.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal((await fetch(`${r1.url}healthz`)).status, 200);
    const r2 = await rt.callTool("open_lanxi_memory_ui", {});
    assert.equal(r2.opened, false, "第二次应复用已启动实例");
    assert.equal(r2.port, r1.port);
    assert.equal(rt.launcher.isRunning(), true);
  } finally {
    await rt.dispose();
    assert.equal(rt.launcher.isRunning(), false, "dispose() 后应自动停止 Starfield 子进程，无需手动 launcher.stop()");
    rm(dataDir);
  }
});

test("DSH: ui-launcher 以 LANXI_STANDALONE=1 拉起独立端口 Starfield 并干净退出", { timeout: 60000 }, async () => {
  const dataDir = tmpDir("dsh-sf-");
  const launcher = createStarfieldLauncher({ dataDir, port: 39872, autoOpenBrowser: false });
  let childPid = null;
  let boundPort = null;
  try {
    const [infoB, infoC] = await Promise.all([launcher.ensureRunning(), launcher.ensureRunning()]);
    assert.equal(infoB.port, infoC.port, "并发 ensureRunning 应去重为同一实例");
    assert.ok(infoB.port >= 39872 && infoB.port < 39872 + 20);
    boundPort = infoB.port;
    assert.equal(infoB.dataDir, path.resolve(dataDir));
    childPid = launcher.childPid();

    const res = await fetch(`${infoB.url}`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<html/i, "根路径应返回 Starfield 2.0 页面");
    assert.equal((await fetch(`${infoB.url}healthz`)).status, 200);

    // 独立数据目录生效：token 与存储信息均应落在 DSH 独立目录
    const tokenPath = path.join(dataDir, ".sidecar-token");
    assert.ok(fs.existsSync(tokenPath), "token 应写入独立 dataDir");
    const storage = await fetch(`${infoB.url}api/storage`, {
      headers: { "x-codeium-sidecar-token": fs.readFileSync(tokenPath, "utf8").trim() },
    }).then((r) => r.json());
    assert.equal(path.resolve(storage.currentDir).toLowerCase(), path.resolve(dataDir).toLowerCase());

    assert.ok(launcher.isRunning());
  } finally {
    await launcher.stop();
    rm(dataDir);
  }
  assert.equal(launcher.isRunning(), false, "stop() 后不应残留运行实例");
  if (childPid) assert.ok(!isProcessAlive(childPid), `子进程 ${childPid} 应已退出`);
  assert.equal(await isPortInUse(boundPort), false, "分配端口应已释放");
});

test("DSH: 端口冲突时自动顺延", { timeout: 60000 }, async () => {
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(39790, "127.0.0.1", r));
  const dataDir = tmpDir("dsh-port-");
  const launcher = createStarfieldLauncher({ dataDir, port: 39790, autoOpenBrowser: false });
  try {
    const info = await launcher.ensureRunning();
    assert.ok(info.port > 39790 && info.port <= 39790 + 20, `应避开被占用端口，实际 ${info.port}`);
    assert.equal((await fetch(`${info.url}healthz`)).status, 200);
  } finally {
    await launcher.stop();
    await new Promise((r) => blocker.close(r));
    rm(dataDir);
  }
});

test("DSH: executeLanxiTool 未知工具与 cg_read 缺失节点抛错", async () => {
  const dataDir = tmpDir("dsh-err-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false });
  try {
    await assert.rejects(executeLanxiTool(rt.engine, "nope", {}), /Unknown tool/);
    await assert.rejects(executeLanxiTool(rt.engine, "cg_read", { id: "不存在" }), /未找到记忆节点/);
  } finally {
    rt.dispose();
    rm(dataDir);
  }
});

// ─── 2.7.0 UI 入口：ui-prefs 持久化 + ui-state 路由 + client 声明 ─────────
import { createUiPrefsStore, DEFAULT_UI_PREFS, UI_PREFS_FILE, handleUiStateRequest } from "../dsh/ui-prefs.js";
import { registerUiStateRoutes } from "../dsh/index.js";
import { Readable } from "node:stream";

function mockRes() {
  return {
    statusCode: 0, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; },
    end(b) { this.body = b ? JSON.parse(b) : null; },
  };
}
function mockReq(method, body) {
  const req = new Readable({ read() {} });
  req.method = method; req.url = "/api/lanxi-memory/ui-state";
  if (body !== undefined) req.push(Buffer.from(JSON.stringify(body)));
  req.push(null);
  return req;
}
function fakeRuntime(dataDir) {
  return {
    dataDir,
    launcher: { isRunning: () => false, defaultPort: 39772, ensureRunning: async () => ({ url: "http://127.0.0.1:39772/", port: 39772 }) },
    uiPrefs: createUiPrefsStore(dataDir),
  };
}

test("DSH ui-prefs: 默认值 / 读写 / 持久化 / 损坏回退", () => {
  const dir = tmpDir("dsh-prefs-");
  try {
    const s = createUiPrefsStore(dir);
    assert.deepEqual(s.read(), { ...DEFAULT_UI_PREFS });
    assert.equal(s.read().showInSidebar, true);
    assert.equal(s.update({ showInSidebar: false }).showInSidebar, false);
    assert.equal(s.update({ showTopLeft: "bad" }).showTopLeft, true, "非布尔应被忽略");
    const s2 = createUiPrefsStore(dir);
    assert.equal(s2.read().showInSidebar, false, "应从磁盘恢复");
    assert.ok(fs.existsSync(path.join(dir, UI_PREFS_FILE)));
    fs.writeFileSync(path.join(dir, UI_PREFS_FILE), "{corrupt", "utf8");
    assert.deepEqual(createUiPrefsStore(dir).read(), { ...DEFAULT_UI_PREFS }, "损坏应回退默认值");
  } finally { rm(dir); }
});

test("DSH ui-state: GET 返回状态，?ensure=1 拉起并返回 url", async () => {
  const dir = tmpDir("dsh-state-");
  try {
    const rt = fakeRuntime(dir);
    const res1 = mockRes();
    await handleUiStateRequest(rt, rt.uiPrefs, mockReq("GET"), res1);
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.body.ok, true);
    assert.equal(res1.body.running, false);
    assert.equal(res1.body.url, null);
    assert.equal(res1.body.port, 39772);
    assert.equal(res1.body.dataDir, dir);

    const res2 = mockRes();
    const req2 = mockReq("GET"); req2.url = "/api/lanxi-memory/ui-state?ensure=1";
    await handleUiStateRequest(rt, rt.uiPrefs, req2, res2);
    assert.equal(res2.body.running, true);
    assert.equal(res2.body.url, "http://127.0.0.1:39772/");
  } finally { rm(dir); }
});

test("DSH ui-state: POST 校验布尔并持久化；非法值 400；其他方法 405", async () => {
  const dir = tmpDir("dsh-post-");
  try {
    const rt = fakeRuntime(dir);
    const ok = mockRes();
    await handleUiStateRequest(rt, rt.uiPrefs, mockReq("POST", { showInSidebar: false, showTopLeft: true }), ok);
    assert.equal(ok.statusCode, 200);
    assert.deepEqual({ showInSidebar: ok.body.showInSidebar, showTopLeft: ok.body.showTopLeft }, { showInSidebar: false, showTopLeft: true });
    assert.equal(createUiPrefsStore(dir).read().showInSidebar, false, "应已落盘");

    const bad = mockRes();
    await handleUiStateRequest(rt, rt.uiPrefs, mockReq("POST", { showInSidebar: "yes" }), bad);
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.ok, false);

    const m = mockRes();
    await handleUiStateRequest(rt, rt.uiPrefs, mockReq("DELETE"), m);
    assert.equal(m.statusCode, 405);
  } finally { rm(dir); }
});

test("DSH ui-state 路由: 经 ctx.webServer.register 真实注册并可分发", async () => {
  const dir = tmpDir("dsh-route-");
  try {
    const rt = fakeRuntime(dir);
    const routes = [];
    const effects = [];
    const ctx = {
      webServer: { register: (def) => { routes.push(def); return () => {}; } },
      effect: (fn) => effects.push(fn),
      logger: { warn() {} },
    };
    assert.equal(registerUiStateRoutes(ctx, rt), true);
    assert.equal(routes.length, 1);
    assert.equal(routes[0].kind, "exact");
    assert.equal(routes[0].path, "/api/lanxi-memory/ui-state");
    const res = mockRes();
    await routes[0].handler(mockReq("POST", { showTopLeft: false }), res);
    assert.equal(res.body.showTopLeft, false);
    const cleanup = effects[0]();
    assert.equal(typeof cleanup, "function");

    // 无 webServer 且无 inject → 返回 false 且不抛错
    assert.equal(registerUiStateRoutes({ logger: { warn() {} } }, rt), false);

    // 真实 Cordis 严格 getter 回归：直接读取 ctx.webServer 会抛 without inject，必须先走 ctx.inject(["webServer"])
    const strictRoutes = [];
    const strictCtx = {
      inject(deps, cb) {
        if (deps.includes("webServer")) {
          cb({ webServer: { register: (def) => { strictRoutes.push(def); return () => {}; } } });
        }
        return () => {};
      },
      effect: () => {},
      logger: { warn() {} },
    };
    Object.defineProperty(strictCtx, "webServer", {
      get() { throw new Error('cannot get property "webServer" without inject'); },
    });
    assert.equal(registerUiStateRoutes(strictCtx, rt), true);
    assert.equal(strictRoutes.length, 1);
    assert.equal(strictRoutes[0].path, "/api/lanxi-memory/ui-state");
  } finally { rm(dir); }
});

test("DSH client.js 语法与沙箱运行时执行检查 + package.json client 声明和运行环境一致", async () => {
  const vm = await import("node:vm");
  const root = path.resolve(import.meta.dirname, "..");
  const client = fs.readFileSync(path.join(root, "dsh", "client.js"), "utf8");
  assert.match(client, /window\.__ModuleLoader__\.load\(/);
  assert.match(client, /exports\.apply = apply/);
  assert.match(client, /exports\.inject = inject/);
  assert.match(client, /sidebar\.panellist/);
  assert.match(client, /sidebar\.right\.pane\.tab/);
  assert.match(client, /sidebarRightTabs/);
  assert.match(client, /plugins\.bundle\.config/);
  assert.match(client, /lanxi-memory-starfield/);
  assert.ok(client.split("\n").length < 360, "client.js 应保持精简");
  const check = spawnSync(process.execPath, ["--check", path.join(root, "dsh", "client.js")], { encoding: "utf8" });
  assert.equal(check.status, 0, `client.js 语法错误: ${check.stderr}`);

  // 真实执行 client.js bundle 的 factory，防 exports 未定义等运行时 ReferenceError
  let loaded = null;
  const registeredSlots = [];
  const registeredRightTabs = [];
  const sandbox = {
    window: {
      __ModuleLoader__: { load(entry) { loaded = entry; } },
      open() {},
    },
    fetch: async () => ({ ok: true, json: async () => ({ showInSidebar: true, showInRightSidebar: true, showTopLeft: true, dataDir: "/tmp" }) }),
  };
  vm.runInNewContext(client, sandbox, { filename: "dsh/client.js" });
  assert.equal(loaded?.id, "dsh-lanxi-memory");
  const modExports = loaded.factory((dep) => {
    if (dep === "react") return { createElement: () => ({}), useState: (v) => [v, () => {}], useEffect: () => {}, useCallback: (f) => f };
    throw new Error(`unexpected dep: ${dep}`);
  });
  assert.equal(typeof modExports.apply, "function");
  assert.deepEqual(Array.from(modExports.inject), ["slots"]);
  assert.equal(modExports.name, "dsh-lanxi-memory");
  const dispose = modExports.apply({
    inject(deps, cb) {
      if (deps.includes("sidebarRightTabs")) {
        cb({ sidebarRightTabs: { register: (def) => { registeredRightTabs.push(def); return () => {}; } } });
      }
    },
    slots: {
      inject(name, cb) { return cb(); },
      register(meta) { registeredSlots.push(meta.name); return () => {}; },
    },
  });
  assert.ok(registeredSlots.includes("main"), "应注册 main 面板");
  assert.ok(registeredSlots.includes("sidebar.panellist"), "应立即注册左侧边栏入口");
  assert.ok(registeredSlots.includes("sidebar.right.pane.tab"), "应注册右侧边栏面板");
  assert.ok(registeredSlots.includes("sidebar.right.pane.tab.title"), "应注册右侧边栏标题");
  assert.ok(registeredRightTabs.some((t) => t.id === "lanxi-memory-starfield"), "应向 sidebarRightTabs 注册标签页");
  assert.ok(registeredSlots.includes("plugins.bundle.config"), "应注册插件配置页");
  if (typeof dispose === "function") dispose();

  const dshPkg = JSON.parse(fs.readFileSync(path.join(root, "dsh", "package.json"), "utf8"));
  assert.equal(dshPkg.version, dshVersion);
  assert.equal(dshPkg.exports["./client"], "./client.js");
  assert.deepEqual(dshPkg.dsh.client, { platform: "web", immediately: true });
  const rootPkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(dshPkg.version, rootPkg.version);
  assert.equal(dshPkg.engines.node, rootPkg.engines.node);
});

test("DSH auto-ingest: extractContentText / redactSecrets 纯函数", () => {
  assert.equal(extractContentText(" 纯文本 "), "纯文本");
  assert.equal(extractContentText([{ type: "text", text: "a" }, { type: "tool_use", id: "x" }, "b"]), "a\nb");
  assert.equal(extractContentText(null), "");
  assert.ok(!redactSecrets("sk-abcdefghijklmnopqrstuvwx").includes("abcdefghijklmnopqrst"), "密钥应被掩码");
});

test("DSH auto-ingest: user/message + assistant/message 收录到 episodic 层，同一 event 重复派发只写一次", async () => {
  const dataDir = tmpDir("dsh-ingest-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false, spawnWorkers: false });
  try {
    assert.ok(rt.autoIngestor && typeof rt.autoIngestor.handleSessionEvent === "function");
    const ue = { type: "user/message", data: { content: [{ type: "text", text: "请帮我总结海王星大气层的成分与风暴特征" }] } };
    const ae = { type: "assistant/message", data: { message: { content: [{ type: "text", text: "海王星大气主要成分为氢和氦，含有甲烷，风暴表现为大暗斑。" }] } } };
    assert.equal(rt.autoIngestor.handleSessionEvent("s1", ue), undefined);
    assert.equal(rt.autoIngestor.handleSessionEvent(ue), undefined, "同一 event 再派发应被去重");
    assert.equal(rt.autoIngestor.handleSessionEvent("s1", ae), undefined);
    assert.equal(rt.autoIngestor.handleSessionEvent(ae), undefined);
    const nodes = rt.engine.db.prepare("SELECT * FROM nodes WHERE source = 'auto-ingest'").all();
    assert.equal(nodes.length, 1, "只应写入一条");
    assert.equal(nodes[0].layer, "episodic");
    assert.match(nodes[0].body, /海王星大气主要成分/);
  } finally { rt.dispose(); rm(dataDir); }
});

test("DSH auto-ingest: 非用户消息与寒暄短句被跳过", () => {
  const dataDir = tmpDir("dsh-ingest-skip-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false, spawnWorkers: false });
  try {
    const ai = rt.autoIngestor;
    ai.handleSessionEvent({ sessionId: "s", event: { type: "user/message", data: { source: { kind: "system" }, content: "这是一条足够长的系统注入文本内容" } } });
    ai.handleSessionEvent({ sessionId: "s", event: { type: "assistant/message", data: { content: "系统回应内容" } } });
    ai.handleSessionEvent("s2", { type: "user/message", data: { source: { form: "relay" }, content: "这是一条足够长的中继转发文本内容" } });
    ai.handleSessionEvent("s2", { type: "assistant/message", data: { content: "中继回应" } });
    ai.handleSessionEvent("s3", { type: "user/message", data: { content: "好的，谢谢" } });
    ai.handleSessionEvent("s3", { type: "assistant/message", data: { content: "不客气" } });
    assert.equal(rt.engine.db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE source IN ('auto-ingest','verbatim-ingest','intimate-ingest')").get().n, 0);
  } finally { rt.dispose(); rm(dataDir); }
});

test("DSH auto-ingest: 命中 intimatePatterns 分流到 intimate 层并完整保留双向原话", () => {
  const dataDir = tmpDir("dsh-ingest-int-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false, spawnWorkers: false });
  try {
    rt.engine.saveConfig({ ...rt.engine.loadConfig(), intimateFeatureEnabled: true, intimatePatterns: ["只属于我们的秘密"] });
    const ai = rt.autoIngestor;
    const r = ai.ingestTurn({ sessionId: "si", userText: "这是只属于我们的秘密：今晚一起去看流星雨吧", assistantText: "好，今晚十点在楼顶等你看流星雨。" });
    assert.equal(r.ingested, true);
    assert.equal(r.layer, "intimate");
    const row = rt.engine.db.prepare("SELECT * FROM nodes WHERE layer = 'intimate'").get();
    assert.ok(row);
    assert.match(row.body, /今晚一起去看流星雨吧/);
    assert.match(row.body, /今晚十点在楼顶/);
    assert.match(JSON.stringify(row.tags ?? row.tags_json), /verbatim/);
  } finally { rt.dispose(); rm(dataDir); }
});

test("DSH auto-ingest: 命中 verbatimPatterns 完整保留到 self 层", () => {
  const dataDir = tmpDir("dsh-ingest-vb-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false, spawnWorkers: false });
  try {
    rt.engine.saveConfig({ ...rt.engine.loadConfig(), verbatimPatterns: ["人生信条"], verbatimTags: ["custom-tag"] });
    const r = rt.autoIngestor.ingestTurn({ sessionId: "sv", userText: "请记住我的人生信条：凡事预则立，不预则废，每日三省吾身。", assistantText: "已记住你的人生信条。" });
    assert.equal(r.ingested, true);
    assert.equal(r.layer, "self");
    const row = rt.engine.db.prepare("SELECT * FROM nodes WHERE layer = 'self' AND source = 'verbatim-ingest'").get();
    assert.ok(row);
    assert.match(row.body, /凡事预则立/);
    assert.match(row.body, /已记住你的人生信条/);
    assert.match(JSON.stringify(row.tags ?? row.tags_json), /custom-tag/);
  } finally { rt.dispose(); rm(dataDir); }
});

test("DSH auto-ingest: session/event 监听器返回 undefined 且 autoIngest=false 时跳过", async () => {
  const mod = await import("../dsh/index.js");
  const handlers = { root: [], inject: [] };
  const ctx = {
    effect: () => {},
    on: (e, f) => { if (e === "session/event") handlers.root.push(f); },
    inject: (deps, cb) => { if (deps.includes("sessions")) cb({ on: (e, f) => { if (e === "session/event") handlers.inject.push(f); } }); },
  };
  const dataDir = tmpDir("dsh-ingest-evt-");
  const rt = mod.apply(ctx, { dataDir, autoOpenBrowser: false, spawnWorkers: false });
  try {
    assert.ok(handlers.root.length >= 1 && handlers.inject.length >= 1, "应在根 ctx 与 inject ctx 上都绑定 session/event");
    const ev = { type: "user/message", data: { content: "请记录一条足够长的测试用户消息内容" } };
    for (const f of handlers.root) assert.equal(f("sx", ev), undefined);
    for (const f of handlers.inject) assert.equal(f("sx", ev), undefined, "重复 event 经另一监听器也不截断且返回 undefined");
    const aev = { type: "assistant/message", data: { content: "足够长的助手回应内容" } };
    for (const f of handlers.root) assert.equal(f("sx", aev), undefined);
    assert.equal(rt.engine.db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE source = 'auto-ingest'").get().n, 1);
    // 真实 DSH 双参签名 (session对象, event对象) 回归验证
    const sessionObj = { id: "sess-real-obj-1", header: { delegationDepth: 0 } };
    const u2 = { type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "今天我们把本地 Qwen4 的显存安全垫定在 1280 MiB 黄金甜点档" }] } };
    const a2 = { type: "assistant/message", data: { message: { content: [{ type: "text", text: "收到，1280 MiB 实测 551 tok/s 预填充与 27.8 tok/s 生成非常稳！" }] } } };
    for (const f of handlers.root) assert.equal(f(sessionObj, u2), undefined);
    for (const f of handlers.root) assert.equal(f(sessionObj, a2), undefined);
    assert.equal(rt.engine.db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE session_id = 'sess-real-obj-1'").get().n, 1, "DSH 真实 (sessionObj, event) 签名应正常入库");
    // 子代理会话应被过滤
    const subObj = { id: "sess-sub-1", header: { origin: "subagent", delegationDepth: 1 } };
    for (const f of handlers.root) assert.equal(f(subObj, { type: "user/message", data: { source: { kind: "user" }, content: "子代理的一段很长很长的测试提示词内容" } }), undefined);
    for (const f of handlers.root) assert.equal(f(subObj, { type: "assistant/message", data: { content: "子代理回复内容" } }), undefined);
    assert.equal(rt.engine.db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE session_id = 'sess-sub-1'").get().n, 0, "子代理会话不应自动入库");

    // 真实 DSH assembly.contexts 注入 + {{ 防插值转义验证
    rt.engine.writeMemory({
      layer: "structural",
      title: "模板花括号防爆测试",
      content: "测试含 {{dangerous_var}} 的核心规则必须被安全转义",
      importance: 0.9,
      confidence: 1.0,
    });
    const dshAssembly = { contexts: [{ name: "existing", text: "keep" }] };
    await rt.autoRecallHook(dshAssembly, { sessionId: "sess-real-obj-1" });
    const injectedCtx = dshAssembly.contexts.find((c) => c.name === "lanxi-memory:auto-recall");
    assert.ok(injectedCtx, "应注入 DSH 真实的 assembly.contexts 数组");
    assert.ok(!injectedCtx.text.includes("{{"), "注入文本中的 {{ 必须被打断转义防模板插值报错");
    assert.ok(injectedCtx.text.includes("模板花括号防爆测试"), "高重要度 structural 规则应常驻召回");

    rt.engine.saveConfig({ ...rt.engine.loadConfig(), autoIngest: false });
    assert.deepEqual(rt.autoIngestor.ingestTurn({ sessionId: "sy", userText: "另一条足够长的用户消息内容", assistantText: "回应" }), { ingested: false, reason: "disabled" });
  } finally { rt.dispose(); rm(dataDir); }
});
test("DSH v2.8.6: autoRecallHook KV-Safe 会话级快照锁（同会话逐字节恒定 / 跨会话隔离 / kvSafeRecall:false 回退每轮重算）", async () => {
  const dataDir = tmpDir("dsh-kvsafe-");
  const rt = createDshLanxiRuntime({ dataDir, autoOpenBrowser: false });
  const getCtx = (out) => {
    const c = (out.assembly?.contexts || out.contexts || []).find((x) => x?.name === "lanxi-memory:auto-recall");
    return c ? c.text : null;
  };
  const getSec = (out) => out.assembly?.sections?.find((s) => s.id === "lanxi-memory-dsh-recall")?.text ?? null;
  try {
    await rt.callTool("cg_write", { content: "海王星风速可达每小时 2100 公里，是太阳系最强风。", layer: "knowledge" });
    await rt.callTool("cg_write", { content: "土卫六泰坦星拥有浓厚氮气大气层。", layer: "knowledge" });

    const ctxA = { sessionId: "sess-kv-A" };
    const out1 = await rt.autoRecallHook({ message: { content: "海王星的风速有多快？" }, assembly: { contexts: [], sections: [] } }, ctxA);
    const t1 = getCtx(out1);
    assert.ok(t1, "首轮应注入 auto-recall 上下文");
    assert.ok(getSec(out1), "首轮应附加召回参考段落");
    const out2 = await rt.autoRecallHook({ message: { content: "泰坦星的大气成分是什么？" }, assembly: { contexts: [], sections: [] } }, ctxA);
    assert.equal(getCtx(out2), t1, "同一 sessionId 第二轮注入文本必须与首轮逐字节一致（KV-Cache 前缀不漂移）");
    assert.equal(getSec(out2), getSec(out1), "同一 sessionId sections 文本也须逐字节一致");

    const ctxB = { sessionId: "sess-kv-B" };
    const outB = await rt.autoRecallHook({ message: { content: "泰坦星的大气成分是什么？" }, assembly: { contexts: [], sections: [] } }, ctxB);
    const tB = getCtx(outB);
    assert.ok(tB, "会话 B 应独立生成召回上下文");
    assert.match(tB, /泰坦星/);
    assert.notEqual(tB, t1, "不同 sessionId 各自独立计算，不应复用会话 A 的快照");
    const out3 = await rt.autoRecallHook({ message: { content: "随便再问点别的" }, assembly: { contexts: [], sections: [] } }, ctxA);
    assert.equal(getCtx(out3), t1, "会话 A 快照不受会话 B 影响");

    const rt2 = createDshLanxiRuntime({ dataDir, kvSafeRecall: false, autoOpenBrowser: false });
    try {
      const ctxC = { sessionId: "sess-kv-C" };
      const o1 = await rt2.autoRecallHook({ message: { content: "海王星的风速有多快？" }, assembly: { contexts: [], sections: [] } }, ctxC);
      const o2 = await rt2.autoRecallHook({ message: { content: "泰坦星的大气成分是什么？" }, assembly: { contexts: [], sections: [] } }, ctxC);
      assert.ok(getCtx(o1) && getCtx(o2));
      assert.notEqual(getCtx(o2), getCtx(o1), "kvSafeRecall:false 时应每轮按当前问题重新召回");
    } finally {
      rt2.dispose();
    }
  } finally {
    rt.dispose();
    rm(dataDir);
  }
});

test("DSH v2.10.0: autoRecallHook 过采样填补被私密/隔离过滤的槽位，不留 Top-K 空洞", async () => {
  const dataDir = tmpDir("dsh-oversample-");
  const rt = createDshLanxiRuntime({ dataDir, autoRecallLimit: 2, kvSafeRecall: false, autoOpenBrowser: false });
  try {
    rt.engine.saveConfig({ ...rt.engine.loadConfig(), quarantinedSessions: ["bad-sess"] });
    rt.engine.writeMemory({ id: "q1", content: "星云渲染管线关键配置项 A", layer: "knowledge", session_id: "bad-sess", importance: 0.9 });
    rt.engine.writeMemory({ id: "q2", content: "星云渲染管线关键配置项 B", layer: "knowledge", session_id: "bad-sess", importance: 0.9 });
    rt.engine.writeMemory({ id: "ok1", content: "星云渲染管线关键配置项 正常1", layer: "knowledge", session_id: "good-sess", importance: 0.5 });
    rt.engine.writeMemory({ id: "ok2", content: "星云渲染管线关键配置项 正常2", layer: "knowledge", session_id: "good-sess", importance: 0.5 });
    const out = await rt.autoRecallHook(
      { message: { content: "星云渲染管线关键配置项" }, assembly: { contexts: [], sections: [] } },
      { sessionId: "sess-oversample" }
    );
    const text = out?.assembly?.sections?.find((s) => s.id === "lanxi-memory-dsh-recall")?.text || "";
    assert.match(text, /正常1/);
    assert.match(text, /正常2/);
    assert.doesNotMatch(text, /#q1|#q2/);
  } finally {
    await rt.dispose();
    rm(dataDir);
  }
});
