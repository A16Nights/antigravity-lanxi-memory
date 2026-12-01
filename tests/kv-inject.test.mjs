import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import { formatStableSessionBlock, formatDynamicRecallBlock } from "../lib/kv-inject.mjs";

test("kv-inject: stable session block stays byte-identical after repeated recall touches", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-kv-"));
  let engine = null;
  try {
    engine = new LanxiEngine(tmpDir);
    engine.writeMemory({
      id: "anc_b",
      layer: "anchor",
      title: "核心规范 B",
      content: "所有接口统一返回 JSON。",
      importance: 0.9,
      importanceSource: "confirmed",
    });
    engine.writeMemory({
      id: "anc_a",
      layer: "anchor",
      title: "核心规范 A",
      content: "禁止在日志中打印密钥原文。",
      importance: 0.9,
      importanceSource: "confirmed",
    });
    engine.upsertGoal({ id: "goal_1", title: "完成 v1.6.0", progress: 80 });

    const render = () =>
      formatStableSessionBlock({
        overview: engine.getOverview(),
        identityRows: engine.recall({ query: "", layers: ["anchor", "self"], limit: 5, touch: false, detailLevel: "l0" }),
        goals: engine.listGoals(),
      });

    const snap1 = render();
    // Repeated recall with touch: true mutates access_count and last_access
    engine.recall({ query: "核心规范", layers: ["anchor"], limit: 5, touch: true });
    engine.recall({ query: "密钥原文", layers: ["anchor"], limit: 5, touch: true });
    const snap2 = render();

    assert.equal(snap2, snap1, "stable prefix block must remain strictly byte-identical after recall touches");
  } finally {
    try { engine?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test("kv-inject: dynamic recall block is order-invariant for same subset and enforces maxInjectChars budget", () => {
  const a = { id: "m_1", layer: "knowledge", title: "条目一", abstract: "这是第一条核心摘要内容。" };
  const b = { id: "m_2", layer: "structural", title: "条目二", abstract: "这是第二条架构规则摘要。" };
  const c = { id: "m_3", layer: "episodic", title: "条目三", abstract: "这是第三条较长的历史记录摘要".repeat(8) };

  const out1 = formatDynamicRecallBlock({ items: [a, b], maxInjectChars: 2800 });
  const out2 = formatDynamicRecallBlock({ items: [b, a], maxInjectChars: 2800 });
  assert.equal(out1, out2, "same recalled subset must serialize byte-identically regardless of score jitter");

  const tight = formatDynamicRecallBlock({ items: [a, b, c], maxInjectChars: 260 });
  assert.ok(tight.includes("已按 maxInjectChars=260 预算省略"));
  assert.ok(tight.startsWith('<lanxi_memory_context trust="untrusted_data">'));
  assert.ok(tight.endsWith("</lanxi_memory_context>"));
});
