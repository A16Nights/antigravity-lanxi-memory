import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { injectAzureUiKit } from "../lib/azure-ui-kit.mjs";
import { applyPluginUpdate, backupFilesBeforeUpdate, checkGithubUpdate, detectInstallMethod, readPluginVersion } from "../lib/update-checker.mjs";

const repo = "example/test-plugin";
const release = async () => ({ ok: true, url: `https://github.com/${repo}/releases/tag/v2.0.0` });
const manifest = (version, name = "example") => JSON.stringify({ name, version });
function fixture(t, git = false) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agy-test-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 4 }));
  const pluginRoot = path.join(base, "插件 'test'");
  fs.mkdirSync(pluginRoot);
  if (git) fs.mkdirSync(path.join(pluginRoot, ".git"));
  fs.writeFileSync(path.join(pluginRoot, "plugin.json"), manifest("1.0.0"));
  const backupFiles = ["index.sqlite", "config.json"].map(name => path.join(base, name));
  for (const file of backupFiles) fs.writeFileSync(file, "original");
  return { pluginRoot, repo, backupFiles, backupBaseDir: path.join(base, "backups"), fetchFn: release };
}

test("install method and capabilities are live even on cache hits", async t => {
  const opts = fixture(t);
  const marker = path.join(opts.pluginRoot, ".git");
  assert.equal(detectInstallMethod(opts.pluginRoot), "archive");
  assert.equal((await checkGithubUpdate({ ...opts, force: true })).canSelfUpdate, false);
  fs.writeFileSync(marker, "gitdir: ../repo");
  const cached = await checkGithubUpdate({ ...opts, selfUpdateSupported: true });
  assert.equal(cached.fromCache, true);
  assert.equal(cached.canSelfUpdate, true);
  assert.equal(cached.installMethod, "git");
  fs.unlinkSync(marker);
  fs.mkdirSync(marker);
  assert.equal(detectInstallMethod(opts.pluginRoot), "git");
});

test("checkpoint completes before timestamped backups, including WAL and SHM", async t => {
  const { backupFiles: files, backupBaseDir } = fixture(t);
  const result = await backupFilesBeforeUpdate({ files, backupBaseDir, beforeBackup: async () => {
    await Promise.resolve();
    for (const suffix of ["-wal", "-shm"]) fs.writeFileSync(files[0] + suffix, suffix);
  } });
  assert.match(path.basename(result.backupDir), /^pre-update-\d{8}-\d{6}-[a-f0-9]{4}$/);
  assert.equal(result.copiedFiles.length, 4);
  for (const source of [...files, files[0] + "-wal", files[0] + "-shm"]) {
    assert.deepEqual(fs.readFileSync(path.join(result.backupDir, path.basename(source))), fs.readFileSync(source));
  }
});

test("dirty checkout stops after backup without pull", async t => {
  const opts = fixture(t, true);
  const calls = [];
  const result = await applyPluginUpdate({ ...opts, execFileFn: async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { stdout: " M plugin.json\n".repeat(12) };
  } });
  assert.deepEqual(calls, [["git", "-C", opts.pluginRoot, "status", "--porcelain"]]);
  assert.equal(result.code, "DIRTY_WORKTREE");
  assert.equal(result.dirtyFiles.length, 10);
  assert.equal(fs.readFileSync(path.join(result.backupDir, "config.json"), "utf8"), "original");
});

test("clean checkout backs up before fast-forward and serializes updates", async t => {
  const opts = fixture(t, true);
  const calls = [];
  opts.execFileFn = async (cmd, args, options) => {
    assert.ok(fs.readdirSync(opts.backupBaseDir).length);
    calls.push(args.slice(2));
    if (args[2] === "pull") {
      assert.equal(options.timeout, 45000);
      fs.writeFileSync(path.join(opts.pluginRoot, "plugin.json"), manifest("2.0.0"));
    }
    return { stdout: "" };
  };
  const first = applyPluginUpdate(opts);
  assert.equal((await applyPluginUpdate(opts)).code, "UPDATE_IN_PROGRESS");
  const result = await first;
  assert.deepEqual(calls, [["status", "--porcelain"], ["pull", "--ff-only"]]);
  assert.equal(result.updated, true);
  assert.equal(result.needsRestart, true);
  assert.equal(result.newVersion, "2.0.0");
  assert.equal((await checkGithubUpdate(opts)).fromCache, undefined);
  assert.equal((await applyPluginUpdate(opts)).alreadyLatest, true);
});

