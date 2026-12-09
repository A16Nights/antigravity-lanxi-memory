import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ATLAS_FILENAME,
  ATLAS_VAULT_KEY,
  sanitizeGitUrl,
  loadAtlasState,
  saveAtlasState,
  scanProjectAtlas,
  renderAtlasMarkdown,
  syncAtlasToVault,
  generateAtlasCategoryId,
  isSafeAtlasCategoryId,
  normalizeCustomCategories,
} from "../lib/project-atlas.mjs";
import { LanxiEngine } from "../lib/engine.mjs";
import { ConfigStore } from "../lib/config-store.mjs";

function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), "utf8");
}

function makeTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-atlas-"));
}

test("project-atlas: 源码仓与安装目录自动配对并检测 versionDrift", () => {
  const tmp = makeTmp();
  try {
    const scanRoot = path.join(tmp, "work");
    const repo = path.join(scanRoot, "my-plugin");
    writeJson(path.join(repo, "plugin.json"), { name: "my-plugin", displayName: "My Plugin", version: "1.2.0" });
    writeJson(path.join(repo, "package.json"), { name: "my-plugin", version: "1.2.0" });
    fs.writeFileSync(path.join(repo, "index.mjs"), "// entry\n");
    // 无关目录不应被收录
    fs.mkdirSync(path.join(scanRoot, "node_modules", "dep"), { recursive: true });

    const pluginsDir = path.join(tmp, "plugins");
    const installed = path.join(pluginsDir, "my-plugin");
    writeJson(path.join(installed, "plugin.json"), { name: "my-plugin", displayName: "My Plugin", version: "1.0.0" });
    writeJson(path.join(installed, "package.json"), { name: "my-plugin", version: "1.0.0" });

    const state = scanProjectAtlas({
      dataDir: tmp,
      scanRoots: [scanRoot],
      includeDefaultPlugins: true,
      defaultPluginsDir: pluginsDir,
    });

    assert.equal(state.entries.length, 1);
    const e = state.entries[0];
    assert.equal(e.id, "my-plugin");
    assert.equal(e.kind, "plugin");
    assert.equal(e.repoPath, repo);
    assert.equal(e.repoVersion, "1.2.0");
    assert.equal(e.installedPath, installed);
    assert.equal(e.installedVersion, "1.0.0");
    assert.equal(e.versionDrift, true);
    assert.ok(e.entryFiles.includes("plugin.json"));
    assert.ok(e.entryFiles.includes("index.mjs"));
    assert.ok(e.entryFiles.length <= 6);
    assert.equal(state.stats.total, 1);
    assert.equal(state.stats.plugins, 1);
    assert.equal(state.stats.drifted, 1);

    const md = renderAtlasMarkdown(state);
    assert.ok(md.includes("my-plugin"));
    assert.ok(md.includes("⚠️"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: .git/config 含凭据的 URL 自动脱敏", () => {
  const tmp = makeTmp();
  try {
    const repo = path.join(tmp, "repo-a");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".git", "config"),
      "[core]\n\trepositoryformatversion = 0\n[remote \"origin\"]\n\turl = https://user:secret_token@github.com/owner/repo.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch \"main\"]\n\tremote = origin\n");
    writeJson(path.join(repo, "package.json"), { name: "repo-a", version: "0.1.0" });

    const state = scanProjectAtlas({ dataDir: tmp, scanRoots: [tmp], includeDefaultPlugins: false });
    const e = state.entries.find((x) => x.id === "repo-a");
    assert.ok(e);
    assert.equal(e.gitRemote, "https://github.com/owner/repo.git");
    assert.ok(!e.gitRemote.includes("secret_token"));

    assert.equal(sanitizeGitUrl('[remote "origin"]\n\turl = https://token@github.com/o/r'), "https://github.com/o/r");
    assert.equal(sanitizeGitUrl('[remote "origin"]\n\turl = git@github.com:owner/repo.git'), "github.com:owner/repo.git");
    assert.equal(sanitizeGitUrl("not a config"), "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: setAtlasEntryNote 后重扫保留 note", () => {
  const tmp = makeTmp();
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const engine = new LanxiEngine(dataDir);
  try {
    const scanRoot = path.join(tmp, "work");
    const repo = path.join(scanRoot, "alpha");
    writeJson(path.join(repo, "package.json"), { name: "alpha", version: "1.0.0" });

    engine.addAtlasRoot(scanRoot);
    engine.setAtlasEntryNote("alpha", "重要项目，勿动");

    const res = engine.refreshProjectAtlas({ syncToVault: false });
    const e = res.entries.find((x) => x.id === "alpha");
    assert.ok(e);
    assert.equal(e.note, "重要项目，勿动");

    engine.removeAtlasRoot(scanRoot);
    const after = engine.getProjectAtlas();
    assert.equal(after.config.scanRoots.length, 0);
  } finally {
    engine.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: syncAtlasToVault 创建/不变/更新三态且不产生重复节点", () => {
  const tmp = makeTmp();
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const engine = new LanxiEngine(dataDir);
  try {
    const state = {
      version: 1,
      updatedAt: 1,
      roots: [],
      entries: [{ id: "demo", kind: "plugin", name: "Demo", version: "1.0.0", path: "/x", entryFiles: [], note: "" }],
      vaultNodeId: "",
      stats: { total: 1, plugins: 1, repos: 0, drifted: 0 },
    };
    const r1 = syncAtlasToVault(engine, state);
    assert.equal(r1.action, "created");
    const node = engine.readMemory(r1.nodeId);
    assert.equal(node.layer, "structural");
    assert.equal(node.extra[ATLAS_VAULT_KEY], true);

    const r2 = syncAtlasToVault(engine, { ...state, vaultNodeId: r1.nodeId });
    assert.equal(r2.action, "unchanged");
    assert.equal(r2.nodeId, r1.nodeId);

    const changed = { ...state, entries: [{ ...state.entries[0], version: "2.0.0" }] };
    const r3 = syncAtlasToVault(engine, changed);
    assert.equal(r3.action, "updated");
    assert.equal(r3.nodeId, r1.nodeId);

    const count = engine.db
      .prepare("SELECT COUNT(*) AS c FROM nodes WHERE lifecycle_state = 'active' AND extra_json LIKE ?")
      .get(`%"${ATLAS_VAULT_KEY}"%`).c;
    assert.equal(count, 1);
    assert.ok(engine.readMemory(r1.nodeId).body.includes("2.0.0"));

    // loadAtlasState 损坏回退
    fs.writeFileSync(path.join(dataDir, ATLAS_FILENAME), "{corrupt", "utf8");
    const fallback = loadAtlasState(dataDir);
    assert.equal(fallback.version, 2);
    assert.equal(fallback.entries.length, 0);
    assert.deepEqual(fallback.customResources, []);
    assert.deepEqual(fallback.ignoredIds, []);
    saveAtlasState(dataDir, { ...fallback, updatedAt: 42 });
    assert.equal(loadAtlasState(dataDir).updatedAt, 42);
  } finally {
    engine.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("config-store: atlasScanRoots 去重限 20 条且布尔开关校验", () => {
  const tmp = makeTmp();
  try {
    const cfgPath = path.join(tmp, "config.json");
    const store = new ConfigStore(tmp, cfgPath);

    const many = Array.from({ length: 30 }, (_, i) => `root-${i}`);
    const pub = store.updateSettings({
      atlasEnabled: false,
      atlasAutoScanOnStart: "not-bool", // 应被忽略
      atlasScanRoots: ["", "  ", "a", "a", "b", 42, ...many],
    });
    assert.equal(pub.atlasEnabled, false);
    assert.equal(pub.atlasAutoScanOnStart, true);
    assert.equal(pub.atlasScanRoots.length, 20);
    assert.equal(pub.atlasScanRoots[0], "a");
    assert.equal(pub.atlasScanRoots[1], "b");
    assert.equal(new Set(pub.atlasScanRoots).size, 20);

    // atlasIncludeThirdPartyPlugins 布尔校验
    assert.equal(pub.atlasIncludeThirdPartyPlugins, false);
    const pub2 = store.updateSettings({ atlasIncludeThirdPartyPlugins: true });
    assert.equal(pub2.atlasIncludeThirdPartyPlugins, true);
    const pub3 = store.updateSettings({ atlasIncludeThirdPartyPlugins: "yes" });
    assert.equal(pub3.atlasIncludeThirdPartyPlugins, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function makePluginFixture(tmp) {
  const scanRoot = path.join(tmp, "work");
  const repo = path.join(scanRoot, "own-plugin");
  writeJson(path.join(repo, "plugin.json"), { name: "own-plugin", displayName: "Own Plugin", version: "2.0.0" });
  writeJson(path.join(repo, "package.json"), { name: "own-plugin", version: "2.0.0" });
  fs.writeFileSync(path.join(repo, "index.mjs"), "// entry\n");
  const pluginsDir = path.join(tmp, "plugins");
  const ownInstalled = path.join(pluginsDir, "own-plugin");
  writeJson(path.join(ownInstalled, "plugin.json"), { name: "own-plugin", displayName: "Own Plugin", version: "1.5.0" });
  const thirdParty = path.join(pluginsDir, "vendor-tool");
  writeJson(path.join(thirdParty, "plugin.json"), { name: "vendor-tool", displayName: "Vendor Tool", version: "9.9.9" });
  return { scanRoot, repo, pluginsDir, ownInstalled, thirdParty };
}

test("project-atlas: 默认不收录第三方插件，仅配对自有插件并检出漂移", () => {
  const tmp = makeTmp();
  try {
    const fx = makePluginFixture(tmp);
    const state = scanProjectAtlas({
      dataDir: tmp,
      scanRoots: [fx.scanRoot],
      includeDefaultPlugins: true,
      defaultPluginsDir: fx.pluginsDir,
      includeThirdPartyPlugins: false,
    });
    assert.equal(state.entries.length, 1);
    assert.ok(!state.entries.find((e) => e.id === "vendor-tool"));
    const e = state.entries[0];
    assert.equal(e.id, "own-plugin");
    assert.equal(e.installedPath, fx.ownInstalled);
    assert.equal(e.installedVersion, "1.5.0");
    assert.equal(e.repoVersion, "2.0.0");
    assert.equal(e.versionDrift, true);
    assert.equal(state.stats.drifted, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: includeThirdPartyPlugins=true 时才收录第三方插件", () => {
  const tmp = makeTmp();
  try {
    const fx = makePluginFixture(tmp);
    const state = scanProjectAtlas({
      dataDir: tmp,
      scanRoots: [fx.scanRoot],
      includeDefaultPlugins: true,
      defaultPluginsDir: fx.pluginsDir,
      includeThirdPartyPlugins: true,
    });
    assert.equal(state.entries.length, 2);
    const vendor = state.entries.find((e) => e.id === "vendor-tool");
    assert.ok(vendor);
    assert.equal(vendor.thirdParty, true);
    assert.equal(vendor.installedPath, fx.thirdParty);
    assert.equal(vendor.versionDrift, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: 自定义资源 upsert/remove 持久化、重扫不丢失并同步 vault 与 markdown", () => {
  const tmp = makeTmp();
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const engine = new LanxiEngine(dataDir);
  try {
    const docs = path.join(tmp, "experience-docs");
    writeJson(path.join(docs, "README.md.json"), { a: 1 });
    const svc = path.join(tmp, "local-tool");

    let r1 = engine.upsertAtlasResource({
      name: "经验库",
      kind: "resource",
      path: docs,
      description: "踩坑与经验沉淀",
      keyFiles: ["README.md"],
      tags: ["docs"],
    });
    assert.ok(r1.resource.id.startsWith("res_"));
    assert.equal(r1.resource.exists, true);
    assert.equal(r1.vault.action, "created");

    const r2 = engine.upsertAtlasResource({
      name: "本地工具服务",
      kind: "service",
      path: svc,
      url: "http://127.0.0.1:8787",
    });
    assert.equal(r2.resource.exists, false); // 路径暂不存在也保留
    assert.equal(r2.resource.kind, "service");

    // 同 ID 更新
    const updated = engine.upsertAtlasResource({ id: r1.resource.id, name: "经验库 v2", kind: "resource", path: docs, note: "已更新" });
    assert.equal(updated.vault.action, "updated");
    assert.equal(updated.resource.name, "经验库 v2");

    // 重扫不丢失
    const rescanned = engine.refreshProjectAtlas({ syncToVault: false });
    assert.equal(rescanned.customResources.length, 2);
    const kept = rescanned.customResources.find((x) => x.id === r1.resource.id);
    assert.equal(kept.name, "经验库 v2");
    assert.equal(kept.exists, true);
    assert.equal(rescanned.stats.resources, 1);
    assert.equal(rescanned.stats.services, 1);

    const md = renderAtlasMarkdown(rescanned);
    assert.ok(md.includes("本机自有项目与常用资源活地图（Local Atlas）"));
    assert.ok(md.includes("经验库 v2"));
    assert.ok(md.includes("本地工具服务"));

    // vault 内容包含资源
    const node = engine.readMemory(rescanned.vaultNodeId || updated.vault.nodeId);
    assert.ok(node.body.includes("经验库 v2"));

    // 删除
    const rem = engine.removeAtlasResource(r2.resource.id);
    assert.equal(rem.removed.id, r2.resource.id);
    const after = engine.getProjectAtlas().state;
    assert.equal(after.customResources.length, 1);
    assert.throws(() => engine.removeAtlasResource("res_nonexistent"), /未找到自定义资源/);
  } finally {
    engine.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: ignoreAtlasEntry / unignoreAtlasEntry 生效且重扫保持", () => {
  const tmp = makeTmp();
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const engine = new LanxiEngine(dataDir);
  try {
    const fx = makePluginFixture(tmp);
    engine.addAtlasRoot(fx.scanRoot);
    let st = engine.getProjectAtlas().state;
    assert.ok(st.entries.find((e) => e.id === "own-plugin"));

    const ignored = engine.ignoreAtlasEntry("own-plugin");
    assert.ok(!ignored.entries.find((e) => e.id === "own-plugin"));
    assert.ok(ignored.ignoredIds.includes("own-plugin"));
    assert.equal(ignored.stats.ignored, 1);
    // 持久化
    st = loadAtlasState(dataDir);
    assert.ok(st.ignoredIds.includes("own-plugin"));
    // 再扫仍隐藏
    const rescan = engine.refreshProjectAtlas({ syncToVault: false });
    assert.ok(!rescan.entries.find((e) => e.id === "own-plugin"));

    const un = engine.unignoreAtlasEntry("own-plugin");
    assert.ok(un.entries.find((e) => e.id === "own-plugin"));
    assert.ok(!un.ignoredIds.includes("own-plugin"));
    assert.equal(un.stats.ignored, 0);
  } finally {
    engine.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: 旧版 v1 project-atlas.json 可正常加载并升级", () => {
  const tmp = makeTmp();
  try {
    writeJson(path.join(tmp, ATLAS_FILENAME), {
      version: 1,
      updatedAt: 7,
      roots: [],
      entries: [{ id: "old", kind: "plugin", name: "Old", version: "1.0.0", path: "/x", entryFiles: [], note: "n" }],
      vaultNodeId: "",
      stats: { total: 1, plugins: 1, repos: 0, drifted: 0 },
    });
    const st = loadAtlasState(tmp);
    assert.equal(st.version, 2);
    assert.equal(st.entries.length, 1);
    assert.deepEqual(st.customResources, []);
    assert.deepEqual(st.customCategories, []);
    assert.deepEqual(st.ignoredIds, []);
    assert.equal(st.updatedAt, 7);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: 自定义分类 add/remove —— 资源绑定、重扫保留、markdown 显示中文、删除后安全回退", () => {
  const tmp = makeTmp();
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const engine = new LanxiEngine(dataDir);
  try {
    const tools = path.join(tmp, "abyss-tools");
    fs.mkdirSync(tools, { recursive: true });

    // 新增分类
    const added = engine.addAtlasCategory("二游工具");
    assert.equal(added.created, true);
    assert.ok(added.category.id.startsWith("cat_"));
    assert.match(added.category.id, /^cat_[a-z0-9][a-z0-9_-]{0,47}$/);
    assert.equal(added.category.label, "二游工具");

    // 同名去重：直接返回已有
    const dup = engine.addAtlasCategory("  二游工具 ");
    assert.equal(dup.created, false);
    assert.equal(dup.category.id, added.category.id);

    // 非法 label
    assert.throws(() => engine.addAtlasCategory("   "), /不能为空/);
    assert.throws(() => engine.addAtlasCategory("x".repeat(25)), /24/);

    // 资源绑定自定义分类（kind 不被覆盖回 resource）
    const bound = engine.upsertAtlasResource({ name: "深渊助手", kind: added.category.id, path: tools, description: "测试绑定" });
    assert.equal(bound.resource.kind, added.category.id);
    assert.equal(bound.resource.exists, true);

    // 持久化
    const persisted = loadAtlasState(dataDir);
    assert.equal(persisted.customCategories.length, 1);
    assert.equal(persisted.customResources[0].kind, added.category.id);

    // 重扫保留分类与资源，markdown 显示中文分类名
    const rescanned = engine.refreshProjectAtlas({ syncToVault: false });
    assert.equal(rescanned.customCategories.length, 1);
    assert.equal(rescanned.customCategories[0].id, added.category.id);
    const kept = rescanned.customResources.find((x) => x.id === bound.resource.id);
    assert.ok(kept, "资源应保留");
    assert.equal(kept.kind, added.category.id);
    const md = renderAtlasMarkdown(rescanned);
    assert.ok(md.includes("二游工具"));
    assert.ok(!md.includes(added.category.id), "markdown 不应暴露原始 cat_ id");

    // 删除分类：资源不删，kind 回退 resource
    const removed = engine.removeAtlasCategory(added.category.id);
    assert.equal(removed.removed.id, added.category.id);
    assert.equal(removed.demoted, 1);
    const after = loadAtlasState(dataDir);
    assert.deepEqual(after.customCategories, []);
    assert.equal(after.customResources.length, 1);
    assert.equal(after.customResources[0].kind, "resource");
    assert.equal(after.customResources[0].name, "深渊助手");

    // 删除不存在的分类报错；空 id 报错
    assert.throws(() => engine.removeAtlasCategory("cat_nope"), /未找到/);
    assert.throws(() => engine.removeAtlasCategory(""), /不能为空/);

    // 不存在的分类 id 不能作为 kind 写入
    const fallback = engine.upsertAtlasResource({ name: "未知分类资源", kind: "not-a-cat", path: tools });
    assert.equal(fallback.resource.kind, "resource");
  } finally {
    engine.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-atlas: generateAtlasCategoryId / normalizeCustomCategories 边界", () => {
  const catA = generateAtlasCategoryId("Hello World");
  const catB = generateAtlasCategoryId("二游工具"); // 无 ASCII slug 时走 sha1 后缀
  assert.match(catA, /^cat_hello-world$/);
  assert.equal(catA, generateAtlasCategoryId("  hello world  ")); // 稳定、忽略首尾空白
  assert.match(catB, /^cat_[0-9a-f]{8}$/);
  assert.match(generateAtlasCategoryId("   "), /^cat_[0-9a-f]{8}$/); // 空名也有安全兜底
  assert.equal(generateAtlasCategoryId("a".repeat(200)).length, 4 + 32); // 长度受限
  assert.ok(!isSafeAtlasCategoryId("../../etc"));
  assert.ok(!isSafeAtlasCategoryId("cat_"));
  assert.deepEqual(
    normalizeCustomCategories([
      { id: "cat_ok", label: " 合法 " },
      { id: "cat_ok", label: "重复 id 剔除" },
      { id: "bad id", label: "非法 id 剔除" },
      { id: "cat_x", label: "" },
      { id: "cat_long", label: "y".repeat(40) },
      null,
      "str",
    ]),
    [
      { id: "cat_ok", label: "合法" },
      { id: "cat_long", label: "y".repeat(24) },
    ]
  );
});
