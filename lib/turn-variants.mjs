// For a short, dependent turn only. These are search alternatives, not
// equivalences to store. Keep matching local to a single owned referent,
// and require an independently compatible action in the follow-up.
const groups = [
  ["小猫 猫咪 喵星人 猫猫 小猫咪 猫", /蹭|舔|趴|扑|钻|爪|毛|呼噜|挠|咬|睡|撒娇|饲料|猫砂|喵|怕生|闹腾|躲|精神|精力/u],
  ["小狗 狗狗 汪星人 小狗狗 狗", /蹭|舔|趴|扑|钻|爪|毛|叫|咬|摇尾|尾巴|遛|牵引|撒娇|汪|怕生|闹腾|跑|活泼|精神|精力/u],
  ["自行车 单车 脚踏车", /轮|胎|刹车|车铃|车把|辐条|掉链|链条|漏气|打气|骑|车座|车筐|车架|变速/u],
  ["笔记本电脑 手提电脑 笔电 笔记型电脑", /电|烫|发热|散热|风扇|内存|开机|卡顿|蓝屏|死机|重启|屏幕|键盘|硬盘/u],
  ["充电宝 移动电源 行动电源", /电|充|鼓包|容量|接口|发热|发烫|烫手/u],
  // A component or a shape on its own ("滚筒") is not an appliance.
  [
    "洗衣机 滚筒 波轮",
    /脱水|甩干|漂洗|进水|排水|洗不净|洗不干净|洗衣液|洗衣粉|洗涤/u,
    "thing",
    /洗衣机|(?:滚筒|波轮)(?:那台|这台|机型|的).{0,5}(?:洗衣|洗被|洗床单|洗外套|洗袜)/u,
  ],
  ["运动鞋 球鞋 运动球鞋", /鞋底|鞋带|鞋垫|磨脚|开胶|脱胶|鞋面|磨平|后跟/u],
  ["电饭锅 电饭煲 电子锅", /米饭|米粒|粘锅|内胆|煮饭|煮粥|保温|夹生|锅巴|蒸饭/u],
  ["雨衣 雨披", /帽檐|扣子|袖子|拉链|渗水|漏雨|挡雨|防水|穿|淋湿/u],
  ["电冰箱 冰箱", /嗡|声音|制冷|冷冻|冷藏|温度|冰|结霜|耗电|串味|异味|压缩机/u],
  ["空调 空调机 冷气机", /制冷|声音|噪音|吹|风|制热|温度|滴水|耗电|滤网|压缩机/u],
  ["蓝牙音箱 无线音箱 蓝牙音响 无线音响", /响|声|播放|音|低频|高频|配对|断连/u],
  ["数码相机 照相机 相机", /拍|快门|对焦|镜头|成像|画质|曝光|光圈|像素|色彩/u],
  ["电视机 彩电 电视", /台|屏|画面|雪花|信号|频道|色彩|声音|遥控/u],
  ["耳塞式耳机 入耳式耳机 入耳耳机", /声|音|耳|配对|降噪|断连/u],
  ["路由器 无线路由器 路由机", /断|掉线|网速|延迟|信号|灯|重启|联网/u],
  ["手机 移动电话 智能手机", /电|屏|信号|死机|来电|铃声|相机|卡顿|重启|指纹/u],
  ["墨镜 太阳眼镜 太阳镜", /镜|框|戴|划痕|遮光|鼻托|刮花|夹头/u],
  ["钢笔 自来水笔", /墨|写|笔尖|漏水|出水|划纸/u],
  ["背包 双肩包 双肩背包", /拉链|背带|肩带|容量|扣子|缝|开线|装不下/u],
  ["雨伞 折叠伞 折叠雨伞", /伞|漏雨|收不|撑不开|漏水|挡雨|遮雨/u],
  ["绿萝 黄金葛", /叶|枝|芽|根|藤|浇水|发黄|枯|新苗/u],
  ["仙人球 仙人丸", /刺|芽|花|根|浇水|发黄|枯/u],
  [
    "图书馆 藏书楼 图书室",
    /借阅|还书|借书|藏书|自习室|阅览室|借书证|开馆/u,
    "place",
    /(?:去|在|逛|进|路过|经过).{0,12}(?:图书馆|图书室|藏书楼)/u,
  ],
  ["电影院 影城 影院", /放映|放.*片|影厅|售票|排片|电影|散场/u, "place"],
  ["游泳 泳池 游泳池", /紧张|换气|憋气|泳|水|下池|蛙泳|自由泳/u, "activity", /游泳|泳池.*(?:练|游|换气)/u],
  ["露营 野营 搭帐篷", /装备|行李|带齐|过夜|检查|清单|营地|帐篷/u, "activity", /露营|野营|搭帐篷/u],
  ["烘焙 烤饼干 曲奇 甜饼", /烤|火候|炉|面团|面粉|时间|焦|温度/u, "activity", /烘焙|烤.*饼|(?:再做|烤).*曲奇/u],
  [
    "烤面包 做面包 烤吐司 揉面 吐司",
    /烤|发酵|面粉|炉|时间|焦|温度|酵母|原料|和面|面团/u,
    "activity",
    /[做烤]面包|烤吐司|揉面.*[烤做]/u,
  ],
  [
    "坐飞机 搭飞机 航班 乘飞机 乘机",
    /登机|起飞|行李|托运|收拾|安检|晕机|[登坐]机|候机|带齐/u,
    "activity",
    /[乘坐搭]飞机|乘机|赶.{0,8}航班|搭乘.{0,8}航班/u,
  ],
  [
    "滑雪 雪场 双板 单板",
    /装备|雪镜|防寒|缆车|滑雪|雪板|摔跤|手套/u,
    "activity",
    /滑雪|雪场.*(?:双板|单板)|[单双]板.*雪场/u,
  ],
  ["染发 染头发 上色 发色", /毛巾|染|色|污渍|褪|手套|垫|掉色/u, "activity", /染发|染头发|头发.{0,6}(?:染|上色)/u],
  ["骑行 骑车 骑自行车", /路线|骑|里程|公里|爬坡|头盔/u, "activity", /骑行|骑自行车/u],
].map(([words, action, kind = "thing", context]) => ({
  words: words.split(" ").sort((a, b) => b.length - a.length),
  action,
  kind,
  context,
}));

