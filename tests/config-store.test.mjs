import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigStore } from "../lib/config-store.mjs";

test("config-store: atomic save, corrupt config is never overwritten, Infinity rejected, keys masked", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-cfg-"));
  try {
    const cfgPath = path.join(tmpDir, "config.json");
    const store = new ConfigStore(tmpDir, cfgPath);
    assert.equal(fs.existsSync(cfgPath), true);

    // Reject Infinity on numeric fields and mask API keys in public config
    const pub = store.updateSettings({
      turnReminderInterval: Infinity,
      halfLifeDays: Infinity,
      recallWindow: Infinity,
      autoProtectImportance: Infinity,
      ai: { llmApiKey: "sk-secret-test-1234567890" },
    });
    assert.equal(pub.turnReminderInterval, 10);
    assert.equal(pub.halfLifeDays, 7.0);
    assert.equal(pub.recallWindow, 6);
    assert.equal(pub.autoProtectImportance, 0.7);
    assert.equal(pub.ai.hasLlmKey, true);
    assert.ok(!pub.ai.llmApiKey.includes("1234567890"));
    assert.ok(pub.ai.llmApiKey.includes("***"));

    // Corrupt config.json must NOT be silently overwritten on reload
    const brokenContent = "{ broken json: true";
    fs.writeFileSync(cfgPath, brokenContent, "utf8");
    const reloaded = store.loadConfig();
    assert.equal(reloaded.brainName, "蓝汐");
    assert.equal(fs.readFileSync(cfgPath, "utf8"), brokenContent);
    const backups1 = fs.readdirSync(tmpDir).filter((f) => f.startsWith("config.json.corrupt."));
    assert.equal(backups1.length, 1);

    // Repeated loadConfig calls must NOT pile up duplicate corrupt backups
    store.loadConfig();
    store.loadConfig();
    const backups2 = fs.readdirSync(tmpDir).filter((f) => f.startsWith("config.json.corrupt."));
    assert.equal(backups2.length, 1);

    // Array JSON must also be rejected as invalid config object
    fs.writeFileSync(cfgPath, '["not","an","object"]', "utf8");
    const arrReload = store.loadConfig();
    assert.equal(arrReload.brainName, "蓝汐");
    assert.equal(arrReload[0], undefined);

    // Legacy config with only autoRecallMaxChars inherits maxInjectChars
    const legacyDir = path.join(tmpDir, "legacy-sub");
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyCfgPath = path.join(legacyDir, "custom-lanxi.json");
    fs.writeFileSync(legacyCfgPath, JSON.stringify({ autoRecallMaxChars: 1200 }), "utf8");
    const legacyStore = new ConfigStore(tmpDir, legacyCfgPath);
    assert.equal(legacyStore.config.maxInjectChars, 1200);

    // Custom configPath corrupt backup rotation cleans files in path.dirname(configPath)
    fs.writeFileSync(legacyCfgPath, "{bad", "utf8");
    for (let i = 0; i < 4; i++) {
      fs.writeFileSync(path.join(legacyDir, `custom-lanxi.json.corrupt.100000${i}`), "{bad", "utf8");
    }
    legacyStore.loadConfig();
    const customCorrupts = fs.readdirSync(legacyDir).filter((f) => f.startsWith("custom-lanxi.json.corrupt."));
    assert.equal(customCorrupts.length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
