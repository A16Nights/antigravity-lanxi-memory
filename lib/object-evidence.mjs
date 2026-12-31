// Find original utterances about marked possessions. A label or model is
// evidence for a search, never a unique ID. Do not persist these matches.
import { equipment } from "./turn-variants.mjs";
import { boundedTurns } from "./decision-thread.mjs";

const kinds = [
  ...equipment,
  { words: ["小提琴"], action: /琴弓|琴弦|弦|调音|音准|拉琴|音色/u },
  { words: ["缝纫机"], action: /跳针|压脚|底线|卡线|断线|踏板|线轴/u },
  { words: ["吉他", "木吉他"], action: /拨片|弦|音准|品丝|琴颈|琴桥|音色/u },
  { words: ["行李箱", "拉杆箱", "旅行箱"], action: /拉杆|轮子|把手|拉链|托运|关不上|装不下/u },
  { words: ["电子书阅读器", "电纸书", "墨水屏阅读器"], action: /翻页|屏幕|残影|卡顿|开机|背光|没电/u },
  { words: ["平板电脑", "平板"], action: /触控|屏幕|充电|开机|电池|手写笔|死机/u },
  { words: ["机械键盘", "键盘"], action: /键帽|轴体|按键|失灵|连击|空格|敲击/u },
  { words: ["保温杯", "保温瓶"], action: /盖子|内胆|漏水|保温|喝水|杯盖/u },
];
const nouns = new Map(kinds.flatMap((g) => g.words.filter((w) => !/^(?:滚筒|波轮)$/u.test(w)).map((w) => [w, g])));
const terms = new RegExp([...nouns.keys()].sort((a, b) => b.length - a.length).join("|"), "gu");
const foreign =
  /表[兄弟姐妹]|堂[兄弟姐妹]|同事|同学|朋友|舍友|室友|亲戚|爷爷|奶奶|外公|外婆|祖母|祖父|姑姑|舅舅|长辈|爱人|丈夫|妻子|对象|儿子|女儿|我[爸妈姐哥弟妹]|父亲|母亲|姐姐|哥哥|妈妈|爸爸|弟弟|妹妹|邻居|他们|她们|他的|她的|别人|家人|借|租|公[用共]|共享|海报|广告|商店|店里|路边|网上|二手平台|店主|客户|同款|一样的/u;
const doubtful =
  /打算|准备|计划|想买|想换|如果|假如|比如|例子|建议|推荐|记不清|说错|记错|听说|似乎|可能|好像|应该|据说|听人|假设|撤回|不是|不要|别记|没买|没用过|梦|[？?…]/u;
// A change of two wheels is not evidence of two suitcases.
const component =
  /(?:换(?:了|成)?|更换|修了|装了|加了|补了|买了)(?:[一二三四两几]个?|一副|一组|一套|一块|两条|一条|一只|一张)?(?:全新|新|旧)?的?(?:轮子|轮胎|电池|屏幕|天线|开关|键盘|按键|灯泡|拉链|背带|手柄|车座|坐垫|车胎|脚踏|琴弦|笔尖|镜头|车铃|内胆|踏板|刹车片|内存|硬盘|肩带|琴弓|皮带)/gu;
const multiple =
  /两[台辆副个把支部件双只]|[三四几多][台辆副个把支部件双只]|第[二三四]|另外|另一|又买|再买|还有一|又添|换了(?:同款|一[台辆副个把支部件双只])|[和跟与及、]|它们|分别|各自|成对|同型号|一样的/u;
const disposedEvidence =
  /不再|不用了|放弃|报废|退货|换掉|丢了|被偷|丢失|遗失|卖掉|卖了|卖给|卖出|转手|转[卖送让给]|归还|送[人给走出]|撕掉|不见了|弄丢|扔了|换了新|淘汰|不属于|停用|换成/u;
const disposed = (text) => disposedEvidence.test(text.replace(component, "部件已维修"));
const parts =
  /^(?:的)?(?:店|商店|包|箱|外套|架|贴纸|照片|贴膜|模型|保护套|壳|挂件|广告|教程|配件|充电器|说明书|海报|专用|背带|电池|包装|维修店|盒子|价格|售后|套装|视频|图案|样品|专卖)/u;
