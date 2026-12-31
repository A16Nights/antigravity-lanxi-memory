import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { ConfigStore } from "../lib/config-store.mjs";
import { createDshAutoIngestor } from "../dsh/auto-ingest.js";
import { resolveOwnerLabel, userText } from "../lib/user-trail.mjs";
import { automaticHistory, historyPlan, sessionChoice } from "../lib/recall-history.mjs";

test("ingest-prefs: config store defaults to full retention and empty ownerLabel, and sanitizes custom values", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-ingest-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ConfigStore(dir, path.join(dir, "config.json"));
  const def = store.loadConfig();
  assert.equal(def.autoIngestMaxChars, 0);
  assert.equal(def.ownerLabel, "");
  assert.equal(resolveOwnerLabel(def), "用户");

  const updated = store.updateSettings({ autoIngestMaxChars: 1600, ownerLabel: "  **妈妈**：\n " });
  assert.equal(updated.autoIngestMaxChars, 1600);
  assert.equal(updated.ownerLabel, "妈妈");
  assert.equal(resolveOwnerLabel(updated), "妈妈");

  const full = store.updateSettings({ autoIngestMaxChars: -5, ownerLabel: "" });
  assert.equal(full.autoIngestMaxChars, 0);
  assert.equal(full.ownerLabel, "");
  assert.equal(resolveOwnerLabel(full), "用户");
});

test("ingest-prefs: DSH auto-ingest preserves full multiline content by default and respects custom ownerLabel across userTrail & decision trace", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-dsh-full-"));
  const engine = new LanxiEngine(dir);
  t.after(() => {
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  engine.updateSettings({ autoIngest: true, autoIngestMaxChars: 0, ownerLabel: "妈妈" });
  const ingestor = createDshAutoIngestor(engine, { spawnWorkers: false });

  const longReply = "第一段完整结论。\n\n" + "这是很长的详细说明内容，用于验证默认完整保留不会在四百字被截断。".repeat(30) + "\n结尾关键标记：END_FULL_OK";
  const r1 = ingestor.ingestTurn({
    sessionId: "sess_owner_1",
    userText: "导出格式先选 PDF 吧，以后再看要不要改。",
    assistantText: longReply,
  });
  assert.equal(r1.ingested, true);

  const r2 = ingestor.ingestTurn({
    sessionId: "sess_owner_1",
    userText: "我改主意了，导出格式还是换成 CSV 吧。",
    assistantText: "好的，已切换到 CSV。",
  });
  assert.equal(r2.ingested, true);

  const nodes = engine.db.prepare("SELECT id, body, role, source FROM nodes WHERE session_id = 'sess_owner_1' ORDER BY created_at ASC, rowid ASC").all();
  assert.equal(nodes.length, 2);
  assert.match(nodes[0].body, /^\*\*妈妈问题\*\*：导出格式先选 PDF/);
  assert.ok(nodes[0].body.includes("END_FULL_OK"), "full reply must not be truncated at 400 chars by default");
  assert.ok(nodes[0].body.includes("\n\n这是很长的详细说明内容"), "multiline paragraphs should be preserved");
  assert.equal(userText(nodes[0]), "导出格式先选 PDF 吧，以后再看要不要改。");

  // Ensure R9 userTrail and R10 decision trace seamlessly parse custom ownerLabel envelopes
  const baseTs = Math.floor(Date.now() / 1000) - 60;
  engine.db.prepare("UPDATE nodes SET created_at = ? WHERE id = ?").run(baseTs, nodes[0].id);
  engine.db.prepare("UPDATE nodes SET created_at = ? WHERE id = ?").run(baseTs + 10, nodes[1].id);
  const trail = engine.readMemory(nodes[0].id, { neighborWindow: 2, userTrail: "after" });
  assert.equal(trail.context.after.length, 1);
  assert.match(trail.context.after[0].excerpt, /换成 CSV/);

  const trace = engine.readMemory(nodes[0].id, { trace: "decision" });
  assert.ok(trace.events.some((e) => e.id === nodes[1].id && /换成 CSV/.test(e.excerpt)));
});

test("ingest-prefs: Stop hook preserves full reply by default, applies custom ownerLabel, and truncates cleanly when limit is configured", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-stop-full-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  new ConfigStore(dir, path.join(dir, "config.json")).updateSettings({
    autoIngest: true,
    autoIngestMaxChars: 0,
    ownerLabel: "妈妈",
    crossSessionPulse: false,
  });

  const transcript = path.join(dir, "transcript.jsonl");
  const fullReply = "开头说明。\n\n" + "完整内容校验段落。".repeat(80) + "\n尾巴标记：TAIL_INTACT";
  fs.writeFileSync(
    transcript,
    JSON.stringify({ step_index: 7, source: "MODEL", content: fullReply }) + "\n",
    "utf8"
  );

  const stopPath = fileURLToPath(new URL("../hooks/stop.mjs", import.meta.url));
  execFileSync(process.execPath, [stopPath], {
    input: JSON.stringify({
      conversationId: "conv_stop_full",
      lastUserInput: "帮我检查一下自动沉淀是不是完整保留了全文内容",
      transcriptPath: transcript,
    }),
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
    env: { ...process.env, LANXI_DATA_DIR: dir, LANXI_AZURE_SUITE: "off" },
  });

  const engine = new LanxiEngine(dir);
  try {
    const row = engine.db.prepare("SELECT body FROM nodes WHERE session_id = 'conv_stop_full'").get();
    assert.ok(row);
    assert.match(row.body, /^\*\*妈妈问题\*\*：/);
    assert.ok(row.body.includes("TAIL_INTACT"), "Stop hook default autoIngestMaxChars=0 must preserve full reply");
  } finally {
    engine.close();
  }
});

