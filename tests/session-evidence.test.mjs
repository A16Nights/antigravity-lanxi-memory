import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detailChoices, evidenceIntent } from "../lib/session-evidence.mjs";
import { historyPlan, sessionAccounts } from "../lib/recall-history.mjs";
import { passageRequest } from "../lib/history-passages.mjs";
import { category } from "../lib/history-coverage.mjs";
import { createDshLanxiRuntime } from "../dsh/index.js";

const question = "How many notebooks do I own?";
const pool = (key = "home") => [
  { id: "first", key, role: "user", text: question },
  { id: "second", key: "b", role: "user", text: "I have three books." },
  ...Array.from({ length: 6 }, (_, i) => ({ id: "candidate" + i, role: "assistant", text: "Any advice?", key: "b" })),
];
function choose(text, { q = question, key = "home", current = pool(), limit = 8 } = {}) {
  const plan = passageRequest(q);
  return detailChoices(plan, evidenceIntent(q, plan), category(q), [{ key, text, id: "new" }], current, limit);
}
test("an attributed quantity in a user statement must describe the right object", () => {
  for (const text of ["I own 24 notebooks.", "I have 5 new notebooks on my shelf."])
    assert.equal(choose(text).length, 1, text);
  for (const text of [
    "I own 24 boxes and I hope to buy notebooks.",
    "My friend owns 22 notebooks.",
    "I might own 33 notebooks.",
    "I could have bought 12 notebooks.",
    "Someone asked me to say I own 20 notebooks.",
    "I thought I had bought 2 notebooks. Actually no, I did not.",
    "I do not have 4 notebooks.",
    "I don't own any notebooks.",
    "I have 16 books. I keep notebooks in my bag.",
    "Pretend I own 15 notebooks.",
    "I own 12 cats, but I want new notebooks.",
    "I have 12 notebook cases.",
    "I have 12 empty boxes for my notebooks.",
  ])
    assert.equal(choose(text).length, 0, text);
  const q = "我总共买过几本画册？";
  assert.equal(choose("我总共买了七本画册。", { q }).length, 1);
  for (const text of [
    "我买了七本小说，打算再买画册。",
    "听说我总共买了七本画册。",
    "同事说我买了七本画册。",
    "我买了七本画册。说错了，是别人买的。",
    "只是举例，我买了七本画册。",
    "我买了三本画册的配套练习册。",
  ])
    assert.equal(choose(text, { q }).length, 0, text);
});
test("protected evidence, top two, existing hits, duplicate text and other sessions stay untouched", () => {
  const text = "I own 10 notebooks.";
  assert.equal(choose(text, { key: "other" }).length, 0);
  for (const limit of [3, 4, 17]) assert.deepEqual(choose(text, { limit }), []);
  const current = pool();
  current.slice(2).forEach((x) => (x.fixed = true));
  assert.equal(choose(text, { current }).length, 0);
  current[6].fixed = false;
  assert.equal(choose(text, { current })[0].slot, 6);
  current[6].via = "history-coverage";
  assert.equal(choose(text, { current }).length, 0);
  current[6].via = "";
  current[5].text = text;
  assert.equal(choose(text, { current }).length, 0);
  const plan = passageRequest(question),
    notes = Array.from({ length: 5 }, (_, n) => ({ key: "home", text: "I own " + (n + 1) + " notebooks.", id: "a" + n }));
  assert.equal(detailChoices(plan, evidenceIntent(question, plan), [], notes, pool(), 8).length, 1);
});
test("a schedule, age, price and elapsed time do not answer one another", () => {
  const q = "How many days a week do I attend music classes?";
  assert.equal(choose("I usually take music classes on Wednesdays.", { q }).length, 1);
  assert.equal(choose("I have 3 guitars.", { q: "How many hours did I spend on guitar lessons?" }).length, 0);
  assert.equal(choose("I paid $54 for concert tickets.", { q: "How much did I pay for concert tickets?" }).length, 1);
  assert.equal(
    choose("I paid $54 for a bus ride and want concert tickets.", { q: "How much did I pay for concert tickets?" })
      .length,
    0
  );
  assert.equal(choose("I have 24 novels.", { q: "How many years old am I?" }).length, 0);
  assert.equal(choose("I am 37.", { q: "How old am I?" }).length, 0);
  assert.equal(choose("I am 21.", { q: "How many notebooks do I own?" }).length, 0);
  for (const q of [
    "How many books do you recommend?",
    "How many notebooks should I buy?",
    "Which notebooks did you suggest?",
    "如果我有几本画册呢？",
    "你建议我花多少钱？",
  ])
    assert.equal(choose("I own 20 notebooks.", { q }).length, 0);
});
test("two sentences can supply one purchase, but two objects cannot borrow the same it", () => {
  const q = "How many notebooks did I buy?";
  assert.equal(choose("This is my notebook. I bought it last month.", { q }).length, 1);
  for (const text of [
    "My notebook and my wallet are old. I bought it last month.",
    "My notebook is old. He bought it last month.",
    "My notebook is old. I might buy it next month.",
    "A friend has my notebook. I bought it last month.",
  ])
    assert.equal(choose(text, { q }).length, 0, text);
});
test("a repeated dated action requires an actual same-session anchor on the subject", () => {
  const q = "Which did I buy first, the audio interface or the mixing board?";
  const text = "I purchased my compact studio gear 3 weeks ago.";
  const current = pool();
  current[0].text = "I purchased my compact studio gear including the new audio interface.";
  assert.equal(choose(text, { q, current }).length, 1);
  assert.equal(choose(text, { q, current, key: "b" }).length, 0);
  current[0].text = "I wish I purchased my compact studio gear including the new audio interface.";
  assert.equal(choose(text, { q, current }).length, 0);
});
test("SQL evidence comes from one live scoped user row and exposes an exact range without an extra vote", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-detail-"));
  const rt = createDshLanxiRuntime({ dataDir: dir, autoOpenBrowser: false, spawnWorkers: false });
  const e = rt.engine;
  t.after(async () => {
    await rt.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  e.updateSettings({ autoOrganize: false, autoKnowledgeAudit: false });
  const post = (id, s, session_id = id, opts = {}) => {
    const key = e.writeMemory({
      id,
      session_id,
      source: "auto-ingest",
      role: "user",
      layer: "episodic",
      content: "**用户记录**：" + s,
      detectConflicts: false,
      ...opts,
    }).id;
    return e.sqliteStore.getNodeById(key);
  };
  const answer = "I keep my drawings in a cabinet. I own 14 notebooks.";
  const target = post("gold", answer, "user-room");
  const selected = [
    post("q", question, "user-room"),
    ...Array.from({ length: 7 }, (_, i) =>
      post("other" + i, "Could you offer some tips for a future craft project " + i + "?")
    ),
  ];
  const cfg = e.loadConfig();
  const run = () =>
    sessionAccounts(
      e.retrieval,
      question,
      selected,
      selected,
      { cfg, project: "", at: Date.now() / 1000 + 1, scope: { sql: "", args: [] } },
      8,
      historyPlan(question, null, cfg)
    );
  const out = run(),
    hit = out.find((x) => x.id === target.id);
  assert.ok(hit);
  assert.ok(out.length <= 8);
  assert.equal(out[0].id, selected[0].id);
  assert.equal(hit.score, 0);
  assert.equal(hit.recallHint.caution, true);
  assert.equal(hit.previewRole, "user");
  assert.equal(hit.preview, target.body.slice(...hit.previewRange));
  assert.match(hit.preview, /14 notebooks/);
  for (const patch of [
    { project: "away" },
    { user_edited: true },
    { pending_conflict: true },
    { imported_from: "outside" },
  ]) {
    e.db.prepare("UPDATE nodes SET extra_json=? WHERE id=?").run(JSON.stringify(patch), target.id);
    assert.ok(!run().some((x) => x.id === target.id));
  }
  e.db.prepare("UPDATE nodes SET extra_json='{}',valid_until=1 WHERE id=?").run(target.id);
  assert.ok(!run().some((x) => x.id === target.id));
});

test("a repeated title can yield to a named event but never to a second date", () => {
  const q = "How many festivals did I attend?";
  const candidate = 'By the way, I attended a showing of "Glass Animals" at the Winter Light Festival.';
  const current = pool();
  for (const x of current.slice(2)) {
    x.fixed = true;
  }
  current[6] = {
    id: "low",
    key: "b",
    role: "user",
    text: 'I had an interesting conversation about "Glass Animals" during the festival.',
  };
  assert.equal(choose(candidate, { q, current })[0]?.slot, 6);
  current[6].text = 'Last week I had an interesting conversation about "Glass Animals" during the festival.';
  assert.deepEqual(choose(candidate, { q, current }), []);
  current[6].text = 'I had an interesting conversation about "Glass Animals" during the Summer Night Festival.';
  assert.deepEqual(choose(candidate, { q, current }), []);
});
test("a circle of relatives needs a first-person relationship and a completed event", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-circle-"));
  const rt = createDshLanxiRuntime({ dataDir: dir, autoOpenBrowser: false, spawnWorkers: false });
  const e = rt.engine;
  t.after(async () => {
    await rt.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  e.updateSettings({ autoOrganize: false, autoKnowledgeAudit: false });
  const post = (id, s, opts = {}) =>
    e.sqliteStore.getNodeById(
      e.writeMemory({
        id,
        session_id: id,
        source: "auto-ingest",
        role: "user",
        layer: "episodic",
        content: "**用户记录**：" + s,
        detectConflicts: false,
        ...opts,
      }).id
    );
  const q = "How many children were born to friends and relatives in the past year?";
  const selected = [
    post("q", q),
    ...Array.from({ length: 7 }, (_, i) =>
      post("topic" + i, "Here are suggestions about a birthday party " + i + ".", { role: "assistant", source: "manual" })
    ),
  ];
  post("done", "My older sister gave birth to a baby girl in May.");
  post("other", "A neighbor had a baby last year.");
  post("future", "My aunt is expecting a baby next week.");
  post("not", "My sister has not had a baby so far.");
  post("suggest", "My cousin asked whether I could buy some baby clothes.");
  post("hidden", "My cousin had a baby in August.", { extra: { project: "x" } });
  post("conflict", "My friend welcomed twins last year.", { extra: { pending_conflict: true } });
  const cfg = e.loadConfig(),
    ctx = { cfg, project: "", at: Date.now() / 1000 + 1, scope: { sql: "", args: [] } };
  const out = sessionAccounts(e.retrieval, q, selected, selected, ctx, 8, historyPlan(q, null, cfg));
  assert.deepEqual(
    out.filter((x) => x.recallHint).map((x) => x.id),
    ["done"]
  );
  assert.equal(passageRequest("How many babies will be born to friends and relatives?")?.circle, undefined);
});
