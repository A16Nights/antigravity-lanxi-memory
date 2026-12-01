import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveAzureSuiteMode,
  isAzureSuiteEnabled,
  readAzureThemeFile,
  readSidebarNavFile,
  readSoulConfigFile,
  resetSuiteAdapterWarningsForTest,
} from "../lib/suite-adapter.mjs";
import { readAzureThemeConfig } from "../lib/azure-theme.mjs";
import { readSidebarNavConfig } from "../lib/sidebar-nav.mjs";
import { resolveActivePersona } from "../lib/recall-filter.mjs";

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

    // In "off" mode: skips disk probes completely even when suite files exist
    assert.equal(isAzureSuiteEnabled({ homeDir: suiteHome, mode: "off", env: {} }), false);
    assert.equal(readAzureThemeConfig({ homeDir: suiteHome, mode: "off", env: {} }).activeId, "official-azure");
    assert.equal(
      readSidebarNavConfig({ homeDir: suiteHome, mode: "off", env: {} }).plugins["lanxi-memory"].showInLeftSidebar,
      false
    );
    assert.equal(resolveActivePersona({}, undefined, { homeDir: suiteHome, mode: "off", env: {} }), "");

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
