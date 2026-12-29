// Weak cross-session leads. Only after a real user revision in the same
// project. No corpus-specific values or aliases are attached to memories.
import { relatedTerms } from "./recall-lexicon.mjs";
import { topicVector, affinity } from "./recall-links.mjs";

// A few groups of interchangeable values cover everyday short Chinese terms
// which often have no shared bigram. These are not general-purpose synonyms.
const instruments =
  /^(?:小提琴|中提琴|大提琴|钢琴|竖琴|吉他|贝斯|长笛|口琴|架子鼓|单簧管|二胡|琵琶|古筝|violin|piano|flute|cello|guitar|bass|harp|drums?|saxophone)$/iu;
const dimensions = [
  /浓缩咖啡|咖啡|浓缩|拿铁|美式|摩卡|卡布奇诺|花茶|奶茶|乌龙茶?|红茶|绿茶|普洱|可可|果汁|牛奶|豆浆|气泡水|柠檬水|\b(?:coffee|flat white|espresso|latte|mocha|cappuccino|americano|tea|oolong|milk|water|matcha|juice|soda|lemonade|hot chocolate|cocoa)\b/iu,
  /公交|地铁|轻轨|电车|坐车|驾车|自己开车|开车|打车|骑车|自行车|单车|步行|走路|高铁|动车|火车|飞机|航班|轮渡|自驾|出租车|\b(?:subway|metro|tram|rail|train|plane|flight|bus|taxi|ferry|bike|cycling|driving|walking|car)\b/iu,
  /跑步|游泳|瑜伽|健身|散步|快走|慢跑|运动|骑行|徒步|爬山|登山|篮球|网球|跳绳|羽毛球|\b(?:jogging|hiking|cycling|swimming|yoga|skating|running|walking|workouts?|cardio|tennis|badminton|climbing|basketball|golf)\b/iu,
  /凌晨|早晨|早上|上午|中午|下午|傍晚|晚上|夜里|夜间|黄昏|清晨|早起|睡前|午后|晚间|\b(?:dawn|mornings?|noon|midday|afternoons?|evenings?|nights?|midnight|dusk|daytime|bedtime)\b/iu,
  /周[一二三四五六日天末]|星期[一二三四五六日天]|工作日|休息日|\b(?:weekends?|weekdays?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b/iu,
  /^(?:[深浅米墨炭暖冷奶纯天海雾银藏玫粉柠橄]{0,2}[黑白灰蓝红黄紫橙绿青粉棕褐金银]|薄荷绿|琥珀|原木|透明)(?:色|色系)?$|\b(?:black|white|red|orange|yellow|gold|green|blue|purple|pink|brown|grey|gray|silver|amber|navy|teal|ivory|beige|violet)\b/iu,
  /^(?:棉质?|皮革|木质?|实木|金属|竹制?|玻璃|塑料|不锈钢|陶瓷|亚麻|真丝|羊毛|帆布)(?:材质)?$|\b(?:wood|wooden|steel|metal|plastic|leather|bamboo|linen|cotton|silk|ceramic|wool|glass|canvas)\b/iu,
  /电子邮件|邮箱|邮件|电话|短信|微信|语音|视频通话|即时消息|\b(?:email|e-mail|sms|texting|phone call|video call|telegram|whatsapp|wechat)\b/iu,
  /^(?:纯文本|表格|文档|图片|网页|电子书|电子版|纸质版|纸质书|有声书|简报)$|\b(?:pdf|html|markdown|csv|docx|xlsx|json|yaml|txt|epub|paperback|hardcover|audiobooks?|e-?books?)\b/iu,
  /^(?:中文|日文|韩文|英文|法文|德文|汉语|英语|法语|德语|韩语|日语|意大利语|西班牙语|普通话|粤语|简体中文?|繁体中文?)$|\b(?:english|mandarin|chinese|spanish|korean|japanese|french|german|italian|russian)\b/iu,
  /^(?:大号|小号|中号|加大|迷你|小型|中型|大型|轻量|标准|完整版|精简版|small|medium|large|extra large|mini|compact|standard|full|lite)$/iu,
  instruments,
  /(?:早餐|早饭|早午餐|中饭|午饭|午餐|晚饭|晚餐|宵夜|夜宵|breakfast|brunch|lunch|dinner|supper)/iu,
].map((pattern) => new RegExp("^(?:" + pattern.source + ")$", "iu"));
const facets =
  /^(?:颜色|型号|大小|口味|风格|尺寸|材质|日期|时间|地点|价格|预算|版本|方式|样式|地址|格式|样子|字体|参数|路径|设置|主题|账号|大小|配置|链接|类别|次数|数量|colour|color|size|format|budget|price|date|time|address|version|style|method|setting|account|name|material|type|font|flavou?r)$/iu;
// Distinguish a thing chosen ("I prefer oak chairs") from an attribute
// being set ("for the dining room chairs I prefer option one"). In the
// latter case another named owner must not inherit the same decision.
export function namesSubject(label, prior) {
  const pos = prior.toLowerCase().indexOf(label);
  if (pos < 0) return true;
  return (
    /(?:\b(?:for|about|on|of|regarding)(?: the| my| our)?\s*|关于|至于|谈到|说到)$/iu.test(prior.slice(0, pos)) ||
    /^(?:的|这个|的话|这边|[，,：:\s])*(?:我|我们|就|决定|还是|最终|以后|先|已经){0,4}(?:选|定|用|要|改成|喜欢|偏好|更喜欢|准备|打算)/u.test(
      prior.slice(pos + label.length)
    )
  );
}

export function changedValue(text) {
  if (
    text.length > 240 ||
    /(?:也许|推荐|假如|如果|可能|试试|比如|关于|另外|顺便|说到另|换个话题|别的事|另一件|题外话|话说回来|插一句|还有个事|还有一|他人|别人|朋友|预备|临时)|\b(?:regarding|about|also|by the way|unrelated|changing the subject|different (?:topic|subject)|separately|another (?:topic|question|thing)|meanwhile|incidentally|might|perhaps|suggest|instead of|unless|if|example|suppose|maybe|friend)\b/iu.test(
      text
    )
  )
    return;
  const match =
    /(?:改[成用为回选买订]|换[成用回]|现在(?:偏好|喜欢|选择?|用|要|买|订)|我(?:更|还是|就)?(?:偏好|喜欢|选择?|用|要|买|订))\s*([^，。！？,;；?\n]{1,38})|\b(?:switch(?:ed)? (?:back )?to|change(?:d)? (?:it |that )?to|go (?:with|back to)|prefer|choose|chose|pick(?:ed)?|like|love|into|take|use)\s+([^;,.!?\n]{2,56})/iu.exec(
      text
    );
  if (!match) return;
  const value = (match[1] || match[2])
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:那个|这个|一杯|一份|一个|一种)|(?:some|a|an|the)\s+)/iu, "")
    .replace(/(?:吧|了|好了|试试|就行|那[个款]|款| instead| now| these days| nowadays| please)+$/iu, "")
    .trim();
  if (
    value.length < 2 ||
    value.split(/\s+/).length > 5 ||
    /(?:[\/\\<>`]|\b(?:this|that|it|both|for|and|or|then|to|with|my|you|not|no|but)\b|这个|那个|和|还是|或者|以及|但|只在|的话|等|试一试)/iu.test(
      value
    )
  )
    return;
  return value;
}

function words(label) {
  const plain = label.toLowerCase().match(/[a-z]{3,22}/g) || [];
  return [...new Set(plain)].slice(0, 6);
}
// Only a veto, never proof of a relationship. Two clearly different
// types of value ("latte", "Friday") suggest a change of subject.
export function differentKinds(before, after) {
  const norm = (value) => value?.toLowerCase().replace(/^(?:(?:an?|the|some|iced|hot|cold) |[一两]?[杯个份])/iu, "");
  const a = norm(before),
    b = norm(after);
  return !!(a && b && dimensions.some((re) => re.test(a)) && dimensions.some((re) => re.test(b)) && !sameDimension(a, b));
}

function sameDimension(a, b) {
  // Match the whole value. "Orange juice" is a drink, not a colour
  // reference that can link it to a new shirt.
  return dimensions.some((re) => re.test(a) && re.test(b));
}

// A property shared by two different owners is a poor bridge. Prefer a
// replacement value, or a modifier ("another ...") that omits the owner.
export function allowShared(label, value, head, subject) {
  if (!value || !value.endsWith(head)) return false;
  const a = label.slice(0, -head.length).trim(),
    b = value.slice(0, -head.length).trim();
  if (!b || /^(?:另一[个种款套]|其他|另一个|新的?|different|another|other|new|alternative|replacement|cross-)$/iu.test(b))
    return true;
  return !subject && (!facets.test(head) || sameDimension(a, b));
}

export function alternativeKind(label, value) {
  if (
    !value ||
    label === value ||
    label.includes(value) ||
    value.includes(label) ||
    /^(?:其他|这个|那个|东西|选项|计划|安排|方案|option|choice|something|other|one)$/iu.test(label) ||
    /\b(?:[a-z]+)\s+(?:name|budget|color|price|size|style|address|version)\b|的(?:价格|颜色|尺寸|款式)/iu.test(
      label + " " + value
    )
  )
    return;
  // Keep the owner and all other words intact for an explicit polarity
  // switch ("smoking" / "non-smoking" in the same longer expression).
  const positive = (x) => x.replace(/\bnon[ -](?=[a-z]{3,})/iu, "");
  if (positive(label) === positive(value) && (label.includes(" ") || value.includes(" "))) return "category";
  // Check the shared-head rule independently so a rejected sibling cannot
  // come back through semantic similarity.
  const tail = /([a-z]{3,}|[\u3400-\u9fff]{2})$/iu.exec(label)?.[1];
  if (tail && value.endsWith(tail)) return;
  if (
    sameDimension(label, value) ||
    extraDimensions.some((re) => re.test(label) && re.test(value)) ||
    ((dimensions[0].test(label) || drinks.test(label)) && (dimensions[0].test(value) || drinks.test(value)))
  )
    return "category";
  // Word signatures only support the alternative's name. An extra
  // owner or property is not evidence about the subject of the change.
  if (!/^[a-z -]+$/iu.test(label) || !/^[a-z -]+$/iu.test(value)) return;
  // Don't let an adjective such as "red" in "red dress" connect "blue
  // shoes". For a phrase, compare its head nouns, not a shared modifier.
  const compound = label.includes(" ") || value.includes(" ");
  if (compound && dimensions.some((re) => [...label.split(" "), ...value.split(" ")].some((w) => re.test(w)))) return;
  const a = words(label),
    b = words(value);
  if (!a.length || !b.length || a.some((w) => b.includes(w))) return;
  const family = relatedTerms(a);
  const similar = affinity(topicVector(a.join(" ")), b.join(" "));
  if (compound) {
    const head = affinity(topicVector(a.at(-1)), b.at(-1));
    if (!head || head.peak < 0.24) return;
  }
  if (b.some((w) => family.includes(w)) && (similar?.peak || 0) >= 0.23) return "topic";
  if (similar && similar.peak >= 0.46 && similar.score >= 0.5) return "topic";
}

// Only compare whole values. The extra dimensions below apply to leads
// on explicit change questions, not the vetoes used by ordinary recall.
const crafts =
  /^(?:绘画|画画|素描|水彩(?:画)?|油画|摄影|拍照|陶艺|手工|插花|园艺|刺绣|编织|缝纫|剪纸|书法|拼图|雕刻|模型制作|painting|drawing|pottery|photography|embroidery|knitting|sewing|sketching|woodworking|sculpture|weaving|crocheting)$/iu;
const drinks =
  /^(?:[\p{Script=Han}]{1,4}(?:咖啡|拿铁|果汁|奶茶|牛奶|豆浆)|燕麦奶|杏仁奶|椰奶|热茶|酸梅汤|冷萃|冰水|淡茶|白开水|矿泉水|[冷热]?牛奶|(?:oat|soy|almond|coconut|skim|whole) milk|(?:green|black|herbal|iced|hot) tea|cold brew|[a-z]+ juice)$/iu;
const extraDimensions = [
  /^(?:早睡|晚睡|熬夜|早睡早起|晚睡晚起|早起|晚起|赖床|夜猫子|晨型人|(?:(?:early|late) (?:bedtimes?|nights?|mornings?|risers?|sleepers?)|(?:go(?:ing)? to (?:bed|sleep)|stay(?:ing)? up|wak(?:e|ing) up|get(?:ting)? up|sleep(?:ing)?) (?:early|late)|sleeping in|night owls?|early birds?))$/iu,
  /^(?:[\p{Script=Han}]{0,4}(?:猫|狗|犬)|猫咪|小兔子?|仓鼠|鹦鹉|金鱼|乌龟|刺猬|龙猫|(?:pet )?(?:cats?|dogs?|pupp(?:y|ies)|kittens?|hamsters?|rabbits?|parrots?|goldfish))$/iu,
  crafts,
  /^(?:手写|手工抄写|键入|键盘(?:输入|打字)?|打字|语音输入|口述|听写|手写输入|拼音输入|五笔|输入法|typing|handwriting|dictation|voice input|touch typing)$/iu,
  /^(?:冰激凌|冰淇淋|雪糕|巧克力|布丁|奶酪|蛋糕|点心|甜甜圈|提拉米苏|糖果|曲奇|饼干|冰沙|奶冻|甜品|马卡龙|泡芙|ice cream|cake|chocolate|pudding|gelato|cookies?|cupcakes?|doughnuts?|brownies?|sweets?)$/iu,
  /^(?:面条|拉面|米饭|炒饭|米粉|馒头|三明治|意面|意大利面|汉堡|披萨|饺子|面包|盖饭|pizza|sandwich(?:es)?|pasta|noodles|rice|burgers?|dumplings|tacos?|wraps?|bread|salad|sushi)$/iu,
  drinks,
];

// Only a user describing a change in hobbies can bridge a craft, an
// instrument or reading. Avoid treating all activities as interchangeable.
const hobby = (value) =>
  crafts.test(value) ||
  instruments.test(value) ||
  /^(?:看书|读书|阅读|写作|写诗|reading|creative writing|writing poetry)$/iu.test(value);
export function activitySwitch(before, after, text) {
  return (
    before !== after &&
    hobby(before) &&
    hobby(after) &&
    /改练|开始练|喜欢|改学|改玩|现在.+练|\b(?:taken up|prefer|enjoy|play|playing|practice)\b/iu.test(text)
  );
}

// A shared activity is a constraint. It never turns a bare noun or the
// assistant's suggestion into something the user has actually said.
const contexts = [
  /通勤|上班|下班|去公司|\b(?:commut\w*|to work|to the office)\b/iu,
  /旅行|旅游|出差|度假|\b(?:travel|trip|holiday|vacation)\b/iu,
  /早餐|早饭|早上|清晨|早晨|\b(?:breakfast|morning)\b/iu,
  /午餐|午饭|中午|\b(?:noon|lunch)\b/iu,
  /晚餐|晚饭|晚上|夜宵|\b(?:evening|supper|dinner)\b/iu,
  /联络|联系|通知|\b(?:contact|reach|notify)\b/iu,
  /健身|锻炼|运动|\b(?:exercise|workouts?|fitness)\b/iu,
];
function distinctContext(before, after) {
  const prior = contexts.filter((re) => re.test(before));
  const next = contexts.filter((re) => re.test(after));
  return !!(prior.length && next.length && !prior.some((re) => next.includes(re)));
}

const unsafeChange =
  /[?？“”「」"<>`\n]|据说|听说|据传|别人|朋友|同事|妈妈|爸爸|室友|客户|孩子|家人|公司(?:的|要)|另一|代替|别的|另外|顺便|举例|假设|建议|好像|可能|或许|也许|准备|计划|打算|试试|暂时|临时|今天|明天|下周|只是|仅限|只限|曾经|没有|并非|不再|改过|别改|请勿|不要|如果|假如|要是|还是.*还是|帮|替我|(?<!迷)你|(?<!吉)他|她|大家|用户|助手|引用|重复|翻译|\b(?:not|never|no|don['’]t|might|maybe|would|unless|if|possibly|consider|should|could|plan|planning|temporar\w*|today|tomorrow|yesterday|suggest|example|another|other|friend|family|client|partner|parents?|brother|sister|he|she|they|someone|we|you|repeat|translate|instead of|said|heard|used to|also|probably|just for)\b/iu;

// Anchored at both ends so an object, third-party owner or qualifying
// instruction in the surrounding sentence cannot be silently removed.
const simpleValue =
  /^(?:(?:我)?(?:改(?:了)?主意了?|反悔了?|想清楚了|想好了|想了想)[，,。!！ ]*)?(?:我|那就|还是|现在|决定|以后){0,3}(?:改[成用为回选买订]|换[成用回]|(?:更|就|还是)?(?:偏好|喜欢|选择?|用|要|买|订))\s*([^，。！？,;；?\n]{1,38})[。！!]?$/u;
const simpleEnglish =
  /^(?:(?:I(?:['’]ve| have)? changed my mind|on second thought|actually)[.,! ]+)?(?:I(?:['’]ve| have|['’]ll)? |let['’]s )?(?:now )?(?:switch(?:ed)? to|change(?:d)? (?:it |that )?to|go (?:with|back to)|prefer|choose|chose|pick(?:ed)?|like|love|take|use)\s+([^;,.!?\n]{2,56})[.!]?$/iu;
// A self-contained choice can be surrounded by a greeting, a separate
// change-of-mind cue, and a neutral request for help. Discard nothing
// else (no owner, negation, conditional, topic change, or trailing fact).
const neutralQuestion =
  /^(?:(?:can|could|would) you (?:please )?help(?: me)?(?: (?:with|on) (?:that|this|it))?|any (?:ideas|tips|suggestions|thoughts)|what do you think|能帮我吗|有什么建议|你怎么看)[?？]$/iu;
const changeCue =
  /^(?:(?:I(?:['’]ve| have)? )?(?:just |actually |really |finally |recently )?(?:changed my mind|had a change of heart)(?: recently| after all)?|on second thought|(?:我)?(?:最近|刚才|终于)?(?:改(?:了)?主意了?|改变(?:了)?主意了?|反悔了?|想好了|想清楚了))[.!。！]?$/iu;
export function simpleChange(text) {
  const parts = text
    .trim()
    .split(/(?<=[。！？!?])|(?<=\.)\s+/u)
    .map((x) => x.trim())
    .filter(Boolean);
  if (parts.length > 1 && neutralQuestion.test(parts.at(-1))) parts.pop();
  if (parts.length > 1 && /^(?:hey|hi|hello|ok|okay|well|嗨|你好)[.!。！]$/iu.test(parts[0])) parts.shift();
  if (!parts.length) return;
  parts[0] = parts[0].replace(/^(?:(?:hey|hi|hey there|hello|okay|ok|well|actually|so|嗯|好吧|嗨|那)[,， ]+){1,3}/iu, "");
  if (parts.length === 2 && changeCue.test(parts[0])) parts.shift();
  if (parts.length !== 1) return;
  const clause = parts[0].replace(/^i(?:['’]m| am) (?:really |now |currently |more )?into /iu, "I prefer ");
  if (unsafeChange.test(clause) || !(simpleValue.test(clause) || simpleEnglish.test(clause))) return;
  return changedValue(clause);
}

// A present habit can differ without the word "switch". Never use this
// in decisionSignal, the write path, a lastSignalId, or without the old
// statement. Require a change of time, an activity and a concrete value.
const routineZh =
  /^(?:我)?(?:从(?:现在|这周|本周|这月|本月)起|现在|如今|近来|最近|以后|往后|今后|这阵子|这段时间)(?:我|都|每天|平时|只|更|爱|喜欢|固定在|是|早晨|早上|早餐|早饭|中午|午饭|午餐|晚饭|晚餐|晚上|通勤|靠){0,6}(?:改成|改为|改|开始)?(骑|乘坐|乘|坐|开|搭|喝|练|用|吃)?([\p{L}]{1,12}?)(?:去公司|去上班|上下班|上班|通勤|联系我|联络我|通知我|锻炼|健身)?(?:了|啦)?[。！!]?$/u;
const routineEn =
  /^(?:(?:these days|nowadays|from now on|as of now|now),? I |I (?:now|currently) )(?:(?:only|usually|always|just) )?(?:(?:prefer|like|use|take|ride|drink|eat|go by) (?:(?:the|an?) )?([a-z]+(?: [a-z]+){0,2}?)|(cycle|bike|walk|drive|swim|jog|run))(?: to (?:work|the office)| for (?:my commute|exercise))?[.!]?$/iu;
const contactEn =
  /^(?:these days|nowadays|from now on|as of now|now),? (?:reach|contact) me by ([a-z]+(?: [a-z]+)?)[.!]?$/iu;
export function routineChange(text) {
  if (unsafeChange.test(text) || /没|不|先|吗|呢|想|试|吧|再说|曾|给|(?:最好|只为)/u.test(text)) return;
  // "Now tea" or "最近牛奶" could be an order, a search or a fragment.
  // Keep the activity verb (or an explicit commute/contact/routine).
  const started = /^(?:I(?:['’]ve| have) taken up|I started) ([a-z]+(?: [a-z]+)?) instead[.!]?$/iu.exec(text);
  if (started && hobby(started[1])) return started[1].toLowerCase();
  if (
    /[\p{Script=Han}]/u.test(text) &&
    !/骑|乘|坐|开车|搭|喝|练|用|吃|固定在|喜欢|去公司|上班|下班|通勤|联络|联系|锻炼|健身|改[成为]|走路|步行/u.test(text)
  )
    return;
  const m = routineZh.exec(text);
  if (m) {
    const bare = m[2].toLowerCase();
    if (m[1] === "骑" && bare === "车") return "骑车";
    if (m[1] === "开" && bare === "车") return "开车";
    return bare;
  }
  const play =
    /^(?:(?:These days|Nowadays|Now),? I|I (?:now|currently)) (?:prefer |enjoy )?(?:play(?:ing)?|practic(?:e|ing)) (?:the )?([a-z]+)[.!]?$/iu.exec(
      text
    );
  if (play && hobby(play[1])) return play[1].toLowerCase();
  const en = routineEn.exec(text) || contactEn.exec(text);
  if (!en) return;
  const value = (en[1] || en[2]).toLowerCase();
  const forms = {
    cycle: "cycling",
    bike: "cycling",
    walk: "walking",
    drive: "driving",
    swim: "swimming",
    jog: "jogging",
    run: "running",
    phone: "phone call",
  };
  return Object.hasOwn(forms, value) ? forms[value] : value;
}
export function contextAgrees(prior, after) {
  return !distinctContext(prior, after);
}
export function explicitlyChose(text, label) {
  const value = changedValue(text);
  return value === label && (simpleValue.test(text) || simpleEnglish.test(text));
}
