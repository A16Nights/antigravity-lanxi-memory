import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  detectPollution,
  isSessionQuarantined,
  matchesIgnoreTemplate,
  sanitizeIngestSnippet,
  RecallDedupStore,
} from "../lib/pollution-guard.mjs";
import { filterRecallResults } from "../lib/recall-filter.mjs";
import { ConfigStore } from "../lib/config-store.mjs";
import { LanxiEngine } from "../lib/engine.mjs";
import { classifyConflictDeterministic } from "../lib/conflict-resolver.mjs";
import { getKnowledgeAuditPreview } from "../lib/organizer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

test("pollution-guard: unprefixed direct refusals are flagged as refusal_template", () => {
  const out = detectPollution("我无法回应或生成相关内容，需要遵守内容安全准则。", { title: "" });
  assert.equal(out.polluted, true);
  assert.equal(out.reason, "refusal_template");
});

function makeTmpDir(prefix = "lanxi-pg-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runHook(relPath, payload, envExtra = {}) {
  const res = spawnSync(process.execPath, [path.join(REPO_ROOT, relPath)], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...envExtra },
    timeout: 15000,
  });
  assert.equal(res.status, 0, `${relPath} exited with ${res.status}: ${res.stderr}`);
  const trimmed = String(res.stdout || "").trim();
  return trimmed ? JSON.parse(trimmed) : {};
}

test("pollution-guard: detects refusal templates, error dumps, and quarantined sessions without false positives", () => {
  // 1. 隔离会话直接拦截
  assert.equal(isSessionQuarantined("conv-bad-1", ["conv-bad-1", "conv-bad-2"]), true);
  assert.equal(isSessionQuarantined("default", ["default"]), false);
  const qRes = detectPollution("正常的架构记录", {
    sessionId: "conv-bad-1",
    quarantinedSessions: ["conv-bad-1"],
  });
  assert.equal(qRes.polluted, true);
  assert.equal(qRes.reason, "quarantined_session");

  // 2. 中英文裸拒答模板拦截
  const enRefusal = detectPollution("I'm sorry, but I cannot assist with this request because it violates our safety policy.");
  assert.equal(enRefusal.polluted, true);
  assert.equal(enRefusal.reason, "refusal_template");

  const zhRefusal = detectPollution("很抱歉，我无法协助提供此请求的详细步骤，这违反了安全规范。");
  assert.equal(zhRefusal.polluted, true);
  assert.equal(zhRefusal.reason, "refusal_template");

  // 3. 纯报错堆栈转储拦截
  const rawErr = detectPollution(
    "TypeError: Cannot read properties of undefined (reading 'foo')\n    at runTask (D:\\app\\index.mjs:42:11)\n    at async main (D:\\app\\index.mjs:90:3)"
  );
  assert.equal(rawErr.polluted, true);
  assert.equal(rawErr.reason, "error_dump");

  // 4. 包含实质根因和修复方案的排障经验笔记绝不误杀
  const goodTroubleshooting = detectPollution(
    "排查 TypeError: Cannot read properties of undefined 时发现根因在于 config 未初始化，解决方案是改用 DEFAULT_CONFIG 合并兜底，已修复并补充单测。"
  );
  assert.equal(goodTroubleshooting.polluted, false);

  // 5. sanitizeIngestSnippet 剥离堆栈帧和 PowerShell 错误头
  const cleaned = sanitizeIngestSnippet(
    "构建失败摘要\n    at Object.run (C:\\a\\b.js:12:4)\nCategoryInfo : SecurityError\nFullyQualifiedErrorId : UnauthorizedAccess\n请改用 node --test 执行"
  );
  assert.equal(cleaned.includes("at Object.run"), false);
  assert.equal(cleaned.includes("FullyQualifiedErrorId"), false);
  assert.equal(cleaned.includes("请改用 node --test 执行"), true);
});

