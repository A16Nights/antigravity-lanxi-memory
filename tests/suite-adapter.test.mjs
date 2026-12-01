import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveAzureSuiteMode,
  isAzureSuiteEnabled,
  readSuiteJsonSafe,
  readAzureThemeFile,
  readSidebarNavFile,
  readSoulConfigFile,
  resetSuiteAdapterWarningsForTest,
} from "../lib/suite-adapter.mjs";
import { readAzureThemeConfig } from "../lib/azure-theme.mjs";
import { readSidebarNavConfig, isLeftSidebarEnabled, listOwnedPluginsNavState } from "../lib/sidebar-nav.mjs";
import { resolveActivePersona, isPersonaMemoryDisabled } from "../lib/recall-filter.mjs";

test("suite-adapter: auto/on/off modes, clean empty HOME zero-error skip, and corrupt JSON isolation", () => {
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-empty-home-"));
  const suiteHome = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-suite-home-"));
  try {
    // Mode resolution priority: LANXI_AZURE_SUITE env > config.adapters.azureSuite.mode > "auto"
    assert.equal(resolveAzureSuiteMode(null, {}), "auto");
    assert.equal(resolveAzureSuiteMode({ adapters: { azureSuite: { mode: "off" } } }, {}), "off");
    assert.equal(
      resolveAzureSuiteMode({ adapters: { azureSuite: { mode: "off" } } }, { LANXI_AZURE_SUITE: "on" }),
      "on"
    );
    assert.equal(resolveAzureSuiteMode(null, { LANXI_AZURE_SUITE: "0" }), "off");

    // Clean empty HOME in "auto" mode: detected as disabled, returns null / standalone defaults without throwing
    assert.equal(isAzureSuiteEnabled({ homeDir: emptyHome, env: {} }), false);
    assert.equal(readAzureThemeFile({ homeDir: emptyHome, env: {} }), null);
    assert.equal(readSidebarNavFile({ homeDir: emptyHome, env: {} }), null);
    assert.equal(readSoulConfigFile({ homeDir: emptyHome, env: {} }), null);
    assert.equal(readAzureThemeConfig({ homeDir: emptyHome, env: {} }).activeId, "official-azure");
    assert.equal(readSidebarNavConfig({ homeDir: emptyHome, env: {} }).version, 1);

    // Populated suite HOME in "auto" mode: seamlessly detected and loaded
    const geminiDir = path.join(suiteHome, ".gemini");
    const soulDir = path.join(geminiDir, "soul-md");
    fs.mkdirSync(soulDir, { recursive: true });
    fs.writeFileSync(
      path.join(geminiDir, "azure-theme.json"),
      JSON.stringify({ version: 1, activeId: "official-violet" }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(geminiDir, "azure-sidebar-nav.json"),
      JSON.stringify({ version: 1, plugins: { "lanxi-memory": { showInLeftSidebar: true } } }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(soulDir, "config.json"),
      JSON.stringify({ defaultCard: "ogura-yui" }),
      "utf8"
    );

    assert.equal(isAzureSuiteEnabled({ homeDir: suiteHome, env: {} }), true);
    assert.equal(readAzureThemeConfig({ homeDir: suiteHome, env: {} }).activeId, "official-violet");
    assert.equal(
      readSidebarNavConfig({ homeDir: suiteHome, env: {} }).plugins["lanxi-memory"].showInLeftSidebar,
      true
    );
    assert.equal(resolveActivePersona({}, undefined, { homeDir: suiteHome, env: {} }), "ogura-yui");

    // In "off" mode (both explicit mode and via config.adapters.azureSuite.mode): skips disk probes completely
    const offConfig = { adapters: { azureSuite: { mode: "off" } } };
    assert.equal(isAzureSuiteEnabled({ homeDir: suiteHome, config: offConfig, env: {} }), false);
    assert.equal(readSuiteJsonSafe(path.join(geminiDir, "azure-theme.json"), { config: offConfig, env: {} }), null);
    assert.equal(readAzureThemeConfig({ homeDir: suiteHome, config: offConfig, env: {} }).activeId, "official-azure");
    assert.equal(
      isLeftSidebarEnabled("lanxi-memory", { homeDir: suiteHome, config: offConfig, env: {} }),
      false
    );
    // Fake runtime file in azure-sidebar-runtime must not be probed in "off" mode
    const runtimeDir = path.join(geminiDir, "azure-sidebar-runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(
      path.join(runtimeDir, "lanxi-memory.json"),
      JSON.stringify({ pluginId: "lanxi-memory", port: 9999, pid: process.pid }),
      "utf8"
    );
    const offNav = listOwnedPluginsNavState({ homeDir: suiteHome, config: offConfig, env: {} });
    const lanxiOff = offNav.find((p) => p.id === "lanxi-memory");
    assert.equal(lanxiOff?.runtimeAlive, false, "mode='off' must not probe azure-sidebar-runtime");
    assert.equal(resolveActivePersona({}, undefined, { homeDir: suiteHome, config: offConfig, env: {} }), "");
    assert.deepEqual(
      isPersonaMemoryDisabled({}, ["ogura-yui"], undefined, { homeDir: suiteHome, config: offConfig, env: {} }),
      { disabled: false, persona: "" }
    );

    // Corrupt external JSON degrades gracefully with a single low-noise warning
    resetSuiteAdapterWarningsForTest();
    fs.writeFileSync(path.join(geminiDir, "azure-theme.json"), "{ broken json", "utf8");
    const origWarn = console.warn;
    let warnCount = 0;
    console.warn = () => { warnCount += 1; };
    try {
      assert.equal(readAzureThemeConfig({ homeDir: suiteHome, env: {} }).activeId, "official-azure");
      assert.equal(readAzureThemeConfig({ homeDir: suiteHome, env: {} }).activeId, "official-azure");
    } finally {
      console.warn = origWarn;
    }
    assert.equal(warnCount, 1, "corrupt suite file warning should be deduplicated per path");
  } finally {
    fs.rmSync(emptyHome, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    fs.rmSync(suiteHome, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
