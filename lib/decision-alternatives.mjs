// Weak cross-session leads. Only after a real user revision in the same
// project. No corpus-specific values or aliases are attached to memories.
import { relatedTerms } from "./recall-lexicon.mjs";
import { topicVector, affinity } from "./recall-links.mjs";

// A few groups of interchangeable values cover everyday short Chinese terms
// which often have no shared bigram. These are not general-purpose synonyms.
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
  /(?:小提琴|中提琴|大提琴|钢琴|竖琴|吉他|贝斯|长笛|口琴|架子鼓|单簧管|二胡|琵琶|古筝|violin|piano|flute|cello|guitar|bass|harp|drums?|saxophone)/iu,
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
  // Check the shared-head rule independently so a rejected sibling cannot
  // come back through semantic similarity.
  const tail = /([a-z]{3,}|[\u3400-\u9fff]{2})$/iu.exec(label)?.[1];
  if (tail && value.endsWith(tail)) return;
  if (sameDimension(label, value)) return "category";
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
