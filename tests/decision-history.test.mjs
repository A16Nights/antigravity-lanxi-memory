import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LanxiEngine } from "../lib/engine.mjs";
import { captureShortDecision } from "../lib/user-trail.mjs";
import { decisionSignal } from "../lib/decision-signals.mjs";
import { countPendingEpisodic } from "../lib/organizer.mjs";
import { createDshAutoIngestor } from "../dsh/auto-ingest.js";

function run(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"lanxi-events-"));
  const now=Date.now;
  let ts=1700000000;
  Date.now=()=>ts*1000;
  const e=new LanxiEngine(root);
  t.after(()=>{Date.now=now;e.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:4})});
  const save=(id,body,more={})=>{
    ts++;
    return e.writeMemory({id,content:body,title:"日志存储",project:"晴空",layer:"knowledge",detectConflicts:false,...more});
  };
  const user=(id,text,more={})=>save(id,"**用户记录**："+text,{
    source:"auto-ingest",session_id:"one",source_ref:"one",role:"user",layer:"episodic",...more});
  return {e,save,user,advance:v=>ts+=v,at:()=>ts};
}

test("explicit change, deferral, denial, quoted speaker and references are not interchangeable",()=>{
  for(const [text,want] of [
    ["改用蓝色。","revision"],["拍板了，就用第二版。","choice"],["就选第二个。","reference"],
    ["这次先用蓝色。","tentative"],["I changed my mind. I prefer paper.","revision"],
    ["Cancel my last order.","withdrawal"],["Sounds good.","leaning"],
    ["I haven't decided.","hold"],["先别买。","hold"],["新的听起来不错。","leaning"],
    ["I prefer light mode.","preference"],["我不再喜欢这个版本。","rejection"],
    ["Things have changed.","update"],["The second one.","reference"],
  ])assert.equal(decisionSignal(text),want,text);
  for(const text of ["我没说改用新版本。","帮我选一个。","我用不了。","I haven't switched to that.",
      "客户改用红色。","同事说他改主意了。","要不要就用本地的？","如果改成红色呢","是否要切换到 B",
      "I think I might have changed my mind.","They said I chose this.","Use this example: I prefer dogs.",
      "谢谢","okay","yes","no","以后再看。","I previously switched to blue."])assert.equal(decisionSignal(text),null,text);
});

test("same text returning after an intervening choice keeps distinct steps, ordinary repeats still deduplicate",t=>{
  const {e,user,save}=run(t);
  for(const [n,options]of [["ref",i=>({source_ref:"ref#"+i,session_id:"ref"})],["plain",()=>({})]]){
    const a=user(n+"a","配色我选蓝色。",options(0));
    assert.equal(user(n+"retry","配色我选蓝色。",options(0)).id,a.id);
    const b=user(n+"b","配色改用红色。",options(1));
    const c=user(n+"c","配色我选蓝色。",options(2));
    assert.notEqual(a.id,c.id);
    assert.deepEqual(e.readMemory(a.id,{trace:"decision"}).events.map(x=>x.id),[a.id,b.id,c.id]);
    assert.equal(user(n+"again","配色我选蓝色。",options(2)).id,c.id);
  }
  save("one","普通的相同知识。");
  assert.equal(save("two","普通的相同知识。").id,"one");
  assert.equal(user("u1","长篇讨论，与决定无关。").id,user("u2","长篇讨论，与决定无关。").id);
});

test("do not automatically close active intervals on proposals, reports, untrusted notes and other projects",t=>{
  const {save,e}=run(t);
  const prefix="数据库的审计日志存储使用 JSON 格式，保留全部元数据字段，";
  save("old",prefix+"和备份同步。");
  for(const [i,s] of ["考虑改用 CSV。","不要改用 CSV。","曾经改用 CSV。","改用 CSV 只是讨论。",
      "如果改用 CSV 会怎样？","测试环境改用 CSV，生产环境不变。","只限这次改用 CSV。","同事说改用 CSV。"].entries()) {
    const id="q"+i;
    save(id,prefix+s,{detectConflicts:true});
    assert.equal(e.sqliteStore.getNodeById("old").superseded_by,null);
    assert.ok(e.readMemory(id).alerts.some(a=>a.includes("替换措辞")));
    assert.ok(e.readMemory(id,{trace:"sources"}).versions[0].replacementReview);
  }
  save("other",prefix+"现已改用 CSV。",{detectConflicts:true,project:""});
  save("doubt",prefix+"正式改用 CSV。",{detectConflicts:true,verification_state:"doubted"});
  assert.equal(e.sqliteStore.getNodeById("old").superseded_by,null);
  save("manual",prefix+"这次改用 CSV。",{supersedes:["old"]});
  assert.equal(e.sqliteStore.getNodeById("old").superseded_by,"manual");
});

