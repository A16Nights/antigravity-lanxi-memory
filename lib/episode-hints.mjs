// Independent cues, in order: what was done in a previous episode, a
// concrete way to resume it, then a compatible step / tool in a dependent
// turn. These are related activities, NOT synonyms or facts about a person.
// No expansion of manual search, no new edges, no background computation.
import { boundedTurns } from "./decision-thread.mjs";

const activities = [
  [
    "垂钓 钓鱼 海钓 路亚",
    /抛竿|甩竿|甩杆|下钩|打窝|出钓|野钓|筏钓/u,
    /饵|红虫|蚯蚓|鱼钩|鱼漂|浮漂|鱼线|子线|鱼护|提竿|咬钩|上钩|摘钩/u,
  ],
  [
    "旧书店 二手书 二手书店 旧书铺",
    /淘(?:旧)?书|淘旧刊|淘古籍|淘绝版/u,
    /开(?:着|门|业)|营业|旧刊|绝版|书架|关门|老板|书摊/u,
    "place",
  ],
  [
    "耳机 耳麦",
    /头戴式|入耳式|半入耳|挂耳式|骨传导/u,
    /[左右](?:耳|声道)|[左右](?:边|侧).{0,6}(?:响|声|听)|耳罩|戴久|降噪|夹耳/u,
    "thing",
  ],
  [
    "烤蛋糕 做蛋糕 烘焙蛋糕 烘烤蛋糕 戚风蛋糕 海绵蛋糕 磅蛋糕",
    /戚风|海绵蛋糕|做纸杯蛋糕|做瑞士卷|烤磅蛋糕/u,
    /打发|翻拌|消泡|蛋白|预热|隔热|脱模|烤箱|塌陷|倒扣|烤糊/u,
  ],
  [
    "高铁 动车 城际列车",
    /[坐搭乘赶].{0,10}(?:动车|高铁|城际列车)/u,
    /站台|候车|检票|行李|进站|换乘|车厢|下车|坐过站|身份证/u,
  ],
  [
    "书法 毛笔字 练字 临帖",
    /临帖|临摹.{0,5}帖|帖.{0,4}临摹|(?:练|写|学|临|以前的|落下的|荒废的)[楷行草隶篆]书|练[楷行]体/u,
    /宣纸|墨|镇纸|笔锋|字帖|砚|毛毡|桌(?:子|面).{0,4}(?:护|垫|盖|弄)/u,
  ],
  [
    "攀岩 爬岩壁 抱石 岩馆",
    /垂直.{0,4}(?:墙|壁)|攀岩墙|上岩壁|岩馆|爬岩点/u,
    /爬到顶|登顶|安全绳|保护绳|指力|脚点|攀岩鞋|镁粉|完攀|岩点/u,
  ],
  ["陶艺 做陶器 做陶瓷 做陶杯 拉坯", /拉[胚坯]|上釉|捏陶|修坯|烧窑/u, /转盘|拉坯机|釉|陶泥|窑|烧制|烧裂|开裂|泥坯|坯体/u],
  ["芭蕾 足尖舞", /舞蹈.{0,6}(?:教室|压腿)|练舞|舞房|舞室/u, /足尖鞋|脚尖鞋|把杆|芭蕾|立足尖/u],
  ["木工 木匠 榫卯", /榫卯|做木架|做木.{0,2}(?:桌|椅|柜)|刨木头|刨木板/u, /锯|刨|砂纸|木屑|打磨|凿子|划线|开榫/u],
  ["潜水 深潜 水肺", /气瓶.{0,5}(?:水|海)|下潜|穿潜水服|水肺/u, /调节器|配重|气压|减压|面镜|蛙鞋|潜伴|浮力|耳压|气瓶/u],
  ["瑜伽 阿斯汤加", /阿斯汤加|阴瑜伽|哈他|空中瑜伽|练下犬式|拜日式/u, /瑜伽垫|铺巾|体式|呼吸|伸展|拉伸|头倒立|冥想/u],
  [
    "织毛衣 编织 针织 织围巾 钩针",
    /钩.{0,5}(?:围巾|帽子|玩偶|毯子|毛衣)|打毛线|织.{0,5}(?:围巾|毛衣|帽子)|拿起棒针/u,
    /线团|数针|起针|针数|起链|针脚|加针|收针|毛线|漏针/u,
  ],
  [
    "烤面包 做面包 烘焙面包 吐司 欧包",
    /酸种|烤法棍|做贝果|烤欧包|做欧包|做可颂/u,
    /发酵|酵母|出膜|揉面|醒发|排气|割包|蒸汽|面团/u,
  ],
  ["骑马 马术 跑马", /备鞍|上鞍|马场|学障碍赛|试马/u, /马蹄|缰绳|马鞍|脚蹬|马镫|马靴|骑姿|上马/u],
  ["射箭 弓箭 射艺", /反曲|复合弓|弓道|拉弓/u, /护臂|护指|拉距|瞄准|箭靶|靶心|弓弦|脱靶/u],
  ["花滑 滑冰 花样滑冰 冰场", /冰上|上冰|溜冰|冰场|滑真冰/u, /冰刀|磨刀|刀刃|旋转|跳跃|外刃|内刃|冰鞋/u],
  ["寿司 紫菜卷 海苔卷", /卷.{0,5}(?:紫菜|海苔)|做手卷|做饭卷|握寿司/u, /竹帘|米醋|寿司醋|铺饭|醋饭|切卷|铺米|卷帘/u],
  ["咖啡 手冲 意式浓缩", /手冲|打奶泡|拉花|磨豆|浅烘|深烘|冷萃/u, /萃取|滤纸|闷蒸|粉水比|磨豆|滤杯|流速|注水|研磨|豆子/u],
  [
    "观星 天文观测 看星星 观测星空",
    /赤道仪|找星座|流星雨|追星轨|架天文镜/u,
    /望远镜|对极轴|云层|光害|光污染|目镜|星图|极轴|镜筒/u,
  ],
  [
    "缝纫 裁缝 做衣服 缝衣服",
    /改.{0,4}(?:裤脚|裤腿|裙摆|袖口)|做件衣服|裁布|改衣服/u,
    /留.{0,3}(?:布边|缝份)|针脚|锁边|剪裁|量身|压脚|包边|缝线/u,
  ],
  ["长跑 马拉松 半马 全马", /跑半程|半马|全马|跑长距离|跑个十公里/u, /配速|补给|撞墙|跑鞋|步频|跑姿|拉伸|完赛|计时芯片/u],
  ["羽毛球 羽球", /劈吊|高远球|反手挑球|搓网前球/u, /后场|网前|杀球|挥拍|扣杀|步法|挑球|拍线|发球/u],
  ["风筝 纸鸢", /放纸鸢|扎纸鸢|做纸鸢|放.{0,4}风筝/u, /线轮|放线|风向|起飞|收线|断线|尾巴|竹条/u],
  [
    "爬山 登山 登顶 徒步上山",
    /登高|上山看|爬高峰|山径|走山路|爬长坡/u,
    /登山杖|鞋|爬坡|海拔|缆车|山顶|爬到顶|下山|护膝/u,
  ],
  ["围棋 下棋 对弈", /下快棋|复盘棋局|对弈|打谱/u, /死活|定式|打劫|收官|官子|布局|落子/u],
  ["冲浪 趴板 滑浪", /追浪|海边玩板|浪点|上浪板/u, /脚绳|上板|起乘|站板|划水|浪头/u],
  ["摄影 拍照 拍星空", /拍星轨|拍延时|拍夜景|长曝光/u, /快门|脚架|光圈|感光度|曝光|降噪|构图/u],
  ["弹钢琴 练琴 学钢琴", /练音阶|练琶音|练哈农|练肖邦/u, /踏板|指法|琴键|八度|节拍器|左右手/u],
  ["园艺 种花 养花", /扦插|给花换盆|给花松土|育苗/u, /生根|根系|枝条|排水|浇透|花土|基质|盆底|腐烂/u],
  [
    "焊接 电路板 电子制作 焊锡 电路焊接 电子电路焊接",
    /烙铁|焊台|焊元件|锡丝|焊点/u,
    /上锡|焊锡|锡丝|少.{0,4}锡|焊盘|虚焊|助焊剂|焊脚/u,
  ],
  ["披萨 比萨 匹萨", /玛格丽特|自制薄底|烤薄底|柴火窑/u, /饼底|面饼|比萨酱|马苏里拉|饼边/u],
  ["皮划艇 独木舟 划艇 划船", /(?<!皮)划.{0,4}艇|下水划|划.{0,4}舟/u, /船桨|桨叶|划桨|翻船|救生衣|入水角度/u],
  ["小提琴 中提琴 大提琴 二胡 弦乐", /练.{0,4}弓|运弓|拉弦|练揉弦/u, /松香|琴弦|擦弓|弓毛|琴桥|弓杆/u],
  ["极光 北极光 南极光", /守.{0,5}绿光|去追光|北边.*极夜/u, /地磁|太阳风|磁暴|云量|纬度/u],
  ["油画 画油画 绘画", /画布|写生|画静物|架画架|调色板/u, /松节油|刮刀|油彩|亚麻仁油|油画笔/u],
  ["游泳 仰泳 自由泳 蛙泳 蝶泳", /游泳池|泳道|下泳池|去游水/u, /耳塞|泳帽|泳镜|泳衣|水性/u],
  ["跆拳道 空手道 武术 散打", /道馆|武馆|道场|练腿法/u, /横踢|踢腿|劈板|黑带|品势|护具|侧踢|脚靶/u],
].map(([topics, lead, follow, kind = "activity"]) => ({ words: topics.split(" "), lead, follow, kind }));

