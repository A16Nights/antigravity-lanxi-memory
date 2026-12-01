import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigStore, redactConfig, redactSecrets } from "../lib/config-store.mjs";
import { resolveAiCredentials, fetchJsonWithTimeout } from "../lib/ai-client.mjs";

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

test("config-store: ENV-first key precedence, redactConfig/redactSecrets, and adapters.azureSuite.mode", async () => {
  const baseAi = {
    apiKeyEnv: "MY_CUSTOM_AI_KEY",
    llmBaseUrl: "https://api.openai.com/v1",
    llmApiKey: "sk-disk-fallback-key-9999",
    embeddingBaseUrl: "https://custom.local.gateway/v1",
    embeddingApiKey: "sk-disk-emb-key-8888",
  };

  // 1. Custom apiKeyEnv wins over everything
  const c1 = resolveAiCredentials(baseAi, {
    MY_CUSTOM_AI_KEY: "sk-custom-env-1111",
    LANXI_LLM_API_KEY: "sk-lanxi-llm-2222",
    LANXI_API_KEY: "sk-lanxi-global-3333",
    OPENAI_API_KEY: "sk-openai-4444",
  });
  assert.equal(c1.llmApiKey, "sk-custom-env-1111");
  assert.equal(c1.llmKeySource, "env:MY_CUSTOM_AI_KEY");

  // 2. LANXI_API_KEY overrides disk key even without apiKeyEnv
  const c2 = resolveAiCredentials({ ...baseAi, apiKeyEnv: "" }, { LANXI_API_KEY: "sk-lanxi-global-3333" });
  assert.equal(c2.llmApiKey, "sk-lanxi-global-3333");
  assert.equal(c2.llmKeySource, "env:LANXI_API_KEY");

  // 3. OPENAI_API_KEY applies ONLY when baseUrl is OpenAI, not custom gateway (even when embeddingApiKey is empty!)
  const c3 = resolveAiCredentials({ ...baseAi, apiKeyEnv: "" }, { OPENAI_API_KEY: "sk-openai-only-4444" });
  assert.equal(c3.llmApiKey, "sk-openai-only-4444");
  assert.equal(c3.llmKeySource, "env:OPENAI_API_KEY");
  assert.equal(c3.embeddingApiKey, "sk-disk-emb-key-8888", "OPENAI_API_KEY must not leak to non-OpenAI gateway");
  assert.equal(c3.embeddingKeySource, "config");

  const c3Empty = resolveAiCredentials(
    { ...baseAi, apiKeyEnv: "", embeddingApiKey: "" },
    { OPENAI_API_KEY: "sk-openai-only-4444" }
  );
  assert.equal(c3Empty.llmApiKey, "sk-openai-only-4444");
  assert.equal(c3Empty.embeddingApiKey, "", "empty embeddingApiKey must NOT inherit OPENAI_API_KEY for non-OpenAI gateway");
  assert.equal(c3Empty.embeddingKeySource, "none");

  // 4. redactConfig exposes [ENV:...] badge and never raw secrets
  const redacted = redactConfig({ ai: baseAi }, { MY_CUSTOM_AI_KEY: "sk-custom-env-1111" });
  assert.equal(redacted.ai.llmApiKey, "[ENV:MY_CUSTOM_AI_KEY]");
  assert.equal(redacted.ai.hasLlmKey, true);
  assert.ok(!JSON.stringify(redacted).includes("sk-custom-env-1111"));
  assert.ok(!JSON.stringify(redacted).includes("sk-disk-fallback-key-9999"));

  // 5. redactSecrets scrubs Bearer headers and sk- keys from error text
  const dirtyErr = "Authorization: Bearer supersecret_token_98765 failed with key sk-live-abcdef123456";
  const cleanErr = redactSecrets(dirtyErr);
  assert.ok(!cleanErr.includes("supersecret_token_98765"));
  assert.ok(!cleanErr.includes("abcdef123456"));
  assert.ok(cleanErr.includes("Bearer [REDACTED]"));

  // 5b. fetchJsonWithTimeout scrubs echoed custom x-api-key (including Headers instance) & err.cause
  await assert.rejects(
    () =>
      fetchJsonWithTimeout(
        "http://127.0.0.1:1/mock",
        { headers: new Headers({ "x-api-key": "custom-gw-token-xyz987" }) },
        1000,
        {
          maxRetries: 0,
          fetchImpl: async () => ({
            ok: false,
            status: 401,
            text: async () => JSON.stringify({ error: { message: "Invalid key custom-gw-token-xyz987" } }),
          }),
        }
      ),
    (err) => {
      assert.ok(!String(err.message).includes("custom-gw-token-xyz987"), "custom x-api-key must be redacted");
      return true;
    }
  );

  // 6. adapters.azureSuite.mode defaults to 'auto' and validates updates
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-cfg-mode-"));
  try {
    const store = new ConfigStore(tmpDir, path.join(tmpDir, "config.json"));
    assert.equal(store.config.adapters.azureSuite.mode, "auto");
    const updated = store.updateSettings({ adapters: { azureSuite: { mode: "off" } }, ai: { apiKeyEnv: "LANXI_TEST_KEY" } });
    assert.equal(updated.adapters.azureSuite.mode, "off");
    assert.equal(updated.ai.apiKeyEnv, "LANXI_TEST_KEY");
    // Invalid mode is ignored; unknown future adapters are preserved on reload
    const invalid = store.updateSettings({ adapters: { azureSuite: { mode: "bogus" } } });
    assert.equal(invalid.adapters.azureSuite.mode, "off");

    const cfgPath = path.join(tmpDir, "config.json");
    const rawOnDisk = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    rawOnDisk.adapters.customPlugin = { enabled: true };
    fs.writeFileSync(cfgPath, JSON.stringify(rawOnDisk, null, 2), "utf8");
    const reloadedAdapters = store.loadConfig();
    assert.deepEqual(reloadedAdapters.adapters.customPlugin, { enabled: true });

    // POSIX 0644 -> 0600 self-heal on startup
    if (process.platform !== "win32") {
      fs.chmodSync(cfgPath, 0o644);
      const origWarn = console.warn;
      console.warn = () => {};
      try {
        new ConfigStore(tmpDir, cfgPath);
      } finally {
        console.warn = origWarn;
      }
      assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
