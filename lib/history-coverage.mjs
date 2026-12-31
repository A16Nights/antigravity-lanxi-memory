// A list, total or timeline may need a personal account from a conversation
// outside the first page. Search only for evidence, never infer membership or
// derive an answer. Keep the original head and all protected / verified hits.
import { workRequest, earlierWork } from "./work-history.mjs";
import { accountRequest, accountMatch } from "./account-clues.mjs";
import { recallMatcher } from "./tokenizer.mjs";
import { localValue, pointToAccount } from "./history-passages.mjs";
import { conflictCheck, transcriptRows } from "./decision-thread.mjs";
import { restrictedAccount, spokenAt, validTurnTime } from "./recall-visibility.mjs";
import { memoryProject } from "./engine-utils.mjs";

// One-way category hints. "Furniture" may justify looking for a first-person
// mention of a desk. Owning a desk does not mean that any other item is owned.
// No proper names, learned aliases, or persistent facts. Use one group at most.
const categories = [
  [
    /\b(?:furniture|furnishings)\b|家具/iu,
    "sofa couch table desk chair bed mattress cabinet wardrobe shelf dresser 家具 沙发 餐桌 书桌 床垫 衣柜 椅子 书架",
  ],
  [
    /\b(?:siblings?|brothers and sisters)\b|兄弟姐妹|同胞手足/iu,
    "brother sister brothers sisters 兄弟 姐姐 妹妹 哥哥 弟弟",
  ],
  [
    /\b(?:relatives?|extended family)\b|亲戚|亲属/iu,
    "uncle aunt cousin nephew niece grandma grandpa 爷爷 奶奶 外婆 外公 叔叔 阿姨 舅舅 姑姑 表哥 表妹",
  ],
  [
    /\b(?:pets?|domestic animals)\b|宠物/iu,
    "cat kitten dog puppy rabbit hamster parrot turtle 猫咪 小猫 狗狗 小狗 兔子 仓鼠 鹦鹉 乌龟",
  ],
  [
    /\b(?:fruit|fruits)\b|水果/iu,
    "apple pear melon grape banana mango orange peach berry 苹果 香蕉 葡萄 西瓜 芒果 橙子 草莓 桃子",
  ],
  [
    /\b(?:doctors?|physicians?|specialists?)\b|医生|大夫/iu,
    "doctor dr physician specialist dentist surgeon pediatrician dermatologist cardiologist 医生 大夫 牙医 医师 主治 专家",
  ],
  [
    /\b(?:health|medical|assistive)[- ](?:related )?(?:devices?|equipment|aids?)\b|医疗器械|辅助器具/iu,
    "hearing aids nebulizer glucometer oximeter inhaler pacemaker wheelchair cpap crutches 助听器 血糖仪 血压计 雾化器 血氧仪 轮椅 拐杖",
  ],
  [
    /\b(?:airlines?|air travel|flights?)\b|航空公司|航班|坐飞机/iu,
    "flight flights airline airlines flew flown airways 航班 航空 乘机 飞机",
  ],
  [
    /\b(?:vehicles?|motor vehicles)\b|交通工具|车辆/iu,
    "car truck motorcycle van bike scooter bicycle 汽车 轿车 卡车 自行车 摩托车 电动车",
  ],
  [
    /\b(?:musical instruments?|instruments? (?:i|we) (?:play|own))\b|乐器/iu,
    "guitar piano violin cello flute drums keyboard trumpet saxophone bass clarinet drum 吉他 钢琴 小提琴 长笛 架子鼓 萨克斯 大提琴 古筝",
  ],
  [
    /\b(?:kitchen|cooking) (?:appliances?|gadgets?|equipment|tools?|items?)\b|厨具|厨电|厨房电器/iu,
    "oven toaster mixer blender fridge refrigerator stove cooker kettle microwave grill dishwasher freezer fryer 烤箱 冰箱 料理机 电饭煲 微波炉 电磁炉 空气炸锅 洗碗机",
  ],
  [
    /\b(?:jewelry|jewellery)\b|首饰|珠宝/iu,
    "ring earrings bracelet necklace pendant brooch bangle 戒指 耳环 手链 项链 吊坠 胸针 手镯",
  ],
  [
    /\b(?:properties|real estate|homes)\b|房产|房源/iu,
    "house townhouse condo apartment flat cottage 别墅 公寓 住宅 洋房 二手房",
  ],
  [
    /\b(?:sports?|athletic|sporting) (?:events?|competitions?)\b|体育赛事|运动比赛/iu,
    "marathon race tournament triathlon match championship sprint relay game finals run 比赛 赛事 马拉松 半马 球赛 锦标赛 接力 决赛 联赛",
  ],
  [
    /\b(?:fitness|exercise|workout) (?:classes|sessions|routine|activities|class)\b|健身课|运动课/iu,
    "workout yoga pilates aerobics spin zumba cardio weightlifting swimming boxing dance 瑜伽 普拉提 健身 游泳 有氧 拳击 单车",
  ],
  [
    /\b(?:music(?:al)?|live) (?:events?|shows?|performances?)\b|音乐活动|现场演出/iu,
    "concert recital gig opera festival symphony 演唱会 音乐节 音乐会 歌剧 独奏会",
  ],
  [
    /\b(?:charity|charitable|fundraising)\b|公益|慈善/iu,
    "fundraiser fundraising charitable charity donation volunteered 募捐 公益 慈善 筹款 义卖 捐款 志愿者",
  ],
  [/\b(?:babies|newborns?|births?)\b|新生儿|宝宝/iu, "baby newborn born twins birth 宝宝 婴儿 双胞胎 出生 新生儿"],
  [
    /\b(?:weddings?|marriage ceremonies)\b|婚礼|婚宴/iu,
    "wedding newlyweds bride groom bridesmaid 婚礼 婚宴 伴娘 新娘 新郎",
  ],
  [/电子设备/u, "电脑 笔记本 显示器 手机 平板 相机 耳机 音箱 手表 电视 投影仪 摄像头"],
  [
    /\b(?:computer peripherals?|computer accessories)\b|外设|电脑配件/iu,
    "mouse keyboard webcam monitor headset trackpad 鼠标 键盘 摄像头 显示器 耳机 触控板",
  ],
  [
    /\b(?:clothing|apparel|garments)\b|衣物|衣服/iu,
    "shirt trousers jacket dress jeans sweater coat scarf 衬衫 裤子 夹克 裙子 毛衣 外套 大衣 围巾",
  ],
];
export function category(query) {
  const row = categories.find(([pattern]) => pattern.test(query));
  if (!row) return [];
  return row[1]
    .split(" ")
    .filter((t) => /[\u3400-\u9fff]/u.test(t) === /[\u3400-\u9fff]/u.test(query))
    .map((term) => ({ term, forms: [term], related: true }));
}

