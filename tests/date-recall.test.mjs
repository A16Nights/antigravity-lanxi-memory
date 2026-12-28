import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { ConfigStore } from "../lib/config-store.mjs";
import { formatLocalDateStamp, parseTemporalCue } from "../lib/date-recall.mjs";
import { formatDynamicRecallBlock } from "../lib/kv-inject.mjs";
import { filterRecallResults, shouldRunAutoRecall } from "../lib/recall-filter.mjs";
import { buildAutoRecallSection } from "../dsh/index.js";

function localSec(y, m, d, hh = 12, mm = 0, ss = 0) {
  return Math.floor(new Date(y, m - 1, d, hh, mm, ss, 0).getTime() / 1000);
}

test("date-recall: formatLocalDateStamp handles valid timestamps and omits invalid ones", () => {
  assert.equal(formatLocalDateStamp(localSec(2026, 12, 28, 9, 30)), "2026-12-28");
  assert.equal(formatLocalDateStamp(localSec(2026, 1, 5, 0, 5)), "2026-01-05");
  assert.equal(formatLocalDateStamp(null), "");
  assert.equal(formatLocalDateStamp(undefined), "");
  assert.equal(formatLocalDateStamp(0), "");
  assert.equal(formatLocalDateStamp("bad"), "");
});

test("date-recall: parseTemporalCue resolves relative/absolute dates, leap years, year rollover, and rejects future/casual/recurring cues", () => {
  // Anchor: Monday 2026-12-28 10:00 local time
  const now = localSec(2026, 12, 28, 10, 0);

  const yest = parseTemporalCue("昨天我们聊了什么", now);
  assert.ok(yest);
  assert.equal(formatLocalDateStamp(yest.startSec), "2026-12-27");
  assert.equal(formatLocalDateStamp(yest.endSec), "2026-12-27");
  assert.equal(yest.residualQuery, "");

  const twoDaysAgo = parseTemporalCue("前天调的战地载具配置", now);
  assert.ok(twoDaysAgo);
  assert.equal(formatLocalDateStamp(twoDaysAgo.startSec), "2026-12-26");
  assert.match(twoDaysAgo.residualQuery, /战地/);

  const lastWed = parseTemporalCue("上周三说的事", now);
  assert.ok(lastWed);
  assert.equal(formatLocalDateStamp(lastWed.startSec), "2026-12-23");
  assert.equal(formatLocalDateStamp(lastWed.endSec), "2026-12-23");

  const lastWeek = parseTemporalCue("上周干了什么", now);
  assert.ok(lastWeek);
  assert.equal(formatLocalDateStamp(lastWeek.startSec), "2026-12-21");
  assert.equal(formatLocalDateStamp(lastWeek.endSec), "2026-12-27");

  const explicit = parseTemporalCue("12月20号定的方案", now);
  assert.ok(explicit);
  assert.equal(formatLocalDateStamp(explicit.startSec), "2026-12-20");

  const iso = parseTemporalCue("查一下 2026-12-15 的蓝汐决策", now);
  assert.ok(iso);
  assert.equal(formatLocalDateStamp(iso.startSec), "2026-12-15");
  assert.match(iso.residualQuery, /蓝汐/);

  const prevMonth = parseTemporalCue("上个月我们定了什么规则", now);
  assert.ok(prevMonth);
  assert.equal(formatLocalDateStamp(prevMonth.startSec), "2026-11-01");
  assert.equal(formatLocalDateStamp(prevMonth.endSec), "2026-11-30");

  // January year-rollover: "上个月" in Jan 2026 -> Dec 2025
  const janNow = localSec(2026, 1, 5, 10, 0);
  const decPrev = parseTemporalCue("上个月聊了什么", janNow);
  assert.ok(decPrev);
  assert.equal(formatLocalDateStamp(decPrev.startSec), "2025-12-01");
  assert.equal(formatLocalDateStamp(decPrev.endSec), "2025-12-31");

  // Leap year validation
  const leapOk = parseTemporalCue("2024-02-29 发生的事", now);
  assert.ok(leapOk);
  assert.equal(formatLocalDateStamp(leapOk.startSec), "2024-02-29");
  assert.equal(parseTemporalCue("2023-02-29 发生的事", now), null);

  // "今天" requires retrospective cue; casual chat must not trigger
  assert.ok(parseTemporalCue("今天我们聊了什么", now));
  assert.equal(parseTemporalCue("今天天气不错啊 zzqqxx", now), null);

  const enYest = parseTemporalCue("What did we discuss yesterday?", now);
  assert.ok(enYest);
  assert.equal(formatLocalDateStamp(enYest.startSec), "2026-12-27");

  // Strictly future dates, recurring expressions, timestamps/versions, oversized inputs must be rejected
  assert.equal(parseTemporalCue("每天早上都要提醒我喝水", now), null);
  assert.equal(parseTemporalCue("下周一开始启用新规范", now), null);
  assert.equal(parseTemporalCue("明天去超市买东西", now), null);
  assert.equal(parseTemporalCue("12月29号要开会", now), null);
  assert.equal(parseTemporalCue("2027-05-01 上线计划", now), null);
  assert.equal(parseTemporalCue("日志时间戳 2026-12-20T12:00:00Z", now), null);
  assert.equal(parseTemporalCue("x".repeat(600), now), null);
});