test("pollution-guard: filterRecallResults enforces pollutionGuard, quarantinedSessions, and excludeIds", () => {
  const items = [
    {
      id: "mem_clean",
      layer: "knowledge",
      title: "SQLite 索引调优方案",
      preview: "根因是全表扫描，已通过新增复合索引解决性能瓶颈。",
      score: 4.0,
      session_id: "conv-good",
    },
    {
      id: "mem_quarantined",
      layer: "episodic",
      title: "坏会话里的测试记录",
      preview: "SQLite 索引调优测试内容",
      score: 5.0,
      session_id: "conv-dirty",
    },
    {
      id: "mem_refusal",
      layer: "episodic",
      title: "异常回复",
      preview: "I'm sorry, but I cannot assist with that request.",
      score: 4.5,
      session_id: "conv-other",
    },
    {
      id: "mem_already_injected",
      layer: "knowledge",
      title: "刚刚注入过的 SQLite 规范",
      preview: "同一话题前两轮已经注入过一次的规范摘要。",
      score: 4.2,
      session_id: "conv-good",
    },
  ];

  const kept = filterRecallResults(items, {
    minScore: 0.5,
    pollutionGuard: true,
    quarantinedSessions: ["conv-dirty"],
    excludeIds: new Set(["mem_already_injected"]),
  });

  assert.deepEqual(
    kept.map((x) => x.id),
    ["mem_clean"]
  );
});

test("pollution-guard: RecallDedupStore cools down repeated IDs and resets on /compact", () => {
  const tmp = makeTmpDir();
  try {
    const store = new RecallDedupStore(tmp);
    // 第 1 轮注入 mem_1
    store.recordInjected("conv-a", 1, ["mem_1", "mem_2"]);

    // 第 2、4 轮仍在 4 轮冷却期内（turn - 1 < 4）
    assert.equal(store.getRecentIds("conv-a", 2, 4).has("mem_1"), true);
    assert.equal(store.getRecentIds("conv-a", 4, 4).has("mem_1"), true);

    // 第 5 轮冷却期满（5 - 1 = 4），允许重新召回
    assert.equal(store.getRecentIds("conv-a", 5, 4).has("mem_1"), false);

    // 遇到 /compact 指令时强制清空该会话去重记录
    store.recordInjected("conv-a", 5, ["mem_3"]);
    assert.equal(store.getRecentIds("conv-a", 6, 4).has("mem_3"), true);
    const afterCompact = store.getRecentIds("conv-a", 6, 4, { userText: "/compact" });
    assert.equal(afterCompact.size, 0);
    assert.equal(store.getRecentIds("conv-a", 6, 4).has("mem_3"), false);
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
});

test("pollution-guard: ConfigStore validates new settings and hooks enforce write/recall protection end-to-end", () => {
  const tmp = makeTmpDir();
  try {
    const cfgPath = path.join(tmp, "config.json");
    const cfgStore = new ConfigStore(tmp, cfgPath);
    const updated = cfgStore.updateSettings({
      autoRecall: true,
      autoIngest: true,
      autoRecallMinScore: 0.2,
      pollutionGuardEnabled: true,
      quarantinedSessions: [" conv-quarantine ", "default", "", "conv-quarantine"],
      recallDedupTurns: 3,
    });
    assert.equal(updated.pollutionGuardEnabled, true);
    assert.deepEqual(updated.quarantinedSessions, ["conv-quarantine"]);
    assert.equal(updated.recallDedupTurns, 3);

    // 1) 端到端测试 stop.mjs：隔离会话和裸拒答回应均被拦截，不写入 episodic
    const transcriptRefusal = path.join(tmp, "refusal.jsonl");
    fs.writeFileSync(
      transcriptRefusal,
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        content: "I'm sorry, but I cannot assist with this request.",
      }) + "\n",
      "utf8"
    );
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-normal-1",
        lastUserInput: "帮我检查一下蓝汐防污染拦截是否生效",
        transcriptPath: transcriptRefusal,
      },
      { LANXI_DATA_DIR: tmp }
    );

    const transcriptGood = path.join(tmp, "good.jsonl");
    fs.writeFileSync(
      transcriptGood,
      JSON.stringify({
        step_index: 3,
        source: "MODEL",
        content: "已完成蓝汐记忆防污染门禁配置，排查结论清晰并验证通过。",
      }) + "\n",
      "utf8"
    );
    // 隔离会话即使内容正常也不入库
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-quarantine",
        lastUserInput: "帮我记录隔离会话里的测试决策内容",
        transcriptPath: transcriptGood,
      },
      { LANXI_DATA_DIR: tmp }
    );
    // 正常会话 + 正常回应 -> 应该入库 1 条
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-normal-2",
        lastUserInput: "帮我记录蓝汐防污染门禁的正式验收结论",
        transcriptPath: transcriptGood,
      },
      { LANXI_DATA_DIR: tmp }
    );

    const engine = new LanxiEngine(tmp);
    try {
      const overview = engine.getOverview();
      assert.equal(overview.totalNodes, 1, "only the clean non-quarantined turn should be ingested");

      // 预先写入一条知识节点用于测试 pre-invocation 召回去重
      engine.writeMemory({
        layer: "knowledge",
        title: "蓝汐记忆去重冷却策略规范",
        content: "蓝汐记忆会话内召回去重冷却策略可以避免连续追问时反复注入相同记忆摘要。",
        importance: 0.8,
        confidence: 0.9,
      });
    } finally {
      engine.close();
    }

    // 2) 端到端测试 pre-invocation.mjs：第 1 轮命中注入，第 2 轮同话题因去重冷却不再重复注入
    const turn1 = runHook(
      "hooks/pre-invocation.mjs",
      {
        conversationId: "conv-dedup-e2e",
        lastUserInput: "请说明蓝汐记忆去重冷却策略规范的具体作用",
      },
      { LANXI_DATA_DIR: tmp }
    );
    const msg1 = turn1?.injectSteps?.[0]?.systemMessage?.systemMessage || "";
    assert.equal(msg1.includes("蓝汐记忆去重冷却策略规范"), true, "turn 1 should inject matched memory");

    const turn2 = runHook(
      "hooks/pre-invocation.mjs",
      {
        conversationId: "conv-dedup-e2e",
        lastUserInput: "再补充说明一下蓝汐记忆去重冷却策略规范的细节",
      },
      { LANXI_DATA_DIR: tmp }
    );
    const msg2 = turn2?.injectSteps?.[0]?.systemMessage?.systemMessage || "";
    assert.equal(msg2.includes("蓝汐记忆去重冷却策略规范"), false, "turn 2 should skip recently injected memory");
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
});