// Reuse the vocabulary, but keep the narrower ownership and disambiguation
// rules for identifiable equipment separate from casual word variants.
export const equipment = groups.filter(
  ({ kind, words }) => kind === "thing" && !words.some((w) => /^(猫|狗|绿萝|仙人球)$/u.test(w))
);

const outsider =
  /别人|我[爸妈哥姐弟妹](?:家|的|养|有|买|那)|路边|楼下的|店里|商场|店主|摊主|顾客|同事|网友|朋友家|邻居|同学的|同桌|隔壁|舍友|室友|(?:姐姐|哥哥|弟弟|妹妹|妈妈|爸爸|家人|朋友|亲戚|同学|他|她)(?:家|的|养|有|买|那)|小说|故事里|电影里|想象|游戏里|画里|网上|网店|网购平台|淘宝|电商|橱窗|二手平台|(?:看中|看见|见到|看上|看到|想买|打算买|准备买|准备入手)的?|海报|广告|共享|公用|租的|借来|陌生|出售|二手市场/u;
const competing =
  /或者|还是.*[？?]|[、与]|以及|各自|还有(?!点|些|多)|另[一个外]|第二[台只个辆]|[俩两几多三四][台只个辆盆把条部副]|[大小]的那|另外|分别|[两几三四]双|一对|双胞胎|一起|[和跟](?:[我这那一同它]|另)|旁边|对面|之一|原来的|上一[台只个辆]|新的那|新买的|属于|别人送给他|不再|已经不|丢了|已(?:经)?(?:送走|转让|卖掉|报废|去世|走失|搬走|换掉)/u;
const withdrawn =
  /打算|准备|计划|可能|想买|想要|想入手|考虑|如果|假设|希望|到时|还没|尚未|我要买|会去买|明天|下周|以后|转送|送走|送出|被偷|不见了|归还|送人|已经卖|退了|退货|放弃|丢失|换掉|转让|去世|已故|不属于|不再|故意|同事说|别人说|转述|比方|例子|演示|建议|推荐/u;
const previousOwner = /(?:我|咱|家[的里]|自己|房间的|那[只台个辆盆把条部副支]|从小|领养)/u;
const owned =
  /我(?:小时候养的|家|个人|房间|屋里|那|的|自己|用|养|领养|买|收养|在用)|[咱家][的里]|自己|(?:我|咱).{0,10}(?:买了|买的|领养|送的|送我|放在|攒钱|带回)|送我的/u;
const redirection = /是指|你说的|说的是|指的|说起|讲的是|我说的|另外|指代|其实是|你提到的|它也|它跟|它和|改说|换成/u;
const start =
  /(?:^|[那这我家咱的里件台只个辆盆把条部副支本包将给为找带用着过了看从到在去坐养买骑拿擦出双座，。 ]|自己的|领养|房间|又有|收拾|喜爱|喜欢|发现|找到|看到|翻出|检查|清洗|维修|照顾|抱起|带上|拿出|修好|使用)$/u;
