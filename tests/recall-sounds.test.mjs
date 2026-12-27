import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { LanxiEngine } from "../lib/engine.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";
import { mayHaveName } from "../lib/recall-phonetic.mjs";

const available = fs.existsSync(new URL("../lib/recall-sounds.txt", import.meta.url));
const whenIncluded = available ? test : test.skip;
const query = "What did Chen Rui say about the museum?";
const body = "陈瑞在博物馆看到了古代瓷器。";
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-sounds-"));
  const engine = new LanxiEngine(dir);
  t.after(() => { engine.close(); fs.rmSync(dir, {recursive:true,force:true}); });
  const add = (id, text = body, opts = {}) => engine.writeMemory({
    id, content: text, title: "记录 "+id, role: "user", layer: "episodic", detectConflicts:false, ...opts,
  });
  const search = (opt = {}) => runRecallTool(engine, {query, phoneticNames:true, includeEvidence:true, ...opt});
  return { engine,add,search,dir };
}

whenIncluded("A sound is a weak, checkable suggestion and cannot change reinforcement", async t => {
  const {engine,add,search} = setup(t);
  add("local", "前置内容。\n".repeat(520) + body);
  add("unrelated","李明和同学去了博物馆。");
  for (const opt of [{}, {detailLevel:"l0"}, {detailLevel:"l2"}, {maxChars:512}, {debug:true}]) {
    const r = await search(opt);
    if (opt.maxChars) assert.ok(JSON.stringify(r).length <= opt.maxChars);
    assert.equal(r.evidence.level, "WEAK");
    assert.match(r.evidence.reason,/同音/);
    assert.deepEqual(r.memories.map(m=>m.id),["local"]);
    const row=r.memories[0];
    assert.equal(row.recallHint.via,"phonetic");
    assert.equal(row.recallHint.caution,"homophone");
    assert.equal(row.recallHint.kind,"translation");
    assert.ok(row.recallHint.partial);
    if (row.recallHint.terms) assert.ok(row.recallHint.terms.every(x=>body.includes(x)));
    if (!opt.maxChars) {
      assert.deepEqual(row.matchedChannels,["assist"]);
      assert.ok(row.preview.includes("博物馆"));
    }
  }
  const saved=engine.db.prepare("SELECT access_count, aliases_json FROM nodes WHERE id='local'").get();
  assert.equal(saved.access_count,0);
  assert.deepEqual(JSON.parse(saved.aliases_json),[]);
});

whenIncluded("Homophones stay unresolved, with aliases and project filters taking precedence",async t=>{
  const {add,search} = setup(t);
  add("one",body,{project:"Red"});
  add("two","陈睿说博物馆正在施工。",{project:"Blue"});
  assert.deepEqual((await search()).memories,[]);
  assert.deepEqual((await search({project:"Red",strictProject:true})).memories.map(r=>r.id),["one"]);
  assert.deepEqual((await search({project:"Green",strictProject:true})).memories,[]);
  add("alias","陈瑞给我发了一封信。",{aliases:["Chen Rui"]});
  const r=await search();
  assert.equal(r.memories[0].id,"alias");
  assert.ok(!r.memories.some(m=>m.recallHint?.via==="phonetic"));
});

whenIncluded("No cross-scope rescue for hidden, quarantined, obsolete or doubted records", async t=>{
  const {add,engine,search}=setup(t);
  const past=Math.floor(Date.now()/1000)-1200;
  engine.updateSettings({quarantinedSessions:["no"]});
  add("muted","一。"+body,{session_id:"no"});
  add("doubted","二。"+body,{verification_state:"doubted"});
  add("secret","三。"+body,{tags:["intimate"]});
  add("hidden","四。"+body,{layer:"intimate"});
  add("gone","五。"+body);
  add("future","六。"+body);
  add("archived","七。"+body);
  assert.equal(engine.db.prepare("SELECT count(*) AS n FROM nodes").get().n,7);
  engine.db.prepare("UPDATE nodes SET valid_from=?,valid_until=? WHERE id='gone'").run(past-100,past);
  engine.db.prepare("UPDATE nodes SET valid_from=? WHERE id='future'").run(past+3600);
  engine.db.prepare("UPDATE nodes SET lifecycle_state='archived' WHERE id='archived'").run();
  assert.deepEqual((await search()).memories,[]);
  assert.deepEqual((await search({asOf:past-20})).memories.map(r=>r.id),["gone"]);
  assert.deepEqual((await search({layers:["goals"]})).memories,[]);
});

whenIncluded("Literal, alternatives, explicit opt-out, independent external matches and direct records stay primary", async t=>{
  const {add,search,engine}=setup(t);
  add("han");
  for(const opt of [{literal:true},{assist:false},{alternatives:["building"]}]) {
    assert.deepEqual((await search(opt)).memories,[]);
  }
  const answer=await engine.recallHybrid({query, phoneticNames:true, touch:false, externalHits:[{id:"from-doc",score:1}]});
  assert.deepEqual(answer,[]);
  add("direct","Chen Rui confirmed the museum schedule.");
  const result=await search();
  assert.equal(result.memories[0].id,"direct");
  assert.ok(!result.memories.some(m=>m.recallHint?.via==="phonetic"));
  assert.equal(engine.readMemory("han").access_count,0);
  assert.equal(engine.readMemory("direct").access_count,1);
});

