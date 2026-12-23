import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { listUpstreamModels, testAiConnection } from "../lib/ai-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("listUpstreamModels parses OpenAI /models and prioritizes models by target", async () => {
  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push({ url, auth: opts?.headers?.Authorization || "" });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: [
          { id: "BAAI/bge-m3" },
          { id: "deepseek-chat" },
          { id: "text-embedding-3-small" },
          { id: "gpt-4o-mini" },
          { id: "deepseek-chat" },
        ],
      }),
    };
  };

  const llmRes = await listUpstreamModels(
    { llmBaseUrl: "https://example.test/v1/", llmApiKey: "sk-test-secret-999999" },
    { target: "llm", fetchImpl: fakeFetch }
  );
  assert.equal(llmRes.ok, true);
  assert.equal(llmRes.source, "openai");
  assert.equal(llmRes.total, 4);
  assert.equal(seen[0].url, "https://example.test/v1/models");
  assert.equal(seen[0].auth, "Bearer sk-test-secret-999999");
  assert.deepEqual(llmRes.models.slice(0, 2).map((m) => m.id), ["deepseek-chat", "gpt-4o-mini"]);
  assert.equal(llmRes.models[0].recommended, true);

  const embRes = await listUpstreamModels(
    { llmBaseUrl: "https://example.test/v1", llmApiKey: "sk-test-secret-999999" },
    { target: "embedding", fetchImpl: fakeFetch }
  );
  assert.deepEqual(embRes.models.slice(0, 2).map((m) => m.id), ["BAAI/bge-m3", "text-embedding-3-small"]);
  assert.equal(embRes.models[0].recommended, true);
  assert.equal(embRes.models[2].recommended, false);
});

test("listUpstreamModels falls back to local Ollama /api/tags and redacts keys on error", async () => {
  const urls = [];
  const ollamaFetch = async (url) => {
    urls.push(url);
    if (url.endsWith("/v1/models")) {
      return { ok: false, status: 404, text: async () => "not found" };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        models: [{ name: "qwen2.5:7b" }, { name: "nomic-embed-text:latest" }],
      }),
    };
  };

  const res = await listUpstreamModels(
    { llmBaseUrl: "http://127.0.0.1:11434/v1" },
    { target: "embedding", fetchImpl: ollamaFetch }
  );
  assert.equal(res.source, "ollama");
  assert.deepEqual(urls, ["http://127.0.0.1:11434/v1/models", "http://127.0.0.1:11434/api/tags"]);
  assert.equal(res.models[0].id, "nomic-embed-text:latest");
  assert.equal(res.models[0].recommended, true);

  const secret = "sk-very-secret-token-12345678";
  const errFetch = async () => ({
    ok: false,
    status: 401,
    text: async () => `invalid key ${secret}`,
  });
  await assert.rejects(
    () => listUpstreamModels({ llmBaseUrl: "https://api.example.test/v1", llmApiKey: secret }, { fetchImpl: errFetch }),
    (err) => {
      assert.equal(err.message.includes(secret), false);
      return true;
    }
  );
});

test("Starfield UI inline scripts parse cleanly and enforce layout & model picker invariants", () => {
  const html = fs.readFileSync(path.join(repoRoot, "sidecars", "starfield", "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).filter((s) => s.trim());
  assert.ok(scripts.length >= 1);
  for (const src of scripts) {
    assert.doesNotThrow(() => new vm.Script(src), "Starfield inline script must have valid JS syntax");
  }

  // Grid overflow & checkbox regressions
  assert.match(html, /\.two-col\s*\{[^}]*minmax\(0,\s*1fr\)/s);
  assert.match(html, /\.two-col\s*>\s*\*\s*\{\s*min-width:\s*0;\s*\}/);
  assert.match(html, /class="two-col maint-queue-grid"/);
  assert.match(html, /input type="checkbox" data-chk="1" class="list-chk"/);

  // Quick recall & recent feed are stacked full-width (not side-by-side in .two-col)
  const quickIdx = html.indexOf('id="quick-q"');
  const recentIdx = html.indexOf('id="recent-feed"');
  assert.ok(quickIdx > 0 && recentIdx > quickIdx);
  const betweenQuickAndRecent = html.slice(Math.max(0, quickIdx - 260), recentIdx);
  assert.equal(betweenQuickAndRecent.includes('class="two-col"'), false);

  // Upstream model picker & instant auto-save (no Save Settings button in AI section)
  assert.match(html, /fetchUpstreamModels\('llm'/);
  assert.match(html, /fetchUpstreamModels\('embedding'/);
  assert.match(html, /testAi\('llm',\s*this\)/);
  assert.equal(html.includes('onclick="saveAiSettings()">保存设置</button>'), false);

  // Import card is stacked full-width (not paired in .two-col with settings card)
  const importIdx = html.indexOf('id="import-dir"');
  const settingsIdx = html.indexOf('运行开关与真源路径');
  assert.ok(settingsIdx > 0 && importIdx > settingsIdx);
  assert.equal(html.slice(Math.max(0, settingsIdx - 80), settingsIdx).includes('class="two-col"'), false);
});

test("testAiConnection supports single-target llm check and keyless local endpoints", async () => {
  let calls = 0;
  const fakeFetch = async (url, opts) => {
    calls++;
    assert.equal(url, "http://127.0.0.1:11434/v1/chat/completions");
    assert.equal(opts.headers.Authorization, undefined);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: "pong" } }] }),
    };
  };
  const res = await testAiConnection(
    { llmBaseUrl: "http://127.0.0.1:11434/v1", llmModel: "qwen2.5:7b" },
    { target: "llm", fetchImpl: fakeFetch }
  );
  assert.equal(calls, 1);
  assert.equal(res.llm.ok, true);
  assert.equal(res.embedding.skipped, true);
});
