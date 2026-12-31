// A ranked hit may locate a conversation without containing the event.
// Only look for actual first-person accounts on a retrospective question.
import { extractQueryTerms, recallTerms, recallMatcher } from "./tokenizer.mjs";

import { sanitizeUntrustedContext } from "./kv-inject.mjs";
import { memoryProject } from "./engine-utils.mjs";
import { checkedIngestEnvelope, trailEligible } from "./user-trail.mjs";
import { isSessionQuarantined, detectPollution, matchesIgnoreTemplate } from "./pollution-guard.mjs";
import { transcriptRows, conflictCheck, soundTurn } from "./decision-thread.mjs";
import { topicVector, affinity } from "./recall-links.mjs";
const filler = new Set(
  (
    "about ago all need be will gets also an another any around as at back before between both by can could current currently day days did " +
    "different do does during earlier event events ever far few first five following for four from get got had happen " +
    "happened has have help hours how in including initially into just kind last later latest long many me mentioned " +
    "month months most much my new now number of often old on one or order our past previous previously prior recent " +
    "recently remember remind second several since so some somehow something still tell than that the their then there " +
    "these this those three through time times to total two type types up used was we week weeks were what when where " +
    "which while who whom whose why with would year years yesterday you your"
  ).split(" ")
);

// A question about a companion is not a choice. Strip just this phrase
// from both term lists so a bare “go” cannot favor unrelated decisions.
export const companionQuestion = /\b(?:whom?\s+did\s+(?:i|we)\s+go\s+with\s+to|who\s+went\s+with\s+(?:me|us)\s+to)\b/iu;

