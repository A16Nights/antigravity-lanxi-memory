import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MarkdownStore,
  parseFrontmatter,
  serializeFrontmatter,
} from "../lib/store-markdown.mjs";

test("store-markdown: frontmatter parse/serialize handles CRLF, quotes, and nested JSON", () => {
  const raw = '---\r\nid: "n1"\r\ntitle: \'quoted title\'\r\ntags: ["a","b"]\r\nextra: {"nested":true}\r\n---\r\n\r\n正文第一行\r\n正文第二行\r\n';
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.meta.id, "n1");
  assert.equal(parsed.meta.title, "quoted title");
  assert.deepEqual(parsed.meta.tags, ["a", "b"]);
  assert.deepEqual(parsed.meta.extra, { nested: true });
  assert.equal(parsed.body, "正文第一行\r\n正文第二行");

  const serialized = serializeFrontmatter(parsed.meta, parsed.body);
  const reparsed = parseFrontmatter(serialized);
  assert.deepEqual(reparsed.meta, parsed.meta);
  assert.equal(reparsed.body, parsed.body);
});

test("store-markdown: writeFileAtomic, same-ms ordered backups (max 5), and cross-dir dedup", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-md-"));
  try {
    const store = new MarkdownStore(path.join(tmpDir, "vault"));
    store.ensureDirs();

    const p = store.nodeFilePath("knowledge", "md_test_1");
    store.writeFileAtomic(p, "---\nid: \"md_test_1\"\n---\n\nhello\n");
    assert.equal(fs.existsSync(p), true);

    // Same-millisecond rapid backups must not overwrite each other and must cap at 5
    const createdNames = [];
    for (let i = 0; i < 7; i++) {
      store.writeFileAtomic(p, `---\nid: "md_test_1"\n---\n\nver-${i}\n`);
      const name = store.createNodeBackup({ id: "md_test_1", file_path: p });
      assert.ok(name);
      createdNames.push(name);
    }
    assert.equal(new Set(createdNames).size, 7);
    const listed = store.listBackups("md_test_1");
    assert.equal(listed.length, 5);
    assert.equal(listed[0].file, createdNames[6]);

    // Cross-directory duplicate ID: archive takes priority and active copy is backed up & removed
    const activeCopy = store.nodeFilePath("episodic", "dup_node");
    const archiveCopy = store.nodeFilePath("archive", "dup_node");
    store.writeFileAtomic(activeCopy, "---\nid: \"dup_node\"\nlayer: \"episodic\"\nupdated_at: 200\n---\n\nactive\n");
    store.writeFileAtomic(archiveCopy, "---\nid: \"dup_node\"\nlayer: \"episodic\"\nupdated_at: 100\n---\n\narchived\n");

    const scan = store.scanVaultForRebuild();
    assert.equal(scan.deduped, 1);
    assert.equal(scan.candidatesById.get("dup_node").dirName, "archive");
    assert.equal(fs.existsSync(activeCopy), false);
    assert.equal(fs.existsSync(archiveCopy), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