const unrelated =
  /(?:^|[，,。])(?:他|她|他们|她们|大家)(?!们的)|我(?:的|家|那)?(?:哥|姐|弟|妹|爸|妈|表[哥姐弟妹]|堂[哥姐弟妹]|外公|外婆|爷爷|奶奶|叔叔|舅舅|爱人|丈夫|妻子|女友|男友)|代他|代她|儿子|女儿|亲戚|同学|同事|舍友|室友|邻居|朋友|孩子|妈妈|爸爸|姐姐|哥哥|弟弟|妹妹|家人|他[的们]|她[的们]|别人|外人|路人|新闻|听说|听人|据说|有人|[你您]|代替|转述|报道|电影里|故事里|网上|广告|视频里|梦[里见]|小说|节目|教程|攻略|介绍|推荐|假如|如果|比如|举例|假设|故意|开玩笑|不是真的|取消|不再|没有(?!掌握|学会|弄懂|做好|成功)|没[去试做]|从没|从未|并未|不想|不去|(?<!想)放弃|不打算|其实|否认|改了|改口|算了|作废|说错|说的|指的|另外|换个|不是|或是|或者|一起|同时|[与、]|分别|第二家|另一|还有|顺便|借来|租来|送人|转让|卖掉|丢了|过世/u;
