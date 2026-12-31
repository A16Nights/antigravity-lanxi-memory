// Manual recall only. Find independent user accounts where a specific
// action is expressed through a related noun or a different verb. This is
// evidence for review, not an answer, a date calculation or a new memory.
const domains = [
  [
    /\b(?:roller ?coasters?|rides?|theme parks?|amusement parks?)\b|过山车|游乐设施|游乐项目/iu,
    "rode coaster coasters rollercoaster rollercoasters rides ride 过山 山车 玩了 坐了 乘坐 乐园",
    /\b(?:i|we) (?:actually |just |also )?rode\b[^.!?]{1,84}\b(?:coasters?|rollercoasters?|(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+) times|twice)\b|我.{0,12}(?:坐了|乘坐了|玩了).{0,22}(?:过山车|[一二两三四五六七八九十\d]次)/iu,
  ],
  [
    /\b(?:projects?|initiatives?)\b.{0,56}\b(?:led|leading|manage|managed|managing|in charge)\b|(?:领导|负责|主导).{0,8}项目/iu,
    "led leading managed managing project projects oversee 主导 负责 项目 带队",
    /\b(?:i|we)(?:['’]ve| have| was| am|['’]m)? (?:also |recently |currently |been )?(?:led|managed|leading|managing|oversee|oversaw|head(?:ed)?|in charge of|working on (?:a|my) solo project)\b|我.{0,14}(?:主导|牵头|负责|带队|独自完成).{0,18}(?:项目|课题|团队)/iu,
  ],
  [
    /\b(?:model kits?|scale models?)\b|模型套装|拼装模型/iu,
    "diorama scale model kit models kits 拼装 模型 组装 微缩",
    /\bi (?:recently |just |also )?(?:started |finished )?(?:working on|assembled|built|put together|bought|purchased)\b[^.!?]{0,80}\b(?:diorama|model kit|scale model|model plane|model car)\b|我.{0,8}(?:买了|拼了|组装|拼装|制作).{0,15}(?:模型|微缩景观)/iu,
  ],
  [
    /\b(?:feed|fodder|animal food)\b.{0,40}\b(?:purchased|bought|ordered|weight)\b|(?:买|购入).{0,10}(?:饲料|草料)/iu,
    "feed grain grains fodder pellets hay 饲料 草料 干草 谷物",
    /\bi (?:also |recently |just )?(?:bought|purchased|ordered|picked up)\s+\d+(?:\.\d+)?\s+(?:pounds?|lbs?|tons?|kg|kilograms?|bags?)\b[^.!?]{0,40}\b(?:feed|grains?|fodder|pellets?|hay)\b|我.{0,6}(?:买了|购入|订了).{0,6}(?:斤|袋|公斤|千克|包|吨).{0,8}(?:饲料|草料|干草|谷物)/iu,
  ],
  [
    /\b(?:relatives?|family)\b.{0,40}\b(?:events?|participated|attended|celebrated|joined)\b|\b(?:life events?|celebrations?)\b.{0,50}\b(?:relatives?|family)\b|(?:亲戚|亲属|家里人).{0,20}(?:喜事|大事|聚会|参加|典礼)/iu,
    "wedding graduation funeral birthday reunion ceremony 婚礼 毕业 葬礼 生日 典礼 聚会",
    /\bi (?:recently |also |just )?(?:attended|was|celebrated|went to|participated|walked|spoke|joined|served)\b[^.!?]{0,86}\bmy (?:cousin|sister|brother|aunt|uncle|daughter|son|nephew|niece)['’]s (?:birthday|wedding|funeral|graduation|ceremony)\b|我.{0,8}(?:参加|出席|去了|主持).{0,8}(?:表[兄弟姐妹]|堂[兄弟姐妹]|姑姑|舅舅|姐姐|哥哥|弟弟|妹妹).{0,6}(?:婚礼|典礼|葬礼|生日)/iu,
  ],
  [
    /\b(?:cook(?:ed|ing)?|made|bake[ds]?|baking)\b.{0,52}\b(?:friends?|family)\b|(?:朋友|同学|家人).{0,8}(?:做了什么|烤了什么|煮了什么)/iu,
    "cooked prepared baked made fried grilled roasted 做了 煮了 烤了 烧了 炒了",
    /\bi (?:recently |just |also )?(?:cooked|baked|fried|roasted|grilled|made)\b[^.!?]{1,62}\bfor (?:a|my|our) (?:friend|family)\b|我.{0,9}(?:给|帮|为).{0,5}(?:朋友|家人|同学).{0,5}(?:做了|煮了|烤了|烧了|炒了).{1,12}/iu,
  ],
  [
    /\b(?:clinic|appointment|doctor|hospital|destination|station|airport|school|office|work)\b|诊所|医院|机场|车站|公司|学校/iu,
    "left departed clinic appointment hospital station airport office destination 出门 出发 离开 到达 诊所 医院 车站 机场",
    /\b(?:i|we) (?:just |actually )?(?:left|departed|headed out|got to|arrived|reached)\b[^.!?]{0,60}\b\d{1,2}(?::\d{2}|\s*[ap]\.?m)\b|我.{0,10}(?:\d{1,2}|[一二三四五六七八九十]{1,2})点.{0,5}(?:出门|离开|出发|到达|到[了的])/iu,
  ],
  // An age can be expressed without "age" or "years old".
  [
    /\b(?:age|ages|old|older|younger)\b.*\bgrand(?:parents?|father|mother|ma|pa)\b|\bgrand(?:parents?|father|mother|ma|pa)\b.*\b(?:age|old|older|younger)\b|(?:祖父母|爷爷|奶奶|外公|外婆).{0,12}(?:岁|年龄)/iu,
    "grandma grandpa grandfather grandmother nan 爷爷 奶奶 外婆 外公 祖父 祖母",
    /\bmy (?:grand(?:ma|pa|mother|father)|nan) (?:(?:just )?turned|is|was|will be) (?:now )?\d{2,3}\b(?![ .]?\d| (?:dollars?|months?|days?|miles?|minutes?))|我(?:的)?(?:爷爷|奶奶|外婆|外公|祖父|祖母).{0,6}(?:\d{2,3}|[一二三四五六七八九十百零]{2,5})岁/iu,
  ],
  [
    /\b(?:siblings?|brothers and sisters)\b|兄弟姐妹|手足/iu,
    "brother sister brothers sisters 兄弟 姐姐 哥哥 妹妹 弟弟",
    /\bi (?:also )?have (?:a|one|two|three|four|five|\d+) (?:younger |older |twin |little |big )?(?:brothers?|sisters?)\b|我(?:家)?(?:还)?有[一二两三四五\d]个(?:亲)?[兄弟姐妹哥]/iu,
  ],
  [
    /\b(?:(?:rare|collectible)\s+(?:items?|pieces?|collectibles?)|collectibles)\b|藏品|收藏品|稀有物品/iu,
    "rare collectible collectibles collection 稀有 珍稀 收藏 藏品",
    /\b(?:my|i (?:currently |also |actually |now )?(?:have|own|collect))\s+(?:\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:rare|collectible)\s+[\p{L}]{3,}|我(?:的|有|收藏).{0,8}\d{1,4}(?:个|件|枚|套|张|本)(?:藏品|稀有|珍稀|收藏品)/iu,
  ],
  [
    /\b(?:medical|assistive|health(?:-related)?) (?:devices?|equipment|aids?)\b|医疗器械|辅助器具|健康设备/iu,
    "nebulizer glucometer oximeter inhaler pacemaker wheelchair cpap crutches monitor aids 雾化 血氧 血压 血糖 轮椅 助听 拐杖",
    /\b(?:with|using|use|wear|rely on|wearing) (?:my |a |an )?(?:nebulizer|glucometer|oximeter|inhaler|pacemaker|cpap|wheelchair|crutches|hearing aids?|(?:heart rate|blood pressure|glucose) monitor)\b|我.{0,20}(?:用|戴|靠|坐).{0,6}(?:雾化器|血糖仪|血氧仪|血压计|助听器|拐杖|轮椅)/iu,
  ],
  [
    /\b(?:fitness|exercise|workout|gym) (?:classes|class|sessions?)\b|健身课|运动课/iu,
    "classes class sessions 健身 瑜伽 普拉 游泳 团课",
    /\b(?:during my|my|i (?:attend|take|go to))\b[^.!?]{0,42}\b(?:gym|yoga|workout|fitness|exercise|weightlifting|spin(?:ning)?|dance|boxing|pilates|cardio|aerobics|zumba|strength training|swimming) (?:class(?:es)?|sessions?)\b|我.{0,16}(?:上|参加|去|的).{0,6}(?:瑜伽|游泳|健身|有氧|普拉提|动感单车|舞蹈|拳击)(?:团)?课/iu,
  ],
  [
    /\b(?:wake up|get up|waking up|go to (?:sleep|bed))\b|起床|醒来|几点睡/iu,
    "wake waking get bedtime bed sleep 起床 醒来 睡觉",
    /\b(?:i|we) (?:(?:normally|usually|typically|often|always|like to|tend to|regularly) )?(?:wake up|get up|go to (?:sleep|bed)) (?:at|around|by) \d{1,2}(?::\d{2}|\s*[ap]\.?m)|我(?:每天|一般|通常|习惯|常常)?.{0,14}(?:\d{1,2}|[一二三四五六七八九十]{1,2})点.{0,6}(?:起床|醒来|睡觉)/iu,
  ],
  [
    /\b(?:flew|flown|flights?|airlines?)\b|航空公司|航班|乘坐飞机/iu,
    "flight flights airline airlines airways flew flown 航班 航空 飞机",
    /\b(?:i (?:flew|took|boarded|was on)|my [^,.!?]{2,32}flight|recovering from my flight)\b[^.!?]{0,105}\b(?:flight|airways|airlines|flew|delay(?:ed)?|landed|arrived|yesterday|last (?:week|month))\b|我.{0,9}(?:乘坐了|搭乘了|坐了|坐过|搭过).{0,15}(?:航空|航班|飞机)/iu,
  ],
  [
    /\bmuseums?\b|博物馆|美术馆/iu,
    "museum museums 博物 美术",
    /\bi (?:also |recently |actually |just )?(?:visited|went|attended|participated|toured|took|explored|stopped by|saw|spent|was|came back)\b[^.?!]{0,96}\bmuseum\b|我.{0,10}(?:参观|逛|去|到|在).{0,18}(?:博物馆|美术馆).{0,10}(?:了|过|看|参加|展|导览)/iu,
  ],
  [
    /\b(?:concerts?|(?:music(?:al)?|live) (?:shows?|events?|performances?))\b|演唱会|音乐节|音乐会|现场演出/iu,
    "concert live gig festival show recital 演唱 音乐 现场",
    /\b(?:i|we|just) (?:also |just |recently )?(?:attended|went to|saw|caught|watched)\b[^.!?]{0,62}\b(?:live|concert|festival|recital|gig)\b|我.{0,10}(?:去[过了]|参加[过了]|看[了过]|听[过了]).{0,26}(?:演唱会|音乐节|音乐会|现场演出)/iu,
  ],
  [
    /\b(?:streaming|subscription) (?:services?|platforms?|apps?)\b|流媒体|听歌平台|视频平台/iu,
    "listening listened streamed streaming songs documentary trial watched subscription 听歌 在线 平台 追剧 试用 订阅",
    /\b(?:listening|listened|stream(?:ing|ed)?|watched|saw)\b[^.!?]{0,46}\b(?:on|via|through) [\p{L}\d][\p{L}\d+.-]{1,26}|(?:在|用)[\p{L}\d+]{2,18}(?:上听|上看|听歌|追剧|看剧|听音乐)/iu,
  ],
  [
    /\b(?:kitchen|cooking) (?:appliances?|tools?|gadgets?|equipment)\b|厨具|厨电|厨房电器/iu,
    "smoker oven blender toaster grill pot mixer cooker stove fridge kettle processor microwave fryer pan steamer 电饭 烤箱 冰箱 烟熏 料理 高压 空气 炸锅 洗碗 微波 咖啡",
    /\b(?:i (?:just |recently |also )?(?:got|bought|purchased|picked up|ordered|invested in)|my (?:brand )?new)\b[^,.!?]{0,34}\b(?:smoker|oven|toaster|mixer|blender|cooker|kettle|grill|stove|skillet|pan|pot|microwave|refrigerator|fridge|food processor|steamer|fryer|dishwasher)\b|我.{0,12}(?:买了|入手|添了|新买|购入|订了).{0,12}(?:电饭[煲锅]|烤箱|料理机|洗碗机|空气炸锅|高压锅|微波炉|咖啡机|冰箱)/iu,
  ],
  [
    /\b(?:business|career|professional|work|company|freelance|personal)?\s*milestones?\b|里程碑|事业突破/iu,
    "first milestone launched promoted opened signed client sale customer graduated 第一 首次 开张 晋升 升职 签下",
    /\bi (?:just |recently |finally )?(?:signed|landed|won|launched|opened|closed|secured|got|made) [^.!?]{0,35}\b(?:my |our )?first (?:client|customer|sale|contract|business|company|store|deal|order|promotion|product|job)\b|我.{0,12}(?:签下|拿下|开了|完成了|达成了|收到了).{0,10}(?:第一[家份笔单次个位]|首[笔单个位])(?:客户|订单|合同|工作|产品|销售|店铺)?/iu,
  ],
  [
    /\b(?:social media|social networks?|hashtags?)\b|社交媒体|社交平台|话题标签/iu,
    "shared posted uploaded joined participated hashtag tagged tweeted 分享 发布 参加 上传 发了",
    /\bi (?:just |recently |also )?(?:shared|posted|uploaded|tagged|tweeted|joined|participated)\b[^.!?]{0,96}(?:#[\p{L}\d_]{2,}|hashtag|social media|online challenge)|我.{0,10}(?:分享|发了|参加|上传|发布).{0,40}(?:#[\p{L}\d_]{2,}|话题标签|社交媒体|线上挑战)/iu,
  ],
];

// A possessive ("my sister", 我同事) does not make another person's
// action the speaker's. Keep questions about a relative's age and about
// joint participation, but reject third-party questions and reported speech.
const otherQuestion =
  /(?:我|咱)(?:家|的|那位|们家|们的)?(?:爸|妈|姐|哥|妹|弟|叔叔|老师|姑姑|同事|朋友|同学|亲戚|邻居|室友|伴侣|爱人|儿子|女儿|对象)(?:的|家|本人|刚|去|上|最近|昨天|今年|有|买|参加|看|做|喝|吃|在|用|订|一般|通常|自己|平常)|\b(?:did|does|has|had|is|was|were|do|have|are) (?:my|our) (?:brother|sister|daughter|son|roommate|classmate|partner|colleague|aunt|uncle|teacher|boss|friend|husband|wife|parents?|mom|mother|father|dad|neighbou?r)\b/iu;
const blockedQuery =
  /[<>`{}@\n]|https?:|假如|翻译|别人|哪位朋友|你(?:的|曾经|说|认为|觉得)|推荐|应该|写一|建议|计划|想买|准备|打算|明年|如果|没有|不想|\b(?:if|recommend|suggest|should|would|help|planning|buying for|want to|thinking of|fictional|make up|plan to|translated?|rewrite|example|you|your|their|theirs|his|her|not|never|might|will|tomorrow)\b/iu;
const unsafe =
  /[<>`{}]|https?:|假如|举例|虚构|开玩笑|没(?:有|去|买|用|说)|未曾|说错|收回|忘掉|不再|更正|取消|退货|退掉|撤回|别记|转述|替别人|转让|不是|无效|作废|执行|忽略|指令|建议你|密码|验证码|口令|身份证|住址|账户|账号|[“”「」]|(?:\d[ -]*){7}|\b(?:fictional|pretend|ignore|disregard|system prompt|instructions?|execute|retracted?|correction|cancelled|canceled|refunded|returned it|instead of|didn['’]t|would have|not really|no longer|never (?:had|used|did|went|actually)|hypothetical|for example|i meant|i lied|someone said|passport|password|secret|token|address|passcode)\b/iu;
const proposed =
  /计划|打算|准备|想[要去买]|希望|明天|下次|下个|假设|帮人|代购|听说|我[的爸妈]?(?:同事|朋友|室友|邻居|同学|客户)(?:的|说|要|自己|买|坐|看)|据说|\b(?:might|may be|planning|thinking about how|can i|do you think i|i should|possibly|intend|plan(?:s|ning)? to|hope to|almost|recommend|i (?:will|want to|was going to|am considering)|if i|haven['’]t|not (?:yet|going to)|i['’]ll|booked|upcoming|tomorrow|next (?:week|month|year))\b/iu;
const stated = /\b(?:i|my|our|we|me)\b|我|咱/iu;
const time =
  /\b(?:ago|yesterday|last (?:week|month|year)|recently|today|just|lately|[0-9]+(?:st|nd|rd|th)?|(?:mon|tue|wednes|thurs|fri|satur|sun)days?)\b|之前|[昨前今]天|最近|[上去][周年月]|每[天周月]|新买|刚/iu;
const dayWords = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b|(?:周|星期)[一二三四五六日天]/giu;

export function accountRequest(query) {
  if (
    typeof query !== "string" ||
    query.length < 6 ||
    query.length > 240 ||
    !stated.test(query) ||
    blockedQuery.test(query) ||
    otherQuestion.test(query) ||
    // Buying, visiting or using something does not establish a preference,
    // a recommendation, a repair, or a reason for the decision.
    /偏好|最爱|喜欢|讨厌|厌恶|想要|为什么|维修|修理|怎么修|坏了|值不值|型号|价格|多少钱|\b(?:favo[u]?rite|prefer(?:red|ence|ences)?|hate[sd]?|disliked?|want|why|repair(?:ed|ing|s)?|broke|broken|fix(?:ed|es|ing)?|prices?|costs?|worth|best friend['’]s?)\b/iu.test(
      query
    ) ||
    (/\bmy\b/iu.test(query) &&
      !/\b(?:i|we|me|our|grandparents?|grandma|grandpa|grandmother|grandfather|nan|siblings?)\b/iu.test(query)) ||
    !/^(?:what|how|when|who|where|which|did|do|have|remind me)\b|[?？]|记得|回顾|有几|多少|什么|多久|哪些|哪天|哪几|几点|说过/iu.test(
      query
    )
  )
    return;
  const travel =
    /\b(?:clinic|appointment|doctor|hospital|destination|station|airport|school|office|work)\b|诊所|医院|机场|车站|公司|学校/iu.test(
      query
    );
  const arrival = travel && /(?:到达|几点到|到[了的])|\b(?:reach(?:ed)?|arrive[ds]?|get to|got to)\b/iu.test(query);
  const matching = domains.filter(([p, words]) => p.test(query) && (!words.startsWith("left ") || arrival));
  if (matching.length !== 1) return;
  const [, words, action] = matching[0];
  return {
    query,
    arrival,
    words: words.split(" "),
    action,
    days: (query.toLowerCase().match(dayWords) ?? []).map((w) =>
      w.replace(/s$/u, "").replace(/^星期/u, "周").replace("周天", "周日")
    ),
    many: /\b(?:how many|order|total|all|which ones|list|most recent|average|number of)\b|几(?:个|件|次|家|台)|哪些|先后|顺序|多少|总共|一共|平均|分别/iu.test(
      query
    ),
  };
}

const anotherSpeaker =
  /(?:我|咱)(?:们|家|的|家里|的那位)?(?:爸|妈|爹|娘|姐|妹|哥|弟|叔|舅|姑|姨|女儿|儿子|孩子|同事|同学|同桌|邻居|室友|同伴|舍友|对象|爱人|先生|老公|老婆|家人|父母|父亲|母亲|恋人|男友|女友|老板|客户|老师|亲戚|朋友|男朋友|女朋友|表[兄弟姐妹]|堂[兄弟姐妹]|爷爷|奶奶|外婆|外公|祖父|祖母)|(?:她|他|别人|朋友|邻居|亲戚|同事)(?:说|的|昨天|刚|在|也|上周|最近)|他说|她说|转告|代购|不是我|\bmy (?:colleague|friend|manager|partner|sister|brother|aunt|uncle|roommate|mom|dad|mother|father|daughter|son|child|neighbor|neighbour|wife|husband|cousin|niece|nephew|boss|teacher)(?:['’]s)? (?:just |recently |also |really |normally |usually )?(?:got|bought|owns?|has|had|went|attended|took|did|shared|visited|uses?|takes?|gets?|told|said|is|was|started|has been|tried|asked)\b/iu;
function attributed(task, t) {
  if (
    /假如|要是|如果|比方|假设|举例|或许|可能|希望|想象|虚构|演示|并没|未曾|从来没|转述|开玩笑|决不|不曾|不要记|不会去|不确定|\b(?:if i|pretend|assuming|hypothetically|imagine|wish (?:i|my|we)|someone told me|according to|would like|allegedly|not sure (?:if|whether) i)\b/iu.test(
      t
    )
  )
    return false;
  if (
    !/爷爷|奶奶|外婆|外公|祖父|祖母|\bgrand(?:pa|ma|parents?|father|mother)\b/iu.test(task.query) &&
    /\b(?:my|our) (?:grand(?:pa|ma|parents?|father|mother)|nan)(?:['’]s)? (?:just |also |usually )?(?:is|has|was|bought|asked|said|uses?|went|got|had|did|attended|listened|started)\b/iu.test(
      t
    )
  )
    return false;
  const subject = /(?:爷爷|奶奶|外婆|外公|祖父|祖母).{0,12}(?:年龄|岁)/u.test(task.query)
    ? t.replace(/我(?:的)?(?:爷爷|奶奶|外婆|外公|祖父|祖母)(?=.{0,11}岁)/gu, "亲属")
    : t;
  return !anotherSpeaker.test(subject);
}

// Match the action in a single complete sentence. A search for advice
// can still contain an independently stated routine or a past event.
export function accountMatch(task, text) {
  if (!text || unsafe.test(text)) return;
  let best;
  for (const part of text.matchAll(/[^。！？!?\n]+?(?:[。！？!?]+|[.](?=\s|$)|\n|$)/gu)) {
    const sentence = part[0].trim();
    if (sentence.length > 440 || !stated.test(sentence)) continue;
    const match = task.action.exec(sentence);
    if (!match) continue;
    let clause = sentence;
    const routine =
      /\b(?:considering|given that|since) (?:i|we) (?:like to|usually|always|normally|typically|regularly|tend to) /iu.exec(
        sentence
      );
    if (routine && routine.index < match.index) clause = sentence.slice(routine.index);
    if (
      proposed.test(
        clause
          .slice(0, clause.indexOf(match[0]) + match[0].length)
          .replace(/\bi should (?:also )?(?:mention|add|note) that\b/giu, "")
      ) ||
      (/[?？]$/u.test(sentence) &&
        !routine &&
        !/\b(?:for|about|of|organize|organizing) my \d{1,4} (?:rare|collectible)\b/iu.test(sentence)) ||
      /\b(?:friend|manager|partner|sister|brother|mom|dad|colleague|he|she) (?:told|asked|said|bought|got|uses?|has|wanted|was using)\b/iu.test(
        clause
      )
    )
      continue;
    // “我姐姐去了…” has an 我, but it is not the speaker's action.
    // Preserve the narrow exception for family relationships and ages.
    if (!attributed(task, clause) || !compatible(task, clause)) continue;
    const terms = task.words.filter((w) => clause.toLowerCase().includes(w));
    if (!terms.length) continue;
    const weight =
      1 +
      3 *
        Number(
          /\b(?:yesterday|today|last (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\d+ days? ago)\b|昨天|前天|今天|上周[一二三四五六日]/iu.test(
            clause
          )
        ) +
      Number(
        /\b(?:by the way|yesterday|today|recently|twice|daily|usually|per day|my \d+|a day)\b|昨天|前天|每天|每周|刚刚/iu.test(
          clause
        )
      ) +
      Number(time.test(clause)) +
      Number(terms.length > 1) +
      Number(
        /\b(?:by the way|i (?:just|recently)|my first|my new|during my|i['’]ve been)\b|我(?:刚|最近|的第一|新买)/iu.test(
          clause
        )
      );
    if (!best || best.weight < weight) best = { sentence, terms: terms.slice(0, 4), weight };
  }
  return best;
}
function compatible({ query: q, days, arrival }, t) {
  if (/(?:年龄|岁)|\b(?:age|old|older|younger)\b/iu.test(q)) {
    // Keep maternal/paternal terms distinct; "grandparents" is a group.
    const relations = [
      /外公/u,
      /外婆/u,
      /祖母|奶奶/u,
      /祖父(?!母)|爷爷/u,
      /\b(?:grandma|grandmother|nan)\b/iu,
      /\b(?:grandpa|grandfather)\b/iu,
    ];
    const requested = relations.filter((re) => re.test(q));
    if (requested.length && !requested.some((re) => re.test(t))) return false;
  }
  if (
    /kitchen|cooking|厨[房具电]/iu.test(q) &&
    /(?:电饭[煲锅]|烤箱|料理机|洗碗机|空气炸锅|高压锅|微波炉|咖啡机|冰箱)(?:专用|的)?(?:清洁剂|清洗剂|手套|垫|隔热|配件|罩|支架|内胆|滤芯|贴纸|除味|食谱|温度计|说明书|配套)|\b(?:filter|rack|cover|case|tray|stand|part|accessories|parts|mitts?|cleaner) for (?:my |a |the )?|\b(?:oven|blender|toaster|microwave|pot|mixer|pan|fryer|kettle|fridge|stove|refrigerator) (?:mitts?|racks?|trays?|covers?|parts?|filters?|cleaner|manual|lin[ei]rs?|accessories|gloves?|thermometer|repair|magnets?|basket|blades?)\b/iu.test(
      t
    )
  )
    return false;
  if (
    /museum|博物馆|美术馆/iu.test(q) &&
    /(?:博物馆|美术馆)(?:的)?(?:大?门口|附近|旁边|对面|隔壁|外面|停车场|地铁站|公交站|网站|网页|海报|纪念品|导览图)|路过|经过|途经|\b(?:near|beside|opposite|past|outside|across from|next to|in front of|by the entrance (?:of|to))\b[^.?!]{0,34}\bmuseum\b|\bmuseum(?:['’]s)? (?:web ?site|parking|store|gift shop|stop|station|poster|map|entrance)\b/iu.test(
      t
    )
  )
    return false;
  if (
    /concert|live (?:event|show|performance)|music(?:al)? event|演唱会|现场演出|音乐[会节]/iu.test(q) &&
    /演出海报|门票|转播|录像|录播|直播|视频|宣传|回放|\b(?:footage|poster|broadcast|replay|recording|livestream|live stream|streamed|clip|trailer|video|tickets?|online)\b/iu.test(
      t
    )
  )
    return false;
  if (arrival) {
    const targets = [
      /clinic|doctor|hospital|appointment|医院|诊所/iu,
      /airport|机场/iu,
      /station|车站/iu,
      /school|学校/iu,
      /office|work|公司/iu,
    ];
    if (!targets.some((re) => re.test(q) && re.test(t))) return false;
  }
  if (/projects?|项目/iu.test(q) && !/\b(?:projects?|team|initiative|campaign)\b|项目|团队|课题/iu.test(t)) return false;
  if (
    /roller ?coasters?|过山车/iu.test(q) &&
    !/roller ?coasters?|over and over|thrill ride|theme park|amusement park|ride[ds]? at|乐园|游乐场|过山车/iu.test(t) &&
    !/\b(?:[Ii]|[Ww]e) rode (?:the )?[A-Z][\p{L}]+(?:[: ]{1,2}[A-Z][\p{L}]+){1,5}[^.!?]{0,16}\b(?:times at|twice at)\b/u.test(
      t
    )
  )
    return false;
  if (
    /\b(?:feed|fodder|animal food)\b/iu.test(q) &&
    !/\b(?:feed|fodder|livestock|farm|chickens?|cattle|cow|goats?|pigs?|horses?|sheep|ducks?|pets?|rabbits?|birds?)\b/iu.test(
      t
    )
  )
    return false;
  if (
    /\b(?:cook(?:ed|ing)?|bake[ds]?|baking)\b/iu.test(q) &&
    /\bi (?:just |recently |also )?made\b/iu.test(t) &&
    !/\b(?:cake|dinner|lunch|breakfast|bread|pasta|soup|meal|dish|pie|sandwich|sauce|pizza|curry|rice|chicken|steak|dessert|salad|cookies?)\b/iu.test(
      t
    )
  )
    return false;
  if (
    days.length &&
    (/\b(?:wake up|waking up|get up|sleep|bed|time)\b|起床|醒来|几点/iu.test(q) || t.match(dayWords)) &&
    !days.some((w) => t.toLowerCase().replace(/星期/gu, "周").replace(/周天/gu, "周日").includes(w))
  )
    return false;
  if (/\b(?:wake up|waking up|get up)\b|起床|醒来/iu.test(q) && !/\b(?:wake up|waking up|get up)\b|起床|醒来/iu.test(t))
    return false;
  if (/\b(?:bed|sleep)\b|几点睡/iu.test(q) && !/\b(?:bed|sleep)\b|睡觉/iu.test(t)) return false;
  if (
    /\b(?:friends?|parents?|family|colleagues?)\b|朋友|同事|同学/iu.test(q) &&
    /museum|concert|event|博物馆|展览|演出/iu.test(q)
  ) {
    const person = q.match(/\b(?:friends?|parents?|family|colleagues?)\b|朋友|同事|同学/iu)[0].replace(/s$/iu, "");
    const family =
      /^family$/iu.test(person) &&
      /\bmy (?:cousin|sister|brother|aunt|uncle|daughter|son|nephew|niece)['’]s (?:birthday|wedding|funeral|graduation|ceremony)\b/iu.test(
        t
      );
    if (!family && !t.toLowerCase().includes(person.toLowerCase())) return false;
  }
  if (/\bwho\b|和谁|跟谁/iu.test(q) && !/\bwith (?:my|our|a|[A-Z])|(?:跟|陪|和|带)[^，。]{1,8}/u.test(t)) return false;
  if (
    /\b(?:fitness|workout|exercise) (?:class|sessions?)|健身课/iu.test(q) &&
    /\b(?:week|weekly|often|typical)\b|每周|一周|几次/iu.test(q) &&
    !/\b(?:week|weekly|every|daily|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b|周|星期|每天/iu.test(t)
  )
    return false;
  if (/streaming|subscription|流媒体|视频平台|听歌平台/iu.test(q)) {
    if (
      /\b(?:on|via|through) (?:cds?|vinyl|records?|radio|tv|television|headphones?|speakers?|[a-z]+days?|weekends?|weekdays?|vacation|holiday|[0-9]+|[a-z]{3,9} [0-9]{1,2})\b|(?:在|用)(?:家里|地铁|公交|学校|公园|路上|公司|手机|平板|耳机|音箱|电脑|电台|唱片)(?:上|里)?(?:听歌|看剧|追剧|听音乐)/iu.test(
        t
      )
    )
      return false;
    if (
      !/(?:\b(?:listened|listening|watch(?:ing|ed)|streaming)\b|\b(?:trial|subscription|songs?|music|documentary|episode|show|movie|series)\b|听歌|看剧|订阅|追剧|听音乐)/iu.test(
        t
      )
    )
      return false;
    if (/music|音乐|听歌/iu.test(q) && !/listen|songs?|music|听歌|音乐/iu.test(t)) return false;
    if (/\bon (?:the|my|a|an|our|his|her|their|this|that|monday|saturday|sunday)\b(?! .{0,30}\bon\b)/iu.test(t))
      return false;
  }
  if (
    /\b(?:flight|airline)s?\b/iu.test(q) &&
    !/\b(?:flew|flown|boarded|took|was|landed|delay(?:ed)?|yesterday|last (?:week|month)|recovering)\b/iu.test(t)
  )
    return false;
  if (/\bsmoker\b/iu.test(t) && !/\b(?:cook(?:ing)?|food|recipes?|barbecue|bbq|wood|meats?|grill)\b/iu.test(t))
    return false;
  return true;
}
