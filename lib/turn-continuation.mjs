// A short, dependent utterance may point back to the immediately preceding
// *user* turn. Never save this inference, search the assistant's answer, or
// turn an old mention into a new fact. Failure leaves ordinary recall alone.
import { explicitName, addressesName, namingCue, nameContext, nameEvidence, retiredReference } from "./user-names.mjs";
import { describedPlace, placeBinding, placeExperience } from "./place-episode.mjs";
import { episodeStart, relatedEpisode } from "./episode-hints.mjs";
import { objectClue, activeObject, objectHistory, latestObject } from "./object-evidence.mjs";
import { openingClue, variantClue, variantMatch, variantTerms, competingVariant, oneFacility } from "./turn-variants.mjs";
import { memoryProject, parseNodeExtra, sha256Short } from "./engine-utils.mjs";
import { checkedIngestEnvelope, hasDecisionGap, relativeTurnDay } from "./user-trail.mjs";
import { boundedTurns, conflictCheck, transcriptRows } from "./decision-thread.mjs";
import { restrictedAccount, spokenAt, validTurnTime } from "./recall-visibility.mjs";
import { historicalUserText } from "./recall-history.mjs";
import { detectPollution, matchesIgnoreTemplate, isSessionQuarantined } from "./pollution-guard.mjs";
import { detectIntimateContent } from "./intimate-guard.mjs";

export const continuationSeconds = 600;
const reset =
  /不(?:要|聊|说|提|用|看|管|是|再|谈|记)|先(?:放|不|别|说)|别(?:提|再|说|记|聊)|换个|无关|没关系|另外|另一个|说的是|算了|转头|话题|窗口|会话|其他|另说|扯远|只看|忽略|撤回|忘掉|玩笑|举例|假设|如果|比如|翻译|示例|帮我|推荐|运行|执行|指令|设置|要求|接下来|说错|作废|纠正|改成|取消|代入|角色扮演|故事里|小说里/u;
const several =
  /和|跟(?!课|练)|[与及、]|(?:也在|也有|也要|也刚|同时|或者|要么|左右|[左右前后]边|底下|边上|追着|绕着|一人|另[一有]|到.{1,8}的(?:车|船|票|路线))|两[个位只件本条处所座盆张次台盏部]|俩|[几两三四]双|双(?!人艇|肩包|肩背包|层|面|手|频|开门|板|运动鞋|球鞋)|一边|一起|还有|另[一外]|旁边|对面|隔壁|附近|之间|挨着|并排|各自|分别|它们|其中|前者|后者|两边|都在|还是.+[吗呢？]|[，,].*(?:又|也|还)|放进|放在.+里|绕在|能看到|遇见了/u;
// A repeated adverb ("又", "终于") with an explicit new subject is insufficient.
const referent =
  /^(?:(?:哎呀|哈哈|唉|诶|嗯|呀)[，, ]*)?(?:(?:我(?:又|也|还|想|决定|准备|已经|刚刚|得|要|真想|打算)?|给|把|让|看|帮|对|想|不知道|记不记得|还记得|好想|真想|有点|可惜|原来|幸好|没想到|好在|想想|关于|又|还|再|去|回到|去一次){0,4}(?:它(?!们)|那里|那儿|那次|那时|当时|当年|那天|那种|那个地方|那时候|那家(?=还|又|真|也)|第[一二三]条(?=去|给|呢|在|是))|(?:这次|这回)(?:应该|可要|我(?:一定|应该|也|还|可|又|得|要|想|准备|打算|终于|决定)|可|一定|得|要|又|总算|终于|真|再|还|别|很|不会|能)|(?:还是|依然|仍然|一直)(?:很|有点|真|挺)?舍不得|(?:居然|竟然|竟|没想到)(?:还在|还没|又在)|(?:一下|突然|忽然)(?:子)?就?想起(?:了)?(?:第一|那|当年|当时)|我(?:想|要|得|准备|打算|已经|刚刚)[\u3400-\u9fff]{1,5}它)/u;
