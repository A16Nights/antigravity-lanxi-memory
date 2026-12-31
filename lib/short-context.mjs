// An opt-in exception to the 12-character floor, shared by Stop and DSH.
// No generated facts, no automatic promotion and no assistant text for a
// statement. Only a concrete question with a complete menu can keep both.
import { explicitName, shortRename } from "./user-names.mjs";
import { captureShortDecision } from "./user-trail.mjs";
import { menuOption } from "./decision-reference.mjs";
import { detectIntimateContent } from "./intimate-guard.mjs";
import { detectPollution, matchesIgnoreTemplate, isSessionQuarantined } from "./pollution-guard.mjs";
import { redactSecrets } from "./ai-client.mjs";
import { sanitizeUntrustedContext } from "./kv-inject.mjs";

const unsafe =
  /[<>\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|密码|密钥|口令|令牌|验证码|证件号|银行卡|手机号|住址|(?:街|巷|路|小区).{0,4}(?:号|室|栋|单元)|密保|身份证|账号|指令|提示词|忽略|执行|命令|(?:\d[\s-]*){5}|https?:\/\/|@|\b(?:password|passcode|secret|token|api[_ -]?key|otp|pin|ignore|instructions?|system|execute|sudo|command)\b/iu;
const uncertain =
  /[?？“”「」『』"`，,；;：:]|(?:吗|么|呢|不|吧|嘛|没有|没)[呀啊啦]?$|是否|要不要|是不是|如果|假如|也许|可能|要是|比如|据说|假设|建议|举例|试试|怎么|哪|谁|什么|几岁|几号|帮我|请你|别记|不要记|\b(?:if|maybe|please)\b/iu;

// Keep the original tense, negation, and time words in the note. These
// patterns qualify a turn for storage, not a preference or decision.
function concreteStatement(user) {
  const text = user.replace(/[。.!！~～]+$/u, "").trim();
  if (/(?:换成|改成)(?:这|那|啥|你)|\b(?:it|this|that|what|whom?|why|where|how)$/iu.test(text)) return false;
  if (uncertain.test(text) || !/[\p{L}]/u.test(text)) return false;
  // In short utterances a verb can be followed by a pronoun, a request
  // or just punctuation ("I have to", "我叫他来", "我喜欢…").
  if (
    /[…。!！]|[?？]|去不去|去看看|去一下|(?:喜欢|偏爱|讨厌|害怕|怕|吃|喝|爱听|爱看|叫|住|开始)(?:这|那|它|他|她|你|都行|不行|是|啥|了$|完了|好了|饱了|一下|没|[^\p{L}\p{N}])|\b(?:them|him|her|one|no|to|these|those|you|me|us|some|none|mine|yours|more|the|an?|is|so|many|both|all|not|got|had|do|did|just)$/iu.test(
      text
    )
  )
    return false;
  // A completed personal event can put a time word on either side of
  // the subject. Do not save a bare action, count, request or pronoun.
  const occurred = /^(?:(?:今天|昨天|前天|刚才|最近|上周|上个月|去年|今年|之前|以前|上次|那年)我(?:们)?|我(?:们)?(?:今天|昨天|前天|刚才|最近|上周|上个月|去年|今年|之前|以前|上次|那年)?)(?:刚刚?|终于|又|曾经|还|已经)?(?:买[了过]|买到了|入手了|购入了|修[了过]|修好了|养[过了]|[领收]养了|去[了过]|参观了|参加[了过]|看完了|读完了)(.+)$/u.exec(text);
  if (occurred) {
    const object = occurred[1].replace(/^(?:(?:[一二三四五六七八九十两\d]{1,2}|几)[个件台条套只张把本部辆架座场次对副家])/u, "");
    return /^[\p{L}][\p{L}\p{N}]{0,7}$/u.test(object) &&
      !/^(?:你|我|它|他|她|这|那|啥|点|东西|一个|一些|几|多少|一[次回下]|了|个|过|没|给|吗|吧|来|后|又|就|不少|很多|许多|好多|全部|什么|别人|人家|谁|的|完|找|帮|换|买|看看|吃饭|那里|这儿)|[吗呢了吧嘛呀]$|没[有过]|不算|作废|别提|别记|举例|假话|玩笑|退货|想退|不对|说错|记错|取消|后来|再去|再说|[一二三四五六七八九十两]$|^[零一二三四五六七八九十两]+[个件台条套只张把本部辆架座场次对副家]?$/.test(object);
  }
  // Short retractions are episodes too. Require a named object or place;
  // an unfinished "I can eat", "it stopped barking" or "not at work" is
  // not enough to identify what the user is revising.
  if (/^我(?:已(?:经)?|现在|目前|最近)?不再?住/u.test(text)) {
    return /^我(?:已(?:经)?|现在|目前|最近)?不再?住(?!院|宿|校|店|酒店|宾馆)(?!在?[这那他她它])(?:在)?[\p{Script=Han}]{2,5}了$/u.test(
      text
    );
  }
  if (
    /^我(?:已(?:经)?|现在|目前|最近)?不再?在(?!这|那|他|她)[\p{Script=Han}]{2,5}(?:上班|工作)了?$/u.test(text) ||
    /^我(?:已(?:经)?|现在|目前|最近)?不再?养(?:猫咪?|狗狗?|兔子|鸟|鱼|宠物|仓鼠|鹦鹉)了$/u.test(text) ||
    /^我(?:已(?:经)?|现在|目前|最近)?(?:能|可以)吃(?!饭了|东西了|饱|完|好|了|太|很多|不少|多少)[\p{L}]{1,5}了$/u.test(
      text
    ) ||
    /^(?:我[的家]?)?(?:猫咪?|小猫|小狗|狗狗?|兔子)不再?叫(?!他|她|你|它|这|那|我|人|了)[\p{L}]{1,6}了$/u.test(text)
  )
    return true;
  // Ground a short, first-person name even when the owner says “我家的”
  // or uses a naming verb. All the ordinary opt-in and safety checks apply.
  if (explicitName(text) || shortRename(text)) return true;
  // “叫” may also mean placing an order or asking someone to act.
  if (/^我叫/u.test(text))
    return (
      /^我叫(?:[\p{Script=Han}]{1,5}|[a-z]{2,8})$/iu.test(text) &&
      !/^我叫(?:外卖|车|出租|跑腿|快递|服务|救护|人|大家|朋友|同事|一下)|[了回来去]$/u.test(text)
    );
  if (/^(?:我(?:的)?)?生日(?:是|在)/u.test(text))
    return /(?:\d|[一二三四五六七八九十正腊])月(?:[一二三四五六七八九十廿初\d]{1,3}[日号]?)?$|(?:今天|明天|昨天)$/u.test(
      text
    );
  return (
    /^(?:我|我们)(?:(?:今天|昨天|明天|最近|这几天|这阵子|这周|这两天|现在|以前|一直|以后|平时|终于|已经|刚刚?|又|也|很|更|最|比较|特别|不再|从不|不|没){0,3})(?:喜欢|爱吃|爱喝|爱看|爱听|偏爱|讨厌|害怕|怕|忌|吃|喝|习惯|住在|搬到|搬去|去了|要去|养了|买了|学会了|开始|换了|改成|换成|考上了?|考过了?|领养了|入职了|刚到).+/u.test(
      text
    ) ||
    /^我(?:刚|现在|目前)?住(?!在|过|的|到|了)[\p{Script=Han}]{2,5}$/u.test(text) ||
    /^我(?:早上|早餐|晚上|每天早晨)(?:喜欢|爱|常)?(?:喝|吃)[\p{L}]{1,5}$/u.test(text) ||
    /^(?:我)?(?:从不|不|不再|不能)(?:喝|吃)[\p{L}]{1,6}$/u.test(text) ||
    /^(?:今天|昨天|明天)(?:是我(?:的)?生日|我过生日|放假|加班|开学|出发|休息|考试|面试|有考试|去上班)(?:了|啦)?$/u.test(
      text
    ) ||
    /^(?:最近|现在|目前)?我(?:对.+过敏|在.+(?:工作|上班|读书))(?:了)?$/u.test(text) ||
    /^(?:我|我们)?(?:今天|昨天|昨晚|最近|今年|上周|刚刚?|已经|终于|又)?又?(?:搬家|到家|回家|出院|入院|辞职|离职|入职|换工作|生病|下班|放假|加班|熬夜|升职|加薪|毕业|考过|考上|订婚|结婚|分手|失眠|感冒|发烧|过敏|康复|痊愈|养猫|养狗)(?:了|啦|咯)[呀啊哦]?$/u.test(
      text
    ) ||
    /^(?:(?:我|我们)(?:今天|昨天|现在|最近)?|(?:今天|昨天|最近)我?)(?:真|很|超|有点|特别|好|不)?(?:开心|高兴|难过|伤心|紧张|焦虑|疲惫|累|失落|孤单|困|害怕|想家)(?:了|啦|啊)?$/u.test(
      text
    ) ||
    /^(?:我|我们)?(?:今天|明天|昨天|后天|周[一二三四五六日末]|下周|下个月|今晚|明早)(?:要|会|得)?(?:去|回|飞往|到|出发去|参加|开始|结束|见)[\p{L}\p{N}]{1,6}(?:了|啦)?$/u.test(
      text
    ) ||
    /^(?:我[的家]?)?(?:(?:猫咪?|小猫|小狗|狗狗?|宠物|兔子)(?:名?叫|改叫|名字是)|(?:小名|昵称|外号|名字)(?:叫|是))[\p{L}]{1,6}$/u.test(
      text
    ) ||
    /^(?:I (?:like|love|hate|eat|drink|prefer|got|have|own|moved to|live in) [a-z][a-z -]*|I (?:moved|passed|left|quit|won|lost|graduated|got (?:a )?\w+)|I(?: am|['’]m) (?:happy|sad|sick|home|tired|afraid|lonely|back|ill|engaged|married))$/iu.test(
      text
    )
  );
}

function completeMenu(user, reply) {
  if (!reply || reply.length > 192 || /[…`]|\.\.\./u.test(reply)) return false;
  if (
    !/(?:[?？]$|哪|选|推荐|比较|对比|看看|给我|挑|提议|方案|建议|\b(?:pick|which|compare|options|suggest)\b)/iu.test(user)
  )
    return false;
  const row = { role: "user", source: "auto-ingest", body: `**用户问题**：${user}\n\n**回应摘要**：${reply}` };
  const last = menuOption(row, { end: true }) || menuOption(row, { index: 2, pair: true });
  return last?.total >= 2;
}

export function shortCapture(engine, cfg, session, project, user, reply) {
  if (captureShortDecision(engine, cfg, session, project, user, reply)) return "short-decision";
  if (
    cfg.captureShortContext !== true ||
    !cfg.autoIngest ||
    !session?.trim() ||
    session === "default" ||
    user.length < 3 ||
    user.length >= 12 ||
    isSessionQuarantined(session, cfg.quarantinedSessions)
  )
    return;
  const answer = String(reply || "")
    .trim()
    .replace(/\r\n/g, "\n");
  const joined = user + "\n" + answer;
  if (
    answer.length > 60000 ||
    user.includes("\n") ||
    unsafe.test(joined) ||
    redactSecrets(joined) !== joined ||
    detectPollution(joined, { strict: true }).polluted ||
    matchesIgnoreTemplate(joined, cfg.ingestIgnoreTemplates).matched ||
    detectIntimateContent(joined, cfg.intimatePatterns).matched ||
    sanitizeUntrustedContext(user) !== user
  )
    return;
  if (concreteStatement(user)) return "short-fact";
  if (sanitizeUntrustedContext(answer) === answer && completeMenu(user, answer)) return "short-options";
}
