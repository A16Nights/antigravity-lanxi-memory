// Offline, deterministic feature probes. No private vault, API or network.
// The older engines ignore new options. Keep assisted and default scores separate.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanxiEngine } from "../lib/engine.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-field-"));
const engine = new LanxiEngine(dir);
const notes = [
  ["--report-file=brief.csv", "--report-file=other.csv.bak"],
  ["template  navy", "template navy"],
  ["cache.stable/v7+rc", "cache stable v7 rc"],
  ["pushQueue_V2", "pushQueue_v2"],
  [String.raw`D:\notes\blue.txt`, "D:/notes/blue.txt"],
  ["字段名=「蓝」", "字段名=蓝"],
  ["✨%_\\*", "✨%Z\\*"],
  ["Σ[3] -> 总计", "Σ 3 总计"],
];
const language = [
  ["只预演不保存，怎么试运行", "dry run", "Dry run prints the plan without writing changes."],
  ["制品保留多久", "retention period", "Retention period is fourteen days."],
  ["月刊用哪套字", "newsletter typography", "Newsletter typography uses Charter."],
  ["图像降噪的默认值", "image denoising", "Image denoising starts at level 3."],
  ["谁负责给新成员办入职", "onboarding", "Onboarding belongs to the operations team."],
  ["离线备份放在哪", "offline backup", "The offline backup lives on the orange drive."],
];
const sets = [
  [["海盐", "森屿", "橙花"], "纸张", "A5 A6 A7", ["海盐、森屿和橙花各用什么纸张", "对比海盐、森屿、橙花的纸张"]],
  [["云梯", "灯塔", "纸鹤"], "端口", "7301 7401 7601", ["云梯、灯塔与纸鹤分别使用哪个端口？", "云梯、灯塔、纸鹤的端口有什么区别"]],
  [["青藤", "红杉", "浮光"], "字体", "仿宋 宋体 黑体", ["青藤、红杉和浮光各自的字体是什么？", "比较青藤、红杉与浮光的字体"]],
];
const add = (id, content, extra = {}) => engine.writeMemory({ id, content, title: id, detectConflicts: false, ...extra });
const query = (query, more = {}) => engine.recallHybrid({
  query, limit: 3, includeEvidence: true, detailLevel: "l0", touch: false, ...more,
});
const ids = result => result.memories.map(m => m.id);
const count = (arr, key) => arr.filter(r => r[key]).length;
const literal = [], assisted = [], triples = [], gaps = [];
try {
  const filler = "记录日常进度。".repeat(12) + "\n";
  for (const [i, [needle, confounder]] of notes.entries()) {
    const id = "tail" + i;
    add(id, filler.repeat(850 + i) + "🔍 " + needle + " ← verified " + i, { project: "lab", importance: 0.32 });
    add("near" + i, confounder, { project: "lab", importance: 0.95 });
    add("foreign" + i, needle, { project: "elsewhere", importance: 1 });
  }
  for (const [i, [needle]] of notes.entries()) {
    const id = "tail" + i;
    const scope = { project: "lab", strictProject: true };
    const regular = await query(needle, scope);
    const hit = await query(needle, { ...scope, literal: true });
    const top = hit.memories[0];
    const full = engine.readMemory(id);
    const excerpt = top?.id === id && top.previewRange ? engine.readMemory(id, { range: top.previewRange }) : null;
    literal.push({
      needle, id, defaultIds: ids(regular), ids: ids(hit),
      defaultFirst: ids(regular)[0] === id, onlyExpected: ids(hit).length === 1 && top.id === id,
      visible: top?.id === id && top.preview.includes(needle),
      excerpt: !!excerpt?.body.includes(needle) && excerpt.body.length <= 180,
      fullBytes: Buffer.byteLength(JSON.stringify(full)), excerptBytes: excerpt ? Buffer.byteLength(JSON.stringify(excerpt)) : null,
    });
  }
  for (const [i, [, , body]] of language.entries()) add("lang" + i, body, { project: "glossary" });
  for (const [i, [q, hint]] of language.entries()) {
    const scope = { project: "glossary", strictProject: true };
    const id = "lang" + i;
    const basic = await query(q, scope);
    const hit = await query(q, { ...scope, alternatives: [hint] });
    assisted.push({ q, hint, id, defaultIds: ids(basic), ids: ids(hit),
      defaultFirst: ids(basic)[0] === id, first: ids(hit)[0] === id, level: hit.evidence.level });
  }
  for (const [index, [names, property, values, questions]] of sets.entries()) {
    const targets = names.map((_, i) => "choice" + index + i);
    const check = (q, maxChars) => query(q, { maxChars });
    names.forEach((name, i) => {
      add("noise" + index + i, name + " 采用不同的配色方案。", { project: name, importance: 0.96 });
      if (i < 2) add(targets[i], property + "为 " + values.split(" ")[i], { project: name });
    });
    for (const q of questions) {
      const r = await check(q);
      const missing = names[2] + " " + property;
      gaps.push({ q, missing, evidence: r.evidence, detected: r.evidence.missingSubQueries?.includes(missing) === true,
        falseSufficient: r.evidence.level === "SUFFICIENT" });
    }
    add(targets[2], property + "为 " + values.split(" ")[2], { project: names[2], importance: 0.24 });
    for (const q of questions) {
      const r = await check(q), brief = await check(q, 640);
      triples.push({ q, targets, ids: ids(r), briefIds: ids(brief), evidence: r.evidence,
        all: targets.every(id => ids(r).includes(id)), covered: r.evidence.coveredSubQueries === 3,
        compact: targets.every(id => ids(brief).includes(id)) && brief.evidence.coveredSubQueries === 3 && JSON.stringify(brief).length <= 640 });
    }
  }
  console.log(JSON.stringify({
    literal: { cases: literal.length, defaultFirst: count(literal, "defaultFirst"), onlyExpected: count(literal, "onlyExpected"),
      visible: count(literal, "visible"), excerpt: count(literal, "excerpt") },
    assisted: { cases: assisted.length, defaultFirst: count(assisted, "defaultFirst"), first: count(assisted, "first") },
    triples: { cases: triples.length, all: count(triples, "all"), covered: count(triples, "covered"), compact: count(triples, "compact") },
    gaps: { cases: gaps.length, detected: count(gaps, "detected"), falseSufficient: count(gaps, "falseSufficient") },
    ...(process.argv.includes("--verbose") ? { details: { literal, assisted, triples, gaps } } : {}),
  }, null, 2));
} finally {
  engine.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
