import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { planRecallAssist } from "../lib/recall-assist.mjs";
import { simplify, variants } from "../lib/recall-sentences.mjs";

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "lanxi-languages-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "lanxi-scenes-"));
  const e = new LanxiEngine(dir);
  t.after(() => { e.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = (id, content, options) => e.writeMemory({
    id, content, title: "note", role: "user", detectConflicts: false, ...options,
  });
  const lookup = (query, options = {}) => e.recallHybrid({ query, touch: false, limit: 8,
    includeEvidence: true, detailLevel: "l0", ...options });
  const hints = async (query, options) => (await lookup(query, options)).memories.filter(m => m.recallHint);
  return { e, add, lookup, hints };
}

test("the local glossary has bounded rows and reversible one-code-point spellings", () => {
  const read = name => readFileSync(new URL("../lib/" + name, import.meta.url), "utf8").replaceAll("\r", "");
  const words = read("recall-words.txt");
  assert.ok(words.endsWith("\n") && Buffer.byteLength(words) <= 190 * 1024);
  const lines = words.trimEnd().split("\n");
  const keys = new Set();
  let previous = "";
  for (const line of lines) {
    assert.match(line, /^[A-Za-z][a-z]{1,23}\t(?:=[a-z]{2,24}|[\u3400-\u9fff]{1,5}(?: [\u3400-\u9fff]{1,5}){0,4})$/);
    const key = line.split("\t")[0];
    assert.ok(previous < key, "binary-search order");
    keys.add(key);
    previous = key;
  }
  for (const line of lines) if (line.includes("=")) assert.ok(keys.has(line.split("=")[1]));
  const [a, b, old] = read("recall-scripts.txt").trim().split("\n");
  assert.ok(a.length > 0 && a.length === b.length && b.length === old.length);
  assert.equal(new Set(a).size, a.length);
  for (const form of [a, b, old]) assert.equal(simplify(form), a);
  assert.ok(variants(["开启"]).includes("開啟"));
});

test("optional data may be absent or malformed, and the hand-written fallback is still usable", async t => {
  for (const damaged of [false, true]) {
    const dir = temporary(t);
    const file = join(dir, "recall-sentences.mjs");
    copyFileSync(new URL("../lib/recall-sentences.mjs", import.meta.url), file);
    if (damaged) {
      writeFileSync(join(dir, "recall-scripts.txt"), "没有\nA\n");
      writeFileSync(join(dir, "recall-words.txt"), "sample\tNOT ACCESSIBLE\nx\t/invalid\n");
    }
    const module = await import(pathToFileURL(file));
    assert.equal(module.simplify("學習"), "學習");
    const plan = module.sentencePlan("I love music.", null, word => word);
    assert.ok(plan.parts.some(p => p.labels.includes("音乐")));
    assert.ok(!plan.match.includes("NOT"));
  }
});

test("a natural lookup in both directions cites the exact original spelling", async t => {
  const { add, lookup } = fixture(t);
  add("zh", "我帶來了一把雨傘。");
  add("en", "I remember the umbrellas at the market.");
  for (const [query, id, term] of [["Where is my umbrella?", "zh", "雨傘"], ["我忘了帶雨傘。", "en", "umbrellas"]]) {
    const { memories, evidence } = await lookup(query, { debug: true });
    const found = memories.find(x => x.id === id);
    assert.equal(found?.recallHint?.kind, "translation", query);
    assert.ok(found.recallHint.terms.includes(term), term);
    assert.ok(found.debug.previewRanges.some(([a,b]) => found.preview.slice(a,b) === term));
    assert.notEqual(evidence.level, "SUFFICIENT");
  }
});

test("bounded language candidates respect existing scope, mode and read-only flags", async t => {
  const { e, add, lookup, hints } = fixture(t);
  add("today", "我正在等待一场比赛。", { project: "mine" });
  add("foreign", "她正在等待下一场比赛。", { project: "other" });
  const project = { strictProject: true, project: "mine" };
  const query = "I waited for the game.";
  const before = e.db.prepare("SELECT total_changes() AS n").get().n;
  assert.deepEqual((await hints(query, project)).map(m => m.id), ["today"]);
  for (const options of [{ assist: false }, { literal: true }, { alternatives: ["别的资料"] }]) {
    assert.deepEqual((await lookup(query, { ...project, ...options })).memories, []);
  }
  assert.equal(e.db.prepare("SELECT total_changes() AS n").get().n, before);
});

test("new sentence cues do not relax names, numerical qualifiers, code, compound or reservation terms", async t => {
  const { add, hints } = fixture(t);
  add("bank", "银行账户已经开通。");
  add("book", "我买了一本书，打算去书店找书籍。");
  add("car", "我打算购买一辆汽车。");
  for (const q of ["How do I use the power-bank?", "Can I book a flight?", "Can I book a taxi?",
    "Will Celestara buy the car?", "Will I buy the car 3041?", "car.read()", "book/flight", "car --all"]) {
    assert.deepEqual((await hints(q)).map(m => m.id), [], q);
  }
  for (const q of ["Just buy a car.", "I bought a car yesterday.", "我想买辆车。", "你忘了照片吗？"]) {
    const plan = planRecallAssist(q);
    if (plan?.sentence) {
      assert.ok(plan.sentence.parts.length <= 6);
      assert.ok(plan.sentence.match.split(" OR ").length <= 32);
      assert.doesNotMatch(plan.sentence.match, /NEAR|[*;:/\\]/);
    }
  }
});

test("negatives stay in the same clause, including natural contractions", async t => {
  const { add, hints } = fixture(t);
  add("no", "我不会游泳。");
  add("yes", "我会游泳，但是不爱下雨。");
  add("unrelated", "我喜欢游泳。不喝酒。");
  assert.deepEqual((await hints("I can't swim.")).map(m => m.id), ["no"]);
  add("no-en", "I don't like rain.");
  add("yes-en", "I love the rain.");
  assert.deepEqual((await hints("我不喜欢下雨。")).filter(x => x.id.endsWith("-en")).map(m => m.id), ["no-en"]);
});

test("traditional prohibitions do not collapse to a positive subject, including an alternate character", async t => {
  const { add, hints } = fixture(t);
  add("on", "開啟通知。");
  add("opposite", "關閉通知。");
  add("no", "請勿開啟通知。");
  add("failed", "無法開啟通知。");
  add("en", "Close notifications.");
  assert.deepEqual((await hints("Enable notifications")).map(m => m.id), ["on"]);
  assert.deepEqual(await hints("請勿關閉通知"), []);
  assert.deepEqual(await hints("不要打開通知"), []);
});

test("an ongoing operation, cancellation and failure cannot confirm one another", async t => {
  const { add, hints } = fixture(t);
  add("on", "已上传文件。");
  add("off", "取消上传文件。");
  add("no", "不要取消上传文件。");
  add("failed", "无法上传文件。");
  for (const [q,id] of [["Upload file","on"],["Cancel file upload","off"],["File cannot be uploaded","failed"]]) {
    assert.deepEqual((await hints(q)).map(m => m.id), [id], q);
  }
  add("cancel-en", "Cancel the file upload.");
  add("done-en", "The file was uploaded.");
  add("failed-en", "The file could not be uploaded.");
  assert.deepEqual((await hints("已上傳文件")).filter(x => x.id.endsWith("-en")).map(m => m.id), ["done-en"]);
});

test("a reply picking an option is attributed only to its author in the adjacent session", async t => {
  const { add, lookup } = fixture(t);
  const at = Date.now() / 1000 - 6000;
  const rows = [
    ["我还是选第二个。", 2], ["我同事说他会选第二个。", 5], ["我选第二个吗？", 4],
    ["我决定选另一个。", 400], ["如果我选第二个，会怎样？", 3],
  ];
  rows.forEach(([s, delay], i) => {
    const start = at + i * 800, session_id = "reply-" + i;
    add("q" + i, "相机有两个备选方案。" + i, { session_id, role: "assistant", created_at: start });
    add("a" + i, s, { session_id, created_at: start + delay });
  });
  const { memories, evidence } = await lookup("帮我挑一台相机");
  const leads = memories.filter(m => m.recallHint?.via === "following");
  assert.deepEqual(leads.map(m => m.id), ["a0"]);
  assert.equal(leads[0].recallHint.kind, "context");
  assert.deepEqual(leads[0].recallHint.terms, []);
  assert.notEqual(evidence.level, "SUFFICIENT");
});

test("ordinary option replies do not establish a standing taste", async t => {
  const { add, hints } = fixture(t);
  const at = Date.now() / 1000 - 6000;
  add("reply", "Here are two options for a hotel.", { session_id: "pick", role: "assistant", created_at: at });
  add("choice", "Option B, please.", { session_id: "pick", created_at: at + 5 });
  const result = await hints("Can you suggest a hotel for me?");
  assert.deepEqual(result.map(r => r.id), ["choice"]);
  assert.equal(result[0].recallHint.kind, "context");
  assert.equal(result[0].recallHint.via, "following");
  for (const q of ["Can you suggest a hotel for my colleague?", "Could you repeat your previous hotel recommendations?"]) {
    assert.deepEqual(await hints(q), []);
  }
});

test("attribution keeps a separate self statement and rejects shared, quoted or hypothetical subjects", async t => {
  const { add, hints } = fixture(t);
  add("own", "They love painting. I prefer wooden furniture.");
  add("same", "My sister loves furniture. I prefer painting.");
  add("quoted", 'He told me: "I prefer wooden furniture."');
  add("conditional", "If I preferred wooden furniture, I would have bought it.");
  add("summary", "**用户问题**：Thanks.\n\n**回应摘要**：I prefer wooden furniture.", { source: "auto-ingest" });
  add("answer", "I prefer wooden furniture.", { role: "assistant" });
  const result = await hints("Which furniture should I buy?");
  assert.deepEqual(result.map(m => m.id), ["own"]);
  assert.deepEqual(result[0].recallHint.terms, ["furniture"]);
  assert.equal(result[0].recallHint.kind, "preference");
});

test("traditional personal queries and user turns preserve original words in the preview", async t => {
  const { add, lookup } = fixture(t);
  add("self", "我喜歡無線耳機。");
  add("sibling", "我妹妹喜歡有線耳機。");
  for (const q of ["我喜歡哪種耳機？", "Which headphones would suit me?"]) {
    const { memories, evidence } = await lookup(q, { debug: true });
    const m = memories.find(r => r.id === "self");
    assert.equal(m?.recallHint?.kind, "preference", q);
    assert.ok(m.recallHint.terms.includes("耳機"));
    // Adjacent marks for 無線 and 耳機 share one continuous highlight.
    assert.ok(m.debug.previewRanges.some(([a,b]) => m.preview.slice(a,b) === "無線耳機"));
    assert.ok(!memories.some(r => r.id === "sibling" && r.recallHint?.kind === "preference"));
    assert.notEqual(evidence.level, "SUFFICIENT");
  }
});

test("a qualifier can refine the request without eating a new question or comparison", () => {
  assert.equal(planRecallAssist("Can you recommend an exercise, especially for rainy days?",
    ["Can you recommend an exercise", "especially for rainy days?"])?.personal, true);
  for (const q of [
    ["Which keyboard should I try", "what about hotels?"],
    ["Compare modern furniture", "with outdoor furniture"],
    ["我想买耳机", "还有怎么选手机"],
  ]) assert.equal(planRecallAssist(q.join(", "), q), undefined);
});

test("a hard row limit is shared across direct, topic and sentence passes", async t => {
  const { e, add, lookup } = fixture(t);
  for (let i = 0; i < 9; i++) add("row" + i, "我喜欢咖啡和音乐。" + i);
  const prep = e.db.prepare;
  const calls = [];
  e.db.prepare = function(sql) {
    const st = prep.call(this, sql);
    if (!sql.includes("n.layer <> 'intimate'") || !sql.includes("nodes_fts MATCH")) return st;
    return { all(...args) {
      const list = st.all(...args);
      calls.push({ n: list.length, cap: args.at(-1) });
      return list;
    } };
  };
  t.after(() => { e.db.prepare = prep; });
  for (const [q, budget] of [["Can you suggest some coffee?", 80], ["I listened to music.", 32]]) {
    calls.length = 0;
    await lookup(q);
    assert.ok(calls.length > 0 && calls.length <= 2);
    let remaining = budget;
    for (const c of calls) {
      assert.ok(c.cap <= remaining);
      remaining -= c.n;
    }
    assert.ok(remaining >= 0);
    calls.length = 0;
    await lookup(q, { assist: false });
    assert.deepEqual(calls, []);
  }
});

test("switches preserve the room and operation even in short everyday wording", async t => {
  const { add, hints } = fixture(t);
  add("mine", "幫我關掉臥室的燈。");
  add("other", "关掉客厅的灯。");
  add("opposite", "打開臥室的燈。");
  add("prohibited", "請勿關掉臥室的燈。");
  const matches = await hints("Turn off the bedroom lights");
  assert.deepEqual(matches.map(x => x.id), ["mine"]);
});

test("a question about dates, counts or amounts skips the additional personal search", () => {
  for (const q of ["How many cameras do I use at home?", "What is the total cost of my new headphones?",
    "What was the first problem I had with my new car?"]) {
    const plan = planRecallAssist(q);
    assert.ok(!plan?.personal || plan.factual, q);
    assert.ok(!plan?.supplement);
  }
});

test("a request for help is not a taste, and English option questions stay tentative", async t => {
  const { add, hints } = fixture(t);
  add("request", "I need help choosing a new tablet.");
  add("own", "I strongly prefer physical keyboards for my tablet.");
  add("other", "My friend likes a huge tablet.");
  const choices = await hints("Can you recommend a tablet for me?");
  assert.deepEqual(choices.filter(m => m.recallHint.kind === "preference").map(m => m.id), ["own"]);
});

test("the extra language pass excludes non-current and out-of-scope rows", async t => {
  const { e, add, hints } = fixture(t);
  const old = Date.now() / 1000 - 3600;
  for (const key of ["mine","stale","unknown","elsewhere"]) add(key, "请记得带一把雨伞。" + key,
    { project: key === "elsewhere" ? "B" : "A", created_at: old - 300 });
  e.db.prepare("UPDATE nodes SET verification_state = 'doubted' WHERE id='unknown'").run();
  e.db.prepare("UPDATE nodes SET valid_until = ? WHERE id='stale'").run(old);
  const results = await hints("I forgot my umbrella.", { strictProject: true, project: "A" });
  assert.deepEqual(results.map(x => x.id), ["mine"]);
});

test("conversational prompts can find a personal experience via an unlisted topic in either language", async t => {
  const { add, lookup } = fixture(t);
  add("mine", "我每次出门都用这把雨傘。");
  add("reported", "我同事每次出门都用这把雨伞。");
  add("conditional", "如果我喜欢这把雨伞，会怎么样？");
  add("answer", "我喜欢这把雨伞。", { role: "assistant" });
  add("en", "I stick to a folding umbrella.");
  for (const [query, id, term] of [
    ["Which umbrella should I get?", "mine", "雨傘"],
    ["哪種雨傘適合我？", "en", "umbrella"],
  ]) {
    const { memories, evidence } = await lookup(query, { debug: true });
    const own = memories.find(m => m.id === id);
    assert.equal(own?.recallHint?.kind, "context");
    assert.ok(own.recallHint.translated && own.recallHint.related);
    assert.ok(own.recallHint.terms.includes(term));
    assert.ok(!memories.some(x => ["conditional", "reported", "answer"].includes(x.id) && x.recallHint));
    assert.notEqual(evidence.level, "SUFFICIENT");
  }
});

test("personal glosses stay inside the residual budget and existing filters", async t => {
  const { e, add, hints } = fixture(t);
  for (const [id, project] of [["my", "A"], ["other", "B"], ["doubt", "A"]]) {
    add(id, "I stick to this wallet, " + id, { project });
  }
  e.db.prepare("UPDATE nodes SET verification_state = 'doubted' WHERE id='doubt'").run();
  const query = "哪种钱包适合我？", opts = { project: "A", strictProject: true };
  assert.deepEqual((await hints(query, opts)).map(m => m.id), ["my"]);
  for (const more of [{ assist:false }, { literal:true }, { alternatives:["small item"] }]) {
    assert.deepEqual(await hints(query, { ...opts, ...more }), []);
  }
  const extra = planRecallAssist(query).supplement;
  assert.ok(extra.includes("wallet") && extra.split(" OR ").length <= 32);
});

test("an explicit dislike checks the object in the same clause, including contrast without a comma", async t => {
  const { add, hints } = fixture(t);
  add("milk", "我不喜欢牛奶。");
  add("tea", "我喜欢牛奶，但不喜欢茶。");
  add("sugar", "我喜欢牛奶但不喜欢糖。");
  add("en", "I love coffee and I never buy soda.");
  assert.deepEqual((await hints("I don't like milk.")).map(x => x.id), ["milk"]);
  assert.deepEqual((await hints("我不喜欢咖啡。")).filter(x => x.id === "en"), []);
  assert.equal(planRecallAssist("I like coffee but not tea."), undefined);
});

test("a prohibition does not give a positive instruction a translated hint", async t => {
  const { add, hints } = fixture(t);
  add("buy", "今天请买一部新手机。");
  add("do-not", "不要买新手机。");
  assert.deepEqual((await hints("Don't buy a new phone.")).map(x => x.id), ["do-not"]);
  add("loves", "我喜欢游泳。");
  add("hates", "我不喜欢游泳。");
  assert.deepEqual((await hints("I loved swimming.")).map(x => x.id), ["loves"]);
});

test("a reservation for dinner is independent of a book or spreadsheet table", async t => {
  const { add, hints } = fixture(t);
  add("reservation", "这家餐馆支持在线订位。");
  add("book", "我想买一本书籍。");
  add("table", "有一份新的电子表格。");
  for (const query of ["Can you book a table?", "I would like to reserve a table."]) {
    assert.deepEqual((await hints(query)).map(x => x.id), ["reservation"]);
  }
  assert.deepEqual((await hints("table")).map(x => x.id), ["table"]);
});

test("FTS bigrams used to find a sentence are not shown as evidence fragments", async t => {
  const { add, hints } = fixture(t);
  add("coffee", "我喜欢喝咖啡。");
  const row = (await hints("I love drinking coffee."))[0];
  assert.equal(row?.recallHint.terms[0], "咖啡");
  assert.ok(!row.recallHint.terms.includes("喝咖"));
});

test("irregular entries in the reverse lookup keep the root and its other forms", () => {
  const request = planRecallAssist("我想知道他怎么失去信心的。");
  const forms = request.sentence.parts.find(x => x.term === "失去").labels;
  for (const w of ["lose", "losing", "lost"]) assert.ok(forms.includes(w));
  assert.ok(!forms.some(w => ["losted", "losting", "losed"].includes(w)));
});

test("a possessive or classifier permits a single noun without splitting a longer word", async t => {
  const { add, hints } = fixture(t);
  add("umbrella", "I left my umbrella in the hallway.");
  add("book", "Someone borrowed this book.");
  add("hand", "A picture of the artist's hand.");
  for (const [query, id] of [["我的伞呢？", "umbrella"], ["这本书是谁的？", "book"]]) {
    assert.ok((await hints(query)).some(r => r.id === id));
  }
  for (const q of ["我的手表去哪了？", "我的手机很好用。"]) {
    assert.ok(!(await hints(q)).some(r => r.id === "hand"));
  }
  assert.ok(!planRecallAssist("伞")?.sentence);
});

test("both sides of a budget constraint have to agree", async t => {
  const { add, hints } = fixture(t);
  add("can", "我买得起一辆车。");
  add("cannot", "我买不起一辆车。");
  assert.deepEqual((await hints("I can afford a car.")).map(r => r.id), ["can"]);
  assert.deepEqual((await hints("I cannot afford a car.")).map(r => r.id), ["cannot"]);
});

test("language aids never expand an arbitrary token, path or identifier into an FTS expression", () => {
  for (const q of ["wallet --all", "C:\\maps\\car", "dbg.test()", "folder/umbrella", "FIND_THIS",
    "open(file)", "file_name.txt", "loan @work", "v2.11.0", "\ud800", "超".repeat(257)]) {
    const plan = planRecallAssist(q);
    assert.ok(!plan?.sentence && !plan?.supplement, q);
  }
});

test("replace a personal item without converting a boundary bigram into a different topic", async t => {
  const { add, hints } = fixture(t);
  add("brush", "I stick to this toothbrush.");
  add("money", "I use a wallet with a coin pocket.");
  add("other", "My colleague uses an electric toothbrush.");
  add("gift", "My younger sister chose this toothbrush.");
  add("family", "My parents usually buy this toothbrush.");
  add("example", "If I liked this toothbrush, I would buy one.");
  const question = "我想换牙刷，帮我推荐一下。";
  const plan = planRecallAssist(question, ["我想换牙刷", "帮我推荐一下。"]);
  assert.ok(plan.preamble && plan.personal && plan.more.includes("toothbrush"));
  assert.deepEqual(plan.words, ["牙刷"]);
  const hit = await hints(question);
  assert.deepEqual(hit.map(x => x.id), ["brush"]);
  assert.equal(hit[0].recallHint.kind, "context");
  const wallet = planRecallAssist("我想换个钱包，推荐一下吧。");
  assert.ok(wallet.more.includes("wallet") && !wallet.words.includes("换钱"));
  for (const parts of [["我想换个钱包","帮我推荐一下耳机"], ["我想换牙刷","还想买雨伞"],
    ["我想换牙刷","怎么查天气"], ["我朋友想换个钱包","帮我推荐一下"]]) {
    assert.ok(!planRecallAssist(parts.join("，"), parts)?.personal);
  }
});

test("a figurative secondary definition does not become a shopping cue", () => {
  const plan = planRecallAssist("Can you suggest soap options for me?");
  assert.ok(plan.personal && plan.more.includes("肥皂"));
  assert.ok(!plan.more.includes("阿谀"));
});

test("a directly expressed preference outranks a related experience in a mixed-language project", async t => {
  const { add, lookup } = fixture(t);
  add("habit", "我喜欢把会议安排在下午。");
  add("desk", "I replaced my bedroom desk with an oak one.");
  add("wifi", "I like the signal in my bedroom after upgrading the router.");
  const { memories } = await lookup("When do I like to schedule meetings?");
  assert.equal(memories[0]?.id, "habit");
  assert.equal(memories[0].recallHint.kind, "preference");
  assert.ok(memories.find(x => x.id === "desk")?.recallHint?.related);
  assert.equal((await lookup("Can you recommend furniture for my bedroom?")).memories[0]?.id, "desk");
});

test("a complete translated phrase competes with generic lexical overlap without displacing an exact quote", async t => {
  const { add, lookup } = fixture(t);
  add("restaurant", "这家餐馆可以在线订位。");
  add("unrelated", "I always order a latte without sugar. You might try a sweet mocha.");
  add("sheet", "今天更新了电子表格。");
  const query = "Can you book a table?";
  const result = await lookup(query);
  assert.equal(result.memories[0]?.id, "restaurant");
  assert.ok(result.memories[0].recallHint.terms.includes("订位"));
  assert.notEqual(result.evidence.level, "SUFFICIENT");
  add("exact", query);
  assert.equal((await lookup(query)).memories[0]?.id, "exact");
});

function dialogue(t) {
  const f = fixture(t);
  const start = Math.floor(Date.now() / 1000) - 10000;
  let i = 0;
  function pair(question, answer, { reply = "", user = {}, response = {}, between = false, gap = 12 } = {}) {
    const project = "section" + i, session_id = "session" + i;
    const created_at = start + i++ * 450;
    const options = { project, session_id, created_at };
    const uid = project + "-user";
    f.add(uid, question, { ...options, ...user });
    if (between) f.add(project + "-mid", "intervening", { ...options, created_at: created_at + 5, project: "outside" });
    f.add(project + "-answer", answer, { ...options, role: "assistant", created_at: created_at + gap, ...response });
    if (reply) f.add(project + "-reply", reply, { ...options, created_at: created_at + gap + 6 });
    const find = (query, other = {}) => f.lookup(query, { project, strictProject: true, ...other });
    return { uid, project, find };
  }
  return { ...f, pair };
}

test("a concrete earlier question is a lead, not an assertion or a quote from the reply", async t => {
  const { e, pair } = dialogue(t);
  const cases = [
    ["What kind of shoes should I buy?", "How do I prevent blisters on steep trails?", "Padded shoes reduce friction and prevent blisters."],
    ["我想换副耳机，给我推荐一下。", "主动降噪是怎么实现的？", "耳机的主动降噪通过采集外部声音实现。"],
    ["我想买相机，推荐一下。", "怎么拍好夜景照片？", "要拍好夜景照片，可以用相机的夜间模式。"],
    ["Can you suggest shoes for mountaineering?", "How do I prevent blisters on steep trails?", "Blisters are common during mountaineering."],
  ];
  for (const [query, question, answer] of cases) {
    const { find, uid } = pair(question, answer);
    const { memories, evidence } = await find(query);
    const turn = memories.find(m => m.id === uid);
    assert.ok(turn, query);
    assert.deepEqual(turn.recallHint, { kind: "context", terms: [], via: "preceding" });
    assert.notEqual(evidence.level, "SUFFICIENT");
    assert.equal(e.readMemory(uid).body, question);
    assert.equal(e.readMemory(uid).access_count, 0);
    assert.ok(!(await find(query, { assist: false })).memories.some(m => m.recallHint));
    assert.ok(!(await find(query, { literal: true })).memories.some(m => m.recallHint));
  }
});

test("a follow-up choice outranks the earlier question and keeps its own author", async t => {
  const { pair } = dialogue(t);
  for (const [query, question, answer, reply] of [
    ["What kind of shoes should I buy?", "What can you do to prevent blisters?", "Shoes with thick padding protect against blisters.", "I will pick the red ones."],
    ["我想换副耳机，给我推荐一下。", "有没有主动降噪的办法？", "主动降噪耳机可以减少噪音。", "那我选第二个。"],
  ]) {
    const { uid, project, find } = pair(question, answer, { reply });
    const { memories } = await find(query);
    assert.ok(!memories.some(m => m.id === uid && m.recallHint));
    const chosen = memories.find(m => m.id === project + "-reply");
    assert.equal(chosen.recallHint.via, "following");
    assert.equal(chosen.recallHint.kind, "context");
  }
});

test("a stray word, hypothetical, summary or someone else's question is not a new personal lead", async t => {
  const { pair } = dialogue(t);
  const hotel = "What hotel would suit me?";
  const answer = "A hotel with blackout curtains can help with insomnia.";
  const cases = [
    [hotel, "How do I make winter holidays more interesting?", "A hotel near the railway is convenient."],
    [hotel, "Why do some people think summer is better than winter?", "The hotel has a summer pool."],
    [hotel, "What can you recommend for my colleague who has insomnia?", answer],
    [hotel, "What if I prefer blackout curtains?", answer],
    [hotel, "Can you translate a paragraph about blackout curtains?", answer],
    [hotel, "**用户问题**：OK\n\n**回应摘要**：What causes insomnia?", answer, { source: "auto-ingest" }],
    [hotel, "Why are blackout curtains helpful?", "Two hotel options offer blackout curtains."],
    ["我想换副耳机，给我推荐一下。", "有没有什么好的建议？", "好的建议是换一副耳机。"],
    ["我想换副耳机，给我推荐一下。", "我同事需要主动降噪吗？", "耳机的主动降噪通过采集外部声音实现。"],
  ];
  for (const [query, question, response, user] of cases) {
    const { uid, find } = pair(question, response, { user });
    const { memories } = await find(query);
    assert.ok(!memories.some(m => m.id === uid && m.recallHint), question);
  }
});

test("a specific word in an answer cannot bridge an invalid or hidden user turn", async t => {
  const { pair } = dialogue(t);
  const question = "How do I prevent blisters on steep trails?";
  const response = "Blisters are common during mountaineering.";
  for (const options of [
    { gap: 301 }, { gap: 0 }, { between: true }, { user: { project: "other" } },
    { user: { session_id: "another" } }, { response: { session_id: "another" } },
    { user: { verification_state: "doubted" } }, { response: { verification_state: "doubted" } },
    { user: { valid_until: Math.floor(Date.now() / 1000) - 10 } },
  ]) {
    const { uid, find } = pair(question, response, options);
    const { memories } = await find("Can you suggest shoes for mountaineering?");
    assert.ok(!memories.some(m => m.id === uid && m.recallHint), JSON.stringify(options));
  }
});

test("secondary reply words share the existing six-answer limit", async t => {
  const { pair, lookup } = dialogue(t);
  for (let i = 0; i < 12; i++) {
    pair("How do I prevent blisters on steep trails? (" + i + ")", "Blisters are common during mountaineering. Example " + i);
  }
  const { memories } = await lookup("Can you suggest shoes for mountaineering?", { limit: 24 });
  const hints = memories.filter(m => m.recallHint?.via === "preceding");
  assert.ok(hints.length > 0 && hints.length <= 3);
  assert.ok(hints.every(m => m.recallHint.kind === "context"));
});
