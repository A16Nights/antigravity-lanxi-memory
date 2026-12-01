import test from "node:test";
import assert from "node:assert/strict";
import { tokenizeForFts, extractQueryTerms, extractShortCjkTerms } from "../lib/tokenizer.mjs";

test("tokenizer: long 2000-char CJK document retains trailing unique keyword without early truncation", () => {
  const filler = "这是一段用于测试长中文文档检索索引容量的常规业务背景描述句子。".repeat(65);
  assert.ok(filler.length >= 1800 && filler.length <= 2300);
  const fullText = `${filler}最终熔断阈值`;
  const indexed = tokenizeForFts(fullText, 2500);
  assert.ok(indexed.includes("熔断"), "trailing bigram 熔断 must survive token budget");
  assert.ok(indexed.includes("阈值"), "trailing bigram 阈值 must survive token budget");
});

test("tokenizer: camelCase, snake_case, and single-char CJK handling", () => {
  const indexed = tokenizeForFts("配置 maxInjectChars 与 ERR_SQLITE_BUSY_TIMEOUT 和 单");
  assert.ok(indexed.includes("maxinjectchars"));
  assert.ok(indexed.includes("inject"));
  assert.ok(indexed.includes("chars"));
  assert.ok(indexed.includes("err_sqlite_busy_timeout"));
  assert.ok(indexed.includes("sqlite"));
  assert.ok(indexed.includes("单"));

  const qTerms = extractQueryTerms("请检查 maxInjectChars 和 ERR_SQLITE_BUSY_TIMEOUT", { filterStopwords: true });
  assert.ok(qTerms.includes("maxinjectchars"));
  assert.ok(qTerms.includes("err_sqlite_busy_timeout"));

  assert.deepEqual(extractShortCjkTerms("蓝汐"), ["蓝汐"]);
});

test("tokenizer: repeated template headings are frequency-capped while retaining BM25 TF and tail keywords", () => {
  const repeated = "每日例行巡检报告模板：".repeat(200);
  const fullText = `${repeated} 独特尾部熔断信号`;
  const indexed = tokenizeForFts(fullText, 2500);
  const parts = indexed.split(" ").filter(Boolean);
  const templateCount = parts.filter((t) => t === "巡检").length;
  assert.ok(templateCount >= 2 && templateCount <= 3, `expected capped TF in [2,3], got ${templateCount}`);
  assert.ok(indexed.includes("熔断"), "tail keyword must survive after repeated template headings");
  assert.ok(indexed.includes("信号"), "tail keyword must survive after repeated template headings");
});