test("automatic confirmed wording survives names enclosed in inline code",t=>{
  const {save,e}=run(t);
  const prefix="数据库的审计日志存储服务，需保留完整的字段信息，";
  save("old",prefix+"目前使用 JSON。");
  save("next",prefix+"现在改用 `CSV`。",{detectConflicts:true});
  assert.equal(e.sqliteStore.getNodeById("old").superseded_by,"next");
});

test("discard obvious millisecond dates early with no partial node, including updates",t=>{
  const {e,save,at}=run(t);
  for(const key of ["valid_from","valid_until"]) {
    assert.throws(()=>save("bad","新记忆。",{[key]:Date.now()}),/Unix 秒/);
    assert.equal(e.readMemory("bad"),null);
  }
  save("good","正常的时间。",{valid_from:at()-0.125});
  assert.throws(()=>e.updateMemory("good",{valid_until:Date.now()}),/Unix 秒/);
  assert.equal(e.readMemory("good").valid_until,null);
  assert.throws(()=>e.recall({query:"正常",asOf:"yesterday"}),/asOf/);
});

test("clear obsolete edges in the same transaction and preserve unrelated links on disk",t=>{
  const {e,user,save}=run(t);
  user("u","我选青色。");
  user("v","我选菱形。");
  save("z","一条独立链接。");
  const root=e.consolidateCluster({sourceIds:["u","v"],title:"配色",summary:"选择青色菱形。"});
  assert.equal(root.project,"晴空");
  e.linkMemories(root.id,"z","related_to");
  const before=fs.readFileSync(root.file_path,"utf8");
  e.db.exec("CREATE TRIGGER test_fail BEFORE UPDATE ON nodes BEGIN SELECT RAISE(ABORT,'simulated'); END;");
  assert.throws(()=>e.updateMemory(root.id,{derived_from:[]}),/simulated/);
  assert.equal(fs.readFileSync(root.file_path,"utf8"),before);
  e.db.exec("DROP TRIGGER test_fail");
  const sources=()=>e.readMemory(root.id,{trace:"sources"}).sources.map(x=>x.id);
  assert.deepEqual(sources(),["u","v"]);
  e.updateMemory(root.id,{derived_from:["v"]});
  e.rebuildIndex();
  assert.deepEqual(sources(),["v"]);
  e.updateMemory(root.id,{derived_from:[]});
  e.rebuildIndex();
  const final=e.readMemory(root.id);
  assert.deepEqual(final.outgoing.map(x=>x.relation),["related_to"]);
  assert.deepEqual(sources(),[]);
  assert.doesNotMatch(fs.readFileSync(final.file_path,"utf8"),/derived_marks|derived_from/);
});

test("mixed-source consolidation cannot invent a common project",t=>{
  const {user,e}=run(t);
  user("u","我选青色。");user("v","我选菱形。",{project:"多云"});
  const root=e.consolidateCluster({sourceIds:["u","v"],summary:"汇总讨论。"});
  assert.equal(root.project,null);
  const trace=e.readMemory(root.id,{trace:"sources"});
  assert.equal(trace.sources.length,0);
  assert.ok(trace.warnings.includes("incomplete"));
});

test("short decisions require opt-in, recent user context, proper session and ordinary ingestion guards",t=>{
  const {e,advance}=run(t);
  const d=createDshAutoIngestor(e,{spawnWorkers:false});
  const send=(userText,sessionId="chat",assistantText="助手提出第三个。")=>{
    advance(1);return d.ingestTurn({sessionId,userText,assistantText}).ingested;
  };
  const question="能否帮我比较一下蓝色和黑色两款背包？";
  assert.ok(send(question));
  assert.equal(send("就选第二个。"),false);
  e.updateSettings({captureShortDecisions:true,ingestIgnoreTemplates:["忽略蓝色"],intimatePatterns:["定制色"],intimateFeatureEnabled:false});
  assert.equal(send("就选第二个。","other"),false);
  assert.equal(send("就选第二个。","default"),false);
  assert.ok(send("就选第二个。"));
  assert.equal(send("就选第二个。"),false);
  assert.ok(send("改用蓝色。"));
  assert.ok(send("就选第二个。"));
  for(const s of ["我选忽略蓝色","我选定制色","我选123456","谢谢","OK","改回去吗？"])assert.equal(send(s),false,s);
  const rows=e.db.prepare("SELECT * FROM nodes ORDER BY created_at").all();
  assert.equal(rows.length,4);
  assert.equal(countPendingEpisodic(e),1);
  assert.ok(rows.slice(1).every(x=>x.tags_json.includes("short-decision")&&!x.body.includes("助手")));
  const trace=e.readMemory(rows[0].id,{trace:"decision"});
  assert.equal(trace.events.length,3);
  assert.equal(trace.events[0].priorTurn.id,rows[0].id);
  assert.equal(trace.events[1].priorTurn,undefined);
  advance(1801);
  assert.equal(send("选第一个。"),false);
  e.updateSettings({autoIngest:false});
  assert.equal(send("还请帮我看看这两个包的实际容量。"),false);
});