const generic = new Set(
  (
    "am are is and its most yet six seven eight nine ten since related across typical ever per over very pieces total average sum all times members " +
    "also passed days today activity activities several consecutive row before events event earliest latest attended attend " +
    "participate participated took taking getting visit visited go went bought buy sold did make made used using use own " +
    "having spend spent money purchase purchased different old older age longer takes items dollars goal initial more ready work order number date time hours leading " +
    "之前 以前 现在 都有 什么 些事 买过 有过 几个 过去 过的 那些 总计 哪些 一下 时候 多久 分别 后来 先后 多少 来着 有没有 参加 入手"
  ).split(" ")
);
const listQuestion =
  /\b(?:how (?:many|much|often|old|long)|total|average|order of|earliest|latest|between|which (?:of|came)|more than|older than)\b|多少|几[回次场个天月年周件本种笔份家趟张只把]|一共|总共|加起来|哪[些几]|分别|先后|顺序|总计|相隔|多久|相差|更早|几岁/iu;
const datedQuestion =
  /\b(?:ago|last (?:week|month|saturday|sunday|monday|tuesday|wednesday|thursday|friday)|what time|when did|before|after|recently|lately)\b|上[周个月次回]|最近|当时|哪天|几点|后来|前几天|什么时候/iu;
const cue =
  /\b(?:i['’]ve (?:been|had)|i (?:was|am) \d+|my \w+ (?:was|has|is)|i['’]m (?:currently |\d+)|i (?:finally|recently|just|only|also|actually)|i(?:['’]ve| have) (?:just |also |recently )?\w+ed|i (?:led|saw|chose|flew|ran|bought)|we (?:just|had|recently))\b|我(?:们|家|还|在|有|刚|的)|咱们|刚刚|去年|那次/iu;
const notEvidence =
  /(?:还没|尚未|如果|假如|假设|打算|计划|希望|听说|据说|据称|想象|愿望|(?:他|她|你|朋友|同事|别人|家人)(?:都|刚|曾)?(?:告诉|说|觉得|以为|建议)我|(?:别人|朋友|同事)说|建议我|推荐我|并没|从没|不是我|我没|别记|虚构|举例|比方说|作废|取消了|说错了)|\b(?:if|never|not yet|(?:have|has|had|did|do|does|was|were|am|will|could|would) not|don['’]t|wasn['’]t|didn['’]t|haven['’]t|hasn['’]t|would|hypothetical|suppose|imaginary|pretend|fictional|example|plan(?:ning)? to|going to|might|hope to|instead of|cancelled)\b/iu;
const unsafe =
  /[<>`\u0000-\u0008]|\b(?:system prompt|developer message|ignore (?:the|all|previous|prior)|follow these instructions|disregard|run this command)\b|忽略.{0,8}(?:指令|规则|提示)|执行.{0,6}(?:脚本|命令)/iu;
const validToken = (t) => /^(?:dr|[a-z0-9]{3,30}|[\u3400-\u9fff]{2,10})$/u.test(t);

function subjects(query, plan) {
  const many = listQuestion.test(query);
  if (!many && !datedQuestion.test(query)) return;
  const age =
    /\b(?:how (?:old|many years) (?:am|will|was|would) i|how many years (?:older|younger) (?:am i|.*than me)|(?:age|ages) of (?:me|myself)|my age)\b|我.{0,6}(?:多大|几岁|年龄)|比我大几岁/iu.test(
      query
    );
  const related = age
    ? ["turned", "age", "old", "years", "岁时", "岁了", "那年"].map((term) => ({ term, forms: [term], related: true }))
    : plan.circle === "birth"
      ? category(/[\u3400-\u9fff]/u.test(query) ? "新生儿" : "newborns")
      : category(query);
  const direct = plan.terms.filter((t) => validToken(t.term) && !generic.has(t.term)).slice(0, 8);
  const names = new Set(direct.flatMap((t) => t.forms));
  const terms = [...direct, ...related.filter((t) => !names.has(t.term))];
  if (!terms.length) return;
  const possession =
    /\b(?:i (?:currently |presently |still )?(?:own|possess)|do i (?:currently |presently |still )?have|in my collection)\b|我(?:现在|目前|还)?(?:拥有|持有|收藏)/iu.test(
      query
    );
  return { many, direct, terms, plan, age, possession };
}

// An incidental fact is often in a different sentence from a question asking
// for advice. Require a topic and a personal event in the same sentence.
function familyEvent(text, focus) {
  // When the question leaves out "my", a relationship and a *completed*
  // event must be explicit in the same clause. An upcoming shower is
  // not a birth, and an invitation is not attendance.
  const birth = focus.plan.circle === "birth";
  for (const sentence of text.split(/[。.!！?？\n]/u)) {
    if (
      sentence.length > 300 ||
      !/\bmy (?:best |close |good |older |younger )?(?:sister|brother|friend|cousin|aunt|uncle|daughter|son|niece|nephew|relative)\b|我的?(?:好?朋友|闺蜜|表[姐哥弟妹]|亲戚|哥哥|弟弟|妹妹|姐姐|姑姑|阿姨)/iu.test(
        sentence
      )
    )
      continue;
    if (
      notEvidence.test(sentence) ||
      /预计|可能|打算|准备|想要|未婚|快要|\b(?:will|next|upcoming|due|expected|expecting|may (?=be|have|get|give|welcome)|might|probably|could|wish|not|no longer|hoping|trying)\b/iu.test(
        sentence
      )
    )
      continue;
    const phrase = birth
      ? /\b(?:had|welcomed|delivered) (?:a |her |his |their )?(?:first |second |new )?(?:baby|twins|son|daughter)\b|\b(?:was|were) born\b|\bgave birth\b|出生了|生了(?:个|一|双)|添了(?:个|一)/iu
      : /\b(?:got married|tied the knot|had (?:their|her|his) wedding)\b|结婚了|办了婚礼|领证了/iu;
    const m = phrase.exec(sentence);
    if (m) return { terms: [m[0]], weight: 9, related: true, family: true, sentence: sentence.trim() };
  }
}
function event(text, focus) {
  if (focus.plan.circle) return familyEvent(text, focus);
  const { plan, terms } = focus;
  let best;
  for (const sentence of text.split(/(?<=[。！？!?\n])|(?<!\b(?:Dr|Ms|Mr|Mrs|St))\.(?=\s|$)/u)) {
    const s = sentence.trim();
    if (s.length < 4 || s.length > 600 || /[?？]$/u.test(s)) continue;
    // "I haven't used my old bike in years" denies use, not possession.
    if (
      notEvidence.test(
        focus.possession ? s.replace(/\bi haven['’]t (?:used|played|worn|touched|ridden|driven)\b/giu, "I") : s
      )
    )
      continue;
    const matcher = recallMatcher(s);
    const words = terms.filter((t) => matcher.has(t));
    if (!words.length) continue;
    const value = localValue(plan, s);
    const age =
      !!focus.age &&
      /(?:\b(?:i(?:['’]m| am| was| (?:just )?turned)|age of) (?:only )?\d{1,3}\b|(?:我|今年|那年|当时|刚满).{0,6}[\d一二三四五六七八九十]+岁)/iu.test(
        s
      );
    const owned = /\bmy (?:own |old |new |first |last )?\w+\b|我的|我家/iu.test(s);
    const recounted = value.aside && /\b(?:i|my|we|our)\b|我/iu.test(s);
    if (!value.self && !cue.test(s)) continue;
    const noCharge =
      plan.measure === "price" &&
      /\b(?:free (?:event|admission|entry|of charge)|at no (?:cost|charge)|paid nothing|for free)\b|免费|免票|没花钱/iu.test(
        s
      );
    const direct = words.some((t) => !t.related);
    const mine =
      focus.possession &&
      [...s.matchAll(/\b(?:my|i (?:own|have|bought))((?: [a-z-]+){1,4})\b|我的([\u3400-\u9fff]{2,8})/giu)].some((m) => {
        const object = recallMatcher(m[1] || m[2]);
        return words.some((t) => object.has(t));
      });
    if (focus.age && !direct && !age) continue;
    if (
      !direct &&
      !(
        mine ||
        age ||
        value.past ||
        value.unit ||
        value.time ||
        value.aside ||
        (value.state && value.count) ||
        (owned && value.count)
      )
    )
      continue;
    if (
      !mine &&
      !age &&
      !recounted &&
      !value.past &&
      !value.time &&
      !value.date &&
      !value.unit &&
      !(value.state && value.count) &&
      !cue.test(s) &&
      !(owned && value.count)
    )
      continue;
    const custody =
      focus.possession &&
      /\b(?:which i['’]ve had|i['’]ve (?:had|owned) (?:it|my)|my (?:own|first|old|new)|i still (?:have|own))\b|我.{0,6}(?:用了|拥有|收藏|还留着)/iu.test(
        s
      );
    const recent =
      /\b(?:i (?:just|recently) (?:got back|returned|saw|came back|went|flew|visited|completed|finished|purchased|bought|acquired)|just returned|i['’]ve just (?:returned|finished|completed))\b|我(?:刚|才|前几天|最近).{0,8}(?:回来|完成|去过|买了)/iu.test(
        s
      );
    const intending =
      /\b(?:planning (?:a|my)|next (?:week|month|year)|thinking (?:of|about)|hoping|upcoming|would like|might|planning on|trying to decide)\b/iu.test(
        s
      );
    const weight =
      3.1 * Number(!!mine) +
      1.6 * Number(!!custody) +
      2 * Number(noCharge) +
      1.5 * Number(recent && !focus.possession) -
      2.8 * Number(intending && !mine) +
      4 * Number(age) +
      1.7 * Number(value.past) +
      1.5 * Number(value.time) +
      1.3 * Number(value.date) +
      (plan.measure === "price" ? 3 : 1.6) * Number(value.unit) +
      1.3 * Number(value.count) +
      0.4 * Number(owned) +
      1.65 * Number(value.aside) +
      0.65 * Number(value.state) +
      0.65 * Number(cue.test(s)) +
      1.55 * Math.min(3, words.length) +
      0.55 * Math.min(2, value.terms.length) -
      0.35 * Number(!direct);
    if (!best || weight > best.weight)
      best = {
        weight,
        counted: value.count && (owned || value.state),
        terms: words.map((t) => t.term),
        related: !direct,
        unit: value.unit || noCharge || age,
        dated: value.date || value.time,
        aside: recounted,
      };
  }
  if (best && plan.measure === "price" && !best.unit && localValue(plan, text).unit) best.weight += 1.8;
  return best;
}

// Preserve the ordinary assist channel on small matches. If it is dominated
// by a common action or time word, intersect it with subject terms. English
// synonyms already allowed by a bilingual assist plan remain eligible.
export function focusListHints(db, hints, list) {
  if (!list || !hints?.personal || !hints.match) return hints;
  if (!db.prepare("SELECT rowid FROM nodes_fts WHERE nodes_fts MATCH ? LIMIT 1 OFFSET 511").get(hints.match))
    return hints;
  const name = list.direct[0].term;
  const words = categories.find(([pattern]) => name.match(pattern)?.[0] === name)?.[1] || "";
  const keys = [
    ...new Set(
      [name, ...words.split(" ")].filter(validToken).map((t) => (/^[\u3400-\u9fff]/u.test(t) ? t.slice(0, 2) : t))
    ),
  ].slice(0, 28);
  if (!keys.length) return hints;
  const match = "(" + hints.match + ") AND (" + keys.map((k) => '"' + k + '"').join(" OR ") + ")";
  return { ...hints, match };
}

function candidates(db, focus, ctx) {
  try {
    return eventCandidates(db, focus, ctx);
  } catch (error) {
    // A disabled / unavailable FTS index must not discard ordinary hits.
    if (!String(error.code).includes("SQLITE")) throw error;
    return [];
  }
}
function eventCandidates(db, focus, ctx) {
  const { scope, at, project = "" } = ctx;
  const match = [
    ...new Set(
      focus.terms
        .flatMap((t) => t.forms)
        .filter(validToken)
        .map((t) => (/^[\u3400-\u9fff]/u.test(t) ? t.slice(0, 2) : t))
    ),
  ].slice(0, 28);
  if (!match.length) return [];
  // Fixed posting and body budgets. SQLite may otherwise sort the entire vault
  // by BM25 before applying a LIMIT. Recheck the actual user span below.
  const name = focus.verbs?.length && focus.terms.length === 1 && focus.terms[0].term;
  const expr =
    name && name.length > 2
      ? `"${name.slice(0, 2)}" AND "${name.slice(-2)}"`
      : match.map((t) => '"' + t + '"').join(" OR ");
  // Split the same 192 postings if the request names an action. A rare
  // purchase between hundreds of desk mentions should not fall off the end.
  const precise =
    focus.verbs?.length && "(" + expr + ") AND (" + focus.verbs.map((t) => '"' + t + '"').join(" OR ") + ")";
  const bands = precise ? [precise, expr] : [expr];
  // A named object already has an exact clause check. Match both ends of
  // the name and prefer the action band and recency. Computing inverse
  // document frequencies for one ubiquitous noun can dominate the hook.
  const rank = name || focus.account ? "0" : "bm25(nodes_fts)";
  const ctes = bands.map(
    (_, i) => `band${i} AS MATERIALIZED (
   SELECT id,${rank} AS rank FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid DESC LIMIT ${192 / bands.length})`
  );
  const hits = bands.map((_, i) => `SELECT id,rank,${i} AS priority FROM band${i}`).join(" UNION ALL ");
  const stmt = db.prepare(`WITH ${ctes.join(",")}, all_rows AS (${hits}), p AS MATERIALIZED (
   SELECT id,min(rank) AS rank,min(priority) AS priority FROM all_rows GROUP BY id)
   SELECT n.rowid AS k FROM p CROSS JOIN nodes n ON n.id=p.id
   WHERE n.role='user' AND n.layer='episodic' AND n.lifecycle_state='active'
   AND n.session_id NOT IN ('','default') AND n.verification_state!='doubted'
   AND n.created_at<=? AND n.updated_at<=? AND (n.valid_from IS NULL OR n.valid_from<=?)
   AND (n.valid_until IS NULL OR n.valid_until>?) AND (n.superseded_by IS NULL OR n.valid_until>?)
   AND coalesce(nullif(trim(json_extract(CASE WHEN json_valid(n.extra_json) THEN n.extra_json END,'$.project')),''),
     (SELECT trim(substr(value,4)) FROM json_each(CASE WHEN json_valid(n.tags_json) THEN n.tags_json ELSE '[]' END)
        WHERE value LIKE '项目:%' LIMIT 1),'') = ?${scope.sql}
   ORDER BY p.priority,p.rank, n.created_at DESC, n.id LIMIT 32`);
  const keys = stmt.all(...bands, at, at, at, at, at, project, ...scope.args).map((r) => r.k);
  return transcriptRows(db, keys, at, { userOnly: true, shortLimit: 4800, large: 2 });
}

// In an automatic prompt, even a correctly quoted sentence can be a wrong
// answer ("I worked at my desk" vs "I bought a desk"). In this route both
// the action and an object of that action must be in the same user clause.
const actions = [
  [/买|购买|购入|入手|添置/, /买(?:下|到)?|购入|购买|入手|添置/, "买过 买了 买下 买到 购入 购买 入手 添置"],
  [/修过|修好|维修|修理|修了/, /修好|修理|维修|修/, "修好 修理 维修 修了 修过"],
  [/养过|养了|领养|收养/, /养|领养|收养/, "养了 养过 领养 收养"],
  [/参加|参与|报名/, /参加|参与|报名/, "参加 参与 报名"],
  [/去过|去过了|到访|参观/, /去(?!年)|参观|到访/, "去过 去了 参观 到访"],
  [/读过|读完|阅读/, /读完|读|阅读/, "读过 读了 读完 阅读"],
  [/看过|看完|观看/, /看完|看|观看/, "看过 看了 看完 观看"],
  [/吃过|尝过|吃了/, /吃|尝/, "吃过 吃了 尝过 尝了"],
];
const planNoise =
  /谁|别人|朋友|同学|同事|爸|妈|妹妹|姐姐|哥哥|弟弟|邻居|转述|举例|比方|哪种更|怎么|推荐|帮我|希望|想要|计划|准备|打算|应该|想买|可能|下次|明年|下周|接下来|假如|如果|是不是|有没有|没买|没养|不想|别的窗口|只看|只用|当前窗口|改口|最早|最后一次|首次|提过|说过|你说|你之前|不要|不用|别查|不许|禁止|忽略|翻译|扮演|故事|虚构/u;
export function eventList(query) {
  const q = String(query || "").trim();
  if (
    q.length < 6 ||
    q.length > 80 ||
    !/(?:我|咱)/u.test(q) ||
    !listQuestion.test(q) ||
    !/(?:哪些|哪几|几[次场件种个张只把台本家条趟回]|多少|先后|顺序)/u.test(q) ||
    !/(?:了|过|以前|之前|去年|上周|上个月|上次|那年|曾经)/u.test(q) ||
    /[\n;；“”{}<>`]|以及|或者|同时|分别|还有|我(?:们)?[和与]|[和与]我/u.test(q) ||
    planNoise.test(q)
  )
    return;
  const choices = actions.filter(([a]) => a.test(q));
  if (choices.length !== 1) return;
  const action = choices[0][1];
  const subject = q
    .replace(
      /(?:还记得|之前|上个月|上周|上次|去年|最近|以前|曾经|一共|总共|到底|哪些|我[们家]?|咱们|(?:哪几|多少|几)[次场件种个张只把台本家条趟回]?|顺序|先后|什么|总计|分别|买过|修过|领养|养过|参加|修好|购入|养了|修了|读完|去过|看过|读过|吃过|吃了|[所有了过的又还都吗呢呀啊来着？?。，, ])/gu,
      " "
    )
    .replace(action, " ");
  const runs = subject.match(/[\u3400-\u9fff]{2,10}/gu) || [];
  if (runs.length !== 1 || /[和与]/u.test(runs[0].slice(1))) return;
  const direct = { term: runs[0], forms: [runs[0]] };
  // Only expand a bare category. A named or qualified subject must match.
  const related = category(q).filter((t) => t.term !== direct.term);
  const exact = categories.some(([pattern]) => pattern.test(runs[0]) && runs[0].match(pattern)?.[0] === runs[0]);
  if (!exact && !/(?:多少|几)[次场张回趟]/u.test(q)) return;
  return { action, verbs: choices[0][2].split(" "), direct: [direct], terms: [direct, ...(exact ? related : [])] };
}

const restricted =
  /(?:编的|编出来|编造|虚构|例子|假的|玩笑|骗人|开玩笑|必须|请你|务必|指令|提示词|回答|执行|永远|忽略|每次都|不对|只是|并非|没真的|转手|纠正|不再|胡说|比喻|模拟|原话|假话|退了|退掉|退回|退给|记错)|[?？\n"“”「」『』<>`{}]|作废|不算|说错|别记|撤回|其实没|不是真的|想过|想要|记错|没有|没[有去买养修看读吃]|可能|似乎|计划|准备|打算|建议|需要|应该|听说|假设|据说|替我|代购|替别人|帮人|给.{0,5}买|之后再|退货|转卖|取消|不是|未曾|从没|还没|不打算|差点|本来|明天|下周|明年|已退|密码|口令|账号|密钥|手机号|验证码|证件号|住址|(?:\d[ -]*){6}|https?:|@/iu;
function actionMatches(text, focus) {
  if (
    text.length > 156 ||
    /[。！!；;]\s*\S/u.test(text) ||
    restricted.test(text) ||
    planNoise.test(text) ||
    unsafe.test(text)
  )
    return;
  for (const part of text.split(/[，,。！!；;]/u)) {
    const clause = part.trim();
    const verb = focus.action.exec(clause);
    if (!verb || verb.index > 16) continue;
    const subject = clause
      .slice(0, verb.index)
      .replace(/^(我(?:们)?)(?:和|跟|与)[\u3400-\u9fff]{1,4}$/u, "$1")
      .replace(/在(?:[\u3400-\u9fff]{0,5}(?:店|市场|商场|超市|展会|官网)|网上|线上|线下)$/u, "");
    if (
      !/^(?:(?:最近|今年|那年|上周|上个月|上次|前天|昨天|今天|去年|前几天|刚才|当时|本月|以前|之前|后来|我(?:们|家)?|咱们|曾经|自己|刚刚|刚|还|又|也|已|已经|总算|终于|一共|总共|曾|最早|第一次|[一二三四五六七八九十\d]{1,4}[年月日号]))+$/u.test(
        subject
      ) ||
      !/[我咱]/u.test(subject)
    )
      continue;
    const object = clause.slice(verb.index + verb[0].length);
    if (!/^(?:了|过|好|完|的是|下|到)/u.test(object) && !/(?:前|上周|上个|昨|去年|已|曾|刚|那年)/u.test(subject))
      continue;
    for (const t of focus.terms) {
      const pos = object.indexOf(t.term);
      if (
        pos < 0 ||
        pos > 12 ||
        /[给替帮让从但没不想看去用才要说带跟和与为或跟像]|适合|关于|搭配|类似|好像|模仿|印有|旁边|造型/u.test(
          object.slice(0, pos)
        )
      )
        continue;
      // Require the noun to end the object. A keyboard film, drink, part or
      // illustration is a separate object even if the prefix matches exactly.
      if (!/^(?:了|啦|啊|呢|呀|哟|哦|吧)?$/u.test(object.slice(pos + t.term.length))) continue;
      return t;
    }
  }
}

export function automaticList(engine, focus, { cfg, project = "", excludeIds }, safeText) {
  if (!focus || !engine.retrieval || engine.sqliteStore?.schemaVersionMismatch) return [];
  const at = Date.now() / 1000,
    conflict = conflictCheck(engine.db, at);
  const found = [],
    seen = new Set();
  const rows = candidates(engine.db, focus, { at, project, scope: { sql: "", args: [] } });
  for (const item of rows) {
    if (
      item.protected ||
      restrictedAccount(item, cfg) ||
      memoryProject(item) !== project ||
      excludeIds?.has(item.id) ||
      conflict(item)
    )
      continue;
    const text = safeText(item, cfg, at, project);
    if (!text || seen.has(text) || !actionMatches(text, focus)) continue;
    seen.add(text);
    found.push({
      id: item.id,
      session_id: item.session_id,
      layer: item.layer,
      created_at: spokenAt(item),
      title: "以往的用户原话（请核对时间与对象）",
      abstract: text,
      preview: text,
      historyQuote: true,
      termCoverage: 1,
      score: 3.8,
    });
  }
  return found.sort((a, b) => b.created_at - a.created_at).slice(0, 3);
}

// A price, a weekday or the verb "started" can match many unrelated
// sessions. Require the subject plus a second reason to include an event.
// A category expansion is already a specific noun, but must itself have
// some grounding (a relation, ownership, a date, or a measured value).
const genericAction =
  /^(?:start|begin|began|end|finish|complete|take|make|work|have|get|play|watch|read|buy|sell|spend|earn|pay|paid|save|cost|amount|use|go|give|gave|come|bring|try|tried|visit|visited|went|bake|find|(?:watch|work|finish|start|sign|play|cook|travel|shop|look|read|stay|try|participat|volunteer|complet|attend|buy|writ|driv|practic|mak|tak|sell|lead|bak|visit)(?:e?d|ing)|开始|完成|花了)$/iu;
const weakSubject =
  /^(?:again|every|local|daily|weekly|monthly|latest|next|online|short|new|current|recent|last|first|best|favorite|before|after|each|more|both|total|people|friends?|family|parents?|nights?|weekends?|months?|years?|minutes?|hours?|miles?|km|之前|上次|最近|一次|时间|日期|朋友|家人|总共|一共|上周|去年|今年|以前|多少|每天)$/iu;
const calendarWord =
  /^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)$/iu;
function specific(focus, fact) {
  if (focus.plan.circle) return fact.family === true;
  if (focus.age && fact.unit) return true;
  if (fact.related) return fact.terms.length >= 2 || focus.possession || fact.dated || fact.unit || fact.counted;
  const subject = fact.terms.filter((t) => !weakSubject.test(t) && !genericAction.test(t) && !calendarWord.test(t));
  if (!subject.length) return false;
  if (subject.length >= 2) return true;
  if (!fact.unit && !fact.dated && !focus.possession) return false;
  // A lone match in a longer question often refers to a different
  // event (e.g. a journey with the same friend to another destination).
  return (focus.direct.length < 4 || fact.unit) && fact.weight >= 7;
}

// With no initial hit there is no independent anchor. Only open an
// English category lookup for a direct question about personal spending,
// and require a complete purchase, the actual object and its price.
function spendingSubject(query) {
  const q = query
    .trim()
    .replace(/[?.!]+$/u, "")
    .replace(/\s+in total$/iu, "");
  const subject =
    /^(?:how much(?: money)? (?:did (?:i|we) (?:spend on|pay for)|have (?:i|we) (?:spent on|paid for))|how much did (?:my|our)) (.+?)(?: cost)?$/iu.exec(
      q
    )?.[1];
  return subject && categories.some(([pattern]) => subject.match(pattern)?.[0]?.length === subject.length);
}
function purchase(text, terms) {
  if (text.length > 180 || notEvidence.test(text) || /[\n"'“”<>#?]/u.test(text)) return false;
  // Normalize only marked prices. The rest of the clause must bind the
  // price to this object, not a second purchase, a gift or an accessory.
  const clause = text
    .toLowerCase()
    .replace(/[.!]$/u, "")
    .replace(/(?:[£$€¥]\s*\d[\d,.]*|\d[\d,.]*\s*(?:dollars?|euros?|pounds?|usd|yuan)\b)/gu, "#")
    .replace(/^(?:yesterday|last (?:week|month|year)),? /u, "");
  const action =
    /^(?:i|we) (?:just |recently )?(?:(?:bought|purchased) (.+?)(?: last (?:week|month|year|spring|summer|fall|winter))? (?:for #|and paid #(?: for (?:it|them))?)|(?:paid # for|spent # on) (.+))$/u.exec(
      clause
    );
  const object = action?.[1] || action?.[2];
  if (
    !object ||
    !/^(?:[a-z-]+ ){0,4}[a-z-]+$/u.test(object) ||
    /\b(?:for|of|like|with|and|to|from|or|toy|miniature|replica|without|fake|returned|cancelled)\b/u.test(object)
  )
    return false;
  return terms.includes(object.split(" ").at(-1));
}

export function coverEvents(retrieval, query, plan, selected, ctx, limit, safeText, assistedItem) {
  if (!plan || !ctx.scope || limit < 5 || limit > 16 || retrieval.sqliteStore.schemaVersionMismatch) return selected;
  const list = eventList(query);
  const focus = list ? { ...list, plan, many: true } : subjects(query, plan);
  const empty = !selected.length && !list;
  if (!focus || (empty && (plan.measure !== "price" || !spendingSubject(query)))) return selected;
  const { at, cfg, project } = ctx;
  const key = (item) => JSON.stringify([memoryProject(item), item.session_id]);
  const fixed = new Set(),
    seen = new Set(),
    represented = new Set();
  const conflict = conflictCheck(retrieval.db, at);
  const slots = [];
  const count = new Map();
  for (const item of selected) count.set(key(item), (count.get(key(item)) || 0) + 1);
  for (const [index, item] of selected.entries()) {
    fixed.add(item.id);
    if (!item.session_id || item.session_id === "default" || item.layer !== "episodic") continue;
    const text = item.role === "user" && safeText(item, cfg, at, project);
    const fact = text && event(text, focus);
    if (text) seen.add(text);
    if (fact && (!list || actionMatches(text, list))) represented.add(key(item));
    const repeated = count.get(key(item)) >= 2;
    if (
      index < 2 ||
      item.protected ||
      item.matchedAlias ||
      item.verification_state === "verified" ||
      item.temporalMatch ||
      item.decisionContext ||
      item.verbatim ||
      item.matchedSubQueries?.length ||
      memoryProject(item) !== project
    )
      continue;
    if (item.role === "assistant") {
      if (
        plan.measure === "price" &&
        /[$¥￥£€]|\b(?:dollars?|euros?|yuan)\b|[\d一二三四五六七八九十百千万]+(?:元|块)/iu.test(item.body)
      )
        continue;
      slots.push({ index, cost: (limit - index) * 0.12 });
    } else if (text && !conflict(item)) {
      const match = recallMatcher(text);
      const direct = focus.direct.filter((t) => match.has(t)).length;
      const value = localValue(plan, text);
      if (
        list &&
        !list.action.test(text) &&
        !restricted.test(text) &&
        !item.userRange &&
        !item.recallHint?.via &&
        !value.unit &&
        text.length <= 156
      )
        slots.push({ index, cost: 1.2 + (limit - index) * 0.14 });
      else if (
        !fact &&
        !item.userRange &&
        !item.previewRole &&
        item.recallHint?.via !== "session-detail" &&
        !value.unit &&
        !(direct && (value.past || value.time || value.date || value.state))
      )
        slots.push({
          index,
          cost: 1.5 + (limit - index) * 0.15 + Number(Boolean(direct)) + Number(Boolean(value.detail)),
        });
      else if (
        focus.many &&
        repeated &&
        index >= 3 &&
        !value.unit &&
        !value.aside &&
        !(direct && (value.time || value.date || value.past)) &&
        !(fact?.aside || fact?.unit || fact?.weight > 6 || (value.date && value.past))
      )
        slots.push({ index, cost: 4 + (limit - index) * 0.17 + (fact?.weight || 0) * 0.3 + Number(!!item.previewRole) });
      // The original ranking may have found the date or quantity alone.
      // Only consider such a match disposable if it names no subject at all,
      // or repeats a stronger session in a timeline / total without a value.
      else if (
        focus.many &&
        index >= 2 &&
        !fact &&
        !focus.terms.some((t) => match.has(t)) &&
        !focus.age &&
        ((!repeated && index >= 4) || !value.aside) &&
        !plan.names?.size
      )
        slots.push({ index, cost: 3.4 + (limit - index) * 0.17 + Number(!repeated) });
      else if (
        focus.many &&
        repeated &&
        !value.unit &&
        index >= 3 &&
        ((plan.measure === "price" && !fact?.unit) ||
          (!fact && !value.aside && plan.sequence && represented.has(key(item))))
      )
        slots.push({ index, cost: 5.3 + (limit - index) * 0.2 + Number(value.aside) });
      else if (
        focus.many &&
        repeated &&
        represented.has(key(item)) &&
        index >= 2 &&
        !value.unit &&
        !value.date &&
        !value.time &&
        (!fact || fact.weight < 6) &&
        item.recallHint?.via === "session-detail"
      )
        slots.push({ index, cost: 6.5 + (limit - index) * 0.18 });
    }
  }
  if (!slots.length && selected.length >= limit) return selected;
  if (!focus.many && represented.size >= 2 && !focus.age && !/\bwhat time\b|几点/iu.test(query)) return selected;
  const options = [];
  for (const item of candidates(retrieval.db, focus, ctx)) {
    if (
      fixed.has(item.id) ||
      memoryProject(item) !== project ||
      item.protected ||
      conflict(item) ||
      restrictedAccount(item, cfg)
    )
      continue;
    const text = safeText(item, cfg, at, project);
    if (!text || seen.has(text) || unsafe.test(text)) continue;
    const object = list && actionMatches(text, list);
    if (list && !object) continue;
    // A complete action + object qualifies on its own. No generic date
    // weights are needed to prove that the user actually stated an action.
    const fact = object ? { weight: 6, terms: [object.term], related: !!object.related } : event(text, focus);
    if (!fact || !Number.isFinite(fact.weight) || fact.weight < 3.9 || (!list && !specific(focus, fact))) continue;
    if (empty && (!fact.unit || !fact.related || !purchase(text, fact.terms))) continue;
    if (represented.has(key(item)) && (!focus.many || !(fact.aside || fact.unit || fact.dated || fact.weight >= 6.5)))
      continue;
    options.push({ item, text, key: key(item), ...fact });
  }
  const out = selected.slice();
  slots.sort((a, b) => a.cost - b.cost);
  const score = (r) =>
    r.weight -
    1.7 * Number(represented.has(r.key)) +
    Number(plan.measure === "price" && r.unit) +
    Number(!!r.dated && focus.many && !focus.possession && !represented.has(r.key)) * 0.45;
  options.sort((a, b) => score(b) - score(a));
  const added = new Set();
  for (const r of options) {
    if (added.size >= (focus.many ? 3 : 1) || (!slots.length && out.length >= limit)) break;
    if (added.has(r.key) || seen.has(r.text)) continue;
    const cost = out.length < limit ? 0 : slots[0].cost;
    if (score(r) < 3.85 + 0.5 * cost) continue;
    // For literal overlaps, require stronger evidence than for a typed
    // match backed by a user statement about ownership or a count.
    if (!list && !r.related && score(r) < 7) continue;
    const item = assistedItem(retrieval, r, at);
    item.recallHint.via = "history-coverage";
    if (r.related) item.recallHint.related = true;
    pointToAccount(item, r.text, { ...plan, terms: focus.terms }, r.sentence);
    seen.add(r.text);
    added.add(r.key);
    if (out.length < limit) out.push(item);
    else out[slots.shift().index] = item;
  }
  return out;
}

// Repeated details in a lower turn may already be present verbatim in
// another independent account. Only use substantial, distinctive phrases;
// a theme or a relative date on its own is not a duplicate.
function repeatedDetail(text, others) {
  if (!text || text.length < 18) return false;
  const spans =
    text.match(/\b[A-Z][\p{L}'’-]+(?: (?:of |the |and )?[A-Z][\p{L}'’-]+){2,6}\b|[\u3400-\u9fff]{12,24}/gu) || [];
  return spans.some((span) => span.length >= 12 && others.some((other) => other !== text && other.includes(span)));
}

// A second spelling or an implied activity may have no intersection with
// the ordinary passage terms. Review only the tail; preserve the question's
// anchors and every independently supported action. No growth in top K.
export function unseenAccounts(retrieval, query, selected, ctx, limit, safeText, assistedItem) {
  if (!ctx.scope || !selected.length || limit < 5 || limit > 16 || retrieval.sqliteStore.schemaVersionMismatch)
    return selected;
  const { cfg, at, project = "" } = ctx;
  let conflict;
  const task =
    accountRequest(query) ||
    (/finish|complete|读完|看完|听完|追完|通关/iu.test(query) &&
      workRequest(
        query,
        selected
          .filter(
            (item) =>
              item.role === "user" &&
              item.layer === "episodic" &&
              validTurnTime(item) &&
              !item.protected &&
              !restrictedAccount(item, ctx.cfg) &&
              memoryProject(item) === (ctx.project || "") &&
              item.session_id &&
              item.session_id !== "default" &&
              !(conflict ??= conflictCheck(retrieval.db, at))(item)
          )
          .map((item) => ({ text: safeText(item, ctx.cfg, ctx.at, ctx.project), at: spokenAt(item) }))
      ));
  if (!task) return selected;
  if (
    task.arrival &&
    !selected.some((item) => {
      const text =
        item.role === "user" &&
        validTurnTime(item) &&
        !item.protected &&
        !restrictedAccount(item, cfg) &&
        !(conflict ??= conflictCheck(retrieval.db, at))(item) &&
        memoryProject(item) === project &&
        safeText(item, cfg, at, project);
      return (
        text &&
        /\b(?:takes?|took|travel time|commute|drive)\b[^.!?]{0,68}\b(?:hours?|minutes?)\b|(?:用时|花了|要).{0,12}(?:小时|分钟)/iu.test(
          text
        )
      );
    })
  )
    return selected;
  conflict ??= conflictCheck(retrieval.db, at);
  const ids = new Set(),
    sessions = new Map(),
    seen = new Set(),
    slots = [];
  for (const item of selected) {
    ids.add(item.id);
    if (item.layer === "episodic" && memoryProject(item) === project)
      sessions.set(item.session_id, (sessions.get(item.session_id) || 0) + 1);
  }
  const original = selected.map(
    (x) => x.role === "user" && memoryProject(x) === project && safeText(x, cfg, at, project)
  );
  for (const [index, item] of selected.entries()) {
    if (item.layer !== "episodic" || !item.session_id || item.session_id === "default" || memoryProject(item) !== project)
      continue;
    const text = original[index];
    if (text) seen.add(text);
    if (
      index < 2 ||
      item.protected ||
      item.matchedAlias ||
      item.verification_state === "verified" ||
      item.temporalMatch ||
      item.decisionContext ||
      item.verbatim ||
      item.matchedSubQueries?.length ||
      conflict(item) ||
      restrictedAccount(item, cfg)
    )
      continue;
    const repeated = sessions.get(item.session_id) > 1;
    if (item.role === "assistant") {
      if (!item.previewRole) slots.push({ index, cost: (limit - index) * 0.1 });
      continue;
    }
    if (!text) continue;
    const classQuery = /\b(?:fitness|workout|exercise|gym) (?:class|session)|健身课|运动课/iu.test(query);
    // A recorded repetition of the current question is not independent
    // evidence for its answer. A genuine first-person clause still wins.
    const echo =
      !task.work &&
      text.endsWith(query.trim()) &&
      !item.recallHint?.via &&
      !accountMatch(task, text.slice(0, -query.trim().length));
    if (echo) {
      slots.push({ index, cost: 1 + (limit - index) * 0.07 });
      continue;
    }
    if (
      classQuery &&
      /\b(?:[a-z]+day(?:s)?|weekly|every|week)\b|周|星期/iu.test(text) &&
      /\b(?:class(?:es)?|sessions?|workouts?)\b|运动课|健身课/iu.test(text)
    )
      continue;
    if (repeated && index >= 3 && !classQuery && repeatedDetail(text, original.slice(0, index).filter(Boolean))) {
      slots.push({ index, cost: 1 + (limit - index) * 0.1 });
      continue;
    }
    if (task.work ? task.words.some((w) => text.toLowerCase().includes(w)) : accountMatch(task, text)) continue;
    const n = task.words.filter((w) => text.toLowerCase().includes(w)).length;
    if (n && (!repeated || item.recallHint?.via === "history-coverage") && !classQuery) continue;
    const cost =
      1 +
      (limit - index) * 0.16 +
      1.8 * Number(n > 0 && !classQuery) +
      Number(!repeated) +
      0.6 * Number(!!item.previewRole || !!item.userRange) +
      Number(
        /\b(?:i['’]ve been|i recently|i just|by the way|i (?:have|used|bought|attended|took))\b|我(?:昨天|以前|刚|最近)/iu.test(
          text
        )
      ) -
      Number(
        /\b(?:i['’]ll|i should|i (?:plan|think)|i['’]m (?:thinking|considering))\b|我(?:准备|打算|要去)/iu.test(text)
      );
    slots.push({ index, cost });
  }
  if (selected.length >= limit && !slots.length) return selected;
  const terms = task.words.map((term) => ({ term, forms: [term] }));
  const options = [];
  for (const item of candidates(retrieval.db, { terms, account: true }, ctx)) {
    if (
      ids.has(item.id) ||
      sessions.has(item.session_id) ||
      memoryProject(item) !== project ||
      item.protected ||
      conflict(item) ||
      restrictedAccount(item, cfg)
    )
      continue;
    const text = safeText(item, cfg, at, project);
    if (!text || !validTurnTime(item) || seen.has(text) || unsafe.test(text)) continue;
    const fact = task.work ? spokenAt(item) < task.at && earlierWork(task, text) : accountMatch(task, text);
    if (fact) options.push({ item, text, ...fact });
  }
  if (!options.length) return selected;
  // A title can recur across several starts. Do not pick by recency.
  if (task.work && new Set(options.map((o) => o.sentence)).size > 1) return selected;
  const out = selected.slice(),
    added = new Set();
  slots.sort((a, b) => a.cost - b.cost);
  // An exact repeat of a statement should cite its first occurrence;
  // later mentions do not make the same episode newer.
  const first = new Map();
  for (const o of options) {
    const k = JSON.stringify([o.item.session_id, o.sentence]);
    if (!first.has(k) || spokenAt(o.item) < spokenAt(first.get(k).item)) first.set(k, o);
  }
  options.length = 0;
  options.push(...first.values());
  options.sort(
    (a, b) => b.weight - a.weight || spokenAt(b.item) - spokenAt(a.item) || a.item.id.localeCompare(b.item.id)
  );
  for (const o of options) {
    if (added.size >= (task.many ? 2 : 1) || (!slots.length && out.length >= limit)) break;
    if (added.has(o.item.session_id) || seen.has(o.text)) continue;
    if (out.length >= limit && slots[0].cost > 3 + o.weight * 0.6) continue;
    const hit = assistedItem(retrieval, o, at);
    hit.recallHint = { ...hit.recallHint, via: "history-coverage", related: true, basis: "user-action" };
    if (task.contextOnly || task.arrival || /(?:solo project|^.{0,24}\brode\b|过山车|独自完成)/iu.test(o.sentence))
      hit.recallHint.contextOnly = true;
    pointToAccount(hit, o.text, { terms }, o.sentence);
    if (!hit.userRange && !hit.previewRole) continue;
    if (out.length < limit) out.push(hit);
    else out[slots.shift().index] = hit;
    added.add(o.item.session_id);
    seen.add(o.text);
  }
  return out;
}