const end =
  /^(?:$|[，。！？；、,.!? ]|[是有叫在又最还被会能已把也要让给里从上刚真很才都不那这时的去用好就了没每正]|整理|收好|收了|塞进|揣进|放到|放了|放好|拿到|挂起|晾|摊开|撑开|抱|拎|装好|存着|一直|底部|背后|镜框|推到|推出|推进|牵出|早就|后来|其实|上个月|上周|前几天|最终|借过|借了|借到|名字|叫做|取名|平时|每天|总是|终于|刚刚|当年|小时候|现在|去年|以前|最近|今天|喜欢|特别|突然|经常|曾经|格外|昨天|装满|做了|做过|内胆上|左边|右边|车架上|背面|外壳是|重启|重新|低音|高音|放在|写字|充了|下楼|出门|剪|拿|翻|挪|换|搬|清|洗|擦|收拾|修|买|带|拍|跑|吃|睡|开花|长出|长得|闹|晒|躺|趴|躲|玩|跳|养|蹭|喝|尾巴|陪|留)/u;
const parts =
  /^(?:的)?(?:粮|窝|用品|玩具|包|车[道站]|道|店|铺|商店|市场|维修店|展|壳|保护套|套|背带|电池|配件|充电器|数据线|支架|照片|图片|视频|模型|挂件|贴纸|主题|图案|图标|洗涤剂|清洁剂|鞋垫|滚筒|电机|专用|玩偶|名字叫做的|表情|头像|教程|广告|俱乐部|比赛|课程|票|节|柜|遥控器|盖|线|架|铃|盒|绳|专卖|展览)/u;

function mentions(text) {
  const found = [];
  for (const group of groups) {
    for (const word of group.words) {
      const i = text.indexOf(word);
      if (i < 0) continue;
      const before = text.slice(0, i),
        after = text.slice(i + word.length);
      if (
        word.length === 1 &&
        (!/(?:我家(?:的)?|我的|[这那一]只|我养的|咱家的)$/u.test(before) ||
          !/^(?:名叫|名字叫|叫做|叫作|叫|今年|现在|喜欢|爱吃|平时|最近|总是|以前|小时候)/u.test(after))
      )
        continue;
      if (group.context && !group.context.test(text)) continue;
      if (group.kind !== "activity" && (!start.test(before) || !end.test(after) || parts.test(after))) continue;
      if (word === "滚筒" || word === "波轮") {
        if (/刷|粉刷|刷漆|油漆|传送|装置|滚筒刷|烘干|干衣机|洗衣机的/u.test(text)) continue;
      }
      found.push({ group, word });
      break;
    }
  }
  return found;
}

// None means keep the regular exact-span path. Never remove an ambiguity
// by ranking one synonym above another. We did not observe identity.
// A weak first-turn hit can otherwise freeze an unrelated session
// snapshot. Keep this gate narrower than normal lexical recall.
export function casualSubject(first) {
  if (
    typeof first !== "string" ||
    first.length < 8 ||
    first.length > 38 ||
    !/^[\u3400-\u9fff ，。！…呀～,~!]+$/u.test(first) ||
    /记忆|回忆|搜索?|请|告诉|怎么|什么|推荐|哪|问|帮忙|记得|查找|查询|之前说|提过|多少|可以|能否|应该|命令|要求|项目|仓库|指令|配置|代码|设置|文档|路径|文件|规则|安排|必须|一定要|别忘|提醒我|总结|是谁|有关|为什么|解释|有没|[吗呢]/u.test(
      first
    )
  )
    return false;
  return (
    mentions(first).length === 1 &&
    /(?:我|家[的里]|咱|自己|刚|今天|那[台辆门盆副部支只把件]|周末|最近|又|下班)/u.test(first)
  );
}

// 还有 normally opens a second referent. “那里还有…吗” can instead
// ask whether one facility of the place is still available.
export function oneFacility(text) {
  return text.replace(
    /^(那[里儿](?:现在|最近)?)还有(?=(?:自习室|阅览室|书可借|座位|售票窗口|停车位|寄存柜|放映厅)(?:吗|么|吧)?[？?。]?$)/u,
    "$1有"
  );
}