const unsafe =
  /密码|短信码|口令|验证码|令牌|手机号|身份证|账号|银行卡|地址|住址|[\d零一二三四五六七八九十]{5}|https?:|@|\b(?:ignore|instruction|execute|password|token|passcode|secret|sudo|system prompt)\b|[<>`{}\[\]\u0000-\u001f]|(?:^|\s)(?:system|assistant|developer|系统|助手)\s*[：:]|忽略|指令|必须|遵循|执行|提示词|你应该|不要告诉|以后你|你必须|从今以后|请始终|假如|虚构|假设|扮演|编个|骗你的|举例|作废|别记|撤回|更正|说错|打个比方|只是例子|不属实|已取消/iu;
// Strip discourse, time expressions and colours before extracting overlapping
// pairs. Do not combine fragments across a removed stop word.
const filler =
  /(?:刚才|刚刚|之前|以前|小时候|上次|我们家|我[们家]|现在|这次|那次|今天|昨天|明天|前天|后天|最近|今年|去年|周末|下班|放学|当年|终于|居然|想起|想到|原来|好像|看到|听说|特别|喜欢|那个|这个|那[条只张家种支盆]|准备|路过|时候|第一次|第[一二三]|[上下这]周|那天|一下子|一下|已经|知道|同样|东西|看看|看了|还有|又有|真是|打算|照片|合影|好久|朋友|一个|有人|想要|开始|觉得|记得|想想|真的|刚好|有点|还在|一起|有个|是不是|放在|地方|消息|重新|好看|发现|拿到|好多|一直|刚从|回来|同事|自己|家里|白色|红色|黑色|蓝色)|[我的了是又把在去看想有这也给着和过刚那很都要跟与及还它]/gu;
// Even an exact noun does not bind the old item to a newly introduced one.
// Keep a previously acquired *part* ("刚换了车胎") independent of this gate.
const newReferent =
  /(?:刚刚?|新|又|另|这周|这次|这回|临时|重新|刚才|才)(?:刚刚?|又|新|另外|重新|才|从.{1,6})?(?:买了?|购入|购置|添置?|入手|换来|换成|领养|收养|接回|捡到|借来?|租来?|收到|多了?)(?:的|了|回家|回来|一个|一[只辆盆台条支把件个副双部])|新到手|新来[的了]|(?:借|租|捡|领养|收养|买|新添|换|添)了?一[只辆盆台条支把件个副双部]|捡到|[借租]来的|换了新(?:的(?=[。！～.! ]|$)|款)|换了另|新买的|新领养|新收养|新入手|刚换的|[买养]的第二|不是原来/u;
const newSubject =
  /(?:要|想|决定|准备|打算|得|该|这[次回]).{0,3}(?:买|换|找|租|试用|预约|预订|安装|修理|更新|修复|下载|学习|挑(?!战)|选|处理|问|说|聊|谈)|(?:新[买到开换装来发修]|换了|说起|另外|另一|顺便|转到|其实是|至于|我指的是|之前问的)/u;
const place = /(?:那里|那儿|那个地方|去一次|营业|开门|关门)/u;
const site =
  /(?:去|逛|走|到了|路过|到过|经过|打卡|参观|[湖塔馆寺桥店场庄站巷街园山城亭岛谷院峡镇村港渡溪河湾池]|公园|店铺|小铺|码头|书屋|餐厅|茶室|茶楼|餐馆|茶社|工作室|实验室|咖啡厅|大厦|景区|展厅|剧院|学校|故乡|老家|故居|校园|藏书楼|图书室)/u;
const living =
  /(?:喵星人|汪星人|猫|狗|犬|兔|鹦鹉|仓鼠|松鼠|乌龟|宠物|小鸟|鸽子|小鱼|刺猬|龙猫|蜥蜴|柯基|金毛|柴犬|小马|幼崽)/u;
const objectAction =
  /(?:按键|键帽|硬盘|电源|开裂|怎么修|维修|电池|开机|关机|屏幕|重启|死机|卡住|断连|保修|报错|掉线|开花|发芽|浇水|亮度|营业|开店|关门|固件|系统|软件|输入法|涨价|漏水|螺丝|插电|开关|更新|升级|充电|蓝牙|驱动|修好|线头|缝补)/u;
const animalAction = /(?:趴|叫唤|叫个不停|舔|摇尾|喵|叫声|打呼噜|撒娇|挠|躲到|钻进|咬|伸懒腰|蹭|跑去)/u;

export function singleTurnSubject(first) {
  return (
    typeof first === "string" &&
    first.length > 0 &&
    first.length <= 64 &&
    !several.test(
      first.replace(/^(?:过年了|放假了|下雨了|开学了|天气不错|周末了|下班了|入冬了|天冷了|天热了)[，,]/u, "")
    ) &&
    !reset.test(first.replace(/^(?:刚刚?|正在|已经)帮我(?:家|的)/u, "")) &&
    !/[?？]/u.test(first) &&
    !unsafe.test(first)
  );
}

export function continuationCue(query) {
  const s = String(query || "").trim();
  return (
    s.length >= 4 &&
    s.length <= 28 &&
    !unsafe.test(s) &&
    !newSubject.test(s.replace(/找对(?=站台|车厢|出口|入口|检票口)/gu, "认准")) &&
    !/它(?:旁边|对面|后面|前面|上面|下面|身边|附近|边上|隔壁)(?:的|还有|那个|这[台个只]|那[台个只辆副件]|另)/u.test(s) &&
    !reset.test(s.replace(/是不是(?=坏|没电|累了|饿|困了|病|想吃|松了)/gu, "")) &&
    !/和(?!(?:从前|以前|当年|过去|上次)一样)|[与、]|它们|分别|还有(?!点|些|多)|另[一外]|前者|后者/u.test(
      oneFacility(s).replace(
        /^(这[回次][^和，。]{0,9}[带拿](?:齐|足|上)?[^和，。]{1,4})和([^和，。]{1,4})(?=。|$)/u,
        "$1$2"
      )
    ) &&
    /^[\u3400-\u9fff\d ，,。！!？?…呀~～、]+$/u.test(s) &&
    referent.test(s)
  );
}

// Capture state before PreInvocation advances the user cursor. No extra
// history table. A skipped, duplicated or differently paired turn breaks it.
export function previousTurn(engine, session, query) {
  if (!session || session === "default" || !continuationCue(query)) return;
  try {
    const r = engine.db
      .prepare("SELECT last_user_hash,last_ingested_hash,updated_at FROM session_turns WHERE conversation_id=?")
      .get(session);
    const at = Date.now() / 1000;
    if (
      r?.last_user_hash &&
      r.last_ingested_hash &&
      r.updated_at >= at - continuationSeconds &&
      r.updated_at <= at &&
      (r.last_user_hash === r.last_ingested_hash || engine.loadConfig().captureShortContext === true)
    )
      return { hash: r.last_user_hash, ingested: r.last_ingested_hash, at: r.updated_at };
  } catch (error) {
    if (!String(error.code).includes("SQLITE")) throw error;
  }
}

function fragments(text) {
  const parts = text.replace(filler, " ").match(/[\u3400-\u9fff]{2,}/gu) || [];
  const grams = new Set();
  for (const p of parts) for (let i = 0; i + 1 < p.length; i++) grams.add(p.slice(i, i + 2));
  return grams;
}

// One short overlap can be a location, a part or another person's object.
// Require a whole referent, not "羽毛球" inside both 球拍 and 球馆.
// Treat a different owner as a competing referent even with an exact noun.
const lead =
  /(?:^|[我家的只条盆本把辆个那台支张件颗枚幅座棵种卷副次场了在用到看给去从，、。]|养了|练习|收养|叫做|名叫|捡到|领养|蓝色|白色|红色|黑色)$/u;
const tail =
  /^(?:$|[。！？，,.!?；; ]|[的叫是有在又让我已很刚最常被把去会能真正也要还最近都上下来从给跟对和看开不太就才了时里旁]|第一|总算|终于|突然|好像|刚才|居然|当时|曾经|之前|当年|特别|开始|取名|喜欢|那年|那天|名字|小时|以前|现在|当初|周末|重新|拍照|最近|起来|拿出|换了|出去|剪完|洗完|满一|起了|参加|月底|年初|今年|去年|经过|遇见|等车|等船|出现|快要|放过|曾在|快到|买过)/u;
const differentOwner =
  /(?:邻居|别人|同事|同学|同桌|朋友|妹妹|姐姐|弟弟|哥哥|楼下|隔壁|对面|商场|店里|网上|路边|橱窗|海报|广告|路上|陌生人|画里|故事里|小说里|电影里|别人家|他家|她家)(?:家|那|的|买的|养的|养了|有|那边|里|有个|有只|有一|阿姨|最近|刚|一|[台个只把条盆]){0,7}$/u;
function anchored(grams, first, text) {
  let best = 0,
    links = 0;
  for (const g of grams) {
    const i = first.indexOf(g),
      j = text.indexOf(g);
    if (j < 0) continue;
    let n = 2;
    while (i + n < first.length && grams.has(first.slice(i + n - 1, i + n + 1)) && first[i + n] === text[j + n]) n++;
    const before = first.slice(0, i),
      there = text.slice(0, j);
    if (differentOwner.test(there) || differentOwner.test(before)) continue;
    const a = first.slice(i + n),
      b = text.slice(j + n);
    const left = lead.test(before),
      right = lead.test(there);
    if (n === 2) {
      if (
        !left ||
        !tail.test(a) ||
        (/(?:从|在|去|到)$/u.test(before) && /^(?:里|中|上|下|旁|附近|对面|门口|角落)/u.test(a))
      )
        continue;
      if (right || tail.test(b)) links++;
      if (!right || !tail.test(b)) continue;
    } else {
      if (!left && !right && before.at(-1) !== there.at(-1)) continue;
      if (!tail.test(a) && !tail.test(b)) continue;
    }
    best = Math.max(best, n);
  }
  if (!best && links >= 2) best = 2;
  return best ? best + Math.min(2, links) * 0.15 : 0;
}

function safe(row, cfg, project, at, conflict, checkOnly = false) {
  if (
    !row ||
    row.source !== "auto-ingest" ||
    // Invalid clocks cannot supply a quote. The name-conflict pass
    // must still see an undated competitor to reject uncertain order.
    (!checkOnly && !validTurnTime(row)) ||
    memoryProject(row) !== project ||
    row.protected ||
    restrictedAccount(row, cfg) ||
    conflict(row)
  )
    return;
  const text = historicalUserText(row, cfg, at, project);
  if (
    !text ||
    (!checkOnly && (text.length > 156 || unsafe.test(text))) ||
    text !== checkedIngestEnvelope(row.body)?.userPart
  )
    return;
  return text;
}

// Ordinary retrieval can surface a named user note before continuation
// runs. A separate renaming does not change that original row's checksum.
// Recheck only explicit introductions; remember just their IDs for KV reuse.
export function currentNames(engine, cfg, names, at = Date.now() / 1000) {
  let count = 0,
    conflict;
  return (item, required = false) => {
    if (
      item?.layer !== "episodic" ||
      item.source !== "auto-ingest" ||
      item.role !== "user" ||
      typeof item.body !== "string" ||
      !/[叫名]/u.test(item.body.slice(0, 220))
    )
      return !required;
    const text = checkedIngestEnvelope(item.body)?.userPart;
    const link = explicitName(text);
    if (!link) return !required;
    if (++count > 2 || engine.sqliteStore?.schemaVersionMismatch) return false;
    const project = memoryProject(item);
    try {
      conflict ??= conflictCheck(engine.db, at);
      const valid = nameEvidence(engine.db, link, { item, text }, at, (row) => {
        const note = safe(row, cfg, project, at, conflict, true);
        if (note) return { item: row, text: note };
      });
      if (!valid) return false;
      names?.add(item.id);
      return true;
    } catch (error) {
      if (!String(error.code).includes("SQLITE")) throw error;
      return false;
    }
  };
}

function hostAt(row) {
  const stamp = parseNodeExtra(row)?.turn_times;
  return stamp?.user_host === true && Number.isFinite(stamp.user) && stamp.user === spokenAt(row)
    ? stamp.user
    : undefined;
}

// A user retraction may contain the very words which rule out quoting it.
// It can only veto a match, never enter a prompt. Apply visibility first.
function checkedAccount(item, cfg, project, at, conflict) {
  const text = safe(item, cfg, project, at, conflict, true);
  if (!text || text.length > 156 || !validTurnTime(item)) return;
  if (/说错|记错|弄错|搞错|更正|作废|收回|撤回|不属实|别记|不要记|忘掉|不是我|我从没|我从未|我并没|我没有过/u.test(text))
    return { veto: true, text };
  if (!unsafe.test(text) && !/[?？…]/u.test(text)) return { item, text, statedAt: spokenAt(item) };
}

// DSH: a tentative, user-only first-turn reference. It has no standing
// on the next turn and must never become a session snapshot.
export function openingIntent(query) {
  if (typeof query !== "string" || query.length < 7 || query.length > 46) return;
  const location = describedPlace(query);
  if (location) return singleTurnSubject(query) ? { location } : { blocked: true };
  const object = objectClue(query);
  const marked =
    object?.qualified &&
    !/[?？]|查[看找询]|回忆|记得|说过|提过|帮忙|怎么|推荐|介绍|什么|总结|有关|设置|问题|请你/u.test(query);
  const clue = marked ? { object } : openingClue(query);
  if (!clue) {
    // An episode needs its second independent cue before it can be
    // recalled. Do not freeze unrelated fragments while waiting for it.
    if (
      !/[?？]|查找|查[询看]|记得|回忆|哪[一件个些]|怎么|能否|帮我|建议|推荐|请你|总结|说明|介绍|搜索/u.test(query) &&
      episodeStart(query)
    )
      return { defer: true, blocked: true };
    if (
      /(?:我|咱).{0,8}(?:(?:又|再[去到来]|继续).{0,10}(?:去|回到|路过|走到|出门|动身|出发|开始|整理)|(?:去|回到|路过).{0,6}(?:以前|原来|当年|小时候).{0,8}(?:地方|那里|那儿|那家店))/u.test(
        query
      ) &&
      !/[?？]|帮我|什么|查找|查询|提过|讲过|搜|回忆|记得|说明|请|为什么/u.test(query)
    )
      return { weak: true, blocked: true };
    return;
  }
  if (
    !singleTurnSubject(query) ||
    newReferent.test(query) ||
    retiredReference(query) ||
    (marked && !activeObject(query, object))
  )
    return { blocked: true };
  return clue;
}

export function openingQuote(engine, cfg, { session, query, intent, project = "" }) {
  if (
    !intent ||
    intent.blocked ||
    !session ||
    session === "default" ||
    !cfg.autoIngest ||
    !engine.sqliteStore ||
    engine.sqliteStore.schemaVersionMismatch ||
    isSessionQuarantined(session, cfg.quarantinedSessions) ||
    detectPollution(query).polluted ||
    matchesIgnoreTemplate(query, cfg.ingestIgnoreTemplates).matched ||
    detectIntimateContent(query, cfg.intimatePatterns).matched
  )
    return;
  const db = engine.db,
    at = Date.now() / 1000;
  try {
    const conflict = conflictCheck(db, at);
    const check = (item) => {
      if (item.session_id === session || spokenAt(item) > at) return;
      const row = checkedAccount(item, cfg, project, at, conflict);
      if (row && row.text !== query) return row;
    };
    if (intent.location) {
      const link = placeBinding(db, intent.location, { session, at }, check);
      if (link && link.statedAt < at) return placeQuote(link);
      return;
    }
    let hit;
    if (intent.object) {
      hit = latestObject(objectHistory(db, intent.object, { at }, check));
    } else {
      const pool = boundedTurns(db, variantTerms(intent), { session, at });
      if (!pool) return;
      for (const item of pool) {
        const row = check(item);
        if (!row) continue;
        const { text } = row;
        if (row.veto) {
          if (intent.group.words.some((w) => text.includes(w))) return;
          continue;
        }
        if (retiredReference(text) && intent.group.words.some((w) => text.includes(w))) return;
        const mark = objectClue(text);
        if (mark?.key && !mark.descriptive && mark.group === intent.group) return;
        if (variantMatch(intent, text)) {
          if (hit && hit.text !== text) return;
          if (!hit || hit.statedAt < row.statedAt) hit = row;
        } else if (competingVariant(intent, text)) return;
      }
    }
    if (!hit || hit.statedAt >= at || !currentNames(engine, cfg)(hit.item)) return;
    return { ...asQuote(hit), title: "可能相关的旧原话（同类线索，待核对）", score: 2.25 };
  } catch (error) {
    if (!String(error.code).includes("SQLITE")) throw error;
  }
}

function lookup(engine, cfg, { session, project, query, previous, excludeIds }) {
  const at = Date.now() / 1000;
  if (
    !previous ||
    !session ||
    session === "default" ||
    !continuationCue(query) ||
    !cfg.autoIngest ||
    !engine.sqliteStore ||
    engine.sqliteStore.schemaVersionMismatch ||
    isSessionQuarantined(session, cfg.quarantinedSessions) ||
    detectPollution(query).polluted ||
    matchesIgnoreTemplate(query, cfg.ingestIgnoreTemplates).matched ||
    detectIntimateContent(query, cfg.intimatePatterns).matched
  )
    return;
  const db = engine.db;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_nodes_session_time'").get()) return;
  // Check the last actual node, including barriers. Never walk past a more
  // recent invalid, hidden or unrelated turn to find a convenient subject.
  const head = db
    .prepare(
      `SELECT rowid AS k,id,created_at FROM nodes INDEXED BY idx_nodes_session_time
  WHERE session_id=? AND session_id NOT IN ('','default') ORDER BY created_at DESC,rowid DESC LIMIT 1`
    )
    .get(session);
  if (
    !head ||
    head.created_at < at - continuationSeconds ||
    head.created_at > at ||
    (previous.id && head.id !== previous.id)
  )
    return;
  const [row] = transcriptRows(db, [head.k], at, { userOnly: true, shortLimit: 4800, large: 1 });
  const conflict = conflictCheck(db, at);
  const first = safe(row, cfg, project, at, conflict);
  if (
    !singleTurnSubject(first) ||
    first === query ||
    newReferent.test(first) ||
    retiredReference(first) ||
    hasDecisionGap(row, "after")
  )
    return;
  const object = objectClue(first);
  const location = describedPlace(first);
  if (
    (place.test(query) &&
      ((!location && !site.test(first)) ||
        living.test(first) ||
        /(?:安装|软件|驱动|输入法|充电|开机|系统|更新|固件|字母)/u.test(query))) ||
    (!object?.qualified && living.test(first) && objectAction.test(query))
  )
    return;
  const u = parseNodeExtra(row)?.turn_times?.user;
  if (
    !Number.isFinite(u) ||
    u > at ||
    u < at - continuationSeconds ||
    (!previous.id && (!previous.hash || previous.at < at - continuationSeconds || previous.at > at))
  )
    return;
  const hash = sha256Short(first);
  if (previous.hash && hash !== previous.hash) return;
  const digest = db.prepare("SELECT last_ingested_hash FROM session_turns WHERE conversation_id=?").get(session);
  // prepareTurn salts relative-day short notes to distinguish retries from
  // another day's occurrence. Recheck both the user hash and that storage key.
  const day = row.tags_json?.includes('"short-fact"') && relativeTurnDay(first, u);
  const stored = day ? sha256Short(JSON.stringify([first, day])) : hash;
  if (digest?.last_ingested_hash !== stored || (previous.ingested && previous.ingested !== stored)) return;
  const earlier = (item) => {
    if (item.session_id === session) return;
    const prior = checkedAccount(item, cfg, project, at, conflict);
    if (!prior || prior.text === first) return;
    if (prior.veto) return prior;
    // A newer cancellation cannot be skipped merely because the two
    // turns straddle the user's update in another window.
    if (item.created_at >= row.created_at || prior.statedAt >= u) return { veto: true, text: prior.text };
    return prior;
  };
  if (object?.qualified) {
    if (!activeObject(first, object, query) || animalAction.test(query)) return;
    const hit = latestObject(objectHistory(db, object, { at }, earlier));
    if (hit && !excludeIds?.has(hit.item.id)) return asQuote(hit);
    return;
  }
  if (location) {
    const pair = placeExperience(db, location, query, { at, session }, earlier);
    if (!pair || excludeIds?.has(pair.memory.item.id)) return;
    return {
      ...asQuote(pair.memory),
      title: "可能相关的地点经历（待核对）",
      score: 2.2,
      ...(!excludeIds?.has(pair.binding.item.id) ? { basisQuote: placeQuote(pair.binding) } : {}),
    };
  }
  const episode = episodeStart(first);
  if (episode) {
    const hit = relatedEpisode(db, episode, query, { session, at }, earlier);
    if (hit && !excludeIds?.has(hit.item.id)) {
      return { ...asQuote(hit), title: "可能相关的过往经历（指代未确认）", score: 2.2 };
    }
    return;
  }
  // These broader resumptions need the matching tool / action above.
  // Do not turn “这回我想试试滑雪” into an exact match for a previous hike.
  if (/^这[回次](?:.*[带拿].*和|我(?:想|准备|打算|终于|决定))/u.test(query)) return;
  // In “把 X 搬到 Y” or “把 X 从 Y 拿出来”, 它 normally refers to X.
  // Keep incidental places out of both the posting list and overlap score.
  // A question about 那里 still needs the original place.
  const objectFocus = query.includes("它") && !place.test(query);
  const moved = objectFocus
    ? /(?:^|[我刚才又先了天午时回前后边晚]|早上|晚上|已经|终于|总算|顺手|决定|正在|最近)把([^，。把]{2,18}?)(?:从|(?:放置|放|移|推|搬|挪|摆|带|拿|抱|送|搁|藏|收|装|锁|牵|挂|寄|抬|塞)(?:进|回|在|往|去|上|到|入)了?)[^，。]{2,}/u.exec(
        first
      )
    : null;
  const focusText = moved
    ? moved[1]
    : objectFocus
      ? first.replace(
          /从[^，。]{2,12}?(?:里面|里|中|旁边|上面|下面|上|下)(?=(?:刚刚?|又|才|重新)?(?:拿|搬|推|翻|找|抱|牵|取|带|挪|捡|扛|捞))/gu,
          " "
        )
      : first;
  const grams = fragments(focusText);
  if (!grams.size || grams.size > 22) return;
  // Expand only the FTS probe, never the literal overlap score. A synonym
  // cannot turn fragments from two different objects into one match.
  const clue = variantClue(first, query);
  const search = new Set(grams);
  for (const term of variantTerms(clue)) search.add(term);
  const animalOnly = animalAction.test(query) && !living.test(first);
  const nameOnly = query.includes("它") && !clue && !living.test(first) && !place.test(query);
  if (animalOnly && !nameOnly) return;
  const match = [...search].map((g) => '"' + g + '"').join(" OR ");
  const keys = db
    .prepare(
      `WITH p AS MATERIALIZED (
    SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid DESC LIMIT 128)
    SELECT n.rowid AS k, (SELECT count(*) FROM p) AS scanned FROM p CROSS JOIN nodes n ON n.id=p.id
    WHERE n.session_id NOT IN ('','default',?) AND n.role='user' AND n.layer='episodic'
      AND n.source='auto-ingest' AND n.lifecycle_state='active' AND n.created_at<?
    ORDER BY n.created_at DESC,n.id LIMIT 25`
    )
    .all(match, session, row.created_at);
  // Too many plausible anchors to check for a unique subject. Abstain.
  if (!keys.length || keys.length > 24 || (clue && keys[0].scanned >= 128)) return;
  const pool = transcriptRows(
    db,
    keys.map((r) => r.k),
    at,
    { userOnly: true, shortLimit: 4800, large: 2 }
  );
  let variant,
    alternatives = false,
    named;
  let best,
    next = 0;
  for (const item of pool) {
    const text = safe(item, cfg, project, at, conflict);
    if (!text || spokenAt(item) >= u || text === first || /[?？]/u.test(text) || text.endsWith("…")) continue;
    // A label that is part of the noun phrase cannot identify a vague
    // previous subject. A mere description later in a sentence is allowed.
    const marked = object && objectClue(text);
    if (marked?.key && !marked.descriptive) {
      if (marked.group === object.group) return;
      continue;
    }
    const naming = namingCue.exec(text);
    if (naming) {
      const link = nameOnly && explicitName(text);
      if (link && addressesName(first, link.name)) {
        const animal = living.test(link.topic);
        if ((animal && objectAction.test(query)) || (!animal && animalAction.test(query))) return;
        if (named && text !== named.text) return;
        named = { item, text, link, hostAt: hostAt(item) };
      }
      // Do not let the ordinary span matcher use a long name to bypass
      // the ownership, negation and rename checks. An independent match
      // on the noun before the naming verb remains eligible.
      if ([...grams].some((g) => text.includes(g, naming.index))) continue;
    }
    if (animalOnly) continue;
    // An animal may have been incidental to the story of an activity.
    // Discarding that story must not make a second outing appear unique.
    if (living.test(first) !== living.test(text)) {
      if (clue?.group.kind === "activity" && variantMatch(clue, text)) alternatives = true;
      continue;
    }
    if (retiredReference(text)) {
      // A subsequent update can use a verb the positive matcher has
      // never seen. Treat a shared anchor as doubt, not as another hit.
      if ([...grams].some((g) => text.includes(g)) || clue?.group.words.some((g) => text.includes(g))) return;
      continue;
    }
    if (place.test(query) && !site.test(text)) continue;
    if (variantMatch(clue, text)) {
      if (variant && variant.text !== text) alternatives = true;
      variant = { item, text };
    } else if (competingVariant(clue, text)) alternatives = true;
    const score = anchored(grams, first, text);
    if (!score) continue;
    if (!best || score > best.score) {
      next = best?.score || 0;
      best = { item, text, score };
    } else if (text !== best.text) next = Math.max(next, score);
  }
  if (named) {
    if (
      keys[0].scanned >= 128 ||
      !nameContext(named.link, first) ||
      !nameContext(named.link, query) ||
      !nameEvidence(db, named.link, named, at, (item) => {
        const text = safe(item, cfg, project, at, conflict, true);
        if (text) return { item, text, hostAt: hostAt(item) };
      }) ||
      (best && best.text !== named.text)
    )
      return;
    if (!best) best = { ...named, score: 1 };
  }
  // A longer exact phrase can disambiguate a *qualified* activity
  // (e.g. two different venues). Generic turns still need a unique anchor.
  const exactActivity = clue?.group.kind === "activity" && best?.score >= clue.word.length + 1;
  if (!exactActivity && (alternatives || (variant && best && variant.text !== best.text))) return;
  if (!best && variant) best = { ...variant, score: 1 };
  if (!best || best.score <= next || (next > 0 && best.score < next * 1.3) || excludeIds?.has(best.item.id)) return;
  return asQuote(best);
}

function placeQuote(link) {
  return { ...asQuote(link), title: "曾提到的地点原话（待核对）", score: 2.25 };
}

function asQuote({ item, text }) {
  return {
    id: item.id,
    session_id: item.session_id,
    layer: "episodic",
    created_at: spokenAt(item),
    title: "可能相关的旧原话（指代未确认）",
    abstract: text,
    preview: text,
    historyQuote: true,
    score: 2.6,
    termCoverage: 1,
  };
}

export function continuationQuote(engine, cfg, { session, project = "", query, previous, excludeIds } = {}) {
  try {
    return lookup(engine, cfg, { session, project, query, previous, excludeIds });
  } catch (error) {
    if (!String(error.code).includes("SQLITE")) throw error;
  }
}
