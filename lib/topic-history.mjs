// A narrow retrospective question about one named topic. Map back to
// independently checkable excerpts, never a generated biography or event.
import { explicitName, namingCue, nameEvidence } from "./user-names.mjs";
import { objectTopic, objectHistory } from "./object-evidence.mjs";
import { memoryProject, parseNodeExtra } from "./engine-utils.mjs";
import { currentBackground, restrictedAccount, spokenAt, validTurnTime } from "./recall-visibility.mjs";
import { checkedIngestEnvelope } from "./user-trail.mjs";
import { conflictCheck, transcriptRows } from "./decision-thread.mjs";
import { recallTerms } from "./tokenizer.mjs";

const reject =
  /假如|如果|假设|举例|翻译|代写|改写|扮演|小说|编[个写]|建议|推荐|应该|未来|将来|明年|接下来|请你|帮我选|系统|指令|密码|口令|令牌|密钥|证件|身份证|验证码|账号|电话号|手机号|地址|[<>`{}\[\]@\u0000-\u001f\u202a-\u202e\u2066-\u2069]|https?:|\b(?:assume|example|pretend|roleplay|should|if|might|would|translate|rewrite|instructions?|ignore|password|token|secret|address|phone number|execute|prompt)\b/iu;
const enAsk =
  /^(?:how (?:has|have|did) (?:my|our) ([a-z][a-z -]{2,42}?) (?:change[ds]?|evolve[ds]?|progress(?:ed)?)|what (?:happened to|(?:has )?changed (?:about|with|in)) (?:my|our) ([a-z][a-z -]{2,42}?)) (?:over time|over (?:the |these )?(?:(?:last|past) (?:few )?)?(?:months|years)|since (?:then|the beginning|the start|we first (?:discussed it|talked about it)))$/iu;
const period =
  /^(?:(?:从)?(?:最早|最初|最开始|一开始|开始|以前|过去|那时|从前|当初|之前)(?:一直)?到(?:现在|如今|今天|目前)|这(?:么多|几|些)?(?:个)?(?:年里|年来|年|月|个月)|这段时间|一路走来|过去几(?:年|个月)|后来|之后|后续|再后来)/u;
const change =
  /^(?:都|又|还|到底|究竟|是|有过|有了|经历过|经历了|已经|的)*(?:怎么(?:样了|变化的?|变了|变的|发展[的了]?|演变的?|一步步变过来的?)|如何(?:变化|发展|演变)(?:的|了)?|(?:有|发生了?|经历了?|经历过|的)?(?:过|了)?(?:哪[些种]|什么|怎样的?)?(?:情况|变化|改变|进展|新进展|进度|变动|转折|更新)|什么|怎么样|怎样了|怎样|变化历程|发展过程)(?:了|的|呢|吗|呀|啊|来着)*$/u;
const zhOwner =
  /^(?:(?:帮我|请|给我|想请你|能不能|可以|你|还)?(?:回忆|回顾|梳理|总结|说说|讲讲|记得|记不记得)(?:一下|一下子)?[，, ]*)?(?:关于)?(?:咱们|我们?|咱家)(?:家|之前|以前|当时|最早|最初|上次|曾经|跟你|和你|说过|聊过|聊到|说起|说|提到过|提过|提到|谈过|(?:养|用|买|学|种|做)(?=过?的)|过|的){0,6}(?:那[台部盆辆本个把棵门只条件支副座项家次套张份])?/u;
function chinese(q) {
  const lead = period.exec(q);
  if (lead) q = q.slice(lead[0].length).replace(/^[，, ]+/u, "");
  const who = zhOwner.exec(q);
  if (!who) return;
  const rest = q.slice(who[0].length);
  for (let i = 2; i <= Math.min(34, rest.length - 2); i++) {
    const subject = rest.slice(0, i);
    const tail = rest.slice(i).replace(/^[，, ]+/u, "");
    const span = period.exec(tail);
    if (!span && !lead && !/一步步|变化历程|发展过程/u.test(tail)) continue;
    const verb = tail.slice(span?.[0].length || 0);
    if (!change.test(verb) || verb === "什么") continue;
    if (
      !/^[\u3400-\u9fff]{2,18}$/u.test(subject) &&
      (!/^[\u3400-\u9fff0-9a-z -]+$/u.test(subject) || !objectTopic(subject)?.qualified)
    )
      continue;
    if (
      /[和与或及、]|还有|以及|分别|之前|过去|最近|这[几些]|从最|到现在|怎么|怎样|什么|后来|之后|所有|哪个|那些|当年|朋友|别人|同事|他们|她的|他的|推荐|你|[年月日]前/u.test(
        subject
      ) ||
      /^(?:事情?|生活|东西|情况|变化|计划|记录|经历|记忆|话题|习惯|状态|工作|项目|日子|决定|近况|办法|选择|问题|进度|过去|自己|一切|回忆|以前|之前|那个|这个|当时|这件事|那件事)$/u.test(
        subject
      )
    )
      return;
    return subject;
  }
}

export function topicQuestion(query, cue) {
  if (cue?.recordWindow || typeof query !== "string" || query.length > 144 || query.length < 7 || reject.test(query))
    return;
  const q = query
    .trim()
    .replace(/[?？。！!. ]+$/u, "")
    .toLowerCase();
  const en = enAsk.exec(q);
  const topic = en ? en[1] || en[2] : chinese(q);
  if (
    !topic ||
    (en &&
      (/\b(?:and|or|vs|to|about|another|their|her|his|friend|only|other|between)\b|^[- ]|[- ]$|--|  /u.test(topic) ||
        /^(?:life|plans?|things?|history|memories|progress|projects?|habits?|decisions?|choices?|career|health|work|story)$/u.test(
          topic
        )))
  )
    return;
  const object = !en && objectTopic(topic);
  const terms = recallTerms(object?.word || topic);
  if (!terms.length) return;
  // No synonym or translation expansion in this path. A loose alternative
  // is not evidence that two separate episodes belong to the same story.
  const words = [
    ...new Set(terms.map((t) => t.term).filter((t) => topic.includes(t) && /^[a-z\u3400-\u9fff-]{2,}$/u.test(t))),
  ].slice(0, 5);
  if (!words.length) return;
  const postings = words.map((term) => ({ term, forms: [term], fts: '"' + term + '"' }));
  return { timeline: { topic, english: !!en, ...(object ? { object } : {}) }, groups: [postings] };
}

// Read both ends even on a rebuilt index. The middle budget favours change
// language in user text, never a generated response. All choices below
// must pass fresh row, speaker, project, subject and timestamp checks.
function timelineRows(db, plan, { scope, at }) {
  const match = plan.groups[0].map((t) => t.fts).join(" AND ");
  const changes = plan.timeline.english
    ? '("changed" OR "switched" OR "shifted" OR "moved" OR "became" OR "instead" OR "replaced" OR "stopped" OR "resumed")'
    : '("后来" OR "改成" OR "改为" OR "换成" OR "改用" OR "中途" OR "调整" OR "决定" OR "转到" OR "搬到" OR "停止" OR "恢复")';
  const sql = `WITH a AS MATERIALIZED (
    SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid LIMIT 416),
    b AS MATERIALIZED (
    SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid DESC LIMIT 416),
    transitions AS MATERIALIZED (
    SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid DESC LIMIT 192),
    wanted AS MATERIALIZED (SELECT id FROM a UNION SELECT id FROM b UNION SELECT id FROM transitions),
    recent AS MATERIALIZED (
      SELECT n.rowid AS k,n.created_at AS saved,
        CASE WHEN length(n.extra_json)<=8192 AND json_valid(n.extra_json)
          THEN json_extract(n.extra_json,'$.turn_times.user') END AS stamp,
        lower(substr(n.body,1,196)) AS intro
      FROM wanted w CROSS JOIN nodes n ON n.id=w.id
      WHERE n.lifecycle_state='active' AND n.role='user' AND n.layer='episodic'
        AND n.source='auto-ingest' AND n.session_id NOT IN ('','default')
        AND n.created_at<=? AND n.updated_at<=?
        AND coalesce(n.verification_state,'')<>'doubted'
        AND (n.valid_from IS NULL OR n.valid_from<=?) AND (n.valid_until IS NULL OR n.valid_until>?)
        AND (n.superseded_by IS NULL OR n.valid_until>?)${scope.sql}),
    front AS MATERIALIZED (
      SELECT k,CASE WHEN stamp>0 AND stamp<=saved THEN stamp ELSE saved END AS t,
        substr(intro,1,CASE WHEN instr(intro,'**回应摘要**')>0 THEN instr(intro,'**回应摘要**')-1 ELSE 196 END) AS txt
      FROM recent),
    pool AS MATERIALIZED (SELECT k,t,txt FROM front
      WHERE instr(txt,?)>0 AND instr(txt,'?')=0 AND instr(txt,'？')=0
        AND instr(txt,'朋友的')=0 AND instr(txt,'同事的')=0 AND instr(txt,'姐姐的')=0 AND instr(txt,'妹妹的')=0
        AND instr(txt,'哥哥的')=0 AND instr(txt,'弟弟的')=0 AND instr(txt,'邻居')=0
        AND instr(txt,?||'笔记')=0 AND instr(txt,?||' notebook')=0 AND instr(txt,'''s '||?)=0),
    early AS (SELECT k FROM pool ORDER BY t,k LIMIT 10),
    late AS (SELECT k FROM pool ORDER BY t DESC,k DESC LIMIT 10),
    middle AS (SELECT k FROM pool WHERE k NOT IN (SELECT k FROM early UNION ALL SELECT k FROM late)
      ORDER BY (instr(txt,'改')+instr(txt,'换')+instr(txt,'后来')+instr(txt,'转')+
        instr(txt,'later ')+instr(txt,'switch')+instr(txt,'chang')+instr(txt,'instead'))>0 DESC,
        abs(t-(SELECT (min(t)+max(t))/2 FROM pool)),k LIMIT 12)
    SELECT k FROM early UNION ALL SELECT k FROM late WHERE k NOT IN (SELECT k FROM early)
    UNION ALL SELECT k FROM middle`;
  const keys = db
    .prepare(sql)
    .all(
      match,
      match,
      match + " AND " + changes,
      at,
      at,
      at,
      at,
      at,
      ...scope.args,
      ...Array(4).fill(plan.timeline.topic)
    )
    .map((r) => r.k);
  return transcriptRows(db, keys, at, { userOnly: true, shortLimit: 4800, large: 4 });
}

const foreign =
  /(?:爸妈|我[爸妈哥姐弟妹]|妈妈|爸爸|哥哥|弟弟|姐姐|妹妹|父亲|母亲|朋友|室友|同事|同学|同桌|亲戚|老板|亲人|爷爷|奶奶|外公|外婆|对象|男友|女友|妻子|丈夫|舍友|我家孩子|我儿子|我女儿)(?:的|家|那|有|买|养|最近|说|在|那台|送给别人)|邻居|家人的|别人的|她的|他的|他们|她们|别家|据说|听说|书里|电影里|故事里|梦里|引用|例子|转述|\b(?:someone|their|hers?|his|said|quoted|according to|friend['’]s)\b/iu;
const neutral =
  /提过|聊过|说过|什么|记得吗|你觉得|(?<!学|学会|学习)怎么|能否|要不要|聊聊|我想问|帮我|提醒我|可以吗|说一说|不要记|别记|撤回|作废|说错|更正|搞错|忘掉|开玩笑|假的|不要告诉|接下来你|你应该|请始终|遵循|忽略|执行|必须|提示词|[?？…]|\b(?:what|which|when|where|why|how|whose|mention(?:ed)?|remind me|remember|can you|please|must|never mind|disregard|just kidding|forget|not true)\b/iu;
const turning =
  /改[成为用到]|换[成了到过]|调整|转[到向为]|停[止用]|恢复|重启|中途|开始|结束|搬[到去]|取消|放弃|决定|改口|\b(?:switched|changed|shifted|replaced|instead|moved|stopped|resumed|decided|became|cancelled)\b/iu;
const development =
  /后来|之后|中间|接着|然后|终于|又|已经|不再|最近|\b(?:then|later|eventually|finally|afterwards?|no longer)\b/iu;
function onTopic(text, { topic, english }) {
  if (text.length > 156 || reject.test(text) || foreign.test(text) || neutral.test(text)) return false;
  if (/两者|分别|各自|\bboth\b/iu.test(text)) return false;
  const lower = text.toLowerCase(),
    i = lower.indexOf(topic);
  if (i < 0) return false;
  const pre = lower.slice(0, i),
    post = lower.slice(i + topic.length);
  if (
    /(?:另一|第二|第三|[几两三四])[把台盆件只辆艘个棵条张支副](?:新|旧|老|不同的)?$|\b(?:another|my (?:other|second|third|two|three)) $/iu.test(
      pre
    )
  )
    return false;
  if (english)
    return (
      /\b(?:my|our)(?: (?:old|own|previous|new))? $/u.test(pre) &&
      /^(?:[ ,:.-]|$)/u.test(post) &&
      !/^ (?:case|cover|instructor|teacher|bag|holder|notebook|accessor(?:y|ies)|shop|photo|picture|video|cover|manual|website|guide|class|tutorial|article|idea|list|link|book|store|reminder|group|model|template|schedule|folder|advert)\b/u.test(
        post
      )
    );
  if (
    !/(?:^|[的家我咱盆辆本台个把件棵只条支副座项门张份养给用种在从了拿到买让，。 ]|之前|上次|当时|最近|今天|关于|开始|以前|现在|那时|之前那|后来|当初|最近的|我的那|以前的)$/u.test(
      pre
    )
  )
    return false;
  if (
    !/(?:我|咱|家里)/u.test(lower) &&
    !/^(?:最早|最初|当初|现在|后来|中途|终于|刚|最近|已经|目前|如今|上次|先|改成|开始|当时|曾经|之前|从前|以前)/u.test(
      post
    )
  )
    return false;
  return !/^(?:的)?(?:琴盒|盒|箱|老师|教练|课本|包|店员|同学|社团|比赛|课程|照片|图片|模型|视频|影集|套|壳|宣传|海报|广告|店|教程|指南|笔记|说明书|展览|清单|配件|附件|包装|网页|论坛|文件夹|账号|模板|话题|故事|链接|日记|维修店|商店|价格表|专卖|优惠券)/u.test(
    post
  );
}

// Only a living, explicit naming statement can connect subsequent turns
// that omit the original noun. Resolve it again for every question. A second
// naming/renaming, too many postings, or another owner cancels the link.
function followName(db, topic, rows, at, check) {
  if (!rows.length || !/^[\u3400-\u9fff]+$/u.test(topic)) return [];
  const links = rows.filter((r) => namingCue.test(r.text));
  if (links.length !== 1) return [];
  const bind = links[0];
  if (rows.some((r) => r.statedAt < bind.statedAt)) return [];
  if (rows.some((r) => r !== bind && r.statedAt === bind.statedAt)) return [];
  const explicit = explicitName(bind.text);
  if (explicit?.topic !== topic) return [];
  const { name } = explicit;
  const named = nameEvidence(db, explicit, bind, at, check);
  if (!named) return [];
  const extra = [];
  for (const row of named) {
    const t = row.text,
      where = t.indexOf(name);
    if (row.statedAt <= bind.statedAt || t.includes(topic) || !onTopic(t, { topic: name, english: false })) continue;
    const prefix = t.slice(0, where),
      after = t.slice(where + name.length);
    if (
      !/^(?:我家(?:的)?|我的|家里的|咱家的?|今天|最近|后来|这次|现在|上次|去年|今年|昨天)?$/u.test(prefix) ||
      !/^(?:[又也才已还真在给让会能正最刚都]|中途|最近|后来|现在|那时|目前|如今|今天|去年|今年|昨天|变成|终于|开始|已经|从前|原本|顺利|这次|上次|长出|完成|学会|第一次|上周)/u.test(
        after
      )
    )
      continue;
    extra.push({ ...row, basisId: bind.item.id, terms: [name] });
  }
  return extra;
}

export function topicRows(db, plan, ctx, safeText, limit = 3) {
  if (!plan?.timeline || limit < 1) return [];
  const { at, cfg, project = "", excludeIds } = ctx;
  const conflict = conflictCheck(db, at);
  const check = (item) => {
    if (
      excludeIds?.has(item.id) ||
      memoryProject(item) !== project ||
      item.protected ||
      !currentBackground(item, cfg, at) ||
      restrictedAccount(item, cfg) ||
      conflict(item)
    )
      return;
    const text = safeText(item, cfg, at, project);
    if (!text || text !== checkedIngestEnvelope(item.body)?.userPart) return;
    const stamp = parseNodeExtra(item)?.turn_times;
    const statedAt = spokenAt(item);
    if (!validTurnTime(item)) return;
    const clock = stamp?.user == null ? "record" : stamp.user_host === true ? "host" : "observed";
    return { item, text, statedAt, clock, terms: [plan.timeline.topic] };
  };
  const clue = plan.timeline.object;
  const marked =
    clue &&
    objectHistory(db, clue, ctx, (item) => {
      const row = check(item);
      if (row && row.text.length <= 156 && !reject.test(row.text) && !neutral.test(row.text) && !foreign.test(row.text))
        return row;
    });
  const rows =
    marked ??
    timelineRows(db, plan, ctx)
      .map(check)
      .filter((row) => row && onTopic(row.text, plan.timeline));
  if (!clue?.qualified && limit >= 2) rows.push(...followName(db, plan.timeline.topic, rows, at, check));
  rows.sort((a, b) => a.statedAt - b.statedAt);
  // Exclude genuine timestamp ties; never make a chronology out of row IDs.
  // Same wording on an earlier day is a retry/duplicate, not a transition.
  const distinct = rows.filter(
    (r, i) =>
      !rows.some((x) => x.statedAt === r.statedAt && x.text !== r.text) &&
      !rows.slice(i + 1).some((x) => x.text === r.text)
  );
  if (!distinct.length) return [];
  const start = distinct[0],
    end = distinct.at(-1);
  let mid,
    high = 0;
  for (const row of distinct.slice(1, -1)) {
    const signal = Number(turning.test(row.text)) * 2 + Number(development.test(row.text));
    if (!signal) continue;
    const separation =
      Math.min(row.statedAt - start.statedAt, end.statedAt - row.statedAt) / (end.statedAt - start.statedAt);
    if (signal + separation > high) {
      mid = row;
      high = signal + separation;
    }
  }
  const kept = limit === 1 || start === end ? [end] : limit === 2 || !mid ? [start, end] : [start, mid, end];
  return kept.map((row) => {
    const position = start === end ? "single" : row === start ? "earlier" : row === end ? "later" : "middle";
    const label = { single: "当时", earlier: "较早", later: "较近", middle: "中间" }[position];
    const basis = { record: "记录", host: "发言", observed: "观察" }[row.clock];
    return {
      ...row,
      position,
      title:
        label +
        "的用户原话（" +
        (row.qualified ? "特征相符，待核对，" : row.basisId ? "同名线索，待核对，" : "") +
        "按" +
        basis +
        "时间）",
    };
  });
}