const resume =
  /又|再次|重[拾新]|还想再|再去|接着|恢复|继续|隔了很久|隔了好久|再(?:跑|参加|试|做|练|来|学|回|挑战|爬|划|放|上)/u;

export function episodeStart(text) {
  if (
    typeof text !== "string" ||
    text.length < 7 ||
    text.length > 56 ||
    !/又|再|重|以前|继续|恢复|接着|过去|隔了|那[把个副家款]|那.{0,4}地方/u.test(text)
  )
    return;
  const found = activities.filter((g) => g.lead.test(text));
  if (!found.length) return;
  const g = found[0];
  if (
    found.length !== 1 ||
    unrelated.test(text) ||
    /和|跟(?!课|练)|打算换|想换|看上|看中|看别人|买[了过]|买一|考虑买|你看|想知道/u.test(text)
  )
    return { blocked: true };
  if (g.kind === "thing") return /我|那[个款副]|从.{0,5}翻出/u.test(text) ? g : undefined;
  if (g.kind === "place") return /以前|过去|常去|上次/u.test(text) && /那[个家间]/u.test(text) ? g : undefined;
  return resume.test(text) ? g : undefined;
}

// Scope the activity to the speaker's own verb. A bookstore sign, a
// theatre audience or a coffee shop are not evidence of participation.
const incidental =
  /教程|小说|报名表|说明书|文章|照片|报道|节目|图案|售票|店名|招牌|手册|纪念品|观众|演员|志愿者|旁边|隔壁|对面|设计|海报|广告|邮件|比赛现场|拍过|看过|读过|展览|表演|演出|宣传|路过|途经|门口|直播|转播|纪录片|电视剧|动漫|漫画|书名|账号|教学视频|剧本|标题|展馆|角色扮演|扮演|打工|上班|店员|兼职|照片|杂志/u;