export function variantClue(first, query) {
  if (
    redirection.test(query) ||
    outsider.test(first) ||
    competing.test(first) ||
    outsider.test(query) ||
    competing.test(oneFacility(query))
  )
    return;
  const all = mentions(first);
  if (all.length !== 1) return;
  const { group, word } = all[0];
  if (first.includes("以前的" + word) || !group.action.test(query)) return;
  if (group.kind === "activity") {
    if (!/又|重新|再|第二次/u.test(first) || !/^这[回次]/u.test(query)) return;
  } else if (group.kind === "place") {
    if (!/(以前|上次|常去|过去).*那[家座个]/u.test(first) || !/^那[里儿家]/u.test(query)) return;
  } else if (!previousOwner.test(first) || !query.includes("它")) return;
  return { group, word };
}

// First turns have no second action to corroborate a noun. Require an
// explicit personal relationship, or an actual repeat of an activity.
// A blocked plan suppresses the host's low-confidence episodic fallback.
export function openingClue(first) {
  // A gift giver can be a stronger exact anchor than a category. Let
  // ordinary retrieval keep its existing evidence in that case.
  if (/(?:给|送|留)(?:我)?的那[台个只支双辆把件盆部]/u.test(first)) return;
  if (!casualSubject(first)) {
    if (
      /^[\u3400-\u9fff ，。！…呀～,~!]{8,38}$/u.test(first) &&
      competing.test(first) &&
      !/回忆|记忆|提过|说过|搜索?|查[找询]|请|帮我|怎么|什么|推荐|有哪些|哪[个把件台]/u.test(first) &&
      groups.some((g) => g.kind === "thing" && g.words.some((w) => w.length > 1 && first.includes(w)))
    )
      return { blocked: true };
    return;
  }
  const [{ group, word }] = mentions(first);
  if (
    outsider.test(first) ||
    competing.test(first) ||
    redirection.test(first) ||
    /不是|帮别人|假如|假设|如果|把玩具|展示|羡慕|没买|租|借|打算买|想买|送给|送人|故事|梦见|二手|公共|公用|照片里|模型|广告|别人|自己的新/u.test(
      first
    )
  )
    return { blocked: true };
  if (group.kind === "activity") {
    if (!/又|重新|再|第二次/u.test(first) || !/我|今天|这周|明天|自己/u.test(first)) return;
  } else if (group.kind === "place") {
    if (!/(以前|上次|常去|过去).{0,6}那[家座个]/u.test(first)) return;
  } else if (
    !/我的|自己[的家]|我家|家里|我[那这]|我养的|咱家|我(?:又|刚刚?|今天|最近|已经|终于)?(?:把|给|带|拿|用|擦|找|从|翻|收|换|清|推|修|整理)|我.{0,8}那[个台辆双副把支部]/u.test(
      first
    )
  )
    return;
  return { group, word };
}

export function variantTerms(clue) {
  return (clue?.group.words || []).flatMap((w) =>
    w.length === 1 ? [w + "叫", w + "名", w + "喜", w + "今", w + "现"] : [w.slice(0, 2)]
  );
}

// A qualified or withdrawn *owned* alternative cannot disambiguate
// another one. Ignore obvious parts and unrelated owners here.
export function competingVariant(clue, text) {
  if (clue?.group.kind !== "thing" || !owned.test(text)) return false;
  // A new clause may use an unfamiliar predicate. Do not let a
  // different, familiar-looking item win by default.
  return clue.group.words.some((word) => {
    const i = text.indexOf(word);
    return (
      i >= 0 &&
      /(?:我的|我家(?:的)?|(?:我|我家|家里|咱家)[那这][台只条辆个把副盆支件双部]|我养的|自己[的家]|咱家(?:的)?)$/u.test(
        text.slice(0, i)
      ) &&
      !parts.test(text.slice(i + word.length))
    );
  });
}

export function variantMatch(clue, text) {
  if (!clue || outsider.test(text) || competing.test(text) || withdrawn.test(text)) return false;
  if (clue.group.kind === "thing" && !owned.test(text)) return false;
  if (
    clue.group.kind === "activity" &&
    (!/我|咱/u.test(text) || !/了|过|时|每次|当时|第一|上次|去年|以前|刚学|初学|忘|前天|昨天|一直|从小/u.test(text))
  )
    return false;
  if (
    clue.group.kind === "place" &&
    !/常去|以前|最爱|经常|我(?:那时|曾经|当年|上次|过去|那年).{0,10}(?:图书馆|图书室|藏书楼).{0,8}(?:借过|借了|借到|还过|自习过)/u.test(
      text
    )
  )
    return false;
  const all = mentions(text);
  return all.length === 1 && all[0].group === clue.group && !text.includes("以前的" + all[0].word);
}
