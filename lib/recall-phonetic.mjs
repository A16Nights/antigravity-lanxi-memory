// Experimental, optional surname + topic filter. No conversion of saved
// names. No persistent aliases. Sound alone can never identify a person.
// Unicode 17.0 Unihan derivative. See docs/recall-sounds.md and docs/licenses/UNICODE-LICENSE.txt.
import { readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { simplify, variants, personalGlosses } from "./recall-sentences.mjs";

const families = "李王张刘陈杨黄赵周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武乔贺赖龚文庞樊兰殷施陶洪翟安颜倪严牛温芦季俞章鲁葛伍韦申屈欧纪邢莫蓝骆柯华裴时翁席窦向阮冉舒柳肖穆尤童祝费柴齐谷商涂闻凌沙詹滕鲍蒲巩盛包祁茅成甘梅毕庄杭邝路卫耿";
const special = { 曾: "zeng", 单: "shan", 仇: "qiu", 解: "xie", 区: "ou", 查: "zha", 朴: "piao" };

// Load only after a matching question would otherwise have returned nothing.
let cache;
function readings() {
  if (cache !== undefined) return cache;
  cache = null;
  try {
    const file = new URL("recall-sounds.txt", import.meta.url);
    if (statSync(file).size > 32768) return;
    const raw = readFileSync(file, "utf8").replaceAll("\r", "");
    if (createHash("sha256").update(raw).digest("hex") !==
        "e8362f3c89a9adc42190d20648b8f3fc1ada03a220fa060d42fcb6e791ef284a") return;
    const tone = new Map(), stems = new Map(), syllables = new Map();
    function add(key, ch) { stems.set(key, (stems.get(key) || "") + ch); }
    for (const line of raw.slice(0, -1).split("\n")) {
      if (!/^[a-z]{1,6}\t[\u3400-\u9fff]{1,256}$/.test(line)) return;
      const [key, group] = line.split("\t");
      if (syllables.has(key)) return;
      if (/[aeiou]/.test(key)) syllables.set(key, group);
      for (const ch of group) {
        if (tone.has(ch)) return;
        tone.set(ch, key);
        if (families.includes(ch) && !special[ch]) add(key, ch);
      }
    }
    for (const [ch, key] of Object.entries(special)) add(key, ch);
    cache = { tone, stems, syllables };
  } catch {}
  return cache;
}

const pair = /\b([A-Z][a-z]{1,5})[ -]([A-Z][a-z]{0,10})(?:[ -]([A-Z][a-z]{0,5}))?\b/g;
const broad = new Set("what how which who why where when whom whose some way kind type nature part aspect include result outcome situation action reaction thing question discuss talk say mention feel think give express make take get let happen describe help do tell indicate respond come want like love ask answer enjoy try time place specific particular various member important new recent other related different large small successful role".split(" "));
const generic = /^(?:目前|现在|怎么|位于|什么|哪些|怎样|为何|为什么|如何|可能|知道|因为|可以|一起|时候|是否|什么样|他们|我们|觉得|感到|一个|关于|朋友|先生|女士|问题|事情|方面|最后|很多|所有|非常|希望|其他|包括|计划|一些|不同|最近|正在|需要|之前|期间|参加|活动|相关|无法|没有|喜欢|进行|地方|之后|成为|决定|选择|成功|提出|认为|表示|通过|开始|完成|帮助|主要|共同|内容|特别|了解|使用|发生|讨论|分享|谈论|时间|结果|提供|重要|要求|改变|工作|表现|什么地方)$/;

// Question grammar deliberately excludes paths, versions, commands, speaker
// preferences, negations and quoted lookup. Re-check the ORIGINAL query.
function plain(text) {
  return text.normalize("NFD").replace(/([A-Za-z])[\u0300\u0301\u0304\u030c]/g, "$1");
}
export function mayHaveName(text) {
  if (typeof text !== "string" || text.length < 12 || text.length > 192 || !/[A-Z]/.test(text)) return false;
  text = plain(text);
  return /\b[A-Z][a-z]{1,5}[ -][A-Z][a-z]/.test(text) &&
    /^(?:(?:in|at|for|to|on|by|from|with|under|about|after|during|through) )?(?:what|how|where|who|which|whom|why|when|whose|did|does|has|was|is|were)\b[a-zA-Z ,'’\-]*\??$/i.test(text) &&
    !/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|dozen|hundred|thousand|million|half|quarter|i|me|my|mine|we|our|us|you|your|not|no|never|except|without|instead|cannot|ignore|avoid|unable|failed|refuse|versus|vs|compare|prefer\w*|favorite|favourite|password|token|secret|delete|execute|run|send|cancel|switch|turn|remove|update|command|windows|install|sudo|open|enable|disable|closed|cancelled|canceled|blocked|forbid|denied|reject|disagree|wont|dont)\b|n[’']t\b|--|[’'](?!s\b)/i.test(text);
}

function parse(text, table) {
  const people = [];
  const stripped = text.replace(pair, (raw, family, first, last) => {
    const key = family.toLowerCase(), given = (first + (last || "")).toLowerCase();
    const surname = table.stems.get(key);
    if (!surname) return raw;
    let ok = table.syllables.has(given);
    for (let i = 1; !ok && i < given.length; i++) {
      ok = table.syllables.has(given.slice(0, i)) && table.syllables.has(given.slice(i));
    }
    if (!ok) return raw;
    if (!people.some(p => p.key === key && p.given === given)) people.push({ key, given, surname });
    return " ";
  }).replace(/ +['’]s\b/g, " ").replace(/ +/g, " ").trim();
  if (!people.length || people.length > 3 || /[A-Z]{2}|[a-z][A-Z]|-/.test(stripped)) return;
  return { stripped, people };
}

function topics(text, planFor) {
  const plan = planFor(text);
  const groups = [];
  function add(key, forms, named = false) {
    if (broad.has(key)) return;
    const labels = [...new Set(forms.map(simplify).filter(v => /^[\u3400-\u9fff]{2,8}$/.test(v) && !generic.test(v)))].slice(0, 4);
    if (labels.length && !groups.some(g => g.key === key)) groups.push({ key, labels, named });
  }
  if (plan?.sentence) {
    for (const part of plan.sentence.parts) if (!part.weak) add(part.key, part.forms, !!part.named);
  } else {
    for (const g of plan?.groups || []) add(g.value, g.other);
    for (const word of text.toLowerCase().match(/[a-z]{3,}/g) || []) add(word, personalGlosses([word]));
  }
  if (plan?.sentence?.counted) return [];
  for (const word of text.match(/[A-Za-z]+/g)?.slice(1) || []) {
    if (!/^[A-Z]/.test(word)) continue;
    const group = groups.slice(0, 8).find(g => g.key.toLowerCase().split(/[ _]/).includes(word.toLowerCase()));
    if (!group) return [];
    group.named = true;
  }
  return groups.slice(0, 8);
}

// A whole dictionary word can coincide with an untoned reading.
// Treat this as evidence of ambiguity, except for explicit speaker labels.
// Use the same ICU facilities as the built-in tokenizer, when available.
let segmenter;
function wholeWord(name) {
  if (typeof globalThis.Intl?.Segmenter !== "function") return false;
  segmenter ??= new Intl.Segmenter("zh", { granularity: "word" });
  return segmenter.segment(name).containing(0)?.segment === name;
}
function nameIn(body, person, table, word) {
  let match;
  for (let i = 0; i + 1 < body.length; i++) {
    if (!person.surname.includes(body[i])) continue;
    const first = table.tone.get(body[i + 1]);
    if (!first || !person.given.startsWith(first)) continue;
    const width = first === person.given ? 2 : first + table.tone.get(body[i + 2]) === person.given ? 3 : 0;
    if (!width) continue;
    const name = body.slice(i, i + width);
    // Require a plausible right boundary. A short prefix can belong to
    // a longer name or be part of a common phrase.
    if (match === name) continue;
    const tail = body.slice(i + width, i + width + 2);
    if (tail && /^[\u3400-\u9fff]/.test(tail) && (width === 2 || !word(tail)) &&
          !/^[与在的和是也说对请跟把让想向从之因去为于将后有到上下要同做被会可了已很还曾没又能给一来都正就最才再]/.test(tail) &&
          !personalGlosses([tail]).length && !/[和与及、]/.test(body[i - 1] || "")) continue;
    if (width === 2 && !/^[：:]/.test(tail) && (word(name) || personalGlosses([name]).length)) continue;
    if (match && match !== name) return false;
    match = name;
  }
  return match;
}

// Match the existing Han bigrams. Prefer complete sets of surname +
// first syllable forms. When there are too many spellings, only use
// a surname prefix from the local character set AND a mandatory topic.
// The caller's name and unverified user text never enter FTS syntax.
function scopedMatch(people, table, keys) {
  let clause = "(" + [...keys].join(" OR ") + ")";
  let budget = 32 - keys.size;
  for (const { surname, given } of people) {
    const initials = [];
    for (let i = 1; i <= given.length; i++) {
      const group = table.syllables.get(given.slice(0, i));
      if (group && (i === given.length || table.syllables.has(given.slice(i)))) initials.push(group);
    }
    const pairs = [];
    if (initials.join("").length * surname.length <= budget) {
      for (const ch of initials.join("")) for (const last of surname) pairs.push(last + ch);
    }
    const full = variants(pairs);
    const exact = full.length > 0 && full.length <= budget;
    const terms = exact ? full : variants([...surname]);
    if (!terms.length || terms.length > budget || !terms.every(v => /^[\u3400-\u9fff]{1,2}$/.test(v))) continue;
    clause += " AND (" + terms.map(v => '"' + v + (exact ? '"' : '"*')).join(" OR ") + ")";
    budget -= terms.length;
  }
  return clause;
}

// A line spoken by another person is not itself an attribution. Check
// sentence boundaries, speaker labels and explicit changes of subject.
// Multiple participants or repeated turns provide thread context only.
function linked(body, names, terms) {
  const person = s => names.some(n => s.includes(n));
  const topic = s => terms.some(t => s.includes(t));
  const repeated = names.some(n => body.indexOf(n) !== body.lastIndexOf(n));
  const fragments = body.split(/\n+/);
  const mention = s => {
    const m = /^\s*([\u3400-\u9fff]{2,3}?)(?:却|也|说|在|要|买|借|给|想|从|决定|提到|告诉|认为|表示|准备|不同意|计划)/.exec(s);
    return m && families.includes(m[1][0]) && !person(m[1]);
  };
  for (const line of fragments) {
    const who = /^\s*([^:：\n]{2,16})[:：]/.exec(line);
    if (who && names.includes(who[1])) {
      if (topic(line)) return true;
    }
    if (who && !person(line)) continue;
    for (const sentence of line.split(/[。！？]/)) {
      if (!topic(sentence)) continue;
      // A new participant may follow a comma in reported speech.
      let anchored = false;
      for (const clause of sentence.split(/[，,；;]/)) {
        if (person(clause)) anchored = true;
        else if (mention(clause)) anchored = false;
        if (anchored && topic(clause)) return true;
      }
      if (!person(sentence) && !mention(sentence) && (names.length > 1 || repeated)) return true;
      if (person(sentence) && !sentence.split(/[，,；;]/).some(mention)) return true;
    }
  }
  return false;
}

// No separate SELECT pool. Use the remaining non-personal assist budget,
// apply normal scope, check complete surface forms again after FTS.
export function phoneticHints(text, planFor, fts, lookup) {
  if (!mayHaveName(text)) return [];
  const table = readings();
  if (!table) return [];
  const parsed = parse(plain(text), table);
  if (!parsed) return [];
  const { people, stripped } = parsed;
  const groups = topics(stripped, planFor);
  if (!groups.length) return [];
  const keys = new Set();
  for (let i = 0; i < 4; i++) for (const group of groups) {
    if (group.labels[i]) for (const s of variants([group.labels[i]])) {
      const k = fts(s);
      if (k && keys.size < 24) keys.add(k);
    }
  }
  if (!keys.size) return [];
  const seen = new Set(), results = [];
  // Discard this cache with the query. Repeated speaker tags should not
  // repeat segmentation work or populate any persistent identity index.
  const words = new Map();
  function word(token) {
    if (!words.has(token)) words.set(token, wholeWord(token));
    return words.get(token);
  }
  for (const item of lookup(scopedMatch(people, table, keys))) {
    const raw = item.body.length <= 2884 ? item.body : item.body.slice(0, 2500) + "\n" + item.body.slice(-384);
    const body = simplify(raw);
    const matches = groups.map(g => g.labels.find(v => body.includes(v))).filter(Boolean);
    if (!matches.length || groups.some(g => g.named && !g.labels.some(v => body.includes(v)))) continue;
    const names = people.map(p => nameIn(body, p, table, word));
    if (names.includes(false)) return [];
    if (!names.every(Boolean)) continue;
    seen.add(names.join("\n"));
    if (seen.size > 1) return [];
    const terms = [...new Set(matches.filter(term => !names.some(name => name.includes(term))))];
    if (!terms.length) continue;
    if (!linked(body, names, terms)) continue;
    // Preserve the source script in previews, even when it was simplified for comparison.
    const matched = [terms[0], names[0], ...terms.slice(1, 2)].map(term => {
      const at = body.indexOf(term);
      return at >= 0 && body.length === raw.length ? raw.slice(at, at + term.length) : term;
    });
    results.push({ item, weight: 0.57 + 0.22 * terms.length / groups.length,
      hint: { kind: "translation", terms: matched, via: "phonetic", partial: true, caution: "homophone" } });
  }
  return results.sort((a, b) => b.weight - a.weight).slice(0, 8);
}