// Only strip bounded time / location modifiers next to a genuine subject
// and verb. A second actor or a report does not count.
const timeWord =
  /^(?:前[几两]天|前阵子|前两年|第一年|中学时|小学时|大学时|高[中一二三]时|在校时|毕业时|寒假|暑假|周[一二三四五六日天]|周末|[上那][回次周天年]|第一次|初次|小时候|从小|曾经|最近|每次|过去|以前|昨天|去年|当年|后来|那时|当初|早年|之前|头一[次回]|刚开始|一开始|一直记得)[，,]?/u;
const doing =
  /^(?:[一两二三四五六七八九十几\d]+(?:年|个?月|次|周)的?|一段时间|一阵子|总是|经常|常常|刚|在家|在|曾|初|也|还|就|只|又|开始|自学|学会|参加过?|挑战过?|练习过?|入门|学[着过了]?|练[过了]?|做[过了]?|去过?|尝试过?|试过|喜欢|乘坐|搭乘|[坐赶跑玩]过?|手冲|看过?|[磨冲煮泡打跳弹放画种养骑写下烤钩滑编扎]|半程|全程|自己|亲自|第一次|出海)/u;

function personalAction(before, after) {
  // e.g. "上次我坐…", "我上次坐…", and "上次坐…我…".
  const own = before
    .replace(/(?:我(?:爸|妈|父亲|母亲|家人)|[哥姐弟妹]{2})教我/u, "我")
    .replace(/^(?:第一年|那年|去年|夏天)(?:在)?(?:阳台|家里|户外|室内|院子里)$/u, "那年")
    .replace(/(参加过?|参与过?|挑战过?)[\u3400-\u9fff]{2,6}的$/u, "$1")
    .replace(/是(?=第一次|头一回)/u, "")
    .replace(/我在(?:中学|高中|大学|自家|家里|学校|公园|海边|郊外|城郊|奶奶家|老家)(?:时|的时候)?/u, "我")
    .replace(/我带(?:孩子|儿子|女儿|小孩)(?=去|出海)/u, "我");
  let prefix = own.replace(timeWord, "");
  const pronoun = /^(?:我|咱)们?/u;
  if (!pronoun.test(prefix) && !(prefix !== own && pronoun.test(after.replace(/^[，, ]/u, "")))) return false;
  prefix = prefix.replace(pronoun, "");
  for (let i = 0; i < 7 && prefix; i++) {
    const next = prefix.replace(timeWord, "").replace(doing, "");
    if (next === prefix) return false;
    prefix = next;
  }
  return !prefix;
}
function firsthand(g, t) {
  // Joint participation remains first-person for a shared activity.
  if (g.kind === "activity")
    t = t
      .replace(/我(?:和|跟)(?:家人|家里人|同事|朋友|同学)(.{0,3})一起/gu, "我$1")
      .replace(/我(?:爸|妈|父亲|母亲|家人)教我/u, "我")
      .replace(/我带(?:孩子|儿子|女儿|小孩)(?=去|出海)/u, "我");
  if (
    t.length > 115 ||
    !/[我咱]/u.test(t) ||
    unrelated.test(t) ||
    /[?？…]|[和跟]|记不清|准备|打算|计划|也许|可能|想学|想买|将来|希望|还没|听人|建议|想知道|提醒|明天|下周|下月|替人|送给|代购|卖出|不见了|不属于|不喜欢|要去|下次|想去|想试|想做|看别人|想练|想起别人|装作|虚构/u.test(
      t
    )
  )
    return false;
  if (g.kind === "thing")
    return (
      /我(?:的|那|自己|买的|用的|手头|家|.{0,10}用那[一]?[副个])/u.test(t) &&
      !/线缆|盒子|保护套|维修店|耳机[包装盒套线]|配件|手册|广告|照片|价格/u.test(t)
    );
  if (g.kind === "place")
    return (
      /(?:我|咱).{0,10}(?:常去|常逛|总去|总在|每次去|最爱去|喜欢去|经常[去在]|以前去).{0,16}(?:书|店|铺)/u.test(t) &&
      !/招牌|设计|手册|宣传|广告|路过|打工|避雨|上班|兼职/u.test(t)
    );
  if (incidental.test(t)) return false;
  const words = g.words.filter((w) => t.includes(w));
  return words.some((w) => {
    const i = t.indexOf(w),
      lead = t.slice(0, i),
      tail = t.slice(i + w.length);
    if (
      !personalAction(lead, tail) ||
      (/看(?:过)?$/u.test(lead) && !/极光|观星/u.test(w)) ||
      (/^(?:的)?比赛/u.test(tail) && !/参加|报名参加|参加过|参与|挑战/u.test(lead)) ||
      /^(?:的)?(?:店|站|馆|厅|场|车间|师|铺|教室|员|图案|俱乐部|器材|用具|节目|海报|视频|杂志|频道|裙|鞋|课本|专业|博物馆|价格|主题|邮件|爱好者|赛道|模型|用品|工具|教练|门票|装备|照片|服装|培训|教程|教学|老师|课程|菜单)/u.test(
        tail
      )
    )
      return false;
    return /过|初[次学]|刚|[一二两三四五六七八九十\d]年|第一年|[大小中]学时|老习惯|周[一二三四五六末日天]|上[回次周]|那[时天次年]|以前|第一次|头一[次回]|当年|从小|过去|小时候|曾经|[有学练了][一两三四五六七八九十几\d]年|昨天|去年|每次|经常|时候|最怕|时[，就没最总]/u.test(
      t
    );
  });
}