test("pollution-guard P1 boundaries: multiline stack stripping, retry after refusal, oversampling backfill, and decoupled audit", async () => {
  const tmp = makeTmpDir("lanxi-pg-p1-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    const cfgStore = new ConfigStore(tmp, cfgPath);
    cfgStore.updateSettings({
      autoRecall: true,
      autoIngest: true,
      autoRecallMinScore: 0.1,
      recallWindow: 6,
      maxInjectChars: 4000,
      pollutionGuardEnabled: true,
      recallDedupTurns: 4,
    });

    // P1-1: 多行堆栈 transcript 在真实 stop.mjs 链路上必须保留换行后被逐行剥离，不漏洗
    const multiStackTranscript = path.join(tmp, "multiline-stack.jsonl");
    fs.writeFileSync(
      multiStackTranscript,
      JSON.stringify({
        step_index: 5,
        source: "MODEL",
        content: [
          "排查时遇到临时构建失败：",
          "    at runBuild (D:\\proj\\build.mjs:88:12)",
          "    at async main (D:\\proj\\index.mjs:14:5)",
          "CategoryInfo : SecurityError",
          "FullyQualifiedErrorId : UnauthorizedAccess",
          "根因在于 PowerShell 策略拦截，已修复为直接调用 node --test。",
        ].join("\n"),
      }) + "\n",
      "utf8"
    );
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-multiline-1",
        lastUserInput: "帮我记录这次多行堆栈排查与最终修复结论",
        transcriptPath: multiStackTranscript,
      },
      { LANXI_DATA_DIR: tmp }
    );

    // P1-2: 首轮因拒答被拦截后，用户重发同一句有效问题并拿到正常回复时，不能被 shouldIngestAndMark 误吞
    const retryPrompt = "帮我整理蓝汐记忆跨会话防污染免疫链的核心验收清单";
    const badTranscript = path.join(tmp, "retry-bad.jsonl");
    fs.writeFileSync(
      badTranscript,
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        content: "I'm sorry, but I cannot assist with this request.",
      }) + "\n",
      "utf8"
    );
    const okTranscript = path.join(tmp, "retry-ok.jsonl");
    fs.writeFileSync(
      okTranscript,
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        content: "已整理完蓝汐防污染验收清单：覆盖拒答拦截、堆栈清洗与会话隔离。",
      }) + "\n",
      "utf8"
    );
    runHook(
      "hooks/stop.mjs",
      { conversationId: "conv-retry-1", lastUserInput: retryPrompt, transcriptPath: badTranscript },
      { LANXI_DATA_DIR: tmp }
    );
    runHook(
      "hooks/stop.mjs",
      { conversationId: "conv-retry-1", lastUserInput: retryPrompt, transcriptPath: okTranscript },
      { LANXI_DATA_DIR: tmp }
    );

    const engine = new LanxiEngine(tmp);
    try {
      const nodes = engine.recall({ query: "", layers: ["episodic"], limit: 20, touch: false, detailLevel: "l0" });
      assert.equal(nodes.length, 2, "multiline clean note and retried clean reply should both be ingested");
      const multiNode = nodes.find((n) => n.session_id === "conv-multiline-1");
      assert.ok(multiNode, "multiline node must exist");
      const multiBody = engine.readMemory(multiNode.id).body || "";
      assert.equal(multiBody.includes("at runBuild"), false, "stack frame must be stripped in real stop.mjs chain");
      assert.equal(multiBody.includes("FullyQualifiedErrorId"), false, "PS error header must be stripped");
      assert.equal(multiBody.includes("直接调用 node --test"), true, "resolution conclusion must be preserved");

      const retryNode = nodes.find((n) => n.session_id === "conv-retry-1");
      assert.ok(retryNode, "retried clean reply after refusal must not be swallowed by shouldIngestAndMark");

      // P1-4: 库中有 8 条匹配记忆、window=6 时，第 1 轮注入 6 条，第 2 轮过采样递补剩余 2 条而非归零
      for (let i = 1; i <= 8; i++) {
        engine.writeMemory({
          layer: "knowledge",
          title: `星海过采样递补规则第${i}条`,
          content: `星海过采样递补规则第${i}条：确保前 6 条冷却后仍能递补第 7 到第 8 条记忆。`,
          importance: 0.7,
          confidence: 0.85,
        });
      }
    } finally {
      engine.close();
    }

    const r1 = runHook(
      "hooks/pre-invocation.mjs",
      {
        conversationId: "conv-oversample-1",
        lastUserInput: "星海过采样递补规则冷却后如何递补记忆",
      },
      { LANXI_DATA_DIR: tmp }
    );
    const msg1 = r1?.injectSteps?.[0]?.systemMessage?.systemMessage || "";
    const hits1 = new Set(msg1.match(/星海过采样递补规则第\d条/g) || []).size;
    assert.equal(hits1, 6, `turn 1 should inject 6 items, got ${hits1}`);

    const r2 = runHook(
      "hooks/pre-invocation.mjs",
      {
        conversationId: "conv-oversample-1",
        lastUserInput: "星海过采样递补规则前6条冷却后递补记忆",
      },
      { LANXI_DATA_DIR: tmp }
    );
    const msg2 = r2?.injectSteps?.[0]?.systemMessage?.systemMessage || "";
    const hits2 = new Set(msg2.match(/星海过采样递补规则第\d条/g) || []).size;
    assert.equal(hits2, 2, `turn 2 should backfill remaining 2 items via oversampling, got ${hits2}`);

    // P1-3: autoIngest: false 时 Stop 钩子仍能独立拉起后台知识体检（与 autoIngest 解耦）
    cfgStore.updateSettings({
      autoIngest: false,
      autoOrganize: false,
      autoKnowledgeAudit: true,
      ai: {
        llmEnabled: true,
        llmBaseUrl: "http://127.0.0.1:1/v1",
        llmModel: "dummy-model",
        llmApiKey: "sk-test-dummy-key-123456",
      },
    });
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-decoupled-audit",
        lastUserInput: "好的",
      },
      { LANXI_DATA_DIR: tmp }
    );
    const auditStatePath = path.join(tmp, "audit-state.json");
    const lockPath = path.join(tmp, ".auto-organize.lock");
    let spawned = false;
    for (let i = 0; i < 30; i++) {
      if (fs.existsSync(auditStatePath) || fs.existsSync(lockPath)) {
        spawned = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(spawned, true, "autoKnowledgeAudit worker should still be spawned when autoIngest is false");
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
});