test("date-recall: enforces non-bypassable privacy, validity, project isolation, and asOf separation", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-date-recall-"));
  const engine = new LanxiEngine(dir);
  t.after(() => {
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const now = Math.floor(Date.now() / 1000);
  const yesterdayNoon = now - 86400;
  const tenDaysAgo = now - 10 * 86400;

  engine.writeMemory({
    id: "mem_yest_bf",
    layer: "knowledge",
    project: "战地相关",
    title: "装甲列车F6留座方案",
    content: "己方装甲列车保留最后一个炮位给房主手动驾驶。",
    importance: 0.85,
    detectConflicts: false,
  });
  engine.writeMemory({
    id: "mem_yest_other_proj",
    layer: "knowledge",
    project: "另一个项目",
    title: "其他项目昨日记录",
    content: "绝对不该跨项目泄露给战地相关。",
    importance: 0.9,
    detectConflicts: false,
  });
  engine.writeMemory({
    id: "mem_old_other",
    layer: "knowledge",
    project: "战地相关",
    title: "十天前旧方案",
    content: "十天前的历史普通笔记。",
    importance: 0.9,
    detectConflicts: false,
  });
  engine.writeMemory({
    id: "mem_yest_intimate",
    layer: "intimate",
    project: "战地相关",
    title: "私密日记",
    content: "私密层记录。",
    importance: 0.95,
    detectConflicts: false,
  });
  engine.writeMemory({
    id: "mem_yest_intimate_tag",
    layer: "episodic",
    project: "战地相关",
    tags: ["intimate"],
    title: "带私密标签的普通层记录",
    content: "即便关闭 intimateGuardEnabled 也必须隔离。",
    importance: 0.95,
    detectConflicts: false,
  });
  engine.writeMemory({
    id: "mem_yest_quarantined",
    layer: "episodic",
    project: "战地相关",
    session_id: "q_sess",
    title: "隔离会话记录",
    content: "已被隔离会话里的昨日记录。",
    importance: 0.9,
    detectConflicts: false,
  });
  engine.writeMemory({
    id: "mem_yest_expired",
    layer: "knowledge",
    project: "战地相关",
    title: "已过期昨日规则",
    content: "昨天已失效的规则。",
    importance: 0.9,
    valid_until: now - 60,
    detectConflicts: false,
  });
  engine.writeMemory({
    id: "mem_yest_future",
    layer: "knowledge",
    project: "战地相关",
    title: "未来生效预约规则",
    content: "下周才生效的规则。",
    importance: 0.9,
    valid_from: now + 7200,
    detectConflicts: false,
  });

  const upd = engine.db.prepare("UPDATE nodes SET created_at = ? WHERE id = ?");
  for (const id of [
    "mem_yest_bf",
    "mem_yest_other_proj",
    "mem_yest_intimate",
    "mem_yest_intimate_tag",
    "mem_yest_quarantined",
    "mem_yest_expired",
    "mem_yest_future",
  ]) {
    upd.run(yesterdayNoon, id);
  }
  upd.run(tenDaysAgo, "mem_old_other");

  // Disable intimateGuardEnabled intentionally: date-bucket recall must still block intimate tags!
  engine.updateSettings({
    intimateFeatureEnabled: true,
    intimateGuardEnabled: false,
    quarantinedSessions: ["q_sess"],
  });

  // Project-scoped query (even without strictProject) must lock date bucket to that project
  const projHits = await engine.recallHybrid({
    query: "昨天我们聊了什么",
    project: "战地相关",
    limit: 8,
    touch: false,
  });
  const projIds = projHits.map((m) => m.id);
  assert.deepEqual(projIds, ["mem_yest_bf"], `expected only mem_yest_bf, got ${JSON.stringify(projIds)}`);

  // Topic-bearing query with unmatched topic must NOT pull unrelated same-day records
  const missTopic = await engine.recallHybrid({
    query: "昨天聊的量子力学方程",
    project: "战地相关",
    limit: 5,
    touch: false,
  });
  assert.equal(missTopic.length, 0);

  // Sync recall() honors identical privacy and project guards
  const syncHits = engine.recall({
    query: "昨天聊了啥",
    project: "战地相关",
    layers: ["structural", "knowledge", "episodic"],
    allowFallback: false,
    strictness: "strict",
    limit: 5,
    touch: false,
    skipProjection: true,
  });
  assert.deepEqual(syncHits.map((m) => m.id), ["mem_yest_bf"]);

  // asOf disables current temporal bucket and records diagnostic flag when debug=true
  const asOfHits = await engine.recallHybrid({
    query: "昨天我们聊了什么",
    project: "战地相关",
    asOf: tenDaysAgo + 60,
    limit: 5,
    touch: false,
    debug: true,
  });
  assert.ok(!asOfHits.some((m) => m.id === "mem_yest_bf"), "asOf must not trigger current-time date bucket");
  assert.equal(
    engine.db.prepare("SELECT SUM(access_count) AS c FROM nodes").get().c,
    0,
    "touch:false date recalls must not mutate access_count"
  );
});

test("date-recall: Antigravity and DSH inject deterministic [YYYY-MM-DD] stamps and preserve KV-Safe stability", () => {
  const ts1 = localSec(2026, 12, 20, 14, 0);
  const ts2 = localSec(2026, 12, 27, 21, 0);
  const a = { id: "m_1", layer: "knowledge", title: "旧方案", abstract: "采用方案 A。", created_at: ts1, score: 3.0 };
  const b = { id: "m_2", layer: "knowledge", title: "新方案", abstract: "改为方案 B。", created_at: ts2, score: 2.8 };

  const kept = filterRecallResults([a, b], { minScore: 0.55, maxChars: 2000, query: "方案" });
  assert.equal(kept.length, 2);
  assert.equal(kept[0].created_at, ts1);
  assert.equal(kept[1].created_at, ts2);

  const block1 = formatDynamicRecallBlock({ items: kept, maxInjectChars: 2000 });
  const block2 = formatDynamicRecallBlock({ items: [kept[1], kept[0]], maxInjectChars: 2000 });
  assert.equal(block1, block2, "date-stamped dynamic recall must remain byte-identical regardless of input order");
  assert.match(block1, /\[knowledge\|2026-12-20\|id:m_1\]/);
  assert.match(block1, /\[knowledge\|2026-12-27\|id:m_2\]/);

  const dshSec = buildAutoRecallSection(kept, { maxChars: 1400 });
  assert.ok(dshSec);
  assert.match(dshSec.text, /\[knowledge\]\[2026-12-20\]旧方案/);
  assert.match(dshSec.text, /\[knowledge\]\[2026-12-27\]新方案/);
});

test("date-recall: short temporal question bypasses raw_too_short gate and injects date-stamped memory in PreInvocation", (t) => {
  const gate = shouldRunAutoRecall("昨天聊了啥");
  assert.equal(gate.allow, true);
  assert.equal(gate.reason, "temporal_cue");
  assert.equal(shouldRunAutoRecall("好的").allow, false);
  assert.equal(shouldRunAutoRecall("今天好累").allow, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-hook-date-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = new LanxiEngine(dir);
  const yesterdayNoon = Math.floor(Date.now() / 1000) - 86400;
  const expectedStamp = formatLocalDateStamp(yesterdayNoon);
  engine.writeMemory({
    id: "mem_hook_yest",
    layer: "knowledge",
    title: "昨日核心决定",
    content: "决定蓝汐只专注记忆与召回本身。",
    importance: 0.9,
    detectConflicts: false,
  });
  engine.db.prepare("UPDATE nodes SET created_at = ? WHERE id = ?").run(yesterdayNoon, "mem_hook_yest");
  engine.close();

  new ConfigStore(dir, path.join(dir, "config.json")).updateSettings({
    autoRecall: true,
    crossSessionPulse: false,
  });

  const hookPath = fileURLToPath(new URL("../hooks/pre-invocation.mjs", import.meta.url));
  const out = JSON.parse(
    execFileSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: "conv_date_test", lastUserInput: "昨天聊了啥" }),
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
      env: { ...process.env, LANXI_DATA_DIR: dir, LANXI_AZURE_SUITE: "off" },
    })
  );
  const injected = out.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.match(injected, new RegExp(`\\[knowledge\\|${expectedStamp}\\|id:mem_hook_yest\\]`));
  assert.match(injected, /昨日核心决定/);
});