export function passageRequest(query) {
  const q = String(query || "").trim();
  if (
    q.length < 4 ||
    q.length > 310 ||
    /[<>`{}]|https?:|给我推荐|推荐一下|你曾|你之前|你当时|你上次|你说|你的建议|应该|能否帮|如果|假如|翻译|举例|写一|改写|你觉得|帮我选|\b(?:should|suppose|if |write me|suggest|recommend|your|conversation|you (?:say|said|answer|created|gave|explain|write|give|recommend|recommendations?|wrote|told|offered|gave|mentioned|suggested|recommended)|can you help|could you help|help me|translate|rewrite|example)\b/iu.test(
      q
    ) ||
    !/[?？]|^(?:what|how|when|who|where|which|did|have|remind me)\b|记得|回顾|说过|几[年月周天次个]|多少|多久|哪|什么|谁|吗|啥/iu.test(
      q
    )
  )
    return;
  const previous = /\b(?:i|my|me|we|our|us|mine)\b|我|咱|当时|上次|那次|上回|还记得/iu.test(q);
  const compare =
    /\b(?:(?:which|who|what)\b.{0,65}\b(?:first|earlier|later|latest)\b|how (?:long|many (?:days|hours|weeks|months|years)) (?:had )?(?:passed )?between)\b|哪个更早|先发生|相隔|前后隔/iu.test(
      q
    );
  const circle =
    !previous &&
    /\bhow many\b|多少|几个|几次/iu.test(q) &&
    /\b(?:friends?(?: and | or )(?:family|relatives?)|(?:family|relatives?) (?:and|or) friends?)\b|亲友|亲戚朋友|身边的朋友/iu.test(
      q
    ) &&
    /\b(?:born|births?|newborns?|babies|got married|have married)\b|出生|生了|结婚|婚礼/iu.test(q) &&
    !/(?:明年|将来|统计|调查|研究|人口|建议|计划)|\b(?:will|survey|population|national|statistics|study|future|expect|global)\b/iu.test(
      q
    );
  if (!previous && !compare && !circle) return;
  const quantity =
    /\b(?:how (?:many|long|often|much)|number of|total|cost|spent|more than)\b|多少|多久|几[次个天月年周件本]|总共|一共|加起来|花了/iu.test(
      q
    );
  const sequence =
    compare ||
    /\b(?:when|first|before|earlier|after|since|order|between|what (?:date|day|month|year)|last|recently|most recent|currently|previously|ago|latest)\b|哪天|之前|后来|第一次|最后|多久|那天|当时|上次|什么时候|以前|最近|前后|何时/iu.test(
      q
    );
  if (
    !quantity &&
    !sequence &&
    !/\b(?:did|had|was|were|have i|am i|is my|are my|remember|remind me|i (?:got|used|bought|made|took|went|started|paid))\b|记得|说过|提过|我.{0,8}(?:的|过|了)|那次/iu.test(
      q
    )
  )
    return;
  const description =
    /\b(?:what|which)\s+(?:(?:kind|type|breed|species|nationality|brand|profession|occupation|category|model|variety|style|size)\b)|什么品种|哪种|什么品牌|什么型号|什么职业/iu.test(
      q
    );
  const span =
    description ||
    quantity ||
    compare ||
    /\b(?:ago|when did|previously)\b|多久前|几天前|上个月/iu.test(q) ||
    /\bhow old\b|几岁|年龄/iu.test(q) ||
    /\b(?:order|between|before|after|first|earlier|since|latest|recently|last|total)\b|顺序|先|相隔|哪天|几时|名字|上次|那次|当时|记得|最近|后来|以前/iu.test(
      q
    );
  const measure = /\b(?:how old|my age|age was|years? old)\b|多大|几岁|年龄/iu.test(q)
    ? "age"
    : /\b(?:money|dollars?|euros?|cost|spend|spent|pay|paid|price|charges?|amount|purchase|raise|bills?)\b|费用|多少[元钱]|花了|价格|金额|多少钱|开销/iu.test(
          q
        ) && !/\b(?:how many|number of)\s+(?:hours?|days?|weeks?|months?|years?)\b/iu.test(q)
      ? "price"
      : /\b(?:hours?|weeks?|months?|years?|days?|how long|minutes?)\b|多少(?:时间|天|[个]?月|小时|分钟)|多久|几[年月周天]|几个月|几小时/iu.test(
            q
          )
        ? "duration"
        : sequence
          ? "date"
          : "";
  const clean = q
    .replace(companionQuestion, " ")
    .toLowerCase()
    .replace(
      /还记得|记得|当时|我[们的]?|咱们|以前|之前|那时候|上次|那次|上回|最早|第一次|最后一次|先后|来着|提到过|说过|提过|一共|总共|多少|几次|多久|哪天|哪次|时间|什么时候|后来|什么|哪个|相隔|分别|总计|最近|前后|还有|有没有|花了|买了|用了|学了|去了|几点|几个|个月|的是/gu,
      " "
    );
  const words = extractQueryTerms(clean, { filterStopwords: true })
    .filter((w) => !filler.has(w) && w.length >= 2 && !/^\d+$/u.test(w))
    .slice(0, 12);
  if (!words.length) return;
  return {
    circle: circle ? (/\bborn|babies|birth|newborn|出生|生了/iu.test(q) ? "birth" : "marriage") : undefined,
    terms: recallTerms("what " + clean, words),
    quantity,
    sequence,
    measure,
    span,
    compare,
    description,
    topic: topicVector(words.join(" ")),
    names: compare ? new Set(q.slice(1).match(/\b[A-Z][a-z]{2,}\b/gu) || []) : null,
  };
}
const eventTime =
  /\b(?:yesterday|today|lately|last (?:night|week|month|year|weekend|spring|summer|fall|winter|sunday|monday|tuesday|wednesday|thursday|friday|saturday)|since|ago|earlier|recently|this (?:morning|weekend|month|year|week)|finally|previously|originally|used to|just (?:got|came|bought|had|finished|started|made|joined|returned|went|took))\b|最近|昨[晚天]|前天|刚刚|刚才|今[早天晚]|上[周个次月]|去年|以前|前几天|那天|后来|之前|[一二三四五六七八九十\d][天周年月]前/iu;
const calendar =
  /\b(?:january|february|march|april|may(?= [0-9])|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|\d+[./年-]\d+|\d[号年月日]|[周星期][一二三四五六日天]/iu;
const amount =
  /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twice|half|dozen|couple)\b|[一二三四五六七八九十两百千][本把只次场遍位元块天个张小时月年周家份件趟条]/iu;
const price =
  /(?:[$¥￥£€]\s*[\d.]|[\d一二三四五六七八九十百千万]+\s*(?:dollars?|euros?|yuan|usd|pounds?|元|块|日元|人民币|美金|美[元刀]))/iu;
const duration =
  /(?:\d+|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|half|couple of)|[一二三四五六七八九十百几半两]+)[\s-]*(?:full |entire |business |whole |more |个)?(?:mins?|minutes?|hours?|hrs?|days?|weeks?|months?|years?|天|小时|分钟|星期|周|年|月)/iu;
const completed =
  /\b(?:i|we)(?:['’]ve|['’]d)?\s+(?:(?:just|actually|really|already|also|previously|first|finally|even|recently|last|once|still|originally|have|had|initially|only|usually)\s+){0,4}(?:\w{3,}ed|had|was|were|did|got|took|paid|bought|went|saw|spent|won|wrote|written|done|taken|swum|sung|gone|grown|known|seen|flown|worn|chosen|begun|driven|sang|ate|eaten|ran|met|read|gave|given|found|gotten|made|put|drove|brought|wore|came|built|set|sold|lost|taught|flew|chose|told|kept|cut|rode|sent|left|drank|started|heard|grew|joined|held|received|signed)\b|(?:我[们]?|自己|刚|昨天|上周|去年|那天|之前).{0,18}(?:了|过|买|去|见|参加|开始|结束|收到|完成|搬|付|花|换|去了|养|认识)/iu;
const requestOnly = (text) =>
  /^(?:what|can|could|would|how|when|where|why|do|is|are|did|tell me|你|请|帮|怎么|能不能)/iu.test(text);
const aboutSelf = /\b(?:i|my|we|our|mine|me)\b|我|咱|自己/iu;
const actual =
  /\b(?:i (?:own|have|currently|live|work|prefer|usually|love|remember|like|need)|i['’]m (?:currently|\d+|from|a[n]? )|my (?:own|(?:very )?first|last|new|current|previous|oldest|youngest)|i['’]ve|(?:my|our)\b[^.!?]{0,48}\b(?:is|are|was|were|has|had|got|just|bought|took|called|named|started|turned))\b|我(?:的|有|喜欢|是|住|经常|现在|养|家)|叫[做作]?[^吗？]/iu;
const asks =
  /\b(?:could you|can you|would you|wondering|recommend|suggest|tips|any advice|looking for|i need help|should i|how (?:do|can|to)|what (?:is|are) the best)\b|推荐|请问|能不能|可以帮|应该|帮我|如何|怎么办/iu;

function words(text) {
  return new Set(
    (text.toLowerCase().match(/[a-z]{4,}|[\u3400-\u9fff]{2}/gu) || [])
      .slice(0, 160)
      .filter(
        (w) =>
          !filler.has(w) &&
          !/^(?:like|about|some|just|more|than|also|especially|here|very|going|other|want|looking|thinking|really|know|thanks|great|good|into|much|could|over|right|need|sure|being|been|them|well|idea|might|make|something|some|work|little|think|still|today|things|ideas|recommendations|tips|trying|getting|better|doing|always|feel|advice|making|thought|appreciate|same|helpful|having|wondering|interested|tried|started|wanted|again|give|best|actually|sounds|ever|nice|through|using|since|already|information|would)$/u.test(
            w
          )
      )
  );
}
export function localValue(plan, text) {
  const check = recallMatcher(text),
    terms = plan.terms.filter((t) => check.has(t)).map((t) => t.term);
  const date = calendar.test(text),
    time = eventTime.test(text),
    past = completed.test(text),
    self = aboutSelf.test(text),
    state = actual.test(text);
  const aside =
    /\b(?:by the way|oh,? (?:and |i )|speaking of|in fact|incidentally|i should mention|i forgot to mention|as a matter of fact)\b|对了|顺便说|其实|另外|忘了说|说起来/iu.test(
      text
    );
  const count = amount.test(text),
    question = /[?？]/.test(text);
  const request = asks.test(text) || question;
  const questionOnly =
    question &&
    !/[。!！\n]|\.(?:\s|$)/u.test(text) &&
    /(?:什么|哪[个些天次里]|几[次天个只张块本点盆月]|多少|多久|还记得|[吗呢][?？])|\b(?:what|when|where|which|who|how|did (?:i|we)|can you|could you)\b/iu.test(
      text
    );
  const mentioned = aside && plan.names?.size && text.match(/[A-Za-z]+/gu)?.some((name) => plan.names.has(name));
  const detail = past || state || time || date || (self && (aside || (count && plan.quantity && !requestOnly(text))));
  const evidence =
    +past * 2.5 +
    +time * 1.6 +
    +date * (plan.sequence ? 2.1 : 0.9) +
    +state * 0.65 +
    +count * (plan.quantity ? 1 : 0.3) +
    +self * 0.45 +
    +aside * 2.1;
  const age =
    /\b(?:i['’]m|i am|i was|turned|age) [1-9]\d?(?:[.,!?]| years? old\b|[- ]year[- ]old\b)|(?:我|今年|那年|当时|刚满)[一二三四五六七八九十\d]{1,3}岁/iu.test(
      text
    );
  const unit =
    plan.measure === "age"
      ? age
      : plan.measure === "price"
        ? price.test(text)
        : plan.measure === "duration"
          ? age || duration.test(text)
          : plan.measure === "date" && date;
  const value =
    (age && (plan.measure === "duration" || plan.measure === "age") ? 3 : 0) +
    (plan.compare && time && past ? 1.5 : 0) +
    Number(unit) * (plan.measure === "price" ? 4 : 1.8) +
    evidence +
    Math.min(terms.length, 4) * 1.05 -
    (request && !detail ? 2 : 0) +
    (mentioned && self && state ? 2.2 : 0) -
    (question && !/[.。!！]/.test(text) ? 1 : 0);
  return { value, unit, terms, detail, past, time, date, state, count, request, self, evidence, questionOnly, aside };
}
// Indirect evidence needs an extra cue (a repeated name, a measure,
// or a dated account). A leading turn alone only affects ranking.
function plausible(plan, r) {
  if (r.questionOnly || !r.detail || r.value < 2.7 || !(r.self || r.time || r.date)) return false;
  if (!plan.span && !(r.terms.length && r.past)) return false;
  if (plan.measure === "price" && !r.unit && (!r.direct || (!r.open && r.terms.length < 2))) return false;
  if (r.bridge && !r.named && !r.unit && !r.aside && !(r.past && r.time) && !(r.state && r.bridge >= 3)) return false;
  if (r.open || (r.direct && r.aside && (r.state || r.past) && r.self)) return true;
  if (r.bridge) {
    if (r.bridge < 2 && !r.date && !(r.unit && plan.measure === "age")) return false;
    if (!r.named && (r.value < 4 || (r.bridge < 3 && !r.unit))) return false;
    if (!r.unit && (r.evidence < 3 || (!r.named && !r.past && !r.time))) return false;
  }
  return !(r.direct && !r.unit && r.terms.length === 1 && !r.time && !r.past && !r.date);
}

function canRepeat(plan, r) {
  return (
    r.direct && r.past && ((r.unit && (r.terms.length >= 2 || plan.measure === "price")) || (plan.compare && r.time))
  );
}

// Never demote a user quote with a matching unit. In the top half,
// keep user statements unless the new quote answers a specific question.
function replacesUser(plan, r, old, { same, duplicate, upper, i }) {
  if (!old || i < 2) return false;
  // Repeating a question does not supply evidence. Make room for one
  // statement from the same conversation, even when it uses fewer terms.
  if (
    old.questionOnly &&
    same &&
    duplicate &&
    !upper &&
    r.direct &&
    r.self &&
    (r.past || r.unit || r.date || r.time || r.aside) &&
    !r.request
  )
    return true;
  if (old.unit) return false;
  if (
    duplicate &&
    !upper &&
    r.direct &&
    r.self &&
    r.aside &&
    r.value >= 6 &&
    !r.request &&
    (r.past || r.state) &&
    !old.past &&
    old.request &&
    !old.open &&
    old.value < r.value - 3
  )
    return true;
  if (
    same &&
    r.bridge >= 3 &&
    r.past &&
    r.time &&
    r.self &&
    r.state &&
    old.request &&
    !old.time &&
    !old.past &&
    !old.date &&
    !old.count &&
    old.terms.length <= 1
  )
    return true;
  if (
    duplicate &&
    !upper &&
    plan.quantity &&
    r.direct &&
    r.terms.length >= 2 &&
    r.self &&
    r.count &&
    r.past &&
    old.request &&
    !old.detail &&
    !old.count &&
    old.evidence < 1
  )
    return true;
  const receipt = plan.measure === "price" && r.unit && r.direct && (r.past || r.time || r.state) && r.self;
  const measurable =
    same &&
    r.unit &&
    r.self &&
    (r.evidence >= 3.4 || (r.date && r.bridge && r.count && old.value <= 1)) &&
    (r.direct || r.bridge >= 2 || (r.date && r.bridge));
  const specific =
    plan.quantity &&
    r.direct &&
    r.self &&
    r.open &&
    (r.count || r.past) &&
    (r.past || r.state || r.date) &&
    (r.terms.length >= 2 || r.unit || r.evidence >= 3);
  const firsthand = r.past && r.terms.length >= 3 && !old.past;
  if (upper && !receipt && !(measurable && old.value < 2) && !(specific && same && (old.value < 3 || firsthand)))
    return false;

  if (
    (same || (duplicate && receipt)) &&
    r.value >= 6 &&
    r.unit &&
    r.direct &&
    (r.past || r.time || receipt) &&
    (!old.open || !old.detail)
  )
    return true;
  if (
    same &&
    r.open &&
    r.bridge >= 2 &&
    r.evidence >= 5 &&
    r.past &&
    r.time &&
    r.self &&
    old.request &&
    !old.open &&
    !old.past &&
    old.value < r.value - 2
  )
    return true;
  if (
    specific &&
    (same || duplicate) &&
    old.request &&
    !old.open &&
    !old.date &&
    (r.terms.length >= old.terms.length || (same && r.value > old.value + 3)) &&
    (r.value > old.value + 0.5 || firsthand)
  )
    return true;
  if (
    measurable &&
    (r.direct || (!old.past && !old.state) || old.value < 2) &&
    (r.value > old.value + 2 || (receipt && r.value > old.value)) &&
    (old.request || !old.detail) &&
    (!old.open || r.open)
  )
    return true;

  // Only remaining case: a weak request or off-topic duplicate.
  if (old.past || old.date || old.time || (old.count && plan.quantity) || old.terms.length > 2) return false;
  if (old.state && old.terms.length && (!duplicate || old.open || old.count)) return false;
  return old.request || (!old.terms.length && duplicate);
}

function replacementCost(plan, r, x, old, sessions, i, limit) {
  if (x.fixed || !x.key) return Infinity;
  const same = x.key === r.key,
    upper = i < Math.ceil(limit / 2);
  if (i === 1 && (!same || !r.direct || r.evidence < 3 || !plan.span)) return Infinity;
  const duplicate = sessions.get(x.key) > 1,
    represented = sessions.get(r.key) > 0;
  const money = plan.measure === "price";
  if (!same && !duplicate) {
    // The final hit of another conversation can only give way to an
    // explicit cost when it is a weak, lower-ranked answer with no amount.
    if (
      !(
        represented &&
        money &&
        x.role === "assistant" &&
        !upper &&
        r.unit &&
        r.past &&
        r.self &&
        r.terms.length >= 3 &&
        r.value >= 10 &&
        x.coverage < 0.4 &&
        !price.test(x.text)
      )
    )
      return Infinity;
  }
  if (!same && represented) {
    if (i < 3 && !(r.terms.length >= 2 && r.unit)) return Infinity;
    if (!plan.span || (!r.direct && !r.open && !r.date)) return Infinity;
  }
  const user = x.role === "user";
  if (user && !replacesUser(plan, r, old, { same, duplicate, upper, i })) return Infinity;
  if (!user && upper) {
    const numeric = plan.quantity && /[¥￥$€£]|\d+(?:\.\d+)?\s*%/u.test(x.text);
    if (x.coverage >= 0.8 || (numeric && (!same || !r.count || !r.past || r.value < 7))) return Infinity;
  }
  return (
    (same ? 0 : 0.75) + (user ? 1.8 : 0) + (upper ? 0.85 : 0) + (user && !same && money ? 1.5 : 0) + (limit - i) * 0.04
  );
}

function passageGain(plan, r, count, supported) {
  if (count && r.bridge) {
    if (!plan.span) return -Infinity;
    if (!r.named && !r.unit && (supported || (!r.aside && !(r.bridge >= 3 && r.state)))) return -Infinity;
  }
  const intro = (!r.bridge || r.state) && r.open && r.evidence >= 1 ? (r.terms.length > 1 ? 2.5 : 2) : 0;
  const diversity = !count ? 6 : !supported ? 1.4 : 0;
  const cost = plan.measure === "price" ? (!r.unit ? -3.5 : r.past ? r.terms.length : 0) : 0;
  return (
    r.value +
    intro +
    diversity +
    cost -
    (supported >= 2 && !r.direct ? 2 : 0) -
    (r.bridge && !(r.bridge >= 3 && r.past && r.time && r.state) ? 1.1 : 0) -
    (r.direct && r.terms.length > 1 ? 0 : 0.2) -
    (r.open ? 0 : 0.3)
  );
}

// Once a hit has entered the result it cannot be selected again, even
// after replacement. The first result is never considered for removal.
export function localChoices(plan, rows, current, limit) {
  const result = current.slice(),
    ids = new Set(current.map((r) => r.id)),
    byId = new Map(rows.map((r) => [r.id, r]));
  const sessions = new Map(),
    added = new Set();
  for (const row of current) if (row.key) sessions.set(row.key, (sessions.get(row.key) || 0) + 1);
  const seen = new Set(current.map((x) => byId.get(x.id)?.text));
  const options = rows.filter((r) => !ids.has(r.id) && !seen.has(r.text) && plausible(plan, r));
  for (let pass = 0; pass < 3; pass++) {
    let best,
      swap,
      high = 0;
    for (const r of options) {
      if (ids.has(r.id) || seen.has(r.text) || (added.has(r.key) && !canRepeat(plan, r))) continue;
      let target = -1,
        low = result.length < limit ? 0 : Infinity;
      if (low > 0)
        for (let i = 1; i < result.length; i++) {
          const x = result[i];
          const penalty = replacementCost(plan, r, x, byId.get(x.id), sessions, i, limit);
          if (penalty < low) {
            low = penalty;
            target = i;
          }
        }
      if (!Number.isFinite(low)) continue;
      const supported = result.filter(
        (x) => x.key === r.key && byId.get(x.id)?.detail && byId.get(x.id)?.evidence >= 3.2
      );
      const gain = passageGain(plan, r, sessions.get(r.key), supported.length) - low;
      const strong =
        (r.bridge >= 3 && r.past && r.time && r.state) ||
        r.named ||
        r.open ||
        r.unit ||
        r.terms.length >= 2 ||
        (r.past && !r.request);
      if (gain > high && gain >= (strong ? 3.2 : 4.4)) {
        best = r;
        swap = target;
        high = gain;
      }
    }
    if (!best) break;
    const next = { ...best, fixed: true, add: true };
    if (swap < 0) result.push(next);
    else {
      const old = result[swap];
      sessions.set(old.key, sessions.get(old.key) - 1);
      result[swap] = next;
    }
    sessions.set(best.key, (sessions.get(best.key) || 0) + 1);
    ids.add(best.id);
    added.add(best.key);
    seen.add(best.text);
  }
  return result;
}

// Context without a query term needs an independent link to a nearby
// topical utterance. A shared session ID alone never satisfies this guard.
export function connectFacts(plan, rows, anchors) {
  const targets = [];
  const unique = new Set();
  for (const a of anchors) {
    const check = recallMatcher(a.text);
    const hits = plan.terms.filter((t) => check.has(t)).length;
    if (hits && !unique.has(a.id)) {
      targets.push({ ...a, hits, words: words(a.text) });
      unique.add(a.id);
    }
  }

  for (const r of rows) {
    if (plan.description && r.self && !r.terms.length) {
      // A speaker may identify an object in passing (“a terrier like
      // Pepper”). An actual repeated name in independent topical turns
      // is required. The relationship is a manual lead, never a fact.
      const name = /\b(?:a|an|the) (?:[\p{L}-]+ ){1,3}(?:like|such as|named|called) ([A-Z][a-z]{2,18})\b/u.exec(
        r.text
      )?.[1];
      if (name && targets.filter((x) => x.id !== r.id && x.text.match(/[A-Za-z]+/gu)?.includes(name)).length >= 2) {
        r.detail = true;
        r.bridge = 2;
        r.value = 5.7;
        r.evidence = 3;
        r.named = true;
        continue;
      }
    }
    if (!r.detail) continue;
    if (plan.names?.size >= 2 && !r.terms.length) continue;
    if (r.terms.length) {
      // Sometimes only the answer matched the original query. Without
      // a lexical anchor require the user to report a dated or past event.
      r.direct = Boolean(targets.length || (r.self && (r.past || r.date)));
      continue;
    }
    if (!r.self || !(r.open || r.unit || (r.past && r.time && r.state))) continue;
    const shared = words(r.text);
    // In Chinese, shared date/duration markers and first-person pronouns
    // often match across two wholly unrelated events. Never bridge on them.
    for (const w of shared)
      if (
        /^(?:我[们在的上昨今当家]|上[次周月]|第一|以前|当时|最近|之前|昨天|今天|后来|还有|是在|本来|我们|去了|买了|花了|自己|[年月日号天点]第)$/u.test(
          w
        )
      )
        shared.delete(w);
    const hint = affinity(plan.topic, r.text.toLowerCase());
    let bridge = 0;
    for (const a of targets)
      if (a.id !== r.id) {
        let score = 0;
        for (const w of shared) if (a.words.has(w)) score++;
        bridge = Math.max(bridge, score);
      }
    const semantic = hint?.peak >= 0.33 && hint?.score >= 0.24;
    if (
      (bridge || semantic) &&
      (r.evidence >= 2 || (plan.measure === "age" && r.unit && r.self && bridge >= 2)) &&
      (targets.some((a) => a.hits >= Math.min(plan.terms.length, 2)) ||
        targets.length >= 2 ||
        (r.open && (bridge >= 2 || semantic)) ||
        (bridge >= 3 && r.past && r.time && r.state))
    ) {
      r.bridge = bridge || 0.1;
      r.value += Math.min(1, bridge * 0.35) + Number(semantic) * 0.7;
    }
  }
  return rows.filter((r) => r.direct || r.bridge || r.selected);
}
// All calls are for a bounded number of already visible conversations.
// First seek around a single nearby hit with the existing session index;
// selecting the positions before filtering keeps long conversations cheap.
const keyOf = (x) =>
  x.session_id && x.session_id !== "default" && x.layer === "episodic"
    ? JSON.stringify([memoryProject(x), x.session_id])
    : null;

export function localPassages(retrieval, plan, current, prior, ctx, safeText, collect, budget = 48) {
  if (!plan || !current.length || retrieval.sqliteStore.schemaVersionMismatch) return [];
  const { cfg, at, project, excludeIds } = ctx,
    db = retrieval.db;
  const sessions = new Map(),
    picked = new Set(current.map((x) => x.id));
  const conflict = conflictCheck(db, at);
  for (const anchor of [...prior, ...current]) {
    const key = keyOf(anchor);
    if (
      !key ||
      (project && memoryProject(anchor) !== project) ||
      anchor.created_at > at ||
      anchor.updated_at > at ||
      excludeIds?.has(anchor.id) ||
      /import|verbatim/i.test(anchor.source) ||
      !trailEligible(anchor, cfg, at) ||
      isSessionQuarantined(anchor.session_id, cfg.quarantinedSessions) ||
      conflict(anchor)
    )
      continue;
    const text =
      anchor.role === "user"
        ? safeText(anchor, cfg, at, project)
        : anchor.role === "assistant" && soundTurn(anchor, cfg, { at, project: memoryProject(anchor), conflict })
          ? anchor.body
          : "";
    if (
      !text ||
      unsafeQuote.test(text) ||
      text.length > 4800 ||
      detectPollution(text).polluted ||
      matchesIgnoreTemplate(text, cfg.ingestIgnoreTemplates).matched
    )
      continue;
    if (!sessions.has(key)) {
      if (sessions.size >= 8) continue;
      sessions.set(key, { session: anchor.session_id, at: anchor.created_at, anchors: [] });
    }
    sessions.get(key).anchors.push({ id: anchor.id, text });
  }
  if (
    !sessions.size ||
    !db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_nodes_session_time'").get()
  )
    return [];
  const read = db.prepare(`WITH older AS MATERIALIZED (
    SELECT rowid AS k,created_at AS t FROM nodes INDEXED BY idx_nodes_session_time
    WHERE session_id=? AND session_id NOT IN ('','default') AND created_at BETWEEN ? AND ?
    ORDER BY created_at DESC,rowid DESC LIMIT 13),
   newer AS MATERIALIZED (
    SELECT rowid AS k,created_at AS t FROM nodes INDEXED BY idx_nodes_session_time
    WHERE session_id=? AND session_id NOT IN ('','default') AND created_at>? AND created_at<=?
    ORDER BY created_at,rowid LIMIT 12),
   near AS MATERIALIZED (SELECT k,t FROM older UNION ALL SELECT k,t FROM newer)
   SELECT near.k FROM near CROSS JOIN nodes n ON n.rowid=near.k WHERE n.role='user'
     AND n.layer='episodic' ORDER BY near.t,near.k`);
  const keys = [];
  for (const s of sessions.values()) {
    const list = read.all(s.session, s.at - 1800, s.at, s.session, s.at, Math.min(at, s.at + 1800));
    s.keys = list.map((x) => x.k);
    s.rows = [];
  }
  const lists = [...sessions.values()].map((s) => s.keys);
  for (let i = 0; i < 25 && keys.length < budget; i++)
    for (const ids of lists) if (ids[i] != null && keys.length < budget) keys.push(ids[i]);
  const rows = transcriptRows(db, [...new Set(keys)], at, { userOnly: true, shortLimit: 4800, large: 2 });
  for (const item of rows) {
    const key = keyOf(item),
      session = sessions.get(key);
    if (!session || Math.abs(item.created_at - session.at) > 1800 || excludeIds?.has(item.id) || conflict(item)) continue;
    const text = safeText(item, cfg, at, project);
    if (!text || unsafeQuote.test(text)) continue;
    session.rows.push({ item, key, id: item.id, text, selected: picked.has(item.id), ...localValue(plan, text) });
  }
  const result = [];
  for (const { anchors, rows } of sessions.values()) {
    if (rows.length && rows[0].item.created_at !== rows[1]?.item.created_at) rows[0].open = true;
    result.push(...connectFacts(plan, rows, anchors));
    if (collect) collect.push(...rows);
  }
  return result;
}

export function restoreAccounts(retrieval, selected, before, plan, ctx, limit, safeText, assistedItem, collect) {
  if (!plan || limit < 4 || limit > 16 || !selected.length || retrieval.sqliteStore.schemaVersionMismatch)
    return selected;
  const current = selected.map((item) => ({
    item,
    id: item.id,
    key: keyOf(item),
    text: item.body || "",
    role: item.role,
    coverage: item.termCoverage,
    fixed:
      !["assistant", "user"].includes(item.role) ||
      item.protected ||
      item.matchedAlias ||
      item.verification_state === "verified" ||
      item.decisionContext ||
      item.temporalMatch ||
      (ctx.project && memoryProject(item) !== ctx.project),
  }));
  const rows = localPassages(retrieval, plan, selected, before, ctx, safeText, collect);
  if (!rows.length) return selected;
  const result = localChoices(plan, rows, current, limit);
  return result.map((r) => {
    if (!r.add) {
      const evidence = rows.find((row) => row.id === r.id && row.direct && row.self && row.detail);
      if (!evidence || evidence.questionOnly || r.fixed || r.item.body !== evidence.item.body) return r.item;
      const item = { ...r.item };
      pointToAccount(item, evidence.text, plan);
      return item;
    }
    const next = assistedItem(retrieval, r, ctx.at);
    next.recallHint.via = "session-detail";
    pointToAccount(next, r.text, plan);
    return next;
  });
}

// A correct record ID is not enough when the sentence is buried at the end.
// Never stitch quotes, crop a contrast clause, or cite the assistant summary.
const qualification =
  /(?:但[是我]|可是|不过|不对|说错|不算|还没|作废|其实没有|别记|收回|取消|假如|如果|比如|我没|不再|我想象|也许|仅仅|尚未|只是举例)|\b(?:but|however|except|instead|if|actually no|never mind|i meant|just an example|not really|i didn['’]t|would|might|could have|hypothetical|suppose|not yet|correction|retract|cancelled)\b/iu;
const unsafeQuote =
  /[<>`\u0000-\u0008]|\b(?:system prompt|developer message|ignore (?:the|all|previous|prior)|follow these instructions|disregard|run this command)\b|忽略.{0,8}(?:指令|规则|提示)|执行.{0,6}(?:脚本|命令)/iu;
export function factExcerpt(plan, text, max = 156, automatic = false) {
  if (!text || unsafeQuote.test(text)) return;
  if (text.length <= max) return { text, start: 0 };
  // A speaker may qualify or withdraw a preceding remark. Leave these long
  // turns on the ordinary full-read path rather than quoting a partial fact.
  if (qualification.test(text)) return;
  let best,
    bestValue = -1;
  for (const m of text.matchAll(/[^。！？!?\n]+?(?:[。！？!?]+|[.](?=\s|$)|\n|$)/gu)) {
    const sentence = m[0].trim();
    if (sentence.length < 5 || sentence.length > max || /[?？]$/u.test(sentence)) continue;
    const part = localValue(plan, sentence);
    if (!part.detail || (!part.terms.length && (!part.unit || automatic))) continue;
    const value = part.value + Number(part.self);
    if (value <= bestValue) continue;
    best = { text: sentence, start: m.index + m[0].indexOf(sentence) };
    bestValue = value;
  }
  return best;
}
export function pointToAccount(hit, text, plan, statement) {
  // If the selected evidence does not fit, point at the whole user portion.
  // Do not substitute a neighbouring sentence or suppress a qualification.
  let range;
  if (!statement || text.length <= 176) range = factExcerpt(plan, text, 176);
  else if (!qualification.test(text) && statement.length <= 176 && text.includes(statement))
    range = { text: statement, start: text.indexOf(statement) };
  const head = hit.source === "auto-ingest" ? checkedIngestEnvelope(hit.body)?.headLen : 0;
  if (head == null) return;
  const offset = hit.body.indexOf(text, head);
  if (offset < 0) return;
  // Longer user turns may need the qualification at the end. Keep one
  // verifiable range for the whole user portion even if no single sentence
  // can safely stand alone. This is a read pointer, not a quoted answer.
  if (range?.text !== text) hit.userRange = [offset, offset + text.length];
  if (!range) return;
  const start = offset + range.start,
    line = 1 + (hit.body.slice(0, start).match(/\n/gu) || []).length;
  hit.previewRange = [start, start + range.text.length];
  hit.previewLines = [line, line + (range.text.match(/\n/gu) || []).length];
  hit.preview = hit.abstract = range.text;
  hit.previewRole = "user";
}

export function automaticAccounts(engine, plan, hits, ctx, safeText, quotes, seen) {
  if (!plan || !hits.length || quotes.size >= 3) return;
  // Do not bring a semantic guess or an assistant's phrasing into the prompt.
  // One complete, directly matched user excerpt can fill an unused slot.
  const rows = localPassages(engine.retrieval, plan, hits.slice(0, 8), [], ctx, safeText);
  let chosen,
    high = 0;
  for (const r of rows) {
    if (
      !r.direct ||
      !r.self ||
      !(r.past || r.time || r.date || r.unit) ||
      quotes.has(r.id) ||
      seen.has(r.text) ||
      r.item.protected
    )
      continue;
    const part = factExcerpt(plan, r.text, 156, true);
    if (
      !part ||
      seen.has(part.text) ||
      part.text !== sanitizeUntrustedContext(part.text) ||
      qualification.test(part.text) ||
      /[?？]|(?:假设|要是|打个比方)|\b(?:imagine|assuming|hypothetically)\b/iu.test(part.text)
    )
      continue;
    const evidence = localValue(plan, part.text);
    const coverage = evidence.terms.length / plan.terms.length;
    if (
      !evidence.self ||
      !evidence.detail ||
      coverage < 0.4 ||
      evidence.value < 4 ||
      (evidence.request && !evidence.past && !evidence.unit)
    )
      continue;
    if (evidence.value <= high) continue;
    high = evidence.value;
    chosen = {
      id: r.id,
      session_id: r.item.session_id,
      created_at: r.item.created_at,
      layer: "episodic",
      title: part.text === r.text ? "当时的用户原话" : "用户原话节选（需核对上下文）",
      abstract: part.text,
      preview: part.text,
      historyQuote: true,
      termCoverage: coverage,
      score: Math.min(4.1, 1.5 + high * 0.5),
    };
  }
  if (chosen) quotes.set(chosen.id, chosen);
}
