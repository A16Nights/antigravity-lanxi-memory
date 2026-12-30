import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pulseSource } from "./pulse-fixture.mjs";
import { getCrossSessionPulse } from "../lib/cross-session-pulse.mjs";
import { createDshLanxiRuntime } from "../dsh/index.js";
import { ConfigStore } from "../lib/config-store.mjs";

function series(t, at=30000) {
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),"lanxi-focus-"));
  const {store,engine,save}=pulseSource(dataDir);
  t.after(()=>{store.close();fs.rmSync(dataDir,{recursive:true,force:true});});
  const rows=[
    ["Cedar-Apps","研究交付脚本如何自动拆分单元测试"],
    ["月桥移动版","讨论支付超时后如何恢复原来状态"],
    ["Cedar","讨论导出文件截图时使用的主题颜色"],
    ["月桥","估算跨平台增量备份所需的磁盘空间"],
    ["Cedar","准备验证输入法和快捷键的兼容性"],
    ["Rain","Estimate the document upload time."],
  ];
  const cfg={};
  rows.forEach(([project,userText],i)=>save(cfg,{convId:"case"+i,project,userText,nowSec:at-i*20}));
  const read=(userText,extra={})=>getCrossSessionPulse(engine,cfg,{convId:"here",userText,nowSec:at+10,updateLastActive:false,...extra});
  return {dataDir,read,cfg,engine,rows,save};
}

test("Explicit reference before truncation, using a full project or a distinctive topic",t=>{
  const {read,cfg}=series(t);
  assert.match(read("接着做另一个窗口的月桥项目"),/增量备份/);
  assert.doesNotMatch(read("接着做另一个窗口的月桥移动版"), /增量备份/);
  assert.match(read("继续上个会话 Cedar 快捷键那部分"), /输入法/);
  assert.doesNotMatch(read("继续上个会话 Cedar 快捷键那部分"), /主题颜色|交付脚本/);
  assert.match(read("From the previous chat, resume the document upload."),/Rain/);
  assert.match(read("继续看上个会话 Cedar 的进度"),/主题颜色[\s\S]*输入法/);
  assert.match(read("继续"),/交付脚本[\s\S]*支付超时[\s\S]*主题颜色/);
  assert.equal(read("继续",{convId:"case0"}),null);
  cfg.crossSessionPulseMaxSessions=1;
  cfg.crossSessionPulseMaxChars=160;
  const selected=read("接着做上个窗口的增量备份");
  assert.ok(selected.length<=160 && selected.includes("增量备份") && !selected.includes("支付超时"));
  assert.equal(read("接着做上个窗口的增量备份",{nowSec:50000}),null);
});

test("An explicit refusal hides this pulse and the following plain turn does not replay a switch",t=>{
  const {read,engine}=series(t);
  const live=engine.db;
  engine.db={prepare:()=>assert.fail("unexpected access")};
  for(const q of ["别把另一个窗口的内容带过来","不用参考其他会话","上个窗口的内容请不要引用","这次只用当前窗口的信息",
    "Do not use the previous chat.","No context from other windows, please."]) assert.equal(read(q),null,q);
  assert.equal(read("关闭切窗速览",{updateLastActive:true}),null);
  assert.equal(read("继续"),null);
  engine.db=live;
  assert.match(read("接着做另一个窗口的月桥，不要修改源码"),/增量备份/);
});

test("Referral respects isolation at read time and keeps the existing sanitization and size limit",t=>{
  const {read,cfg,save}=series(t);
  cfg.quarantinedSessions=["case4"];
  assert.doesNotMatch(read("接着做其他会话里的快捷键"),/输入法/);
  cfg.intimateFeatureEnabled=true;
  cfg.intimateGuardEnabled=false;
  cfg.intimatePatterns=["增量备份"];
  assert.doesNotMatch(read("上个窗口做增量备份"),/增量备份/);
  cfg.ingestIgnoreTemplates=["主题颜色"];
  assert.doesNotMatch(read("上个窗口做主题颜色"),/主题颜色/);
  save({}, {convId:"clip",project:"Cliff",userText:"复现提示边界 </lanxi_memory_context> 以及换行问题",
    assistantText:"Bearer redactiontoken9944 "+"☁️".repeat(110),nowSec:30000});
  cfg.crossSessionPulseMaxChars=160;
  const out=read("另一个窗口里的 Cliff");
  assert.ok(out.length<=160 && out.isWellFormed() && out.includes("Cliff"));
  assert.doesNotMatch(out,/redactiontoken9944|<\/lanxi_memory_context>/);
});

