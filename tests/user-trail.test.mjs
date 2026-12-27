import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";
import { createLanxiToolDefs } from "../dsh/tools.js";

function lab(t) {
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),"lanxi-trace-"));
  const engine=new LanxiEngine(folder);
  t.after(()=>{engine.close();fs.rmSync(folder,{force:true,recursive:true});});
  const base=Math.floor(Date.now()/1000)-900;
  function add(id,at,content,opts={}) {
    engine.writeMemory({ id, layer:"episodic", title:"record-"+id, source:"fixture", project:"雨天",
      content, role:"user", session_id:"session-a", detectConflicts:false,...opts });
    const r=engine.db.prepare("UPDATE nodes SET created_at=? WHERE id=?").run(base+at,id);
    assert.equal(r.changes,1);
  }
  add("anchor",20,"记录中心，请先列出不同型号的合适选项。");
  const go=(userTrail="after",neighborWindow=3,more={})=>engine.readMemory("anchor",{userTrail,neighborWindow,...more});
  const view=(...args)=>go(...args).context;
  return {engine,add,go,view,base};
}
const ids=xs=>xs.map(x=>x.id);
const combined=(u,a)=>"**用户问题**："+u+"\n\n**回应摘要**："+a;

test("Follow explicit directions while keeping revisions and assistant text separate",t=>{
  const {add,view,go,engine}=lab(t);
  add("before",10,"上个月只是给朋友看一看耳机。");
  add("first",25,combined("先选第二个，不过颜色还要再看看。","助手认为用户喜欢红色耳机。"),{source:"auto-ingest"});
  add("answer",30,"好的，那就记成红色吧。",{role:"assistant"});
  add("revision",35,"改主意了。不要第二个，还是先不下单。");
  const a=view(),b=view("before");
  assert.deepEqual(ids(a.after),["first","revision"]);
  assert.deepEqual(a.before,[]);assert.deepEqual(ids(b.before),["before"]);assert.deepEqual(b.after,[]);
  assert.deepEqual(ids(view("after",2).after),["first"]);
  assert.equal(a.after[0].excerpt,"先选第二个，不过颜色还要再看看。");
  assert.match(a.after[1].excerpt,/不要第二个/);
  assert.doesNotMatch(JSON.stringify(a),/红色/);
  assert.ok(!a.after.some(x=>x.preference || x.finalDecision || x.abstract || x.title));
  assert.match(a.notice,/后续/);
  assert.equal(go().body,engine.readMemory("anchor").body);
  assert.equal(engine.db.prepare("SELECT SUM(access_count) AS touched FROM nodes").get().touched,0);
  const plain=engine.readMemory("anchor",{neighborWindow:3}).context;
  assert.deepEqual(ids(plain.after),["first","answer","revision"]);
  assert.ok(!Object.hasOwn(plain,"userTrail"));
  assert.ok(Object.hasOwn(plain.after[0],"abstract"));
});

test("A later row cannot move across project, session, lifecycle or current validity boundaries",t=>{
  const {add,view,engine,base}=lab(t);
  add("project",21,"其他项目最后采用的是大号。",{project:"另一个"});
  add("session",22,"其他对话决定采用中号。",{session_id:"session-b"});
  add("gone",23,"过期记录写着蓝色。");
  add("notyet",24,"下周的新颜色尚未生效。");
  add("archived",25,"已经归档的记录不应展示。");
  add("live",26,"暂时只确认包装是白色的。");
  engine.db.prepare("UPDATE nodes SET valid_until=? WHERE id='gone'").run(base+29);
  engine.db.prepare("UPDATE nodes SET valid_from=? WHERE id='notyet'").run(base+7200);
  engine.db.prepare("UPDATE nodes SET lifecycle_state='archived' WHERE id='archived'").run();
  assert.deepEqual(ids(view().after),["live"]);
  engine.updateSettings({quarantinedSessions:["session-a"]});
  assert.deepEqual(view().after,[]);
});

test("No fallback across rejected, ambiguous, protected or same-time data",t=>{
  const {add,view,engine}=lab(t);
  add("doubt",21,"没有核实的购买记录。");
  add("private",22,"私密数据不能作为旁证。");
  add("unknown",23,"无法判断用户和助手说了哪一部分。",{role:"both"});
  engine.db.prepare("UPDATE nodes SET verification_state='doubted' WHERE id='doubt'").run();
  engine.db.prepare("UPDATE nodes SET extra_json=json_set(extra_json,'$.intimate',json('true')) WHERE id='private'").run();
  assert.deepEqual(view().after,[]);
  engine.db.prepare("UPDATE nodes SET created_at=(SELECT created_at FROM nodes WHERE id='anchor'),verification_state='unverified' WHERE id='doubt'").run();
  assert.deepEqual(view().after,[]);
  assert.deepEqual(view("before").before,[]);
  engine.db.prepare("UPDATE nodes SET verification_state='doubted' WHERE id='anchor'").run();
  add("visible",5,"其他有效信息的片段。");
  assert.deepEqual(view("before").before,[]);
});

test("Incomplete envelopes and packed assistant material never count as user notes",t=>{
  const {add,view}=lab(t);
  add("partial",21,"**用户问题**：没有分隔符的导入记录",{source:"auto-ingest"});
  add("odd",22,"无标签材料含有答案而没有完整提问。",{source:"auto-ingest"});
  add("flat",23,"Here is a copied exchange.\nAssistant: This is what I recommend.");
  assert.deepEqual(view().after,[]);
});

test("Bounded excerpts retain safe character boundaries, range reads and hash validation",t=>{
  const {add,go,engine}=lab(t);
  add("old",5,"Bearer ABCDEFGHIJKLMNOP 共用示例");
  add("emoji",7,"平".repeat(239)+"🌊后续内容");
  const hash=engine.sqliteStore.getNodeById("anchor").content_hash;
  const slice=go("before",2,{range:[0,2],ifHash:hash});
  assert.equal(slice.body,"记录");
  assert.deepEqual(ids(slice.context.before),["old","emoji"]);
  const [a,b]=slice.context.before;
  assert.ok(a.filtered);assert.doesNotMatch(a.excerpt,/ABCDEFGHIJKLMNOP/);
  assert.equal(b.excerpt.length,239);assert.ok(b.clipped);
  assert.throws(()=>go("before",2,{range:[0,2],ifHash:"old"}),/变化/);
  for (const d of [null,1,"either","",false]) assert.throws(()=>go(d,1),/userTrail/);
  for (const n of [-1,0,4,1.5,"2",null]) assert.throws(()=>go("after",n),/neighborWindow/);
});

test("DSH supports the same opt-in and leaves ordinary reads alone",async t=>{
  const {engine,add,view}=lab(t);
  add("note",21,"**用户记录**：我还没有做决定。",{source:"auto-ingest"});
  const tool=createLanxiToolDefs(engine,{}, {autoOpenBrowser:false}).find(item=>item.name==="cg_read");
  assert.deepEqual(tool.inputSchema.properties.userTrail.enum,["before","after"]);
  const answer=await tool.execute({id:"anchor",userTrail:"after",neighborWindow:1});
  assert.deepEqual(answer.context,view("after",1));
  assert.equal(answer.context.after[0].excerpt,"我还没有做决定。");
  assert.equal((await tool.execute({id:"anchor"})).context,undefined);
});
