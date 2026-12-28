import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LanxiEngine } from "../lib/engine.mjs";
import { runRecallTool } from "../lib/recall-tool.mjs";
import { createLanxiToolDefs } from "../dsh/tools.js";

function lab(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"lanxi-evidence-"));
  const clock=Date.now;
  const origin=1700000000;
  let now=origin;
  Date.now=()=>now*1000;
  const e=new LanxiEngine(dir);
  t.after(()=>{Date.now=clock;e.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});});
  const put=(id,content,opts={})=>{now+=1;return e.writeMemory({id,content,project:"Wind",layer:"knowledge",detectConflicts:false,...opts})};
  const say=(id,text,opts={})=>put(id,"**用户问题**："+text+"\n\n**回应摘要**：助手改用白色外壳，不能当作用户原话。",{
    session_id:"s",layer:"episodic",source:"auto-ingest",role:"user",source_ref:"s#"+String(now-origin),...opts});
  const read=(id,opts={})=>e.readMemory(id,{trace:"decision",...opts});
  const sources=(id,opts={})=>e.readMemory(id,{trace:"sources",...opts});
  return {e,say,put,read,sources,ts:()=>now,advance:v=>now+=v};
}
const ids=xs=>xs.map(x=>x.id);

test("decision traces show only user's own passage, exact range and hash including supplementary characters",t=>{
  const {e,say,read,put}=lab(t);
  say("question","我想看看不同外壳的优缺点。");
  say("first","🌊 外壳我选白色。");
  put("talk","我改主意了，外壳改成棕色。",{role:"assistant",session_id:"s",layer:"episodic"});
  say("idea","外壳能不能改成淡蓝色？");
  say("changed","我改主意了，外壳改成黑色。");
  say("hold","先别下单，等我再想想。");
  const result=read("question");
  assert.deepEqual(ids(result.events),["first","changed","hold"]);
  assert.deepEqual(result.events.map(x=>x.signal),["choice","revision","hold"]);
  assert.equal(result.lastSignalId,"hold");
  for (const event of result.events) {
    assert.equal(event.excerpt,e.readMemory(event.id,{range:event.range,ifHash:event.contentHash}).body);
    assert.equal(event.origin,"user-part");
  }
  const before=e.db.prepare("SELECT total_changes() AS n").get().n;
  const plain=e.readMemory("question");
  assert.ok(plain.body.includes("助手"));
  assert.equal(plain.trace,undefined);
  assert.equal(e.readMemory("first",{neighborWindow:2,userTrail:"after"}).context.after[0].id,"idea");
  assert.doesNotMatch(JSON.stringify(result),/助手|棕色|file_path|回应摘要|s#|session_id/);
  assert.equal(e.db.prepare("SELECT total_changes() AS n").get().n,before);
});

test("project topics cross sessions with a literal user hit, never cross projects or infer a default session",t=>{
  const {say,read,put}=lab(t);
  say("first","外壳我选蓝色。");
  say("later","外壳改成轻薄款。",{session_id:"t",source_ref:"t#20"});
  say("other","外壳改用塑料。",{project:"Other"});
  say("assistantOnly","我改主意了，杯盖改成红色。",{session_id:"u"});
  assert.deepEqual(ids(read("first").events),["first"]);
  const result=read("first",{topics:["外壳"]});
  assert.deepEqual(ids(result.events),["first","later"]);
  assert.equal(result.events[1].step,20);
  assert.equal(result.scope,"project");
  put("blank","无会话中心。",{project:""});
  assert.ok(read("blank",{topics:["外壳"]}).warnings.includes("no_session"));
  say("unset","外壳我选钢制。",{project:"",session_id:"t"});
  say("another","外壳我选黄色。",{project:"",session_id:"w"});
  assert.deepEqual(ids(read("unset",{topics:["外壳"]}).events),["unset"]);
  assert.throws(()=>read("unset",{topics:["外壳"],expandTopic:true}),/项目/);
});

test("optional shared word leads are distinct from exact events",t=>{
  const {say,read}=lab(t);
  say("first","I prefer morning workouts.");
  say("later","I changed my mind. I prefer evening workouts.",{session_id:"two"});
  say("unrelated","I changed my mind. I prefer tea.",{session_id:"two"});
  say("sibling","I changed my mind about boxing workouts.",{session_id:"two"});
  say("stranger","I changed my mind. I prefer weekend workouts.",{project:"Other"});
  const direct=read("first",{topics:["morning workouts"]});
  const wide=read("first",{topics:["morning workouts"],expandTopic:true});
  assert.equal(direct.possibleChanges,undefined);
  assert.deepEqual(ids(direct.events),["first"]);
  assert.deepEqual(wide.events,direct.events);
  assert.equal(wide.lastSignalId,"first");
  assert.deepEqual(ids(wide.possibleChanges),["later"]);
  assert.ok(wide.warnings.includes("unlinked"));
  assert.deepEqual(ids(read("first",{topics:["morning workouts","evening workouts"]}).events),["first","later"]);
});

test("topic expansion retains a compound value and excludes a sibling subject",t=>{
  const {say,read}=lab(t);
  say("old","I prefer outdoor training.");
  say("a","I changed my mind about winter training.",{session_id:"two"});
  say("b","I changed my mind. I prefer cross-training.",{session_id:"three"});
  const result=read("old",{topics:["outdoor training"],expandTopic:true});
  assert.deepEqual(ids(result.events),["old"]);
  assert.deepEqual(ids(result.possibleChanges),["b"]);
  assert.ok(result.warnings.includes("unlinked"));
});

test("asOf is a half-open interval, current scheduled predecessor remains useful until the deadline",t=>{
  const {e,say,read,sources,ts,advance}=lab(t);
  say("first","外壳我选白色。");
  say("center","帮我看看磨损情况。");
  const start=ts()+50;
  say("next","外壳改为黑色。",{valid_from:start,supersedes:["first"]});
  assert.deepEqual(ids(e.readMemory("first",{neighborWindow:1,userTrail:"after"}).context.after),["center"]);
  assert.deepEqual(ids(read("center").events),["first"]);
  assert.deepEqual(sources("first").validIds,["first"]);
  assert.equal(sources("first").versions[1].state,"scheduled");
  assert.equal(sources("first").versions[1].excerpt,undefined);
  assert.deepEqual(ids(read("center",{asOf:start-0.001}).events),["first"]);
  assert.deepEqual(ids(read("center",{asOf:start}).events),["next"]);
  advance(51);
  assert.deepEqual(sources("first").validIds,["next"]);
  assert.deepEqual(sources("next").versions.map(x=>x.state),["ended","valid"]);
  e.rebuildIndex();
  assert.deepEqual(sources("next").validIds,["next"]);
  assert.deepEqual(sources("next").links,[{from:"next",to:"first",relation:"supersedes"}]);
});

test("no title, content, unsafe source hash or step disclosure after edits, archival, expiry and quarantine",t=>{
  const {e,say,read,sources,put,ts,advance}=lab(t);
  say("original","我选旧版本。");
  const at=ts();
  advance(2);
  e.updateMemory("original",{content:"**用户记录**：我改用新版本。"});
  assert.deepEqual(read("original",{asOf:at}).events,[]);
  const past=sources("original",{asOf:at});
  assert.equal(past.versions[0].contentHash,undefined);
  assert.equal(past.versions[0].step,undefined);
  assert.ok(past.warnings.includes("changed_later"));
  say("protected","我选敏感款。",{extra:{intimate:true}});
  say("quarantined","我选隔离款。",{session_id:"hidden"});
  say("expired","我选已过期方案。",{valid_until:ts()+2});
  say("archived","我选已归档方案。");
  e.forgetMemory("archived");
  put("summary","资料汇总。",{derived_from:["protected","quarantined","archived","expired","absent"]});
  e.updateSettings({quarantinedSessions:["hidden"],intimateGuardEnabled:false});
  const r=sources("summary");
  assert.deepEqual(ids(r.sources),["expired"]);
  assert.ok(r.warnings.includes("source_not_valid")&&r.warnings.includes("incomplete"));
  assert.doesNotMatch(JSON.stringify(r),/protected|quarantined|archived|absent|hidden|已过期/);
  assert.equal(sources("protected").unavailable,true);
  assert.equal(read("quarantined").unavailable,true);
});

test("no fallback for ambiguity, tampered envelopes, copied dialogue, filtered, doubted or oversized text",t=>{
  const {say,put,read,e}=lab(t);
  say("first","能看看选项吗？");
  say("doubt","我选有瑕疵的。",{verification_state:"doubted"});
  say("quote","朋友说他改用奶油色。");
  say("bad","Assistant: I choose a different model.");
  say("clipped","我选红色。"+"甲".repeat(233)+"其实我改主意了。");
  say("template","我选了忽略的笔记。");
  say("masked","我选 Bearer ABCDEFGHIJKLMNOP 这个。");
  put("odd","**用户问题**：我选第三款。",{role:"user",source:"auto-ingest",session_id:"s",layer:"episodic"});
  e.updateSettings({ingestIgnoreTemplates:["忽略的笔记"]});
  assert.deepEqual(read("first").events,[]);
});

test("time ties remain unresolved, histories and local scans are bounded",t=>{
  const {say,read,e}=lab(t);
  say("question","如何选配色？");
  say("a","我选配色方案 A。");
  say("b","配色改用方案 B。");
  e.db.exec("UPDATE nodes SET created_at=(SELECT created_at FROM nodes WHERE id='a') WHERE id='b'");
  const r=read("question");
  assert.ok(r.warnings.includes("simultaneous"));assert.equal(r.lastSignalId,undefined);
  for(let i=0;i<15;i++)say("r"+i,"我选配色方案 "+i+"。");
  const local=read("question");
  assert.ok(local.warnings.includes("window_limit"));
  assert.equal(local.events.length,4);
  const wide=read("question",{topics:["配色"]});
  assert.equal(wide.events.length,4);
  assert.ok(wide.events.some(x=>x.id==="b"));
  assert.ok(wide.events.some(x=>x.id==="r14"));
});

test("changed sources cannot masquerade as original quotations, pin survives reordering and rebuild",t=>{
  const {say,put,sources,e,advance}=lab(t);
  say("a","我选暖色。");
  say("b","我选哑光。");
  put("s","已确定表面处理。",{derived_from:["a","b"]});
  let info=sources("s");
  assert.deepEqual(info.links.map(x=>x.check),["same","same"]);
  assert.equal(info.sources[0].excerpt,"我选暖色。");
  assert.ok(!("derived_marks" in e.readMemory("s").extra));
  advance(3);
  e.updateMemory("a",{content:"**用户记录**：我改用冷色。"});
  e.updateMemory("s",{derived_from:["b","a"]});
  e.rebuildIndex();
  info=sources("s");
  assert.deepEqual(info.links.map(x=>x.check),["same","changed"]);
  assert.equal(info.sources[1].excerpt,undefined);
  assert.ok(info.warnings.includes("source_changed"));
  assert.doesNotMatch(JSON.stringify(info),/冷色/);
  e.db.exec("UPDATE nodes SET extra_json=json_remove(extra_json,'$.derived_marks') WHERE id='s'");
  assert.ok(sources("s").links.every(link=>link.check==="untracked"));
});

test("source traversal respects project, cycles, depth, shared parents and non-managed graph links",t=>{
  const {say,put,sources,e}=lab(t);
  say("a","我选灰底。");
  put("proj","跨项目节点。",{project:"West"});
  put("b","摘要一。",{derived_from:["a"]});
  put("c","摘要二。",{derived_from:["a","b"]});
  put("root","共同来源。",{derived_from:["b","c","proj"]});
  e.linkMemories("root","a","supersedes");
  const x=sources("root");
  assert.deepEqual(ids(x.versions),["root"]);
  assert.deepEqual(ids(x.sources),["b","c","a"]);
  assert.equal(x.links.filter(l=>l.to==="a").length,2);
  assert.ok(x.warnings.includes("incomplete"));
  assert.doesNotMatch(JSON.stringify(x),/proj|West/);
  put("outer","再归纳。",{derived_from:["root"]});
  assert.ok(sources("outer").warnings.includes("depth_limit"));
  e.linkMemories("b","root","derived_from");
  const changed=sources("root");
  assert.ok(changed.warnings.includes("source_changed"));
  assert.equal(changed.links.filter(l=>l.to==="a").length,1);
  // Also exercise cycle detection on a pre-upgrade graph with no pinned
  // marks. A tracked change correctly stopped at b before reaching the loop.
  e.db.exec("UPDATE nodes SET extra_json=json_remove(extra_json,'$.derived_marks')");
  assert.ok(sources("root").warnings.includes("cycle"));
});

test("asOf date mistakes and incompatible input fail closed on both read and recall paths",async t=>{
  const {e,read,say}=lab(t);
  say("first","我选咖色。");
  for(const asOf of [Date.now(),-1e12,NaN,Infinity,{},true,"2027-10-21","1700000000"]){
    assert.throws(()=>read("first",{asOf}),/asOf/);
    await assert.rejects(runRecallTool(e,{query:"咖色",asOf}),/asOf/);
  }
  for(const opts of [{asOf:0},{topics:[]},{trace:null},{trace:"raw"},{trace:"sources",topics:["咖色"]},
      {trace:"decision",range:[0,1]},{trace:"sources",ifHash:"x"},{trace:"decision",neighborWindow:1},
      {trace:"sources",userTrail:"after"},{trace:"decision",expandTopic:true},{trace:"decision",topics:["咖色"],expandTopic:"yes"}]){
    assert.throws(()=>e.readMemory("first",opts),/trace|topics|expandTopic/);
  }
  for(const topics of [null,"",[],["a"],["**"],[34],["word".repeat(18)],["one","two","three","four"]]){
    assert.throws(()=>read("first",{topics}),/topics/);
  }
  const def=createLanxiToolDefs(e,{}, {autoOpenBrowser:false}).find(x=>x.name==="cg_read");
  assert.deepEqual(def.inputSchema.properties.trace.enum,["decision","sources"]);
  assert.deepEqual(await def.execute({id:"first",trace:"decision"}),read("first"));
  assert.equal(read("gone"),null);
});

test("edits, later manual derivation and conflicting accounts remain distinct",t=>{
  const {e,put,say,read,sources}=lab(t);
  say("a","我选红色。");
  say("b","我选蓝色。");
  put("memo","备注，没有证据。");
  e.linkMemories("memo","a","derived_from");
  e.rebuildIndex();
  assert.equal(sources("memo").links[0].check,"same");
  e.updateMemory("a",{content:"**用户记录**：我改用紫色。"});
  e.rebuildIndex();
  const r=sources("memo");
  assert.equal(r.links[0].check,"changed");
  assert.equal(r.sources[0].origin,"edited");
  assert.equal(r.sources[0].excerpt,undefined);
  assert.deepEqual(read("a").events.map(x=>x.id),["b"]);
  e.linkMemories("b","a","contradicts");
  assert.deepEqual(read("b").events,[]);
  assert.equal(sources("b").versions[0].conflict,true);
  assert.equal(sources("b").versions[0].excerpt,undefined);
});

test("identical conclusions retain different evidence and are deduplicated only for matching sources",t=>{
  const {say,put,sources}=lab(t);
  say("one","我选蓝色的外壳。");
  say("two","外壳还是选蓝色。");
  const a=put("a","蓝色外壳已确认。",{derived_from:["one"]});
  const b=put("b","蓝色外壳已确认。",{derived_from:["two"]});
  assert.notEqual(a.id,b.id);
  assert.deepEqual(ids(sources(a.id).sources),["one"]);
  assert.deepEqual(ids(sources(b.id).sources),["two"]);
  assert.equal(put("again","蓝色外壳已确认。",{derived_from:["one"]}).id,a.id);
});

test("asOf, expired and historical inspection never reinforce through cg_recall, including compact reads",async t=>{
  const {e,put,ts}=lab(t);
  put("fact","时效核对 springtime 黄昏晨光");
  const count=()=>e.sqliteStore.getNodeById("fact").access_count;
  for(const opts of [{asOf:ts()},{asOf:ts(),maxChars:1500},{includeHistorical:true},{includeExpired:true}]) {
    const result=await runRecallTool(e,{query:"springtime",...opts});
    assert.deepEqual(ids(result.memories||result),["fact"]);assert.equal(count(),0);
  }
  await runRecallTool(e,{query:"springtime"});
  assert.equal(count(),1);
});

test("time gaps, overlap, future activations, circular metadata and bounded versions",t=>{
  const {e,put,sources,ts}=lab(t);
  const start=ts()+180;
  put("v0","旧季节。",{valid_until:start-2});
  for(let i=1;i<=8;i++)put("v"+i,"新季节编号 "+i,{valid_from:start+i-1,supersedes:["v"+(i-1)]});
  const gap=sources("v0",{asOf:start-1});
  assert.equal(gap.validIds.length,0);assert.ok(gap.warnings.includes("version_limit"));
  const x=sources("v8",{asOf:start+7});
  assert.deepEqual(x.validIds,["v8"]);assert.equal(x.versions.length,6);
  put("older","既有事实。");put("newer","新的事实。",{supersedes:["older"]});
  e.db.exec("UPDATE nodes SET valid_until=valid_from+60 WHERE id='older'");
  assert.ok(sources("older").warnings.includes("multiple_valid"));
  e.db.exec("UPDATE nodes SET superseded_by='older',valid_until=valid_from+60 WHERE id='newer'");
  assert.ok(sources("newer").warnings.includes("cycle"));
});

test("large source lists are bounded and time ties cannot supply an alleged preceding answer",t=>{
  const {e,say,put,sources,read}=lab(t);
  for(let i=0;i<11;i++)say("a"+i,"我选款式 "+i+"。");
  put("s","汇总。",{derived_from:Array.from({length:11},(_,i)=>"a"+i)});
  const r=sources("s");
  assert.equal(r.sources.length,8);assert.ok(r.warnings.includes("source_limit"));
  say("ref","就选第二个。");
  e.db.exec("UPDATE nodes SET created_at=(SELECT created_at FROM nodes WHERE id='ref') WHERE id='a10'");
  const item=read("ref").events.find(x=>x.id==="ref");
  assert.equal(item.signal,"reference");assert.equal(item.priorTurn,undefined);
});

test("a user record edited directly on disk cannot pose as the stored quotation after reindex",t=>{
  const {e,say,put,sources,read}=lab(t);
  say("a","我选清爽款。");
  put("summary","总结讨论。",{derived_from:["a"]});
  const first=read("a").events[0];
  assert.equal(first.recordCheck,"same");
  const full=e.readMemory("a");
  assert.ok(!("user_mark" in full.extra));
  e.rebuildIndex();
  assert.equal(read("a").events[0].recordCheck,"same");
  const old=fs.readFileSync(full.file_path,"utf8");
  fs.writeFileSync(full.file_path,old.replaceAll("清爽","厚重"),"utf8");
  assert.throws(()=>e.readMemory("a",{range:first.range,ifHash:first.contentHash}),/变|重建/);
  e.rebuildIndex();
  assert.deepEqual(read("a").events,[]);
  const info=sources("summary");
  assert.equal(info.sources[0].origin,"edited");
  assert.equal(info.sources[0].excerpt,undefined);
  assert.ok(info.warnings.includes("source_changed"));
  assert.ok(info.warnings.includes("user_edited"));
  assert.equal(info.links[0].check,"changed");
  assert.doesNotMatch(JSON.stringify(info),/清爽|厚重/);
});

test("rebuilds and metadata updates do not backfill proof of legacy statements",t=>{
  const {e,say,read}=lab(t);
  say("legacy","我更喜欢短版。");
  const {file_path}=e.readMemory("legacy");
  fs.writeFileSync(file_path,fs.readFileSync(file_path,"utf8").replace(/^user_mark:.*\r?\n/m,""),"utf8");
  e.rebuildIndex();
  e.updateMemory("legacy",{title:"补充标题",extra:{user_mark:"incorrect"}});
  e.rebuildIndex();
  assert.equal(read("legacy").events[0].recordCheck,"untracked");
});

test("prior proposal locator cannot leap across a long gap or stale attribution",t=>{
  const {e,say,read,advance}=lab(t);
  say("q","能帮我列一下选项吗？");
  advance(1801);
  say("first","就选第二个。");
  assert.equal(read("first").events[0].priorTurn,undefined);
  const file=e.readMemory("first").file_path;
  fs.writeFileSync(file,fs.readFileSync(file,"utf8").replace("s#1802","s#654"),"utf8");
  e.rebuildIndex();
  assert.equal(read("first").events.length,0);
});

test("historical applicability is distinct from a later entry, later metadata and edited user passages",async t=>{
  const {e,put,say,ts,sources,advance}=lab(t);
  const then=ts();
  put("late","Harborschedule 从一月开始执行。",{valid_from:then-5});
  const result=await runRecallTool(e,{query:"Harborschedule",asOf:then,includeEvidence:true});
  assert.equal(result.memories[0].id,"late");
  assert.ok(result.memories[0].alerts.some(x=>x.includes("补录")));
  assert.equal(result.evidence.hasAlerts,true);
  assert.deepEqual(sources("late",{asOf:then}).validIds,[]);
  assert.ok(sources("late",{asOf:then}).warnings.includes("outside_time"));
  say("record","我选 Harborschedule 的第二个时段。");
  const before=ts();
  advance(10);
  e.updateMemory("record",{content:"**用户记录**：我改用 Harborschedule 的第三个时段。"});
  for(const budget of [{detailLevel:"l0"},{detailLevel:"l2"},{maxChars:1600}]){
    const list=await runRecallTool(e,{query:"Harborschedule",asOf:before,includeEvidence:true,...budget});
    const row=list.memories.find(r=>r.id==="record");
    assert.ok(row.alerts[0].includes("查询时点后有更新"));
    assert.ok(list.evidence.hasAlerts);
  }
  const now=await runRecallTool(e,{query:"Harborschedule",includeEvidence:true});
  const edited=now.memories.find(r=>r.id==="record");
  assert.ok(edited.alerts.some(a=>a.includes("用户原话")));
  assert.notEqual(edited.recallHint?.kind,"preference");
  assert.ok(!now.memories.find(r=>r.id==="late").alerts);
});

test("a rewritten intermediate summary cannot lend its new sources to an old conclusion",t=>{
  const {e,put,say,sources,advance}=lab(t);
  say("a","我选原始款。");
  say("b","我选全新款。");
  put("mid","中间归纳。",{derived_from:["a"]});
  put("top","结论沿用归纳。",{derived_from:["mid"]});
  assert.deepEqual(ids(sources("top").sources),["mid","a"]);
  advance(1);
  e.updateMemory("mid",{derived_from:["b"]});
  e.rebuildIndex();
  const changed=sources("top");
  assert.deepEqual(ids(changed.sources),["mid"]);
  assert.equal(changed.links[0].check,"changed");
  assert.doesNotMatch(JSON.stringify(changed),/全新款/);
  assert.deepEqual(ids(sources("mid").sources),["b"]);
});

test("identical conclusions with a subset of the original sources keep their own links",t=>{
  const {say,put,sources}=lab(t);
  say("a","我选蓝色。");say("b","还是用之前的蓝色。");
  put("both","已确定蓝色。",{derived_from:["a","b"]});
  const single=put("one","已确定蓝色。",{derived_from:["a"]});
  assert.equal(single.id,"one");
  assert.deepEqual(ids(sources("one").sources),["a"]);
  assert.equal(put("retry","已确定蓝色。",{derived_from:["b","a"]}).id,"both");
});
