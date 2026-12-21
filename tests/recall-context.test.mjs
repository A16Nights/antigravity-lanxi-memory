import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, copyFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { assistHits, planRecallAssist } from "../lib/recall-assist.mjs";
import { associates, affinity, topicVector } from "../lib/recall-links.mjs";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "lanxi-context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function room(t) {
  const dir = mkdtempSync(join(tmpdir(), "lanxi-context-"));
  const e = new LanxiEngine(dir);
  t.after(() => { e.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = (id, content, options) => e.writeMemory({
    id, title: "note", role: "user", content, detectConflicts: false, ...options,
  });
  const find = (query, options) => e.recallHybrid({
    query, limit: 16, touch: false, detailLevel: "l0", includeEvidence: true, ...options,
  });
  const hits = async (...args) => (await find(...args)).memories.filter(m => m.recallHint);
  const ids = async (...args) => (await hits(...args)).map(m => m.id).sort();
  return { e, add, find, hits, ids };
}

const links = new URL("../lib/recall-links.txt", import.meta.url);
const present = existsSync(links);
test("local word signatures are small, unique, bounded and independent of repeat counts", () => {
  if (!present) return assert.equal(topicVector("music"), undefined);
  const data = readFileSync(links, "utf8").replaceAll("\r\n", "\n");
  const lines = data.trimEnd().split("\n");
  assert.equal(lines.length, 8000);
  assert.ok(Buffer.byteLength(data) <= 200 * 1024);
  assert.equal(new Set(lines.map(line => line.split("\t")[0])).size, lines.length);
  for (const line of lines) assert.match(line, /^[a-z]{3,20}\t[A-Za-z0-9+/]{16}$/);
  const words = lines.slice(0, 100).map(line => line.split("\t")[0]).join(" ");
  const topic = topicVector(words);
  assert.equal(topic.ids.length, 10);
  assert.ok(affinity(topic, words).size <= 24);
  const one = topicVector("piano piano");
  assert.deepEqual(one, topicVector("piano"));
  assert.equal(affinity(one, "piano").peak, 1);
  assert.deepEqual(affinity(one, "piano piano"), affinity(one, "piano"));
  const first = associates(one, new Set(), 5000);
  assert.ok(first.length > 0 && first.length <= 20);
  assert.equal(new Set(first).size, first.length);
  assert.ok(!first.includes("piano"));
  assert.ok(!associates(one, new Set(first), 3).some(w => first.includes(w)));
  assert.deepEqual(associates(topic, new Set(), 0), []);
});

test("a missing, corrupted or oversized optional table fails closed and CRLF is portable", async t => {
  const bytes = present && readFileSync(links, "utf8").replaceAll("\r\n", "\n");
  const variants = [undefined, "not a table", "x".repeat(220 * 1024)];
  if (present) variants.push((bytes[0] === "z" ? "x" : "z") + bytes.slice(1), bytes.replaceAll("\n", "\r\n"));
  for (const [i, value] of variants.entries()) {
    const dir = scratch(t), entry = join(dir, "recall-links.mjs");
    copyFileSync(new URL("../lib/recall-links.mjs", import.meta.url), entry);
    if (value !== undefined) writeFileSync(join(dir, "recall-links.txt"), value);
    const m = await import(pathToFileURL(entry).href);
    assert.equal(Boolean(m.topicVector("piano")), i === 4);
    assert.equal(Boolean(m.topicVector("piano")), i === 4);
  }
});

test("an association remains context, contains a real word and cannot widen a project", async t => {
  const { e, add, find, hits } = room(t);
  const text = "I regularly attend symphony performances with a chamber ensemble.";
  add("valid", text, { project: "local" });
  add("foreign", text + " With friends.", { project: "other" });
  add("assistant", text + " With guests.", { project: "local", role: "assistant" });
  add("stale", text + " Previously.", { project: "local", verification_state: "doubted" });
  add("blocked", text + " On Saturday.", { project: "local", session_id: "quarantine" });
  e.updateSettings({ quarantinedSessions: ["quarantine"] });
  const query = "Could you recommend an orchestra?";
  const args = { project: "local", strictProject: true };
  const before = e.db.prepare("SELECT total_changes() AS n").get().n;
  const { memories, evidence } = await find(query, args);
  const matched = memories.filter(m => m.recallHint);
  assert.deepEqual(matched.map(m => m.id), present ? ["valid"] : []);
  if (present) {
    const cue = matched[0].recallHint;
    assert.equal(cue.kind, "context");
    assert.equal(cue.via, "association");
    assert.ok(cue.related && cue.terms.length === 1 && text.includes(cue.terms[0]));
  }
  assert.notEqual(evidence.level, "SUFFICIENT");
  for (const option of [{ assist: false }, { literal: true }, { alternatives: ["symphony"] }]) {
    assert.equal((await hits(query, { ...args, ...option })).length, 0);
  }
  assert.equal(e.db.prepare("SELECT total_changes() AS n").get().n, before);
  assert.equal(e.readMemory("valid").access_count, 0);
});

test("meal suggestions keep user's own restrictions, exclude products, pets and questions", async t => {
  const { add, find } = room(t);
  add("mine", "我对花粉过敏。我现在不吃海鲜。");
  add("allergy", "I have a peanut allergy and avoid mixed nuts.");
  add("cat", "我家猫咪有乳糖不耐受的问题。");
  add("dog", "My dog has a peanut allergy.");
  add("not-food", "I only use vegan cosmetics.");
  add("pollen", "I am allergic to pollen.");
  add("uncertain", "我会不会对海鲜过敏？");
  add("question", "Could I be allergic to dairy products?");
  add("other", "同事对海鲜过敏。");
  add("quotes", "帮我改写一下。我对花生过敏。");
  for (const q of ["晚上吃什么好？", "我今晚吃什么？", "What should I order for brunch?"]) {
    const { memories, evidence } = await find(q);
    const cues = memories.filter(m => m.recallHint);
    assert.deepEqual(cues.map(m => m.id).sort(), ["allergy", "mine"], q);
    assert.ok(cues.every(m => m.recallHint.caution === "constraint" && m.recallHint.related));
    assert.notEqual(evidence.level, "SUFFICIENT");
  }
});

test("indirect experience matches across languages without creating a new profile", async t => {
  const { add, find } = room(t);
  add("wide", "我的脚宽，新鞋容易磨脚。");
  add("own", "My feet are very wide and I often get blisters after long walks.");
  add("sibling", "My brother has wide feet and wears boots.");
  add("ask", "How can I prevent blisters while walking?");
  add("draft", "Please rewrite this. My feet hurt and I get blisters.");
  for (const q of ["哪种鞋适合我？", "帮我选双鞋", "Which shoes should I try?"]) {
    const { memories, evidence } = await find(q);
    const cues = memories.filter(m => m.recallHint && m.recallHint.kind !== "translation");
    assert.deepEqual(cues.map(m => m.id).sort(), ["own", "wide"], q);
    assert.ok(cues.every(m => m.recallHint.kind === "context" && m.recallHint.related));
    assert.notEqual(evidence.level, "SUFFICIENT");
  }
});

test("a contextual draft retains the original script and can never prove a preference", async t => {
  const { add, find } = room(t);
  const body = "我平时更喜欢非常安静的旅館和飯店，想住在靠近車站的小巷裡，最好每天早上都有熱咖啡和很好吃的早餐。因为窗外的汽车声音会让我半夜醒来，所以晚上最好也安静一些。";
  add("draft", "请帮我润色下面的段落。\n\n" + body);
  const { memories, evidence } = await find("推荐一间旅馆");
  const hint = memories.find(m => m.id === "draft").recallHint;
  assert.equal(hint.kind, "context");
  assert.equal(hint.via, "draft");
  assert.ok(hint.terms.includes("旅館") && hint.terms.every(w => body.includes(w)));
  assert.equal(evidence.uniqueOrigins, 0);
});

test("third-party, fictional, uncertain and summarized speech cannot make a choice", async t => {
  const { add, hits } = room(t);
  for (const [i, s] of [
    "My partner is using a new pair of shoes for exercise.",
    "My colleague switched to running shoes recently.",
    "I might choose hiking shoes for my next vacation.",
    "I don't think I'll choose the red shoes.",
    "For example, I prefer green shoes.",
    "I bought new shoes for my friend.",
    "My brother originally wanted lightweight shoes. I prefer strong coffee.",
  ].entries()) add("u" + i, s);
  add("summary", "**用户问题**：OK\n\n**回应摘要**：I prefer walking shoes.", { source: "auto-ingest" });
  assert.deepEqual(await hits("Can you recommend some shoes?"), []);
  const coffee = await hits("What coffee should I buy?");
  assert.ok(coffee.some(m => m.id === "u6" && m.recallHint.kind === "preference"));
  assert.ok(!planRecallAssist("What shoes should I buy for Maria?")?.personal);
});

test("making something for another person is only activity context and cannot leak into other purchases", async t => {
  const { add, hits } = room(t);
  add("made", "Last weekend I baked a cake for my friend.");
  add("bought", "I bought a cake for my friend's birthday.");
  add("taste", "I prefer a vanilla cake for my friend.");
  add("other", "I built a shelf for my brother. I bought a cake for him.");
  add("reported", "My friend baked a cake for my mother.");
  add("clauses", "I built a shelf for my brother and bought a cake for my sister.");
  add("order", "I made an order for my sister's birthday cake.");
  const cake = await hits("Can you recommend a cake?");
  assert.deepEqual(cake.map(m => [m.id, m.recallHint.kind]), [["made", "context"]]);
});

test("quantities, units, script and calendar names remain part of a short sentence", async t => {
  const { add, ids, hits } = room(t);
  for (const [n, label] of ["五分钟", "5分钟", "5 分钟", "十五分钟", "五十分钟", "15 分钟", "五个小时"].entries()) {
    add("t" + n, "定时器设成了" + label + "。");
  }
  add("ten", "我們坐了十個小時的巴士。");
  add("twenty", "这趟车花了二十个小时。");
  add("jan", "我在一月搬家。");
  add("nov", "我在十一月搬家。");
  add("paid", "我付了22美元。");
  add("other", "我付了122美元。");
  assert.deepEqual(await ids("Set a timer for five minutes"), ["t0", "t1", "t2"]);
  assert.deepEqual(await ids("I moved in January."), ["jan"]);
  assert.deepEqual(await ids("I paid twenty two dollars."), ["paid"]);
  const result = await hits("Our bus journey took ten hours.");
  assert.deepEqual(result.map(m => m.id), ["ten"]);
  assert.ok(result[0].recallHint.terms.includes("十個小時"));
});

test("a known name cannot disappear into an otherwise broad concept match", async t => {
  const { add, ids } = room(t);
  add("mary", "Mary likes coffee.");
  add("bob", "Bob likes coffee.");
  add("tea", "Mary prefers black tea.");
  add("tom", "汤姆明天会到银行。");
  add("bill", "比尔明天会到银行。");
  add("other", "银行明天照常营业。");
  assert.deepEqual(await ids("玛丽喜欢咖啡吗？"), ["mary"]);
  assert.deepEqual(await ids("Will Tom go to the bank tomorrow?"), ["tom"]);
  assert.deepEqual(await ids("Will Skylara go to the bank tomorrow?"), []);
});

test("a common phrase may be hyphenated, but code and unknown compounds stay literal", async t => {
  const { add, ids } = room(t);
  add("job", "我在图书馆做兼职。");
  add("bank", "我想开一个银行账户。");
  add("door", "我家前门没有锁好。");
  assert.deepEqual(await ids("I work part-time."), ["job"]);
  assert.deepEqual(await ids("Where is my front door?"), ["door"]);
  // The observation is negative. A matching noun alone cannot confirm a lock.
  assert.deepEqual(await ids("Is my front door locked?"), []);
  for (const query of ["Can I borrow the power-bank?", "part-time --all", "door.open()", "job@company"]) {
    assert.deepEqual(await ids(query), [], query);
  }
});

test("preference, resistance and an unanswered choice have different meanings", async t => {
  const { add, hits } = room(t);
  const start = Math.floor(Date.now() / 1000) - 30000;
  const statements = [
    "I'll choose option A. The others don't seem suitable.",
    "Option A isn't right for me.", "Option A is too expensive.", "Option A costs more.",
    "I might go with option A.", "Should I try the first option?",
    "I'll go with option A. Actually, no.", "My friend picked option A.", "I don't think I'll choose option A.",
    "第二个不太合适。", "我还是选第二个。", "我还没决定选不选第二个。", "我选第二个。算了，再想想。",
  ];
  for (const [i, text] of statements.entries()) {
    const options = { session_id: "session-" + i, created_at: start + i * 900, project: "trip-" + i };
    add("menu" + i, "Here are two options for a hotel.", { ...options, role: "assistant" });
    add("reply" + i, text, { ...options, created_at: options.created_at + 1 });
    const results = await hits("Can you recommend a hotel?", { project: options.project, strictProject: true });
    assert.deepEqual(results.map(r => r.id), i === 0 || i === 10 ? ["reply" + i] : [], text);
    if (results.length) assert.deepEqual(results[0].recallHint, { kind: "context", terms: [], via: "following" });
  }
});

test("the follow-up route cannot cross a hidden or unrelated turn", async t => {
  const { add, find } = room(t);
  const start = Math.floor(Date.now() / 1000) - 10000;
  for (let i = 0; i < 6; i++) {
    const session_id = "options-" + i, project = "season-" + i;
    const opts = { session_id, project, created_at: start + i * 1000 };
    add("u" + i, "Which camera should I buy for travel?", opts);
    add("a" + i, i === 1 ? "Here are two menu options for lunch." : "Here are the travel camera options.", {
      ...opts, role: "assistant", created_at: opts.created_at + 10,
      ...(i === 2 ? { session_id: "other" } : i === 3 ? { project: "other" } :
        i === 4 ? { verification_state: "doubted" } : {}),
    });
    if (i === 5) add("mid", "private", { ...opts, created_at: opts.created_at + 15, project: "other" });
    add("pick" + i, "Option B, please.", { ...opts, created_at: opts.created_at + 17 });
    const { memories, evidence } = await find("Could you recommend a camera?", { project, strictProject: true });
    const pick = memories.find(m => m.id === "pick" + i);
    assert.equal(Boolean(pick?.recallHint), i === 0);
    if (!i) {
      assert.equal(pick.recallHint.kind, "context");
      assert.equal(pick.recallHint.via, "following");
      assert.equal(memories[0].id, pick.id);
      assert.notEqual(evidence.level, "SUFFICIENT");
    }
  }
});

test("a letter left after filtering cannot corroborate an entire question", async t => {
  const { add, find } = room(t);
  add("first", "a different label on a flyer", { session_id: "one" });
  add("second", "a by the door of the lobby", { session_id: "two" });
  const query = "what is a by";
  for (const extra of [{}, { maxChars: 1500 }]) {
    const { evidence } = await find(query, extra);
    assert.notEqual(evidence.level, "SUFFICIENT");
    assert.equal(evidence.uniqueOrigins, 0);
  }
  add("pro1", "方案 A 通过初步测试", { session_id: "alpha" });
  add("pro2", "请用方案 A 提交", { session_id: "beta" });
  assert.equal((await find("方案 A")).evidence.level, "SUFFICIENT");
});

test("topic associations and selection lookups share the original search budgets", () => {
  const row = (i, role, body, at) => ({
    id: "n" + i, role, body, created_at: at, verification_state: "unverified",
    title: "memory", layer: "episodic", session_id: "s" + i, source: "fixture",
  });
  for (const count of [0, 2, 9]) {
    const probes = [], lookups = [];
    const seeds = Array.from({ length: count }, (_, i) => row(i, "assistant", "Travel camera options.", 10 + 5 * i));
    const db = { prepare(sql) {
      if (sql.includes("MATCH ?")) return { all(expr, limit) {
        probes.push({ expr, limit });
        return probes.length === 1 ? Array.from({ length: 40 }, (_, i) =>
          row(100 + i, "user", "What camera should I buy?", 1000 + i)) : [];
      } };
      assert.match(sql, /created_at [<>] \? ORDER BY created_at/);
      return { get(at, _, session, role) {
        lookups.push({ at, role });
        if (role === "assistant") return { ...row("a" + at, role, "Camera options.", at + 1), session_id: session };
      } };
    } };
    const plan = planRecallAssist("Could you recommend a camera?");
    const ranked = assistHits(plan, seeds, { db, scope: { sql: "", args: [] }, cfg: {}, format: x => x });
    assert.ok(ranked.length <= 16);
    assert.equal(probes[0].limit, 80);
    assert.ok(probes[0].expr.split(" OR ").length <= 40);
    assert.ok(probes.length <= 2);
    if (probes[1]) {
      assert.ok(probes[1].expr.split(" OR ").length <= 32);
      assert.ok(probes[1].limit <= 40);
    }
    assert.equal(lookups.length, 2 * Math.min(count, 6) + 2 * Math.min(3, Math.max(0, 6 - count)));
  }
});

test("care for a pet stays separate from the owner's food choices", async t => {
  const { add, find, hits } = room(t);
  add("care", "I only buy dry food for my pets.");
  add("pet", "My dog prefers dairy snacks.");
  add("feeding", "I avoid dairy when feeding my dog.");
  add("limit", "I refuse to feed my pets certain kinds of food.");
  add("other", "My sister buys dry food for her pets.");
  add("mixed", "I buy train tickets in advance. My cat prefers canned food.");
  add("myself", "I avoid dairy products at dinner.");
  const personal = await hits("Can you suggest a dinner recipe for me?");
  assert.deepEqual(personal.map(m => m.id), ["myself"]);
  assert.ok(!planRecallAssist("What toys should I buy for his dog?")?.personal);
  assert.ok(!planRecallAssist("Can you recommend treats for their cat?")?.personal);
  assert.ok(planRecallAssist("Which hot dogs should I buy?")?.meal);
  const { memories, evidence } = await find("Can you suggest some food for my pets?");
  const intended = memories.find(m => m.id === "care");
  assert.equal(intended?.recallHint?.kind, "context");
  assert.equal(memories.find(m => m.id === "limit")?.recallHint?.kind, "context");
  assert.notEqual(evidence.level, "SUFFICIENT");
  for (const id of ["pet", "other", "mixed"]) {
    assert.notEqual(memories.find(m => m.id === id)?.recallHint?.kind, "preference");
  }
});

test("the personal meal budget preserves singular food and related restrictions", async t => {
  const { add, hits } = room(t);
  add("constraint", "After a flight I prefer mild flavors. I dislike heavily salted food.");
  const options = await hits("Can you suggest some local dishes I should try when traveling?");
  const cue = options.find(x => x.id === "constraint")?.recallHint;
  assert.equal(cue?.kind, "preference");
  assert.equal(cue.caution, "constraint");
  assert.ok(cue.terms.includes("food"));
});

test("a distinct factual sentence survives an unrelated recipient in the same note", async t => {
  const { add, hits } = room(t);
  add("own", "I ordered gifts for them. My silver watch was appraised at $400.");
  add("gift", "I ordered a silver watch for my brother.");
  const rows = await hits("What is the minimum price I should ask for my silver watch?");
  assert.ok(rows.some(x => x.id === "own" && x.recallHint.terms.includes("watch")));
  assert.ok(!rows.some(x => x.id === "gift"));
});

test("explicit schedule questions avoid English topic expansion", () => {
  const plan = planRecallAssist("What day do I take my guitar class?");
  assert.ok(plan?.personal);
  assert.equal(plan.topicsForRanking, undefined);
  assert.ok(planRecallAssist("Can you suggest a weekend guitar class?")?.topicsForRanking);
});

test("adding practical topics keeps inflections of the original subject within the query budget", async t => {
  const { add, hits } = room(t);
  add("device", "I only use devices with replaceable parts.");
  const query = "Can you recommend a tablet for work and entertainment?";
  const plan = planRecallAssist(query);
  assert.ok(plan.needs.length > 0);
  assert.ok(plan.supplement.split(" OR ").length <= 32);
  assert.ok((await hits(query)).some(m => m.id === "device" && m.recallHint.terms.includes("devices")));
});

test("a product ingredient is a weak cue for personal care, a recipe is not", async t => {
  const { add, hits } = room(t);
  add("personal", "I always check the ingredients of products before using them on my skin.");
  add("recipe", "I use seasonal ingredients when baking a cake.");
  const rows = await hits("Could you recommend a shampoo for me?");
  assert.ok(rows.some(m => m.id === "personal" && m.recallHint.kind === "context"));
  assert.ok(!rows.some(m => m.id === "recipe"));
});

test("an experience and a generic subject can share a sentence without claiming a preference", async t => {
  const { add, hits } = room(t);
  add("skin", "I get a rash from scented products and strong fragrances. I prefer scented candles in winter.");
  add("walking", "我的脚比较宽，走久了特别容易磨脚。");
  const care = (await hits("皮肤护理产品有什么推荐？")).find(m => m.id === "skin");
  assert.equal(care?.recallHint.kind, "context");
  assert.ok(care.recallHint.terms.some(w => ["fragrances", "rash", "scented"].includes(w)));
  assert.equal((await hits("What shoes should I get?")).find(m => m.id === "walking")?.recallHint.kind, "context");
});

test("a feature in a vague choice needs a recent offer or an explicit product", async t => {
  const { add, hits } = room(t);
  const at = Math.floor(Date.now() / 1000) - 1000;
  add("offer", "手机有两款可选，轻薄或长续航。", { session_id: "gear", role: "assistant", created_at: at });
  add("answer", "我选续航更好的那款。", { session_id: "gear", created_at: at + 15 });
  add("unrelated", "我选续航更好的那款。谢谢！", { session_id: "gear", created_at: at + 490 });
  add("named", "我选续航长的那款手机。", { session_id: "other", created_at: at + 720 });
  const ids = (await hits("我想换手机，选哪款比较好？")).map(x => x.id);
  assert.ok(ids.includes("answer") && ids.includes("named"));
  assert.ok(!ids.includes("unrelated"));
});

test("an office meeting is not evidence of interest in a team sport", async t => {
  const { add, hits } = room(t);
  add("office", "I have a weekly team meeting about delivery estimates.");
  assert.deepEqual(await hits("Which team sport would suit me?"), []);
});

test("function words alone cannot outrank a verified quantity in an English command", async t => {
  const { add, find } = room(t);
  for (let i = 0; i < 24; i++) add("noise" + i, "I recommend a coffee sampler for the next meeting. " + i,
    { role: "assistant" });
  add("five", "定时器设成了五分钟。");
  add("fifteen", "定时器设成了十五分钟。");
  const q = "Set a timer for five minutes";
  const r = await find(q);
  assert.deepEqual(r.memories.map(m => m.id), ["five"]);
  assert.notEqual(r.evidence.level, "SUFFICIENT");
  const off = await find(q, { assist: false });
  assert.ok(off.memories.some(m => m.id.startsWith("noise")));
  assert.ok(!off.memories.some(m => m.recallHint));
  add("en", "Set a timer for five minutes");
  assert.equal((await find(q)).memories[0].id, "en");
});

test("an English command keeps meaningful words, aliases and explicit lookups intact", async t => {
  const { add, find } = room(t);
  add("brief", "The pinned handout is in my drawer.", { aliases: ["travel checklist"] });
  add("other", "The new key is missing.");
  add("phrase", "I check the antenna for damage.");
  const matched = await find("Show me the travel checklist");
  assert.equal(matched.memories[0]?.id, "brief");
  assert.ok(!matched.memories.some(m => m.id === "other"));
  assert.ok((await find("The", { literal: true })).memories.some(m => m.id === "other"));
  assert.ok(!(await find("the", { literal: true })).memories.some(m => m.id === "other"));
  assert.ok((await find("Check the antenna", { alternatives: ["new key"] })).memories.some(m => m.id === "other"));
  assert.ok((await find("Check the antenna")).memories.some(m => m.id === "phrase"));
});
