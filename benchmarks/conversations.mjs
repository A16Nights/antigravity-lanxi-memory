// A small separate set of hand-written conversational probes. Scores retrieval only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanxi-dialogue-"));
process.env.LANXI_DATA_DIR = dir;
process.env.LANXI_AZURE_SUITE = "off";
delete process.env.LANXI_SQLITE_VEC_PATH;
globalThis.fetch = () => { throw new Error("Offline benchmark"); };
const { LanxiEngine } = await import("../lib/engine.mjs");
const engine = new LanxiEngine(dir);
const notes = [
  ["coffee", "日常饮品", "喝咖啡只加燕麦奶，下午四点以后改喝水。", ["拿铁"]],
  ["dessert", "周末烘焙", "妹妹喜欢在可可松饼里多加一点牛奶，别用燕麦。"],
  ["garden", "阳台浇水", "薄荷和罗勒用蓝色喷壶，周三早上补水。"],
  ["visitor", "周三会面", "表姐周三下午四点来拿书，记得先留好门。"],
  ["train", "苏州行程", "去苏州坐 G7032，返程坐 D311，靠窗。", ["高铁"]],
  ["train-old", "苏州旧计划", "此前确定去苏州坐 G113，返程坐 D911。", [], { valid_until: 1000 }],
  ["museum", "周六的预约", "苏州博物馆的预约排在十点半，正门碰头。"],
  ["cat", "麻团的口味", "猫不爱吃鱼，鸡肉罐头一开就会过来。", ["Mochi"]],
  ["photo", "照片备份习惯", "相机的 RAW 复制到深蓝色移动盘，成片才放进相册。"],
  ["trip", "杭州出差", "回程坐高铁，早上在东站会合，票由会务组统一买。"],
  ["language", "协作偏好", "讨论请用中文。项目提交信息用英文，代码注释保持简短。", ["commit message"]],
  ["review", "合并习惯", "改代码先跑回归，再看 diff。不要直接改主分支。"],
  ["lint", "编辑器保存动作", "只格式化改动行，保存后跑 eslint，不要自动排序 imports。"],
  ["paper", "落纸导出", "默认导出 A5，预览使用思源宋体，正文为 11 磅。", ["PaperLane"], { project: "落纸" }],
  ["breeze", "风铃导出", "默认导出 Letter，正文使用思源黑体。", ["WindBell"], { project: "风铃" }],
  ["css", "夜间主题", "风铃的主色换成雾蓝色，禁用发光动画。", [], { project: "风铃" }],
  ["font", "低分辨率适配", "落纸的标题换为霞鹜文楷，正文不动。", [], { project: "落纸" }],
  ["cli", "CLI 参数", "Dry run writes no output. Pass --save-report for the final CSV.", ["dry_run"]],
  ["picker", "界面语言", "LanguagePicker saves the locale in user preferences."],
  ["audio", "录音后期", "旁白导出 48 kHz WAV，背景乐减弱 6 dB。"],
  ["draft", "设计草稿", "提取主色，默认保留一份 SVG。"],
  ["archive", "资料归档", "旧文档放到 Archive 子目录，每季度统一整理。"],
  ["recap", "周报模板", "第一部分写本周结论，第二部分留待办，第三部分列依赖。"],
  ["sync", "待办同步", "任务在本机合并，手机端暂时只读。"],
  ["scope", "会议纪要", "文档只发给与会人。", ["minutes"]],
];
const questions = [
  ["我平常咖啡里放什么来着？", "coffee"],
  ["Mochi 最喜欢哪种罐头？", "cat"],
  ["给薄荷浇水用哪个壶？", "garden"],
  ["表姐几点来拿书", "visitor"],
  ["上回说去苏州的车次是什么？", "train"],
  ["苏州博物馆是几点的预约？", "museum"],
  ["相机 RAW 存哪儿了？", "photo"],
  ["杭州出差回程怎么安排的", "trip"],
  ["提交信息用什么语言", "language"],
  ["改完代码，合并前应该先做什么", "review"],
  ["保存时 imports 允许自动排序吗", "lint"],
  ["PaperLane 默认纸张", "paper"],
  ["风铃的正文用哪款字体", "breeze"],
  ["落纸标题改成了什么", "font"],
  ["风铃夜间主题的主色", "css"],
  ["How do I save the CSV report?", "cli"],
  ["Where does language_picker store the locale?", "picker"],
  ["旁白应该导出什么格式", "audio"],
  ["周报第二部分写啥", "recap"],
  ["会议记录可以发给谁", "scope"],
  ["手机能修改任务吗", "sync"],
  ["Where did I put the raw photos?", "photo"],
  ["怎么跑一次不落盘的试运行", "cli"],
  ["家里的毛孩子爱吃什么", "cat"],
];
const pairs = [
  ["对比落纸和风铃的默认导出", "paper", "breeze"],
  ["PaperLane vs WindBell", "paper", "breeze"],
  ["浇水安排以及周三会面", "garden", "visitor"],
  ["周报模板；会议纪要", "recap", "scope"],
];
const unknown = ["我的生日蛋糕订了哪家", "落纸的官网价格", "苏州的酒店地址", "咖啡机的品牌和型号",
  "宠物医院预约单号", "what is my preferred Python linter?"];

try {
  for (const [id, title, content, aliases = [], options = {}] of notes) {
    engine.writeMemory({ id, title, content, aliases, detectConflicts: false, ...options });
  }
  const run = async (query, limit) => {
    const { memories, evidence } = await engine.recallHybrid({ query, limit, detailLevel: "l0", includeEvidence: true, touch: false });
    return { ids: memories.map(m => m.id), level: evidence.level };
  };
  const direct = [], comparisons = [], negatives = [];
  for (const [q, id] of questions) {
    const hit = await run(q, 3);
    direct.push({ q, id, rank: hit.ids.indexOf(id) + 1, ...hit });
  }
  for (const [q, a, b] of pairs) {
    const hit = await run(q, 2);
    comparisons.push({ q, both: hit.ids.includes(a) && hit.ids.includes(b), ...hit });
  }
  for (const q of unknown) negatives.push({ q, ...await run(q, 3) });
  console.log(JSON.stringify({
    questions: direct.length, top1: direct.filter(x => x.rank === 1).length, top3: direct.filter(x => x.rank).length,
    comparisons: comparisons.length, both: comparisons.filter(x => x.both).length,
    negatives: negatives.length, falseSufficient: negatives.filter(x => x.level === "SUFFICIENT").length,
    ...(process.argv.includes("--verbose") ? { cases: { direct, comparisons, negatives } } : {}),
  }, null, 2));
} finally {
  engine.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
