import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { LanxiEngine } from "../lib/engine.mjs";
import { createDshAutoIngestor } from "../dsh/auto-ingest.js";
import { formatCleanIngestText } from "../lib/ingest-text.mjs";
import { detectIntimateContent } from "../lib/intimate-guard.mjs";

test("compact summaries signal truncation and never split a surrogate or erase normal paragraphs", () => {
  const text = "甲".repeat(198) + "🐦乙";
  const cut = formatCleanIngestText(text, 200, { assistant: true });
  assert.equal(cut, "甲".repeat(198) + "…");
  assert.equal(formatCleanIngestText(text, 201, { assistant: true }), text);
  const plain = "说明\n\n  at async demo (main.js:12:9)\nCategoryInfo : Error\nFullyQualifiedErrorId : Example\n结论";
  assert.equal(formatCleanIngestText(plain, 0, { assistant: true }), "说明\n\n结论");
  assert.equal(formatCleanIngestText(plain, 0), "说明\n\n结论");
  assert.equal(formatCleanIngestText(plain, 0, { assistant: true, guard: false }), "说明\n\n结论");
});

test("plain cleanup matches both hosts for unindented stack frames, PowerShell fields and genuine text", () => {
  const keep = [
    "我在文档里解释 CategoryInfo : 的含义。",
    "  1. 榉木",
    "  2. 白蜡木",
    "at noon we chose a desk (oak)",
    "FullyQualifiedErrorId 是一个字段名。",
  ];
  const raw = [
    keep[0],
    "at async Worker.<anonymous> (file:///task.mjs:21:7)",
    "at main (app:5:2)",
    "   categoryinfo : NotSpecified",
    "FullyQualifiedErrorId: Example",
    ...keep.slice(1),
  ].join("\r\n");
  for (const assistant of [true, false]) {
    for (const guard of [true, false]) {
      for (const cap of [0, 200, 401]) {
        const output = formatCleanIngestText(raw, cap, { assistant, guard });
        const expected = assistant && guard && cap === 200 ? keep.join(" ").replace(/\s+/gu, " ") : keep.join("\n");
        assert.equal(output, expected);
      }
    }
  }
});

test("a configured literal or short pattern can cross the old 4000-character boundary", () => {
  for (const n of [3998, 7498, 26500, 59996, 110000]) {
    const text = "甲".repeat(n) + "私藏花纹475";
    assert.ok(detectIntimateContent(text, ["私藏花纹475"]).matched);
    assert.ok(detectIntimateContent(text, ["/私藏花纹\\d+/"]).matched);
    assert.ok(!detectIntimateContent(text, ["无此词"]).matched);
  }
});

for (const host of ["Stop", "DSH"])
  test(host + " keeps a 150kB JSON answer and routes a late private marker locally", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-long-answer-"));
    const engine = new LanxiEngine(dir);
    t.after(() => {
      engine.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    engine.updateSettings({
      ownerLabel: "来客🍵",
      autoIngest: true,
      autoRecall: true,
      autoOrganize: false,
      autoKnowledgeAudit: false,
      crossSessionPulse: false,
      intimateFeatureEnabled: true,
      intimateGuardEnabled: true,
      intimatePatterns: ["专用暗纹475"],
      autoIngestMaxChars: 0,
    });
    const ingestor = createDshAutoIngestor(engine, { spawnWorkers: false });
    const send = (sessionId, userText, assistantText) => {
      if (host === "DSH") {
        const result = ingestor.ingestTurn({ sessionId, userText, assistantText });
        assert.ok(result.ingested, JSON.stringify(result));
      } else {
        const transcriptPath = path.join(dir, "long.jsonl");
        fs.writeFileSync(
          transcriptPath,
          JSON.stringify({ step_index: 7, source: "MODEL", content: assistantText }) + "\n"
        );
        const out = execFileSync(
          process.execPath,
          ["--no-warnings", fileURLToPath(new URL("../hooks/stop.mjs", import.meta.url))],
          {
            input: JSON.stringify({ conversationId: sessionId, lastUserInput: userText, transcriptPath }),
            windowsHide: true,
            timeout: 15000,
            encoding: "utf8",
            env: { ...process.env, LANXI_DATA_DIR: dir, LANXI_AZURE_SUITE: "off" },
          }
        );
        assert.equal(JSON.parse(out).decision, "allow");
      }
      const rows = engine.db.prepare("SELECT id,layer,body FROM nodes WHERE session_id=?").all(sessionId);
      assert.equal(rows.length, 1);
      return rows[0];
    };
    const answer = "确认。\n\n" + "一段绘画说明。".repeat(7200) + "\n最后记号";
    assert.ok(Buffer.byteLength(answer) > 128 * 1024);
    const text = "我们这次的旅行相册我选手绘版。";
    const plain = send("open", text, answer);
    assert.equal(plain.layer, "episodic");
    assert.ok(plain.body.endsWith("最后记号"));
    const check = engine.readMemory(plain.id, { trace: "decision" });
    assert.equal(check.events[0].excerpt, text);
    assert.equal(plain.body.slice(...check.events[0].range), text);
    assert.doesNotMatch(JSON.stringify(check), /一段绘画说明/);
    const hidden = send("hidden", "有一段画稿里的小细节我希望留在这里。", answer + "专用暗纹475");
    assert.equal(hidden.layer, "intimate");
    assert.ok(hidden.body.endsWith("专用暗纹475"));
    assert.equal(engine.readMemory(hidden.id, { trace: "decision" }).unavailable, true);
    assert.deepEqual(
      engine.recall({ query: "专用暗纹475", layers: ["episodic"], allowFallback: false, touch: false }),
      []
    );
  });