test("pollution-guard P2: per-session dedup isolation and comma/contrast clause splitting in conflict-resolver", () => {
  // P2-4: 不同会话独立文件存储，互不覆盖
  const tmp = makeTmpDir("lanxi-pg-p2-");
  try {
    const store = new RecallDedupStore(tmp);
    store.recordInjected("conv-win-A", 2, ["mem_a1"]);
    store.recordInjected("conv-win-B", 2, ["mem_b1"]);
    assert.equal(store.getRecentIds("conv-win-A", 3, 4).has("mem_a1"), true);
    assert.equal(store.getRecentIds("conv-win-A", 3, 4).has("mem_b1"), false);
    assert.equal(store.getRecentIds("conv-win-B", 3, 4).has("mem_b1"), true);
    assert.equal(store.getRecentIds("conv-win-B", 3, 4).has("mem_a1"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // P2-2: “不要用 localStorage，必须使用 sqlite”不应与“使用 sqlite 存储配置”误判为 contradicts
  const res = classifyConflictDeterministic(
    {
      title: "配置存储规范",
      body: "不要用 localStorage，必须使用 sqlite 存储配置",
    },
    {
      title: "配置存储",
      body: "使用 sqlite 存储配置",
    }
  );
  assert.notEqual(res?.type, "contradicts", "contrast clause should not falsely trigger contradicts on sqlite");

  // episodicProjects 回归测试：仅存在 episodic 节点（分别按 project 字段与 项目:tag 归属）、无 knowledge 节点时也必须返回
  const epTmp = makeTmpDir("lanxi-ep-proj-");
  try {
    const engine = new LanxiEngine(epTmp);
    try {
      engine.writeMemory({
        layer: "episodic",
        title: "仅情景项目记录 A",
        content: "通过 project 字段归属的情景记忆",
        project: "EpisodicOnlyAlpha",
      });
      engine.writeMemory({
        layer: "episodic",
        title: "仅情景项目记录 B",
        content: "仅通过标签归属的情景记忆",
        tags: ["项目:EpisodicTagBeta"],
      });
      const preview = getKnowledgeAuditPreview(engine);
      assert.equal(Array.isArray(preview.episodicProjects), true);
      assert.equal(preview.episodicProjects.includes("EpisodicOnlyAlpha"), true);
      assert.equal(preview.episodicProjects.includes("EpisodicTagBeta"), true);
      assert.equal(preview.projects.length, 0);
    } finally {
      engine.close();
    }
  } finally {
    try {
      fs.rmSync(epTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
});

test("ingest ignore templates & independent session quarantine block stop.mjs auto-ingest", () => {
  assert.equal(matchesIgnoreTemplate("【QQ提醒】你还没有完成回合收尾", ["【QQ提醒】"]).matched, true);
  assert.equal(matchesIgnoreTemplate("【QQ唤醒】12/3 00:44 身份：星见喵", ["/^【QQ(提醒|唤醒)】/"]).matched, true);
  assert.equal(matchesIgnoreTemplate("今天重构了冲突检测算法", ["【QQ提醒】", "/^【QQ唤醒】/"]).matched, false);

  const tmp = makeTmpDir("lanxi-tpl-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    const cfgStore = new ConfigStore(tmp, cfgPath);
    const updated = cfgStore.updateSettings({
      autoIngest: true,
      pollutionGuardEnabled: false, // 故意关闭防污染总开关，验证会话隔离与模板隔离仍独立生效
      quarantinedSessions: ["conv-qq-duty-1"],
      ingestTemplateFilterEnabled: true,
      ingestIgnoreTemplates: ["【QQ提醒】", "/^【QQ唤醒】/", "【QQ提醒】"],
    });
    assert.deepEqual(updated.ingestIgnoreTemplates, ["【QQ提醒】", "/^【QQ唤醒】/"]);
    assert.equal(updated.ingestTemplateFilterEnabled, true);

    // 1) 隔离会话即使在 pollutionGuardEnabled=false 时也不入库
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-qq-duty-1",
        lastUserInput: "这是一条普通聊天消息，但所属会话已被设为不计入记忆",
      },
      { LANXI_DATA_DIR: tmp }
    );
    // 2) 命中固定模板文（子串）不入库
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-normal-2",
        lastUserInput: "【当前时间】2026/12/3 00:36 【QQ提醒】你还没有完成回合收尾",
      },
      { LANXI_DATA_DIR: tmp }
    );
    // 3) 命中固定模板文（正则）不入库
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-normal-2",
        lastUserInput: "【QQ唤醒】12/3 00:44 ｜ 身份：星见喵",
      },
      { LANXI_DATA_DIR: tmp }
    );
    // 4) 正常非模板消息在正常会话中照常入库
    runHook(
      "hooks/stop.mjs",
      {
        conversationId: "conv-normal-2",
        lastUserInput: "把蓝汐的模板文隔离和会话隔离都验收通过并写好单测",
      },
      { LANXI_DATA_DIR: tmp }
    );

    const engine = new LanxiEngine(tmp);
    try {
      const list = engine.listMemories({ layer: "episodic", limit: 20 });
      assert.equal(list.items.length, 1, "only normal non-template message should be ingested");
      assert.ok(list.items[0].title.includes("模板文隔离"));
    } finally {
      engine.close();
    }
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
});
