import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { LanxiEngine,tokenizeForFts } from "../lib/engine.mjs";

function setup(t, style="repeat") {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"lanxi-personal-"));
  const engine=new LanxiEngine(root), ts=Date.now()/1000-3600;
  t.after(()=>{engine.close();fs.rmSync(root,{recursive:true,force:true});});
  const add=(id,role,sid,text,importance)=>{
    engine.stmtUpsertNode.run(id,"episodic",role,text,text,"[]","[]",importance,0,.75,"active","unverified",
      0,ts,ts,ts,ts,null,null,sid,role,"test",id+".md","h_"+id,"{}");
    engine.stmtInsertFts.run(id,tokenizeForFts([role,text,text].join("\n")));
  };
  for(let j=1;j<=4;j++) add("head"+j,"user","s"+j,"Camera reviews for photography include camera lens "+j+" specifications.",.85);
  for(let j=1;j<=7;j++) add("assistant"+j,"assistant",style==="unique"?"a"+j:j===1?"b":"s1",
    "These camera reviews for photography list lens and camera choices "+j+".",.95);
  add("tail","user",style==="shared"?"b":"h","We have a camera in the closet with an ordinary cardboard box and yellow straps. The last trip was in March.",.52);
  const ask=async (opts={})=>engine.recallHybrid({query:"What camera should I buy for travel photography?",limit:6,
    touch:false,includeEvidence:true,detailLevel:"l1",...opts});
  return {engine,ask};
}
const ids=r=>r.memories.map(m=>m.id);
const original=["head1","head2","head3","head4","assistant1","assistant2"];
test("A repeated lower answer can yield to an original user turn without conferring a preference",async t=>{
  const {ask}=setup(t);
  const r=await ask();
  assert.deepEqual(ids(r),[...original.slice(0,5),"tail"]);
  assert.notEqual(r.memories.at(-1).recallHint?.kind,"preference");
  assert.notEqual(r.evidence.level,"SUFFICIENT");
  assert.deepEqual(ids(await ask({coverageMode:"relevance"})),original);
  assert.deepEqual(ids(await ask({includeHistorical:true})),original);
  assert.deepEqual(ids(await ask({asOf:Date.now()/1000})),original);
  assert.deepEqual(ids(await ask({limit:3})),original.slice(0,3));
});
test("Do not squeeze out a distinct session in favor of an unrelated user turn",async t=>{
  const {ask}=setup(t,"unique");
  assert.deepEqual(ids(await ask()),original);
});
test("A distinct answer may only yield to a user turn from the same session",async t=>{
  const {ask}=setup(t,"shared");
  const rows=await ask();
  assert.deepEqual(ids(rows),[...original.slice(0,4),"tail","assistant2"]);
  assert.equal(rows.memories[4].session_id,"b");
});
test("No promotion across quarantine, doubt or verified evidence",async t=>{
  const {engine,ask}=setup(t);
  engine.updateSettings({quarantinedSessions:["h"]});
  assert.deepEqual(ids(await ask()),original);
  engine.updateSettings({quarantinedSessions:[]});
  engine.db.exec("UPDATE nodes SET verification_state='doubted' WHERE id='tail'");
  assert.deepEqual(ids(await ask()),original);
  engine.db.exec("UPDATE nodes SET verification_state='unverified' WHERE id='tail'; UPDATE nodes SET verification_state='verified' WHERE role='assistant'");
  assert.ok(!ids(await ask()).includes("tail"));
});