const owned =
  /(?:我(?:们)?(?:家|的|个人|这|那|自己|在用|买|养)|家里|咱家|自己|送我的|我(?:又|刚刚?|今天|昨天|最近|终于|刚才|正在|已经|又把|刚把){0,4}(?:把|用|拿|修|给|擦|骑|翻出|找到|推|搬|带|抱|换|整理|买|找出|收拾))/u;
const endOfOwner =
  /(?:^|我|家|里|[的台部辆个把副件支双只]|送我|买来|买了|给|用|把|取出|拿出|找到|装上|翻出|带上|骑|修好|修了|收拾|擦了|[，,])$/u;

// Keep hardware suffixes and sticker material. e.g. X9 Pro, X9 Max and
// X90 are different. Restrict the alphabet before removing separators.
const number = /([a-z]{1,6}[ -]?\d{1,4}(?:[ -]?[a-z]{1,6})?(?:[ -]?\d{1,3})?(?:[ -](?:pro|max|ultra|plus|mini))?)$/iu;
const emblem =
  /(贴着|贴有|带有?|印着|印有|刻着|刻有|绣着|绣有|缝着|缝有|有)(?:一[枚张个幅只颗块])?([\u3400-\u9fff]{2,10})的$/u;
function mark(prefix) {
  const tag = emblem.exec(prefix);
  if (tag && endOfOwner.test(prefix.slice(0, tag.index)) && !/[的和与或及、是没]|另外|不是/u.test(tag[2])) {
    const kind = tag[1][0];
    if (!/[带有]/u.test(kind) || /贴纸|图案|贴花|标志|花纹|印花|徽章|布章|刻字|图标|刺绣|标签|标记/u.test(tag[2])) {
      const technique = /[带有]/u.test(kind) || /贴纸|贴花|布章|图案|刺绣|刻字/u.test(tag[2]) ? "" : kind;
      return "mark/" + technique + tag[2];
    }
  }
  const model = number.exec(prefix.replace(/(?:型|型号)?的?$/u, ""));
  if (model && endOfOwner.test(prefix.slice(0, model.index)))
    return "model/" + model[1].toLowerCase().replace(/[ -]/gu, "");
}

// Subject before mark: “我的背包上绣着山茶花”。 Only a complete,
// delimited descriptor may match; never strip an arbitrary trailing clause.
function rearMark(after) {
  const m =
    /^(?:的)?(?:上面?|下面?|正面|背面|背后|前面|外壳|表面|侧面|盖子|车架|机身|琴身|箱体|左边口袋|右边口袋|机壳|底部|侧边)?(?:上|里)?((?:贴[着有]|带有?|印[着有]|刻[着有]|绣[着有]|缝[着有]|有)(?:一?[枚张幅个块])?[\u3400-\u9fff]{2,10})(?:[，。！,!.]|$)/u.exec(
      after
    );
  if (!m) return;
  return mark(m[1].replace(/^(贴着|贴有|印着|印有|带有|有)([枚张幅块])/u, "$1一$2") + "的");
}