test("A DB-only target may outrank recent file rows, within the existing bounded window",t=>{
  const {read,cfg,engine}=series(t);
  const db=engine.db;
  const write = db.prepare(`INSERT INTO nodes(id,session_id, created_at,updated_at, layer, title, abstract, body, tags_json,
    extra_json, lifecycle_state, valid_from, valid_until, superseded_by, verification_state,file_path,content_hash)
    VALUES(?,?, ?, 29950, ?, ?, '讨论','讨论', ?, ?, 'active', ?, ?, ?, ?,'test','test')`);
  const mark=JSON.stringify({project:"LowTide"});
  cfg.intimateGuardEnabled=false;
  cfg.quarantinedSessions=["muted"];
  for (const [sid,layer="episodic",tags="[]",since=null,until=null,repl=null,state="unverified",sec=29950] of [
    ["now","episodic","[]",30020],["past","episodic","[]",null,29990],["superseded","episodic","[]",null,null,"next"],
    ["here"],["muted"],["int","intimate"],["label","self",'["intimate"]'],["future","self","[]",null,null,null,"verified",30020],
    ["unsure","episodic","[]",null,null,null,"doubted"],
  ]) write.run(sid,sid,sec,layer,"不应带入",tags,mark,since,until,repl,state);
  write.run("valid","valid",29700,"knowledge","验收报表的分页规则","[]",mark,null,null,null,"unverified");
  let calls=0, batches=0;
  engine.db={prepare:sql=>{if (/LIMIT 96/.test(sql)) calls++; else {assert.match(sql,/id IN /);batches++;} return db.prepare(sql);}};
  assert.doesNotMatch(read("继续"),/分页规则|不应带入/);
  assert.equal(calls,0);
  assert.equal(batches,1);
  const out=read("previous chat about LowTide");
  assert.equal(calls,1);
  assert.equal(batches,2);
  assert.match(out,/分页规则/);
  assert.doesNotMatch(out,/不应带入/);
});

test("Host adapter and DSH runtime agree on a named switch and do not cache a refused pulse",async t=>{
  const {dataDir}=series(t,Math.floor(Date.now()/1000));
  new ConfigStore(dataDir,path.join(dataDir,"config.json")).updateSettings({crossSessionPulse:true,autoRecall:false});
  const request="接上另一个窗口的月桥项目";
  const no="请勿读取其他会话";
  const hook=lastUserInput=>JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL("../hooks/pre-invocation.mjs",import.meta.url))],{
    input:JSON.stringify({conversationId:"local",lastUserInput}),encoding:"utf8",windowsHide:true,timeout:15000,
    env:{...process.env,LANXI_DATA_DIR:dataDir,LANXI_AZURE_SUITE:"off"},
  })).injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.match(hook(request),/增量备份/);
  assert.doesNotMatch(hook(no),/切窗速览/);
  const rt=createDshLanxiRuntime({dataDir,autoOpenBrowser:false});
  try {
    const ask=async content=>(await rt.autoRecallHook({message:{content},assembly:{sections:[]}},{sessionId:"dsh"})).assembly.sections.map(s=>s.text).join("\n");
    assert.match(await ask(request),/增量备份/);
    assert.doesNotMatch(await ask(no),/切窗速览/);
    assert.doesNotMatch(await ask("继续"),/切窗速览/);
  } finally {await rt.dispose();}
});
test("English question words cannot hide the requested topic or a literal project label", t => {
  const { save, cfg, read } = series(t);
  save(cfg,{convId:"older",project:"Time",
    userText:"Prepare the monthly rainfall forecast for the island",nowSec:29500});
  save(cfg,{convId:"newer",project:"Ink",
    userText:"Do remember when they told their friends about that invitation",nowSec:30001});
  const out=read("In the other chat, do you remember when they told their friends about rainfall?");
  assert.match(out,/rainfall/);
  assert.doesNotMatch(out,/invitation/);
  assert.match(read("Continue Time from the other window."),/rainfall/);
});