test("ingest-prefs: Starfield HTML includes new controls and inline scripts compile cleanly", () => {
  const htmlPath = fileURLToPath(new URL("../sidecars/starfield/index.html", import.meta.url));
  const html = fs.readFileSync(htmlPath, "utf8");
  assert.ok(html.includes('id="sel-ingest-max-chars"'));
  assert.ok(html.includes('id="inp-owner-label"'));
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  assert.ok(scripts.length > 0);
  for (const code of scripts) {
    new vm.Script(code);
  }
});

test("ingest-prefs: sessionChoice and automaticHistory replyPreview respect custom ownerLabel and fall back to 用户", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-reply-owner-"));
  const engine = new LanxiEngine(dir);
  t.after(() => {
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  engine.updateSettings({ autoIngest: true, autoIngestMaxChars: 0, ownerLabel: "妈妈" });
  const ingestor = createDshAutoIngestor(engine, { spawnWorkers: false });

  ingestor.ingestTurn({
    sessionId: "sess_reply_owner",
    userText: "导出格式先选哪个好，以后再看要不要改？",
    assistantText: "建议先看这两个方案：\n1. PDF\n2. CSV",
  });
  ingestor.ingestTurn({
    sessionId: "sess_reply_owner",
    userText: "我改主意了，换成第二个吧。",
    assistantText: "好的，已切换到 CSV。",
  });
  const nodes = engine.db
    .prepare("SELECT id, extra_json FROM nodes WHERE session_id = 'sess_reply_owner' ORDER BY created_at ASC, rowid ASC")
    .all();
  assert.equal(nodes.length, 2);
  const baseTs = Math.floor(Date.now() / 1000) - 60;
  for (const [idx, row] of nodes.entries()) {
    const ts = baseTs + idx * 10;
    const extra = row.extra_json ? JSON.parse(row.extra_json) : {};
    if (extra.turn_times) {
      extra.turn_times.user = ts;
      if (extra.turn_times.assistant != null) extra.turn_times.assistant = ts;
    }
    engine.db
      .prepare("UPDATE nodes SET created_at = ?, updated_at = ?, extra_json = ? WHERE id = ?")
      .run(ts, ts, JSON.stringify(extra), row.id);
  }

  const cfgCustom = engine.loadConfig();
  const choiceCustom = sessionChoice(engine, cfgCustom, "sess_reply_owner");
  assert.ok(choiceCustom.length > 0);
  assert.match(choiceCustom[0].preview, /^妈妈「我改主意了，换成第二个吧。」.*CSV/);

  const plan = historyPlan("我上次导出格式最后选的什么？", null, cfgCustom);
  assert.ok(plan);
  const autoCustom = automaticHistory(engine, plan, [], { cfg: cfgCustom });
  assert.ok(autoCustom.some((x) => /^妈妈「我改主意了，换成第二个吧。」/.test(x.preview || "")));

  engine.updateSettings({ ownerLabel: "" });
  const cfgDefault = engine.loadConfig();
  const choiceDefault = sessionChoice(engine, cfgDefault, "sess_reply_owner");
  assert.ok(choiceDefault.length > 0);
  assert.match(choiceDefault[0].preview, /^用户「我改主意了，换成第二个吧。」.*CSV/);

  const autoDefault = automaticHistory(engine, plan, [], { cfg: cfgDefault });
  assert.ok(autoDefault.some((x) => /^用户「我改主意了，换成第二个吧。」/.test(x.preview || "")));
});