test("denying a change, undoing it and affirmatively changing the choice remain distinct",()=>{
  for(const [text,expected] of [
    ["不要再改用黑色。","rejection"],["我不选第一个，改选第三个。","revision"],
    ["别撤回。",null],["我觉得不合适。",null],["他推荐我选蓝色。",null],
    ["撤销切换到本地的决定。","withdrawal"],["我想改用蓝色。","tentative"],
    ["I don't want to switch back to the original.","rejection"],
    ["I don't want to cancel it.",null],["I changed my mind, don't do it.","withdrawal"],
    ["Let's keep the original.","reference"],["以后都用中文。","choice"],
  ])assert.equal(decisionSignal(text),expected,text);
});

test("changes in a different deployment environment cannot retire the original rule",t=>{
  const {e,save}=run(t);
  const prefix="云平台审计服务数据库的每小时自动备份和异地存储策略，";
  save("original",prefix+"生产环境使用本地文件。");
  for(const [n,scope] of ["预生产环境","测试环境","开发环境","","测试环境和生产环境"].entries()){
    save("other"+n,prefix+scope+"改用对象存储。",{detectConflicts:true});
    assert.equal(e.sqliteStore.getNodeById("original").superseded_by,null);
  }
  save("next",prefix+"线上环境改用对象存储。",{detectConflicts:true});
  assert.equal(e.sqliteStore.getNodeById("original").superseded_by,"next");
});

test("a repeated preference after a reversal survives retries within the session",t=>{
  const {e,user}=run(t);
  user("a","我比较喜欢早上的航班。");
  user("b","我改主意了，选晚班机。");
  assert.equal(user("c","我比较喜欢早上的航班。").id,"c");
  assert.equal(user("retry","我比较喜欢早上的航班。").id,"c");
  assert.deepEqual(e.readMemory("b",{trace:"decision"}).events.map(x=>x.id),["a","b","c"]);
});

test("storage accepts legacy numeric seconds but rejects accidental coercion",t=>{
  const {e,save,at}=run(t);
  const ts=at();
  save("good","正常日期。",{valid_from:String(ts)});
  assert.equal(e.readMemory("good").valid_from,ts);
  for (const value of [false,[],[ts],{},"  ","2026-04-01",new Date(2)]) {
    assert.throws(()=>save("bad","不合法的时间。",{valid_from:value}),/Unix 秒/);
    assert.throws(()=>e.updateMemory("good",{valid_until:value}),/Unix 秒/);
    assert.equal(e.readMemory("bad"),null);
  }
});

test("interleaved conversations do not hide the next response or collapse a return to A",t=>{
  const {e,user}=run(t);
  e.updateSettings({autoIngest:true,captureShortDecisions:true});
  user("a","配色我选蓝色。");
  user("b","配色改用红色。");
  for(let i=0;i<103;i++) user("foreign"+i,"另一个窗口我选款式 "+i+"。",{session_id:"parallel"});
  const short=()=>captureShortDecision(e,e.config,"one","晴空","我选蓝色。","好的。");
  assert.equal(short(),true);
  assert.equal(user("c","配色我选蓝色。").id,"c");
  assert.equal(user("retry","配色我选蓝色。").id,"c");
  for(const id of ["a","c"]){
    const trace=e.readMemory(id,{trace:"decision"});
    assert.deepEqual(trace.events.map(r=>r.id),["a","b","c"]);
    assert.deepEqual(trace.warnings,[]);
  }
  const trail=e.readMemory("a",{neighborWindow:2,userTrail:"after"}).context;
  assert.deepEqual(trail.after.map(r=>r.id),["b","c"]);
  user("other","现在我选深色。",{project:"其他"});
  assert.equal(short(),false);
  assert.deepEqual(e.readMemory("a",{trace:"decision"}).events.map(r=>r.id),["a","b","c"]);
});

test("bounded per-session scan keeps inaccessible positions, with a fallback for newer read-only vaults",t=>{
  const {e,user,save}=run(t);
  user("a","配色我选蓝色。");
  user("b","配色改用红色。");
  for(let i=0;i<100;i++)save("note"+i,"同会话的记录 "+i+"。",{session_id:"one"});
  user("z","配色改用绿色。");
  const result=e.readMemory("a",{trace:"decision"});
  assert.deepEqual(result.events.map(r=>r.id),["a","b"]);
  assert.ok(result.warnings.includes("scan_limit"));
  e.db.exec("DROP INDEX idx_nodes_session_time; PRAGMA user_version=99;");
  e.close();
  const readOnly=new LanxiEngine(e.dataDir);
  try {
    assert.equal(readOnly.db.prepare("PRAGMA query_only").get().query_only,1);
    assert.deepEqual(readOnly.readMemory("a",{trace:"decision"}),result);
    assert.equal(readOnly.db.prepare("SELECT name FROM sqlite_master WHERE name='idx_nodes_session_time'").get(),undefined);
  } finally {readOnly.close();}
});
