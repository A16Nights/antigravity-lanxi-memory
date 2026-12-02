import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import { formatDynamicRecallBlock } from "../lib/kv-inject.mjs";

test("conflict-resolver: supersedes hides old node by default, supports asOf/includeHistorical, and cleans reindex", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-conflict-"));
  let engine = null;
  try {
    engine = new LanxiEngine(tmpDir);
    const t1 = 1700001000;
    const oldRes = engine.writeMemory({
      id: "db_choice_v1",
      layer: "structural",
      title: "后端数据库选型规范",
      content: "后端核心业务数据库统一使用 MySQL 存储订单与用户信息。",
      importance: 0.85,
      importanceSource: "confirmed",
      created_at: t1,
      valid_from: t1,
      detectConflicts: false,
    });
    assert.equal(oldRes.committed, true);

    // Writing a replacement fact automatically triggers deterministic supersedes
    const newRes = engine.writeMemory({
      id: "db_choice_v2",
      layer: "structural",
      title: "后端数据库选型规范升级",
      content: "后端核心业务数据库改为迁移到 PostgreSQL，不再使用 MySQL 存储订单与用户信息。",
      importance: 0.9,
      importanceSource: "confirmed",
    });
    assert.equal(newRes.committed, true);
    assert.ok(
      Array.isArray(newRes.conflictActions) &&
        newRes.conflictActions.some((a) => a.relation === "supersedes" && a.targetId === "db_choice_v1"),
      "deterministic conflict resolver must detect supersedes against db_choice_v1"
    );

    const oldRow = engine.sqliteStore.getNodeById("db_choice_v1");
    assert.equal(oldRow.superseded_by, "db_choice_v2");
    assert.equal(typeof oldRow.valid_until, "number");
    // Markdown frontmatter must also persist superseded_by
    const mdRaw = fs.readFileSync(oldRow.file_path, "utf8");
    assert.ok(/superseded_by:\s*"?db_choice_v2"?/.test(mdRaw));

    // Default recall excludes superseded old node
    const defaultHits = engine.recall({ query: "后端数据库选型 PostgreSQL MySQL", limit: 5, touch: false });
    assert.ok(defaultHits.some((x) => x.id === "db_choice_v2"));
    assert.ok(!defaultHits.some((x) => x.id === "db_choice_v1"), "default recall must exclude superseded node");

    // includeHistorical: true returns old node
    const histHits = engine.recall({
      query: "后端数据库选型 MySQL",
      limit: 5,
      includeHistorical: true,
      touch: false,
    });
    assert.ok(histHits.some((x) => x.id === "db_choice_v1"), "includeHistorical must return superseded node");

    // Time-travel asOf query at T1+10 returns old node (and not new node created later)
    const asOfHits = engine.recall({
      query: "后端数据库选型 MySQL",
      limit: 5,
      asOf: t1 + 10,
      touch: false,
    });
    assert.ok(asOfHits.some((x) => x.id === "db_choice_v1"), "asOf(T1+10) must see old node");
    assert.ok(!asOfHits.some((x) => x.id === "db_choice_v2"), "asOf(T1+10) must not see future node");

    // 4-channel RRF diagnostic metadata protocol (rrfDebug)
    const hybridHits = await engine.recallHybrid({
      query: "后端数据库选型 PostgreSQL",
      limit: 5,
      touch: false,
      debug: true,
    });
    assert.ok(hybridHits.length >= 1);
    assert.ok(hybridHits[0].rrfDebug, "recallHybrid(debug:true) must emit rrfDebug metadata");
    assert.equal(typeof hybridHits[0].rrfDebug.rrfScore, "number");
    assert.ok(hybridHits[0].rrfDebug.weights && typeof hybridHits[0].rrfDebug.weights.lexical === "number");
    assert.ok(hybridHits[0].rrfDebug.channels?.lexical);

    // Clearing superseded_by in Markdown + dirty valid_from/valid_until strings -> rebuildIndex cleans SQLite cleanly
    const cleanedMd = mdRaw
      .replace(/superseded_by:.*\r?\n/, "")
      .replace(/valid_until:.*\r?\n/, 'valid_until: ""\n')
      .replace(/valid_from:.*\r?\n/, 'valid_from: "not-a-number"\n');
    fs.writeFileSync(oldRow.file_path, cleanedMd, "utf8");
    engine.rebuildIndex();
    const reindexed = engine.sqliteStore.getNodeById("db_choice_v1");
    assert.equal(reindexed.superseded_by, null, "clearing superseded_by in Markdown must clear SQLite column on reindex");
    assert.equal(reindexed.valid_until, null, "dirty empty valid_until must sanitize to null");
    assert.equal(typeof reindexed.valid_from, "number", "dirty non-numeric valid_from must fall back to numeric created_at");
  } finally {
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test("conflict-resolver: contradicts writes bidirectional edges & [conflict] tag; refines keeps old node active", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-contra-"));
  let engine = null;
  try {
    engine = new LanxiEngine(tmpDir);
    engine.writeMemory({
      id: "cache_policy_a",
      layer: "structural",
      title: "Redis 缓存写入策略",
      content: "生产环境接口默认开启 Redis 缓存写入策略以降低数据库压力。",
      importance: 0.8,
      importanceSource: "confirmed",
      detectConflicts: false,
    });

    // Opposing polarity triggers contradicts
    const contraRes = engine.writeMemory({
      id: "cache_policy_b",
      layer: "structural",
      title: "Redis 缓存写入策略约束",
      content: "生产环境接口严禁开启 Redis 缓存写入策略，必须默认关闭缓存写入。",
      importance: 0.8,
      importanceSource: "confirmed",
    });
    assert.ok(
      Array.isArray(contraRes.conflictActions) &&
        contraRes.conflictActions.some((a) => a.relation === "contradicts" && a.targetId === "cache_policy_a")
    );

    const hits = engine.recall({ query: "Redis 缓存写入策略", limit: 5, touch: false });
    assert.ok(hits.length >= 2);
    const injected = formatDynamicRecallBlock({ items: hits, maxInjectChars: 2800 });
    assert.ok(injected.includes("[conflict]"), "KV-Safe recall block must annotate conflicting items with [conflict]");

    // Refinement keeps old node active and writes refines edge
    engine.writeMemory({
      id: "retry_rule_base",
      layer: "knowledge",
      title: "HTTP 客户端重试策略",
      content: "外部 HTTP 客户端调用接口遇到 429 或 5xx 响应时执行指数退避重试。",
      importance: 0.75,
      importanceSource: "confirmed",
      detectConflicts: false,
    });
    const refineRes = engine.writeMemory({
      id: "retry_rule_detail",
      layer: "knowledge",
      title: "HTTP 客户端重试策略补充细节",
      content: "补充 HTTP 客户端重试策略边界注意：429 或 5xx 指数退避重试最多 2 次并附加随机抖动。",
      importance: 0.78,
      importanceSource: "confirmed",
    });
    assert.ok(
      Array.isArray(refineRes.conflictActions) &&
        refineRes.conflictActions.some((a) => a.relation === "refines" && a.targetId === "retry_rule_base")
    );
    assert.equal(engine.sqliteStore.getNodeById("retry_rule_base").superseded_by, null);

    // False-positive guard: two consistent multi-clause operational docs with "不得" + inline code `canSleepNow=true` must NOT trigger contradicts
    engine.writeMemory({
      id: "qq_rule_a",
      layer: "knowledge",
      title: "QQ 群消息唤醒与静默收尾标准流程",
      content: "1. 收尾禁止走捷径：严禁用原生 `schedule` 定时器代替等待。\n2. 阻塞等待：直接调用 `qq_wait_for_messages`。",
      importance: 0.75,
      importanceSource: "confirmed",
      detectConflicts: false,
    });
    const noConflictRes = engine.writeMemory({
      id: "qq_rule_b",
      layer: "knowledge",
      title: "QQ 群回合收尾与静默等待规范",
      content: "收到 QQ 提醒时必须执行收尾流程；不得用原生 `schedule` 定时器代替等待。\n等待至群内连续安静满 3 分钟（返回 `canSleepNow=true`）。",
      importance: 0.75,
      importanceSource: "confirmed",
    });
    const falseContra = (noConflictRes.conflictActions || []).some(
      (a) => a.relation === "contradicts" && a.targetId === "qq_rule_a"
    );
    assert.equal(falseContra, false, "consistent rules with '不得' and inline code booleans must not falsely trigger contradicts");

    // False-positive guard #2: colon-joined negative heading + positive instruction ("禁止用...：必须...") vs matching doc
    const noConflictColonRes = engine.writeMemory({
      id: "qq_rule_c",
      layer: "knowledge",
      title: "QQ 群机器人回合收尾与唤醒处理规范",
      content: "1. **禁止用原生 schedule 定时器代替等待**：收尾必须直接调用 `qq_wait_for_messages` 阻塞等待，直到群内连续安静满 3 分钟。",
      importance: 0.75,
      importanceSource: "confirmed",
    });
    const falseContraColon = (noConflictColonRes.conflictActions || []).some(
      (a) => a.relation === "contradicts" && (a.targetId === "qq_rule_a" || a.targetId === "qq_rule_b")
    );
    assert.equal(falseContraColon, false, "colon-joined negative heading + positive action must not falsely trigger contradicts");
  } finally {
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
