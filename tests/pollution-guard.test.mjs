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
  sanitizeIngestSnippet,
  RecallDedupStore,
} from "../lib/pollution-guard.mjs";
import { filterRecallResults } from "../lib/recall-filter.mjs";
import { ConfigStore } from "../lib/config-store.mjs";
import { LanxiEngine } from "../lib/engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
