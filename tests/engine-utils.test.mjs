import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONFIG,
  sanitizeId,
  extractAbstract,
  extractQueryTerms,
  buildFtsQuery,
  isNodeProtected,
  computeRetention,
  float32ToBuffer,
  bufferToFloat32,
} from "../lib/engine-utils.mjs";

test("engine-utils: sanitizeId blocks illegal chars and path traversal", () => {
  assert.equal(sanitizeId("abc:def/ghi?j*k"), "abc_def_ghi_j_k");
  assert.equal(sanitizeId("trailing..."), "trailing");
  assert.throws(() => sanitizeId("."), /无效的节点 ID/);
  assert.throws(() => sanitizeId(".."), /无效的节点 ID/);
  assert.throws(() => sanitizeId("   "), /无效的节点 ID/);
});

test("engine-utils: extractQueryTerms stopword filtering and buildFtsQuery", () => {
  const terms = extractQueryTerms("帮我看看这个数据库的索引问题", { filterStopwords: true });
  assert.ok(terms.includes("数据"));
  assert.ok(terms.includes("索引"));
  assert.ok(!terms.includes("帮我"));
  assert.ok(!terms.includes("这个"));

  const q = buildFtsQuery("SQLite FTS5", { filterStopwords: true });
  assert.equal(q, '"sqlite" OR "fts5"');

  // Long query (>30 chars) must keep trailing technical identifier instead of dropping at 24 terms
  const longQuery = "这是一段很长的中文排查描述用来测试长查询词元保留策略不会截断末尾的报错标识 ERR_SQLITE_BUSY_TIMEOUT";
  const longTerms = extractQueryTerms(longQuery, { filterStopwords: true });
  assert.ok(longTerms.includes("err_sqlite_busy_timeout"));
});

test("engine-utils: extractAbstract preserves snake_case identifiers while stripping Markdown syntax", () => {
  const md = [
    "```js",
    "const hidden = 1;",
    "```",
    "",
    "**核心结论**：使用 `PRAGMA user_version` 在 [config_store.mjs](https://example.com) 中维护 `lifecycle_state` 与 _斜体说明_。",
  ].join("\n");
  const abs = extractAbstract({ title: "测试", body: md });
  assert.ok(abs.includes("PRAGMA user_version"));
  assert.ok(abs.includes("config_store.mjs"));
  assert.ok(abs.includes("lifecycle_state"));
  assert.ok(!abs.includes("**"));
  assert.ok(!abs.includes("https://example.com"));
  assert.ok(!abs.includes("const hidden"));

  // Math multiplication and mismatched *..._ must NOT be stripped
  const mathAbs = extractAbstract({ title: "公式", body: "计算公式 x * y + z * w 与 *foo_bar 保持原样。" });
  assert.ok(mathAbs.includes("x * y + z * w"));
  assert.ok(mathAbs.includes("*foo_bar"));
});

test("engine-utils: isNodeProtected respects unconfirmed hint vs confirmed importance", () => {
  const hintNode = {
    layer: "knowledge",
    importance: 0.9,
    protected: 0,
    extra_json: JSON.stringify({ importance_source: "hint" }),
  };
  assert.equal(isNodeProtected(hintNode, DEFAULT_CONFIG), false);

  const confirmedNode = {
    layer: "knowledge",
    importance: 0.9,
    protected: 0,
    extra_json: JSON.stringify({ importance_source: "hint", importance_confirmed_by: "user" }),
  };
  assert.equal(isNodeProtected(confirmedNode, DEFAULT_CONFIG), true);

  const anchorNode = { layer: "anchor", importance: 0.1, protected: 0, extra_json: "{}" };
  assert.equal(isNodeProtected(anchorNode, DEFAULT_CONFIG), true);
});

test("engine-utils: computeRetention power_law vs exponential and protected invariance", () => {
  const baseTs = 1_700_000_000;
  const node = { layer: "episodic", importance: 0.5, protected: 0, created_at: baseTs, last_access: baseTs };
  const cfgPow = { ...DEFAULT_CONFIG, decayModel: "power_law", halfLifeDays: 7 };
  const cfgExp = { ...DEFAULT_CONFIG, decayModel: "exponential", halfLifeDays: 7 };

  assert.ok(Math.abs(computeRetention(node, cfgPow, baseTs + 7 * 86400) - 0.5) < 1e-12);
  assert.ok(Math.abs(computeRetention(node, cfgExp, baseTs + 7 * 86400) - 0.5) < 1e-12);
  // Power-law has heavier tail than exponential beyond half-life
  assert.ok(computeRetention(node, cfgPow, baseTs + 28 * 86400) > computeRetention(node, cfgExp, baseTs + 28 * 86400));
  assert.equal(computeRetention({ ...node, protected: 1 }, cfgPow, baseTs + 365 * 86400), 1.0);
});

test("engine-utils: float32ToBuffer and bufferToFloat32 round-trip", () => {
  const src = new Float32Array([0.125, -0.5, 1.0, 3.25]);
  const buf = float32ToBuffer(src);
  const dst = bufferToFloat32(buf);
  assert.equal(dst.length, src.length);
  for (let i = 0; i < src.length; i++) {
    assert.ok(Math.abs(dst[i] - src[i]) < 1e-6);
  }
});
