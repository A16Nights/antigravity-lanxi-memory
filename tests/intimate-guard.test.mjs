import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-intimate-"));
process.env.LANXI_DATA_DIR = tmpDir;

const { VALID_LAYERS } = await import("../lib/engine-utils.mjs");
const {
  detectIntimateContent,
  isIntimateProtectedRow,
  DEFAULT_INTIMATE_TAGS,
} = await import("../lib/intimate-guard.mjs");
const { isVerbatimProtectedRow, countPendingEpisodic } = await import("../lib/organizer.mjs");

test("VALID_LAYERS 包含 intimate 层", () => {
  assert.ok(VALID_LAYERS.includes("intimate"));
});

test("零硬编码：默认空规则下不命中任何内容", () => {
  assert.deepEqual(DEFAULT_INTIMATE_TAGS, ["intimate", "私密原典", "no-organize"]);
  const samples = [
    "今天天气不错，一起去散步吧",
    "这是一个普通的工程问题，请帮我排查报错",
    "随便写点什么文本都不应该命中",
  ];
  for (const s of samples) {
    assert.deepEqual(detectIntimateContent(s), { matched: false, reason: "" });
    assert.deepEqual(detectIntimateContent(s, []), { matched: false, reason: "" });
  }
  assert.deepEqual(detectIntimateContent(""), { matched: false, reason: "" });
  assert.deepEqual(detectIntimateContent(null), { matched: false, reason: "" });
});

test("自定义规则：子串与 /regex/ 精准匹配", () => {
  const hit = detectIntimateContent("这段话包含 测试暗号 请本地保存", ["测试暗号"]);
  assert.equal(hit.matched, true);
  assert.equal(hit.reason, "custom:测试暗号");

  const reHit = detectIntimateContent("编号是 机密-12345 的记录", ["/机密-\\d+/"]);
  assert.equal(reHit.matched, true);
  assert.ok(reHit.reason.startsWith("custom:"));

  assert.equal(detectIntimateContent("完全无关的文本", ["测试暗号", "/机密-\\d+/"]).matched, false);
});

test("防 ReDoS：忽略嵌套量词危险正则与超长规则而不阻塞", () => {
  const start = Date.now();
  const res = detectIntimateContent("a".repeat(5000) + "!", ["/(a+)+$/", "/" + "a".repeat(600) + "/"]);
  assert.equal(res.matched, false);
  assert.ok(Date.now() - start < 200, "应毫秒级完成而不触发回溯");
});

test("isIntimateProtectedRow 无条件保护 intimate 层（即使守卫关闭）", () => {
  assert.equal(isIntimateProtectedRow({ layer: "intimate", title: "x" }, {}), true);
  assert.equal(isIntimateProtectedRow({ layer: "intimate", title: "x" }, { intimateGuardEnabled: false }), true);
  assert.equal(isIntimateProtectedRow(null), false);
});

test("isIntimateProtectedRow 依据标记 / 标签 / 自定义规则保护其余层", () => {
  assert.equal(isIntimateProtectedRow({ layer: "episodic", extra: { intimate: true } }), true);
  assert.equal(isIntimateProtectedRow({ layer: "episodic", extra: { noOrganize: true } }), true);
  assert.equal(isIntimateProtectedRow({ layer: "episodic", extra_json: JSON.stringify({ intimate: true }) }), true);
  assert.equal(isIntimateProtectedRow({ layer: "episodic", tags: ["intimate"] }), true);
  assert.equal(isIntimateProtectedRow({ layer: "episodic", tags: ["私密原典"] }), true);
  assert.equal(isIntimateProtectedRow({ layer: "episodic", tags_json: JSON.stringify(["no-organize"]) }), true);
  assert.equal(isIntimateProtectedRow({ layer: "episodic", tags: ["我的自定义标签"] }, { intimateTags: ["我的自定义标签"] }), true);
  assert.equal(
    isIntimateProtectedRow({ layer: "knowledge", title: "包含 测试暗号 的节点" }, { intimatePatterns: ["测试暗号"] }),
    true
  );
  assert.equal(
    isIntimateProtectedRow({ layer: "knowledge", body: "编号 机密-42" }, { intimatePatterns: ["/机密-\\d+/"] }),
    true
  );
  // 未命中：普通节点不受保护
  assert.equal(isIntimateProtectedRow({ layer: "episodic", title: "普通节点", tags: ["auto-ingest"] }), false);
  // 守卫关闭：其余层不再受保护
  assert.equal(
    isIntimateProtectedRow({ layer: "episodic", tags: ["intimate"] }, { intimateGuardEnabled: false }),
    false
  );
});

test("isVerbatimProtectedRow 无条件保护 intimate 层及亲密受保护节点", () => {
  assert.equal(isVerbatimProtectedRow({ layer: "intimate", title: "x" }, {}), true);
  assert.equal(isVerbatimProtectedRow({ layer: "intimate", title: "x" }, { intimateGuardEnabled: false }), true);
  assert.equal(isVerbatimProtectedRow({ layer: "episodic", extra: { intimate: true } }), true);
  assert.equal(isVerbatimProtectedRow({ layer: "episodic", tags: ["intimate"] }), true);
  assert.equal(
    isVerbatimProtectedRow({ layer: "episodic", title: "含 测试暗号" }, { intimatePatterns: ["测试暗号"] }),
    true
  );
});

test("真实 LanxiEngine 可写入并读回 intimate 层，且不计入待整理情景", async () => {
  const { LanxiEngine } = await import("../lib/engine.mjs");
  const engine = new LanxiEngine();
  try {
    const created = engine.writeMemory({
      layer: "intimate",
      title: "亲密层写入测试",
      content: "仅本地零外发的私密内容",
      importance: 0.85,
      confidence: 0.95,
      role: "both",
      source: "intimate-ingest",
      tags: ["intimate", "verbatim", "no-organize"],
    });
    const id = typeof created === "string" ? created : created?.id;
    assert.ok(id, "writeMemory 应返回节点 ID");

    const node = engine.readMemory(id);
    assert.ok(node, "应能读回 intimate 节点");
    assert.equal(node.layer, "intimate");
    assert.ok(
      String(node.content ?? node.body ?? "").includes("仅本地零外发的私密内容"),
      "读回内容应与写入一致"
    );

    const intimateDir = path.join(engine.dataDir, "vault", "intimate");
    assert.ok(fs.existsSync(intimateDir), `应落盘到 ${intimateDir}`);
    const mdFiles = fs.readdirSync(intimateDir).filter((f) => f.endsWith(".md"));
    assert.ok(mdFiles.length >= 1, "vault/intimate/ 下应存在 Markdown 文件");
    const mdContent = fs.readFileSync(path.join(intimateDir, mdFiles[0]), "utf8");
    assert.ok(mdContent.includes("亲密层写入测试"), "Markdown 文件应包含节点标题");

    assert.equal(countPendingEpisodic(engine), 0, "intimate 层不应计入待整理情景");
  } finally {
    engine.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
