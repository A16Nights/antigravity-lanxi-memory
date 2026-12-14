import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const files = new URL("../sidecars/starfield/", import.meta.url);

test("resource saves and confirmed removals refresh the Atlas from partial API replies", async () => {
  const grid = {}, root = {}, writes = [];
  const nodes = {
    "view-atlas": root, "lanxi-atlas-styles": {}, "atlas-res-grid": grid,
    "atlas-res-name": { value: "Example" }
  };
  const document = { getElementById: id => nodes[id] };
  let customResources = [];
  const window = {
    toast() {},
    async api(url, opts) {
      if (url === "/api/atlas") return { config: {}, state: { entries: [], customResources } };
      assert.equal(url, "/api/atlas/resource");
      const body = JSON.parse(opts.body);
      writes.push(body);
      if (body.action === "remove") {
        customResources = [];
        return { removed: body.id };
      }
      const resource = { ...body, id: "demo" };
      customResources = [resource];
      return { resource };
    }
  };
  const script = fs.readFileSync(new URL("atlas-view.js", files), "utf8");
  vm.runInNewContext(script, { window, document });
  const atlas = window.LanxiAtlasView;
  for (const [, name] of script.matchAll(/onclick="window\.LanxiAtlasView\.(\w+)\(/g)) {
    assert.equal(typeof atlas[name], "function", name);
  }
  await atlas.load();
  await atlas.saveResource();
  assert.match(grid.innerHTML, /Example/);
  atlas.requestRemoveResource("demo");
  assert.match(grid.innerHTML, /确认移除/);
  atlas.cancelRemove();
  await atlas.removeResource("demo");
  assert.equal(writes.length, 1);
  atlas.requestRemoveResource("demo");
  await Promise.all([atlas.removeResource("demo"), atlas.removeResource("demo")]);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], { action: "remove", id: "demo" });
  assert.doesNotMatch(grid.innerHTML, /Example/);
});

test("failed saves leave the category switch unchanged and concurrent submits are ignored", async () => {
  const html = fs.readFileSync(new URL("index.html", files), "utf8");
  const script = html.slice(html.indexOf("let savingIntimateFeature"), html.indexOf("function renderIntimatePatterns"));
  const overview = { config: { intimateFeatureEnabled: false } };
  let fail = true, calls = 0;
  const ctx = {
    overview, intimateFeatureEnabled: false, toast() {}, setToggle() {},
    syncIntimateFeatureUi: cfg => { ctx.intimateFeatureEnabled = cfg.intimateFeatureEnabled; },
    api: async () => { calls++; if (fail) throw Error("offline"); },
    loadStarfield() {}, loadStream() {}
  };
  vm.runInNewContext(script, ctx);
  await ctx.toggleIntimateFeature();
  assert.equal(overview.config.intimateFeatureEnabled, false);
  assert.equal(ctx.intimateFeatureEnabled, false);
  fail = false;
  await Promise.all([ctx.toggleIntimateFeature(), ctx.toggleIntimateFeature()]);
  assert.equal(ctx.intimateFeatureEnabled, true);
  assert.equal(calls, 2);
});
