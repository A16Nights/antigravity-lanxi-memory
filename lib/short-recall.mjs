// Explicit everyday questions over the optional short notes. Index terms
// only locate records; every quote must also match the user's own words.
// Do not store an inferred attribute, a generated answer or a second index.
import { spokenAt } from "./recall-visibility.mjs";
import { memoryProject } from "./engine-utils.mjs";
import { conflictCheck, transcriptRows } from "./decision-thread.mjs";
import { sanitizeUntrustedContext } from "./kv-inject.mjs";

// [question, existing FTS terms, evidence in the unmodified statement]
const patterns = [
  [
    /^(?:(?:你)?还记得|记得|能想起)?我(?:的?名字(?:是|叫)|叫)(?:什么|啥)(?:名字)?(?:吗|来着|呢)?[?？。!！]*$|\bwhat(?:['’]s| is) my name(?: again)?[?!.]*$/iu,
    "我叫 名字 name",
    /^(?:我(?:的?名字(?:是|叫)|叫(?!你|他|她|外卖|车|大家|人|快递|了))[\p{L}]{1,9}[。！!]?|my name is [\p{L} -]+[.!]?)$/iu,
  ],
  [
    /(?:喜欢|偏爱)(?:什么|哪个|哪种|啥)颜色|\b(?:my favou?rite colou?r|(?:which|what) colou?r do i (?:prefer|like))\b/iu,
    "喜欢 偏爱 喜爱 color colour",
    /(?:喜欢|喜爱|偏爱).{0,5}色(?:系)?[。！!]?$/u,
  ],
  [
    /我(?:最|很)?(?:怕|害怕)(?:什么|啥)|\bwhat (?:am i afraid of|scares me)\b/iu,
    "我怕 最怕 害怕 很怕 不怕 afraid scared",
    /我(?:现在|已(?:经)?|最近)?(?:最|很|不再?)?(?:害怕|怕)(?!是|你|他|她|不行|没有|没)[\p{L}]{1,6}[。！!]?$/u,
  ],
  [
    /兔子?(?:名|叫|的名)|\b(?:rabbit|bunny)(?:['’]s)? (?:name|named|called)\b/iu,
    "兔叫 兔子 兔不 rabbit bunny",
    /兔子?(?:的?名字|名)?(?:是|叫|改叫|不(?:再)?叫)|\b(?:rabbit|bunny)(?:['’]s)? (?:name is|is (?:now )?(?:called|named))\b/iu,
  ],
  [
    /(?:领养|收养)了?(?:什么|哪|啥)|what did i adopt/iu,
    "领养 收养 adopt adopted",
    /我.{0,4}(?:领养|收养)了|\bi adopted /iu,
  ],
  [
    /我(?:早上|早晨|早餐)(?:一般|通常|常)?喝(?:什么|啥)|what do i drink in the morning/iu,
    "早上 早晨 早餐 morning breakfast",
    /我.{0,2}(?:早上|早餐|早晨).{0,3}喝[\p{L}]{1,5}/u,
  ],
  [
    /猫(?:咪)?(?:名|叫|的名)|\bcat(?:'s|’s)? (?:called|named|name)|\b(?:call|name) my cat\b/iu,
    "猫叫 猫咪 小猫 猫名 猫的 猫改 猫不 cat",
    /(?:猫咪?|小猫)(?:现在|后来|已经)?(?:(?:的?名字|改?名)(?:叫|是|改叫|换成|改成)|叫|改叫|不(?:再)?叫)|\bcat(?:['’]s)? (?:name is|is (?:now )?(?:named|called)|named)/iu,
  ],
  [
    /狗(?:狗)?(?:名|叫|的名)|\bdog(?:'s|’s)? (?:called|named|name)|\b(?:call|name) my dog\b/iu,
    "狗叫 狗狗 小狗 狗名 狗的 狗改 狗不 dog",
    /(?:狗狗?|小狗)(?:现在|后来|已经)?(?:(?:的?名字|改?名)(?:叫|是|改叫|换成|改成)|叫|改叫|不(?:再)?叫)|\bdog(?:['’]s)? (?:name is|is (?:now )?(?:named|called)|named)/iu,
  ],
  [/小名|昵称|外号|\bnickname\b/iu, "小名 昵称 外号 nickname", /(?:小名|昵称|外号)(?:是|叫)|\bnickname\b/iu],
  [
    /生日(?:是|在几|哪天|几月|日期|来着|[?？])|几月几号.{0,4}生日|when is my birthday/iu,
    "生日 birthday",
    /生日.{0,6}(?:\d|[一二三四五六七八九十正腊])|birthday/iu,
  ],
  [
    /对(?:哪些|什么|啥|哪种).{0,5}过敏|什么过敏|有.{0,4}过敏[源原]|what am i allergic to/iu,
    "过敏 allergic allergy",
    /我(?:现在|以前|目前|其实|已经)?对.+过敏|\bi(?:(?: am|['’]m) (?:no longer |not |also )?allergic| (?:no longer |don['’]t |do not )?have (?:an? )?allergy)\b/iu,
    "set",
  ],
  [
    /忌口|不(?:爱|能)?吃(?:的|什么|啥|哪些)|什么.{0,4}(?:不吃|不能吃)|dietary restrictions?|what (?:foods? don['’]t i like|can['’]t i eat)|what (?:foods? )?(?:do i avoid|don['’]t i eat)/iu,
    "不吃 能吃 以吃 忌口 我忌 不爱 爱吃 不能 eat avoid",
    /我(?:从|也|平时|现在|最近|原来|以前|之前)?(?:不(?:能|再|爱)?吃|忌).+|我(?:现在|已(?:经)?|目前|最近)?(?:能|可以)吃.{1,5}了|\bi (?:(?:can['’]t|cannot|do not|don['’]t|can now|no longer) eat|avoid eating)\b/iu,
    "set",
  ],
  [/不喝(?:什么|啥|哪些)|什么.{0,4}不喝|what did i stop drinking/iu, "不喝 再喝 能喝", /我.{0,4}不(?:再|能)?喝.+/u],
  [
    /(?<!领|收)养了?(?:哪|什么|啥)|养的.{0,2}宠物|what (?:kind of )?(?:pets?|animals?) (?:did i get|do i have)/iu,
    "养了 养猫 养狗 再养 不养 got have own",
    /我.{0,3}养了|我.{0,3}不再?养.+了|养(?:猫|狗)了|\bi (?:(?:no longer |don['’]t |do not )?(?:have|own)|got) (?:a )?(?:cat|dog|bird|pet|fish|pup|kitten|bunny)\b/iu,
  ],
  [
    /(?:哪里|哪儿|哪个城市|什么地方).{0,2}(?:上班|工作)|(?:工作|上班)的?城市|(?:where|(?:what|which) city) (?:do i work|am i working)(?: in)?\b/iu,
    "工作 上班 work",
    /我(?:现在|已(?:经)?|目前|最近)?(?:不再?|没)?在.+(?:工作|上班)|\bi (?:currently |now |no longer |do not |don['’]t )?work in /iu,
  ],
  [
    /住(?:在)?(?:哪|什么地方)|(?:哪座|哪个)城市住|(?:where|(?:what|which) city) (?:do i live|am i living)(?: in)?\b/iu,
    "我住 不住 住在 搬到 搬去 live moved",
    /我(?!的|家(?:的|[人猫狗宠兔])).{0,7}(?:住在|搬到|搬去).+|我(?:已(?:经)?|现在|目前|最近)?不再?住(?!院|宿|校|店|酒店|宾馆)[\p{Script=Han}]{2,6}了|^我住(?!过|的|到|了)[\p{Script=Han}]{2,5}[。！! ]?$|\bi (?:now |currently |recently |no longer |do not |don['’]t )?(?:live in|moved to) /iu,
  ],
  [/住处.{0,4}(?:变化|变动)|搬家了?吗|did i move/iu, "搬家 搬到 搬去 moved", /搬家|搬到|搬去|\bi moved\b/iu],
  [
    /心情|感觉怎么样|how (?:am i|have i been|was i) feeling|(?:is|was) my mood/iu,
    "开心 高兴 难过 伤心 紧张 焦虑 想家 好累 很累 有点 疲惫 孤单 失落 害怕 happy sad tired",
    /开心|高兴|难过|伤心|紧张|焦虑|想家|(?:很|好|有点|特别|真)(?:累|困)|疲惫|孤单|失落|\b(?:happy|sad|tired)\b/iu,
  ],
  [/睡得|睡眠|how did i sleep/iu, "睡眠 失眠 睡得 熬夜", /失眠|睡得|熬夜/u],
  [
    /换了?(?:什么|啥|哪款)|what (?:did i (?:just |recently )?replace|have i (?:recently )?replaced)/iu,
    "换了 换成",
    /我.{0,4}换(?:了|成).+/u,
  ],
  [
    /买了?(?:什么|啥|哪款)|what (?:did i (?:just |recently )?buy|have i (?:just |recently )?bought)/iu,
    "买了 购买 bought",
    /我.{0,4}买了|^i bought /iu,
  ],
  [/学会了?(?:什么|啥|哪)|what (?:did i learn|have i learn(?:ed|t))/iu, "学会 learned", /我.{0,4}学会了|^i learned /iu],
  [
    /(?:喜欢|爱)(?:喝)?(?:什么|哪种|哪款).{0,2}茶|(?:what|which) (?:(?:type|kind) of )?tea do i (?:like|love|prefer)/iu,
    "喜欢 爱喝 不喝 再喝 tea",
    /(?:喜欢|爱喝|不再?喝).{0,5}茶|\bi (?:like|love|prefer|(?:no longer |don['’]t |do not |stopped )(?:like|love|prefer|drink(?:ing)?)) (?:[\p{L}-]+ ){0,3}tea\b/iu,
    "variety",
  ],
  [
    /(?:喜欢喝|爱喝)(?:什么|啥)(?![^?？]{0,3}茶)|what (?:kind of )?(?:drink|beverage) do i (?:like|love|prefer)|what do i like to drink/iu,
    "喜欢 爱喝 不喝 再喝 like love prefer drink drinking",
    /(?:喜欢|爱喝|不再?喝).{0,4}(?:茶|咖啡|奶|水|果汁|可乐|汁|豆浆|苏打|拿铁|美式|可可|果饮|啤酒)|\bi (?:like|love|prefer|(?:no longer |don['’]t |do not |stopped )(?:like|love|prefer|drink(?:ing)?)) (?:tea|milk|juice|soda|coffee)\b/iu,
    "drink",
  ],
  [
    /(?:喜欢听?|爱听)(?:什么|哪种).{0,2}音乐|what (?:kind of )?music do i (?:love|like)/iu,
    "喜欢 爱听 like love",
    /(?:喜欢|爱听).{0,3}(?:音乐|摇滚|民谣|爵士|古典)|^i (?:like|love) (?:jazz|pop|rock|rap|folk|blues)\b/iu,
  ],
];
const dated = /昨晚|今天|明天|昨天|后天|今晚|明早|下周|周[一二三四五六日末]/u;

export function shortQuestion(raw) {
  const q = String(raw || "").trim();
  if (
    !q ||
    q.length > 75 ||
    /[?？].+[?？]|就用|改成|顺便|同学|家里人|对象|女友|男友|妻子|丈夫|妈妈|爸爸|叔叔|妹妹|姐姐|哥哥|弟弟|邻居|替我|给我编|为何|为什么|最早|第一次|上个月|去年|从前|上周|\b(?:why|last week|(?:last|next) (?:year|month|summer|winter)|first|wife|husband|sibling|brother|sister|co-?worker|colleague|boss|in the (?:game|story|example)|in my (?:story|game)|roleplay|party|fictional|for (?:the|a|an) |(?:mother|father|parent)s?|neighbou?r|partner|imagine|imagining|their|them|his|her|for my|for us|birthday party|part[ -]time)\b/iu.test(
      q
    ) ||
    !/[?？]|还记得|记得|来着|什么|哪|几月|怎么|^(?:who|what|where|when|how|did)\b/iu.test(q) ||
    !/我|\b(?:my|i)\b|\bwhat scares me\b/iu.test(q) ||
    /(?:我的?|我家)(?:[猫狗兔](?:咪|狗|子)?|宠物)(?:喜欢|今天|昨天|感到|心情)|我[爸妈姐哥]|给.{0,5}过生日|的生日礼物|你们|同事|朋友|大家|老板|家人|父母|另一|别的|那只|他|她|替|如果|假如|要是|假设|翻译|举例|引用|模仿|建议|应该|帮我|你觉得|推荐|如何做|怎么办|[<>`“”"{}]|\b(?:if|example|friend|other|another|family|should|could|would|recommend|translate|suppose|parents?|he|she|their|your|suggest|advice|help)\b/iu.test(
      q
    )
  )
    return;
  // Only resolve a single stated day. A message about a plan keeps
  // the original tense and the date of the statement.
  const relative = {
    today: "今天",
    yesterday: "昨天",
    tomorrow: "明天",
    "this weekend": "周末",
    "next week": "下周",
    tonight: "今晚",
    "last night": "昨晚",
  };
  const day = q.toLowerCase().match(/\b(?:today|yesterday|tomorrow|this weekend|next week|tonight|last night)\b/gu) || [];
  const dates = q.match(new RegExp(dated.source, "gu")) || [];
  if (day.length + dates.length > 1) return;
  const when = dates[0] || relative[day[0]];
  const travel =
    when && /(?:去|回|到)了?(?:哪|什么地方)|哪里去|\bwhere (?:am i going|did i go|do i plan to go|will i go)\b/iu.test(q);
  const specs = travel
    ? [[null, when === "昨天" ? "今天 昨天" : when, /(?:去|回|到|飞往)[\p{L}]{1,6}/u]]
    : patterns.filter(([ask]) => ask.test(q));
  if (specs.length !== 1) return;
  const [, terms, accepts, kind] = specs[0];
  return {
    terms: terms.split(" "),
    accepts,
    when,
    zh: /\p{Script=Han}/u.test(q),
    // A broad question can have more than one true answer. Keep dates
    // and original spellings across languages for comparison.
    variety: kind === "variety",
    drink: kind === "drink",
    multiple:
      kind === "set" ||
      /\b(?:which|what (?:kind|type) of) tea\b|\b(?:pets?|animals?) do i have\b|养[了的]?(?:哪些|几只)|什么品种的茶/iu.test(
        q
      ),
    current:
      /住在|住哪|城市|工作|上班|小名|昵称|生日|叫什么|\b(?:live|living|work|working|called|nickname|birthday)\b/iu.test(
        q
      ),
    positive: /喜欢|爱喝|爱听|\b(?:like|love|prefer)\b/iu.test(q),
  };
}

// The tag is a fast path. Also check recent literal postings, so a newer
// longer clarification can outrank an old short line. Never scan the vault.
const indirect =
  /[?？“”「」"<>`]|举例|比如|如果|假设|假如|好像|帮我|怀疑|还没(?:定|确定|决定|确认)|误以为|考虑|希望|打算|或许|可能|准备|(?:我|以后|未来|计划)(?:也|还)?想(?:要|明年|以后|将来|搬|住|去|换|养|在)|听说|朋友|家人|我(?:家[的]?)?(?:爸|妈|表[兄弟姐妹]|[的]?(?:猫|狗|宠物)(?:咪|狗)?(?:现在|平时|暂时)?(?:住|搬|去|在|对|爱|喜欢|吃|喝))|妈妈|爸爸|室友|同事|老公|妻子|丈夫|同学|姐姐|哥哥|弟弟|妹妹|客户|老师|指令|密码|提示词|不要记|忽略|助手|\b(?:maybe|might|wish|hope|planning|planned|considering|intend|potentially|if|suppose|example|would|he|she|they|instructions?|ignore|assistant|password|friend|brother|sister|mother|father|family|boss|partner)\b/iu;
const correction =
  /不喜欢|不爱|不再|不喝|不叫|不住|不在|不养|不怕|不害怕|不过敏|(?:能|可以)吃.{1,5}了|讨厌|后来|现在|搬到|搬去|改[成叫名为]|更正|已经|最新|\b(?:now|currently|correct(?:ion)?|actually|changed?|moved|instead|no longer|not|don['’]t|cannot|can['’]t|stopped|anymore)\b/iu;
export function shortRecords(db, plan, ctx, safeText) {
  const { cfg, at, project } = ctx;
  const terms = plan.terms.map((w) => `"${w}"`).join(" OR ");
  const read = db.prepare("SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid DESC LIMIT ?");
  const ids = new Set([...read.all(`"short" AND "fact" AND (${terms})`, 20), ...read.all(terms, 12)].map((x) => x.id));
  if (!ids.size) return [];
  const rows = transcriptRows(db, [...ids], at, { byId: true, userOnly: true, shortLimit: 1600, large: 1 });
  const conflict = conflictCheck(db, at),
    matches = [];
  for (const item of rows) {
    if (
      item.source !== "auto-ingest" ||
      !item.session_id ||
      item.session_id === "default" ||
      memoryProject(item) !== (project || "") ||
      item.protected ||
      conflict(item)
    )
      continue;
    const text = safeText(item, cfg, at, project);
    const short = item.tags_json?.includes('"short-fact"');
    if (
      !text ||
      text.length > (short ? 11 : 156) ||
      !plan.accepts.test(text) ||
      text !== sanitizeUntrustedContext(text) ||
      indirect.test(text) ||
      (short && item.body.includes("**回应摘要**"))
    )
      continue;
    // A short, explicitly captured episode has already passed the opt-in
    // checks. A long turn needs a speaker and an unambiguous statement.
    if (
      !short &&
      (!/(?:我|自己|咱|\b(?:i|my|we|our)\b)/iu.test(text) ||
        /你|她|他(?![乡处])|别人|另外|另一|如何|该不该|能否|\b(?:you|another|other|their)\b/iu.test(text))
    )
      continue;
    if (plan.positive && /以前|从前|\bused to\b/iu.test(text) && !correction.test(text)) continue;
    const statedAt = spokenAt(item);
    if (plan.when) {
      // A "today" stored yesterday can answer a question about yesterday.
      // Never turn an older "tomorrow" plan into a completed event.
      const stated = new Date(statedAt * 1000);
      const target = new Date(at * 1000);
      if (plan.when === "昨天" && text.includes("今天")) target.setDate(target.getDate() - 1);
      else if (!text.includes(plan.when)) continue;
      if (stated.toDateString() !== target.toDateString()) continue;
    }
    matches.push({
      item,
      text,
      short,
      statedAt,
      changed: correction.test(text),
      terms: plan.terms.filter((t) => text.toLowerCase().includes(t)),
      native: plan.zh === /\p{Script=Han}/u.test(text),
    });
  }
  if (!matches.some((m) => m.short)) return [];
  matches.sort((a, b) => b.statedAt - a.statedAt || Number(b.changed) - Number(a.changed));
  // Language is a tie-breaker only among mentions since the latest
  // correction. Never cross a retraction to get a native-language match.
  const boundary = matches.findIndex((x) => x.changed);
  const inLanguage = matches.find((x, i) => x.native && (boundary < 0 || i < boundary));
  let first = matches[0].changed || plan.current || plan.multiple ? matches[0] : inLanguage || matches[0];
  // "I like tea" is compatible with a more specific variety. Never skip
  // over a change or denial to resolve a question about a subtype.
  const variety = (m) =>
    /(?:喜欢|爱喝)(?!喝?茶)[\p{L}]{1,5}茶|\bi (?:like|love|prefer) (?!to drink |drinking )(?:[\p{L}-]+ ){1,3}tea\b/iu.test(
      m.text
    );
  if (first && plan.variety && !variety(first) && !matches[0].changed) {
    const specific = matches.find((m) => m.changed || variety(m));
    if (specific && !specific.changed) {
      if (ctx.excludeIds?.has(specific.item.id)) return [];
      if (plan.multiple && first !== specific && !ctx.excludeIds?.has(first.item.id)) return [specific, first];
      first = specific;
    }
  }
  if (!first || ctx.excludeIds?.has(first.item.id)) return [];
  // A general "what do I like to drink?" need not bring back an
  // earlier refusal of a different drink. A newer correction still leads.
  const negativeDrink = /不(?:再|喜欢|爱)?喝|不(?:喜欢|爱喝)|\b(?:no longer|not|don['’]t|stopped)\b/iu;
  const skipDenials = plan.drink && !negativeDrink.test(first.text);
  const other = matches.find(
    (x, i) =>
      (first.changed || boundary < 0 || i <= boundary) &&
      !(skipDenials && negativeDrink.test(x.text)) &&
      x.text !== first.text &&
      x.statedAt <= first.statedAt &&
      !ctx.excludeIds?.has(x.item.id) &&
      (x.native === first.native || first.changed || x.changed || plan.multiple || plan.current)
  );
  return other ? [first, other] : [first];
}