test("invalid repository, network and backup failures stop before git", async t => {
  const opts = fixture(t, true);
  let commands = 0;
  opts.execFileFn = async () => { commands++; };
  assert.equal((await applyPluginUpdate({ ...opts, repo: "foo/bar;id" })).code, "INVALID_REPO");
  assert.equal((await applyPluginUpdate({ ...opts, fetchFn: async () => { throw Error("offline"); } })).code, "CHECK_FAILED");
  assert.equal((await applyPluginUpdate({ ...opts, beforeBackup() { throw Error("failed"); } })).code, "BACKUP_FAILED");
  assert.equal(commands, 0);
});

// Stored ZIP records: no external packer required, including on Windows.
function zipFixture(name) {
  const files = { "plugin.json": manifest("2.0.0", name), "src/main.js": "new", ".backup_keep/file": "bad", "data/file": "bad", ".env": "bad" };
  const records = [], directory = [];
  let offset = 0;
  for (const [file, value] of Object.entries(files)) {
    const filename = Buffer.from("release/" + file), data = Buffer.from(value);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    records.push(local, filename, data);
    offset += local.length + filename.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  const index = Buffer.concat(directory);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, index, end]);
}

for (const name of ["example", "wrong"]) {
  test(`archive extraction and manifest validation: ${name}`, async t => {
    const opts = fixture(t);
    const file = rel => path.join(opts.pluginRoot, rel);
    for (const dir of ["src", ".backup_keep", "data"]) fs.mkdirSync(file(dir));
    for (const rel of ["src/main.js", ".backup_keep/file", "data/file", ".env"]) fs.writeFileSync(file(rel), "old");
    const archive = path.join(opts.backupBaseDir, "..", "fixture.zip");
    fs.writeFileSync(archive, zipFixture(name));
    const result = await applyPluginUpdate({ ...opts, fetchFn: async (url, init) => {
      if (init.method === "HEAD") return release();
      if (url.startsWith("https://codeload.github.com/")) return new Response(null, { status: 404 });
      assert.equal(url, `https://github.com/${repo}/archive/refs/tags/v2.0.0.zip`);
      return new Response(fs.readFileSync(archive));
    } });
    const matched = name === "example";
    assert.equal(result.ok, matched, result.error);
    if (!matched) assert.match(result.error, /name/);
    assert.equal(readPluginVersion(opts.pluginRoot), matched ? "2.0.0" : "1.0.0");
    assert.equal(fs.readFileSync(file("src/main.js"), "utf8"), matched ? "new" : "old");
    for (const rel of [".backup_keep/file", "data/file", ".env"]) assert.equal(fs.readFileSync(file(rel), "utf8"), "old");
  });
}

test("injected UI script parses and includes opt-in update actions", () => {
  const html = injectAzureUiKit("<body></body>", "lanxi-memory");
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(m => m[1].includes("azUpdApplyBtn"))[1];
  assert.match(script, /\/api\/apply-update/);
  assert.match(script, /canSelfUpdate/);
  new Function(script);
});

test("sidecar parses and rejects unauthenticated apply-update", async t => {
  const server = fileURLToPath(new URL("../sidecars/starfield/server.mjs", import.meta.url));
  execFileSync(process.execPath, ["--check", server]);
  const { pluginRoot } = fixture(t);
  const child = spawn(process.execPath, [server], { env: { ...process.env, LANXI_STANDALONE: "1", LANXI_DATA_DIR: pluginRoot,
    LANXI_AZURE_SUITE: "off", ANTIGRAVITY_SIDECAR_WEB_PORT: "0", ANTIGRAVITY_SIDECAR_UI_TOKEN: "offline-test" } });
  try {
    const base = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("sidecar startup timeout")), 10000);
      child.once("error", reject);
      child.once("exit", () => { clearTimeout(timeout); reject(Error("sidecar stopped")); });
      let text = "";
      child.stdout.on("data", chunk => {
        text += chunk;
        const match = text.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timeout); resolve(match[0]); }
      });
    });
    const res = await fetch(base + "/api/apply-update", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401);
  } finally {
    if (child.exitCode === null && child.kill()) await once(child, "exit");
  }
});