// A detected but unsafe qualifier must not fall through to partial matching.
export function objectClue(text) {
  if (!text || text.length > 156) return;
  const matches = [...text.matchAll(terms)];
  if (!matches.length) return;
  const hit = matches[0],
    word = hit[0],
    group = nouns.get(word);
  const before = text.slice(0, hit.index).trimEnd(),
    after = text.slice(hit.index + word.length).trimStart();
  const postfix = /^(?:型号(?:为|是)?|是)?([a-z][a-z0-9 -]*\d[a-z0-9 -]*)/iu.exec(after);
  const prefix = mark(before);
  const suffix = endOfOwner.test(before) && rearMark(after);
  const key = prefix || suffix || (postfix && endOfOwner.test(before) && mark(postfix[1].trim()));
  const qualified =
    !!key || /[a-z]\s*-?\s*\d|贴纸|图案|印着|绣着|刻着|贴有|布章|花纹|印有|刻有|贴着|缝着|刻字/iu.test(text);
  const invalid =
    (matches.length !== 1 &&
      !(
        matches.length === 2 &&
        /笔记本电脑|手提电脑|笔电|笔记型电脑/u.test(word) &&
        /(?:修好|更换|换|修|清理|清洁|擦|维修)了?(?:个|一[块个副])?(?:新|旧)?(?:机械)?键盘/u.test(after)
      )) ||
    parts.test(after) ||
    (!!postfix &&
      /^(?:[+./_#-]|\d|[一二三四五六七八九十\d]+代|改款|升级版|专业版|标准版|增强版|青春版|旗舰版|限量版)/u.test(
        after.slice(postfix[0].length)
      )) ||
    foreign.test(text) ||
    multiple.test(text.replace(component, "部件已维修")) ||
    doubtful.test(text) ||
    !!(prefix && (postfix || (suffix && suffix !== prefix))) ||
    (!!postfix && parts.test(after.slice(postfix[0].length)));
  return { group, word, key, qualified, invalid, descriptive: !!suffix && !prefix };
}
export function objectTopic(topic) {
  const clue = objectClue(topic);
  if (clue && (clue.qualified || topic === clue.word)) return clue;
}
export function activeObject(text, clue, query) {
  return (
    !clue.invalid &&
    !!clue.key &&
    owned.test(text) &&
    !disposed(text) &&
    !/新买|刚买|新[的款]|买了|又买|新添|新到|入手|新换|刚换的|新购|新拿到|从店/u.test(text) &&
    (!query ||
      (/它(?!们)/u.test(query) &&
        clue.group.action.test(query) &&
        !foreign.test(query) &&
        !multiple.test(query) &&
        !/旁边|附近|另外|其实|说的|它[上下前后]面|它那|指的|语音助手|[她他]的/u.test(query)))
  );
}

// A bounded probe with both ends of each alternate noun. Only the caller
// can validate an utterance for its purpose, scope, project and time.
export function objectHistory(db, clue, { scope = { sql: "", args: [] }, at }, check) {
  if (clue.invalid || (clue.qualified && !clue.key)) return [];
  const words = clue.group.words.filter((w) => nouns.has(w));
  // Constrain a crowded category by a necessary two-character feature.
  // Models may be split or hyphenated. Accept either tokenization.
  const label = clue.key?.startsWith("mark/") && clue.key.slice(5).replace(/^[贴刻印绣缝](?=.{2})/u, "");
  const marker = label ? label.slice(0, 2) : undefined;
  const model = clue.key?.startsWith("model/") ? clue.key.slice(6) : undefined;
  const items = boundedTurns(db, words, { at, scope, limit: 32, marker, model });
  if (!items) return clue.qualified ? [] : undefined;
  const found = [],
    labels = new Set();
  for (const item of items) {
    const row = check(item);
    if (!row) continue;
    const other = objectClue(row.text);
    if (other?.group !== clue.group) continue;
    if (row.veto) {
      if (!other.key || other.key === clue.key) return [];
      continue;
    }
    // A transfer can mention another person as the new owner. It can
    // veto reuse of an old identity, but cannot prove current ownership.
    if (
      clue.key &&
      other.key === clue.key &&
      disposed(row.text) &&
      !doubtful.test(row.text) &&
      (/(?:我(?:们)?(?:把|将)|我的|我那).{0,40}(?:卖给|转手|送给|转给|转送|转让)/u.test(row.text) ||
        (!owned.test(row.text) && !foreign.test(row.text) && /那[台辆副个把支部件双只]/u.test(row.text)))
    )
      return [];
    if (!owned.test(row.text) || foreign.test(row.text)) continue;
    if (multiple.test(row.text.replace(component, "部件已维修")) && clue.key && other.key === clue.key) return [];
    if (other.invalid || !other.key) continue;
    labels.add(other.key);
    if (other.key === clue.key) found.push({ ...row, qualified: true, terms: [other.word] });
  }
  if (!clue.key) return labels.size > 1 ? [] : undefined;
  found.sort((a, b) => a.statedAt - b.statedAt);
  // A sale, loss, replacement or second acquisition divides histories.
  const distinct = found.filter((r, i) => !found.slice(i + 1).some((x) => x.text === r.text));
  if (
    distinct.some(
      (r, i) =>
        (i < distinct.length - 1 && disposed(r.text)) ||
        (i > 0 &&
          /(?:刚|又|再|新|重新)?(?:买了|添了|入手|买的|购入|到手|收到一)/u.test(r.text.replace(component, "部件已维修")))
    )
  )
    return [];
  return distinct;
}
export function latestObject(rows) {
  const last = rows?.at(-1);
  if (!last || disposed(last.text) || rows.at(-2)?.statedAt === last.statedAt) return;
  return last;
}