// Never pick a winner between two plausible accounts. The ID is used to
// cite a record, not to label or modify anything in the store.
export function relatedEpisode(db, clue, query, ctx, check) {
  // "别弄丢了" in a future precaution does not report a loss.
  const current =
    clue.kind === "activity" ? query.replace(/(?:可别|千万别|不要|不能再)[^，。]{0,4}丢了/u, "小心") : query;
  if (clue.blocked || unrelated.test(current) || !clue.follow.test(query)) return;
  const lead = clue.kind === "activity" ? /^这[回次]/u : clue.kind === "place" ? /^那[里儿家]/u : /^它(?!们)/u;
  if (
    !lead.test(query) ||
    /其实|还是想|换成|打算换|要换|不[去想]|那是|顺便|[和跟]|我的|我家|它[旁左后前右]边的|它旁边|别的/u.test(
      query.replace(/[带拿](?:齐|足|上)?[^和，。]{1,4}和[^和，。]{1,4}(?=。|$)/u, "带齐")
    )
  )
    return;
  const pool = boundedTurns(db, clue.words, ctx);
  if (!pool) return;
  let hit;
  for (const item of pool) {
    const row = check(item);
    if (!row || !clue.words.some((w) => row.text.includes(w))) continue;
    if (row.veto) return;
    // An unrelated place must neither win nor evict a valid experience.
    if (clue.kind === "activity" && /咖啡[厅店馆]|钓鱼[邮网]|编织(?:谎言|故事)|高铁站(?:旁|附|是接)/u.test(row.text))
      continue;
    if (!firsthand(clue, row.text)) {
      if (/我|咱/u.test(row.text) && !/同事|邻居|别人|朋友|室友|同学|家人/u.test(row.text)) return;
      continue;
    }
    if (hit && hit.text !== row.text) return;
    if (!hit || row.statedAt > hit.statedAt) hit = row;
  }
  return hit;
}