whenIncluded("Chinese word boundaries and changes of speaker prevent accidental matches",async t=>{
  const {add,search}=setup(t);
  add("clock","黎明时分我们离开了酒店。");
  add("person","李明杰在酒店办了入住手续。");
  add("other","陈瑞说准备开会。陈瑞留下通知。周明说博物馆今天开门。");
  add("people","陈瑞：要去超市。\n周明：博物馆今天开门。");
  assert.deepEqual((await search({query:"What did Li Ming say about the hotel?"})).memories,[]);
  assert.deepEqual((await search()).memories,[]);
  add("speaker","陈瑞：去过。博物馆的展品很有意思。");
  assert.deepEqual((await search()).memories.map(m=>m.id),["speaker"]);
});

whenIncluded("Same-name distractors cannot consume a second pool or bypass the topic", async t=>{
  const {engine,add,search}=setup(t);
  for(let i=0;i<48;i++) add("false"+i,"王雨说机场今天开放。第"+i+"次记录。");
  add("true","王明说机场只有一个航站楼。");
  const prepare=engine.db.prepare, count=[];
  engine.db.prepare=function(sql) {
    const stmt=prepare.call(this,sql);
    if (/nodes_fts MATCH \?/.test(sql) && sql.includes("n.layer <> 'intimate'")) {
      const all=stmt.all;
      stmt.all=function(...args){
        const rows=all.apply(this,args);
        count.push(rows.length);
        assert.ok(args.at(-1)<=32);
        assert.ok(!/[a-z]/.test(args[0].replace(/"[^"]*"/g,"")));
        return rows;
      };
    }
    return stmt;
  };
  try {
    const out=await search({query:"What did Wang Ming say about the airport?"});
    assert.deepEqual(out.memories.map(m=>m.id),["true"]);
    assert.ok(count.length>0 && count.length<=3 && count.reduce((a,b)=>a+b) <=32);
  } finally {engine.db.prepare=prepare;}
});

test("Missing, oversized and invalid data disable only the optional lookup",async t=>{
  const {dir} = setup(t);
  const root=path.join(dir,"without");
  fs.cpSync(new URL("../lib/",import.meta.url),root,{recursive:true});
  const filename=path.join(root,"recall-sounds.txt");
  fs.rmSync(filename,{force:true});
  for(const [index,data] of [null,"a\t安\n","x".repeat(32769)].entries()) {
    if (data!==null) fs.writeFileSync(filename,data);
    const m=await import(pathToFileURL(path.join(root,"recall-phonetic.mjs")).href+"?case="+index);
    const unexpected=()=>assert.fail("should not plan or query with an invalid table");
    assert.deepEqual(m.phoneticHints(query,unexpected,unexpected,unexpected),[]);
  }
});

test("The optional sound path stays out of code, amounts, personal requests and unrelated CJK",()=>{
  for (const s of ["What did Ma Jun say about file.txt?", "What did Ma Jun say about --foo?",
    "What did Chen Rui say about my camera?", "How did Chen Rui buy twenty cameras?",
    "How did Chen Rui buy 2 cameras?", "What did Chen Rui NOT buy?", "王小明的爱好是什么",
    "What did Chen Rui delete?", "What did Chen Rui see? Where?", "What did Ma Jun say?"+"x".repeat(181)]) {
    assert.equal(mayHaveName(s),false,s);
  }
  assert.equal(mayHaveName(query),true);
});
whenIncluded("Phonetic names require a real boolean opt-in on each request, including cached repeats", async t => {
  const { engine, add } = setup(t);
  add("local");
  const requests = new Map();
  const cache = { getVersion: () => 1, get: k => requests.get(k), set: (k,v) => requests.set(k,v) };
  const run = opts => runRecallTool(engine, { query, includeEvidence:true, ...opts }, cache);
  for (const enabled of [undefined, true, false, true, undefined]) {
    const out = await run(enabled == null ? {} : { phoneticNames:enabled });
    assert.deepEqual(out.memories.map(m => m.id), enabled ? ["local"] : []);
    if (enabled) assert.equal(out.evidence.level, "WEAK");
  }
  assert.equal(requests.size, 2);
  const direct = opts => engine.recallHybrid({ query, touch:false, ...opts });
  assert.deepEqual(await direct({}), []);
  const [row] = await direct({phoneticNames:true});
  assert.equal(row.recallHint?.caution, "homophone");
  for (const value of [null, 1, "false", "true", {}]) {
    await assert.rejects(run({phoneticNames:value}), /phoneticNames/);
    await assert.rejects(direct({phoneticNames:value}), /phoneticNames/);
  }
});
