// Past events often occur in different sessions and only match one half of a
// question. Retrieve a small number of personal mentions per subject, without
// treating a timestamp of storage as the date of the event.
import { topicQuestion, topicRows } from "./topic-history.mjs";
import { shortQuestion, shortRecords } from "./short-recall.mjs";
import { detailChoices, evidenceIntent } from "./session-evidence.mjs";
import { restrictedAccount } from "./recall-visibility.mjs";
import { automaticList, category, coverEvents, eventList, unseenAccounts } from "./history-coverage.mjs";
import { responseDetail } from "./history-replies.mjs";
import {
  automaticAccounts,
  localPassages,
  companionQuestion,
  passageRequest,
  pointToAccount,
  restoreAccounts,
} from "./history-passages.mjs";
import { extractQueryTerms, recallTerms, recallMatcher } from "./tokenizer.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { memoryProject, parseNodeExtra } from "./engine-utils.mjs";
import { trailEligible, userText, checkedIngestEnvelope, resolveOwnerLabel } from "./user-trail.mjs";
import { detectPollution, matchesIgnoreTemplate, isSessionQuarantined } from "./pollution-guard.mjs";
import { conflictCheck, followConversation, fitsTurn, turnWhere, transcriptRows } from "./decision-thread.mjs";
import { statement, possibleChanges } from "./memory-trace.mjs";
import { changeReply } from "./decision-reference.mjs";
import { decisionSignal } from "./decision-signals.mjs";
import { redactSecrets } from "./ai-client.mjs";

const timeQuestion =
  /\b(?:first|earliest|last|latest|recent(?:ly)?|originally|initially|currently?|previous(?:ly)?|earlier|before|after|since|ago|between|so far|how (?:many|long|often|much)|when did|where am i|what (?:am i|is my current)|what date|which .{1,50} did|used to|at the time|past|changed?)\b|(?:还记得|最初|最早|后来|上回|上次|那次|那年|当时|以前|之后|之前|哪天|哪年|先后|先.{1,30}还是|多久|几天|几周|几个月|多少次|花了多少|间隔|分别|总共|什么时候)/iu;
const personal = /\b(?:i|me|my|mine|we|us|our)\b|我|咱|当时|上次|上回|那次|还记得/iu;
const queryForm =
  /[?？]|^(?:how|wh(?:at|en|ere|ich|o)|do|did|have|can|was|am|is|were|tell me|remind me)\b|记得|回忆|回顾|还记着|哪|如何|多少|什么|没|几次|多久|间隔|吗|呢/iu;
const generic = new Set(
  `about after ago all also am and anything are as at back been before between can comparison could couple
  current currently date day days did discuss discussed do does done during each earlier earliest early
  end event events every far few first for from had happened has have hours how if initial initially into
  involved is it just kept kind last late latest long many me mention mentioned month months more most
  much my new next now number of off often old on one or originally other our over pass passed past
  previous previously recent recently remember remind right second should since so something start started
  still such take talked talking tell than that the their them then there this three till time times to
  today told took total two type until up using was we week weekend weeks went were what when where which
  while who whose why with within would year years yesterday you your`.split(/\s+/u)
);
const timeText =
  /\b(?:recently|yesterday|today|last (?:month|year|week|night)|ago|since|just|already|back in|now|current|previous|earlier|previously|before|after|finally|weekend|first|later|initially|originally|currently|switched|started|finished|moved|completed|used to|attended|had|bought|went|visited)\b|(?:曾经|最近|刚刚|后来|最初|以前|当时|上个|上周|前天|昨天|今天|那天|开始|结束|完成|买了|去了|换成|改成|改用)/iu;
const dateText =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may(?=\s+\d|[,.]|$)|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b|\d{1,4}[/.年-]\d{1,2}|(?:\d|[一二三四五六七八九十])(?:号|日|月|年|天前)|(?:周|星期)[一二三四五六日天]/iu;

const decisionAsk =
  /(?:选的|选了|选择|选哪|改口|改过|改成|改用|改了|换成|换了|改主意|改变主意|买了哪(?!些|几)|买的哪|定的|定了|决定|最后用|后来用|选过|挑了|订的|定下|偏好|更喜欢)|\b(?:chose|choose|choosing|pick(?:ed|ing)?|select(?:ed|ing)?|decide[ds]?|decision|choice|switch(?:ed)?|opt(?:ed)? for|change(?:d)? (?:my|our) mind|prefer(?:red)?|go with|went with|settle[ds]? on)\b/iu;
const pastChoice =
  /(?:当时|上次|曾经|先前|之前|这次|后[来面]|最后|最终|这回|还记得|改口|改主意|选了|选的|选过|决定过|定下|挑了|买了|定了|改用|换成|改成|更喜欢|偏好)|\b(?:did|chose|picked|preferred|decided|switched|went with|changed|originally|past|previous|finally|still|remember|my choice)\b/iu;
const decisionFiller =
  /喜欢|最后|最终|到底|究竟|选的是|选择了?|选的|选了|选过|改成|改用|改口|改过|改了|改主意|换成|换了|定的|定了|定下|决定|挑了|买了|订的|更喜欢|偏好|原先|记得|先前|改变主意|到底|后面|上次|当初|有没有|是不是|哪一?[款项个种套家]|之前|后来|那个|最后用|最后买|当时|最终选|关于|那款|是啥|还能|还会|再说说|怎么回事|结果|那件事|来着|的事|我们|明明|跟你说|最后一次|说过|怎么|原来/gu;
const enDecisionFiller =
  /\b(?:picked|pick|picking|chose|choose|choosing|choice|select(?:ed)?|decision|decide[ds]?|switch(?:ed)?|opt(?:ed)?|settle[ds]?|prefer(?:red)?|changed?|mind|finally|options?|end up|ended up|go with|going with|went with|eventually|ultimately|regarding|made|make|you|deciding|buying)\b/giu;

// An object-free question must never search unrelated sessions. Only the
// automatic hooks know the current session ID. Manual tools use an anchor ID.
export function sessionChoiceQuestion(query) {
  const text = String(query || "").trim();
  if (text.length < 4 || text.length > 70) return false;
  return (
    /^(?:(?:你还记得|记得|帮我回忆一下|请问)[，, ]*)?(?:我们?|我刚才|刚刚|刚才|方才|前面|上面|上一个问题|这次|那我|我到底|最后|最终){1,4}(?:到底|刚才|刚刚|当时|最后|最终|是|又|有没有|后来|已经){0,3}(?:选择?|决定|挑|订|定|改成|换成|改选|改口|改(?:了)?主意)(?:了|的|的是|了的|过|成)?(?:什么|啥|哪一?[个项款种套]|第几[个项种款]?|没有|了吗|吗)(?:啊|来着|吗|的|了|呢)?[?？。!！]*$/u.test(
      text
    ) ||
    /^(?:do you remember |can you remind me )?(?:(?:what|which (?:one|option)) did (?:i|we) (?:just |finally |end up )?(?:pick|choose|decide|select|settle on|go with|switch to|choosing|picking)(?: just now| earlier| in the end)?|did i (?:just )?change my mind|what was my (?:last |final )?(?:choice|decision))[?.! ]*$/iu.test(
      text
    )
  );
}

export function historyPlan(query, cue, cfg) {
  const timeline = cfg && topicQuestion(query, cue);
  if (timeline) return timeline;
  let base = ordinaryHistory(query, cue);
  // A location request doesn't need a global timeline rerank. Hosts can
  // still use a matched sentence from a nearby user turn at query time.
  if (!base && !cue?.recordWindow && /\bwhere did (?:i|we)\b/iu.test(String(query).slice(0, 320))) {
    const passage = passageRequest(query);
    if (passage) base = { groups: [], passage, passageOnly: true };
  }
  if (cfg?.captureShortContext !== true || base?.first || base?.last || base?.window || cue?.recordWindow) return base;
  const brief = shortQuestion(query);
  return brief ? { ...(base || { groups: [], briefOnly: true }), brief } : base;
}

function ordinaryHistory(query, cue) {
  if (cue?.recordWindow) {
    if (!cue.choice) return;
    const terms = recallTerms(cue.residualQuery);
    if (!terms.length) return;
    return { decision: true, groups: [terms.slice(0, 8)], window: cue };
  }
  const q = String(query || "").trim();
  if (
    /\b(?:you (?:had )?(?:recommended|suggested|advised|proposed|told me|said|wrote|picked|chose)|your (?:recommendation|suggestion|reply|response)s?)\b|你(?:当时|上次|之前|给我|曾经|原来)*(?:推荐|建议|说过|写过|选了|给出|提议)/iu.test(
      q
    )
  )
    return;
  const decision = !companionQuestion.test(q) && decisionAsk.test(q) && pastChoice.test(q);
  if (
    q.length < 4 ||
    q.length > 320 ||
    sessionChoiceQuestion(q) ||
    (!decision && !timeQuestion.test(q)) ||
    !personal.test(q) ||
    !queryForm.test(q) ||
    /[`{}]|https?:\/\/|(?:翻译|润色|转述|假如|比如|代写|示例|举例|这段话|如果|你建议|帮我选|应该选|请推荐|建议我)|\b(?:translate|rewrite|roleplay|hypothetical|if i|suppose|example|help me choose|should i|do you recommend)\b/iu.test(
      q
    )
  )
    return;
  const mention =
    /提[过到及]|说过|聊[过了到]|谈[过到]|写过|首次记录|\b(?:mention(?:ed)?|talk(?:ed)? about|discuss(?:ed)?|wrote about)\b/iu.test(
      q
    );
  const first = mention && /第一次|首次|最初|最早|\b(?:first|earliest)\b/iu.test(q);
  const last = mention && /最后一次|上一次|最近一次|最晚|上次|最近|\b(?:last|latest|most recent)\b/iu.test(q);
  const split = /\b(?:or|between|before|after|combined)\b|先后|之间|还是|隔了|早于|晚于/iu.test(q);
  const clauses = split
    ? q.split(/\s+(?:or|and|after|before)\s+|还是|之后|之前|[，,]|(?:和|与)(?=[\u3400-\u9FFF])/iu)
    : [q];
  const used = new Set(),
    groups = [],
    labels = [];
  for (const clause of clauses) {
    let text = clause
      .replace(companionQuestion, " ")
      .toLowerCase()
      .replace(
        /还记得|最初|最早|上回|那次|那年|上次|后来|当时|以前|之前|之后|哪天|哪年|先后|第一次|最后一次|多久|几天|几周|几个月|多少次|花了多少|间隔|分别|总共|什么时候|我们|我的|咱们|我|来着|那时候|怎么|还是|哪个|多少|什么|时间|事情|日期|记录|最近|原来|了多久|过几|多长|过了|天前|隔了|一共|总计|总共|最先|记不记得|那时候|最晚|最近一次|相差|过去了|在哪|去过|给你说过|提到过|提过|聊过|有几|多少天/gu,
        " "
      );
    if (mention)
      text = text.replace(
        /最近一次|一次|首次|最晚|提[到及过]了?|说过|聊[了过到]|谈[过到]|写过|和你|跟你|还是|分别|在那|那次|究竟|到底|记得|当时|什么时候/gu,
        " "
      );
    if (decision) text = text.replace(decisionFiller, " ").replace(enDecisionFiller, " ");
    text = text.replace(/(?:^|\s)[吗呢啊呀吧的是在我和都还]+|[吗呢啊呀吧的是了]+(?=[，。？！,?.\s]|$)/gu, " ");
    const words = extractQueryTerms(text, { filterStopwords: true })
      .filter((w) => w.length >= 2 && !generic.has(w) && !/^\d+$/.test(w) && !used.has(w))
      .slice(0, 8);
    const terms = recallTerms("what " + text, words);
    // Collective nouns may have been recorded as a specific relationship.
    // Limit this to one subject slot. Do not turn it into general aliases.
    for (const t of terms) {
      const family = /^(?:relatives?|family)$/iu.test(t.term)
        ? ["cousin", "sister", "brother", "aunt", "uncle", "grandma", "grandpa", "niece", "nephew", "mother", "father"]
        : /^(?:家人|亲戚|亲属)$/u.test(t.term)
          ? ["妈妈", "爸爸", "姐姐", "哥哥", "妹妹", "弟弟", "姑姑", "阿姨", "奶奶", "爷爷", "表姐", "表哥"]
          : null;
      if (family) {
        t.forms = [...t.forms, ...family];
        t.fts = "(" + [t.fts, ...family.map((x) => `"${x}"`)].join(" OR ") + ")";
      }
    }
    if (!terms.length) continue;
    const topic = text.replace(/^[\s，。、:!?？.,]+|[\s，。、:!?？.,]+$/gu, "");
    labels.push(/^[\u3400-\u9fff]{2,10}$/u.test(topic) ? topic : terms.length === 1 ? terms[0].term : null);
    groups.push(terms);
    words.forEach((w) => used.add(w));
    if (groups.length >= 2) break;
  }
  if (!groups.length) return;
  return {
    groups,
    labels,
    passage: !first && !last && !decision ? passageRequest(q) : undefined,
    decision,
    first,
    last,
    current: /\b(?:current(?:ly)?|latest|where am i|now|still)\b|现在|目前|当前|最近|最新/iu.test(q),
    revision: /改口|换成|改成|改用|改过|改主意|换了|改变主意|\b(?:change[ds]?|switch(?:ed)?|instead)\b/iu.test(q),
    interval:
      /\b(?:how (?:many (?:days|months|weeks|years|hours)|long)|between|what date)\b|几[天年月周]|多久|间隔|哪天|时间|相差/iu.test(
        q
      ),
    count: /\bhow (?:many|long|much)\b|多少|多久|几次/iu.test(q),
  };
}

// Recheck all channels on a focused history lookup, including previously
// ranked lexical hits, before either host can present them.
export function historyVisible(row, cfg, at, project) {
  if (
    !row ||
    row.lifecycle_state !== "active" ||
    row.verification_state === "doubted" ||
    row.created_at > at ||
    row.updated_at > at ||
    (project && memoryProject(row) !== project) ||
    isSessionQuarantined(row.session_id, cfg.quarantinedSessions) ||
    isIntimateProtectedRow(row, { ...cfg, intimateGuardEnabled: true })
  )
    return false;
  const body = row.body || row.preview || row.abstract || "";
  return (
    !detectPollution(body, { title: row.title }).polluted &&
    !matchesIgnoreTemplate(body, cfg.ingestIgnoreTemplates).matched
  );
}

export { safeText as historicalUserText };
function safeText(row, cfg, at, project) {
  if (
    typeof row?.body !== "string" ||
    row.role !== "user" ||
    row.layer !== "episodic" ||
    !fitsTurn(row, 4800) ||
    row.created_at > at ||
    row.updated_at > at ||
    row.verification_state === "doubted" ||
    /import/i.test(row.source) ||
    (project && memoryProject(row) !== project) ||
    isSessionQuarantined(row.session_id, cfg.quarantinedSessions)
  )
    return;
  const extra = parseNodeExtra(row);
  if (row.source === "auto-ingest" && !checkedIngestEnvelope(row.body)) return;
  if (
    extra?.verbatim ||
    extra?.pending_conflict ||
    extra?.user_edited ||
    extra?.imported_from ||
    extra?.derived_from?.length ||
    !trailEligible(row, cfg, at)
  )
    return;
  const text = userText(row);
  if (
    text.length < 2 ||
    text.length > 1400 ||
    /[\u202a-\u202e\u2066-\u2069]|(?:^|\s)(?:assistant|system|助手|系统)\s*[：:]/iu.test(text) ||
    text !== redactSecrets(text) ||
    detectPollution(row.body, { title: row.title }).polluted ||
    matchesIgnoreTemplate(text, cfg.ingestIgnoreTemplates).matched
  )
    return;
  return text;
}

// The rowid of a posting changes on rebuild. Only use it to bound work.
// Sort the candidate IDs by the stored timestamp before materializing the
// two ends. Both directions share the existing 32-record read budget.
function mentionCandidates(db, plan, scope, at) {
  if ((!plan.first && !plan.last) || plan.groups.length !== 1) return;
  const key = plan.groups[0]
    .slice(0, 5)
    .map((term) => term.fts)
    .join(" AND ");
  const read = db.prepare(`WITH a AS MATERIALIZED
      (SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid LIMIT 512),
    b AS MATERIALIZED
      (SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid DESC LIMIT 512),
    wanted AS MATERIALIZED (SELECT id FROM a UNION SELECT id FROM b),
    mentions AS MATERIALIZED (
      SELECT n.rowid AS k,n.created_at AS t FROM wanted w CROSS JOIN nodes n ON n.id=w.id
      WHERE n.lifecycle_state='active' AND n.role='user' AND n.layer='episodic'${scope.sql}),
    early AS (SELECT k,t FROM mentions ORDER BY t,k LIMIT 16),
    late AS (SELECT k,t FROM mentions ORDER BY t DESC,k DESC LIMIT 16)
    SELECT k,t FROM early UNION SELECT k,t FROM late ORDER BY t,k`);
  const sorted = read.all(key, key, ...scope.args);
  // Alternate both ends before applying the separate long-turn budget.
  const keys = [];
  while (sorted.length) {
    keys.push(sorted.shift().k);
    if (sorted.length) keys.push(sorted.pop().k);
  }
  return transcriptRows(db, keys, at, { shortLimit: 4800, large: 4 });
}

function ends(plan, pool) {
  if ((!plan.first && !plan.last) || plan.groups.length !== 1) return [];
  const eligible = pool
    .filter(
      (r) =>
        r.coverage >= 0.75 && !r.asks && r.terms.length && !r.item.protected && r.item.verification_state !== "doubted"
    )
    .sort((a, b) => a.item.created_at - b.item.created_at);
  if (!eligible.length) return [];
  const result = [];
  const start = eligible[0],
    end = eligible.at(-1);
  if (plan.first && start.item.created_at !== eligible[1]?.item.created_at)
    result.push({ row: start, via: "early-mention" });
  if (plan.last && end !== result[0]?.row && end.item.created_at !== eligible.at(-2)?.item.created_at)
    result.push({ row: end, via: "late-mention" });
  return result;
}

export function pastEvents(retrieval, plan, { scope, project, cfg, at }, pool = []) {
  if (!plan) return [];
  const candidates = new Map();
  for (const item of pool.slice(0, 48))
    if (item.role === "user" && item.layer === "episodic") candidates.set(item.id, item);
  // Both halves share a fixed posting budget. The result limit never grows.
  const cap = Math.floor(32 / plan.groups.length);
  // Bound posting visits even for an absent project or a term found in
  // every note. For sparse queries the FTS rank order remains unchanged.
  const sql = `WITH words AS MATERIALIZED (
    SELECT id,bm25(nodes_fts) AS relevance FROM nodes_fts WHERE nodes_fts MATCH ? LIMIT 192)
    SELECT n.rowid AS k FROM words w CROSS JOIN nodes n ON n.id=w.id
    WHERE n.layer='episodic' AND n.role='user' AND n.lifecycle_state='active'
    AND (length(n.body)<=4800 OR n.source='auto-ingest')${scope.sql}
    ORDER BY w.relevance LIMIT ?`;
  if (!plan.window)
    try {
      const chronological = mentionCandidates(retrieval.db, plan, scope, at);
      if (chronological?.length) {
        for (const row of chronological) candidates.set(row.id, row);
      } else
        for (const group of plan.groups) {
          const stmt = retrieval.db.prepare(sql);
          const match = group.map((t) => t.fts).join(" OR ");
          const keys = stmt.all(match, ...scope.args, cap).map((r) => r.k);
          const rows = transcriptRows(retrieval.db, keys, at, { shortLimit: 4800, large: 4 / plan.groups.length });
          for (const row of rows) if (!candidates.has(row.id)) candidates.set(row.id, row);
        }
    } catch {
      /* Use the already retrieved candidates if the secondary lookup is unavailable. */
    }
  const rows = [];
  const conflict = conflictCheck(retrieval.db, at);
  for (const item of candidates.values()) {
    if (plan.window && (item.created_at < plan.window.startSec || item.created_at > plan.window.endSec)) continue;
    const text = safeText(item, cfg, at, project);
    if (!text || conflict(item)) continue;
    const lookup = recallMatcher(text);
    const matches = plan.groups.map((g) => g.filter((t) => lookup.has(t)));
    if (matches.every((a) => !a.length)) continue;
    const dated = dateText.test(text);
    const personalTime =
      /\b(?:i|we|my|our)(?:['’](?:ve|d|m))?\s+(?:(?:have|was|had|just|actually|recently|also|finally|first|last)\s+){0,3}(?:current|first|previous|last|latest|recent|new|started|took|went|saw|got|bought|finished|signed|joined|told|received|visited|switched|decided|made|moved|planted|adopted|attended|booked|played|went|built|ran|took|completed|ordered|spent|met|tried|found|changed|worked|used|taught|read|finished|paid|watched|baked)\b|我(?:们|当时|曾经|后来|刚|之前|刚刚|在|从|已经)*(?:改|去了|买|见|换|用了|读了|开始|参加|认识|拿到|收到|决定|加入|完成|订|选|吃了)/iu.test(
        text
      );
    const current =
      plan.current &&
      /\b(?:now|current(?:ly)?|switched|just (?:moved|started|got|finished|wrapped)|changed|no longer|latest)\b|现在|目前|当前|刚刚|最近|改成|换成/iu.test(
        text
      );
    const number =
      plan.count &&
      /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|half|twice)\b|[一二三四五六七八九十]/iu.test(text);
    const changed =
      plan.current &&
      /\b(?:switched|moved to|changed|no longer|started using|replaced|decided|now (?:have|use|work|live))\b|改成|改用|换成|不再|搬家/iu.test(
        text
      );
    const recounted =
      /\b(?:yesterday|last (?:year|month|week|night|weekend|spring|summer|fall|winter)|(?:\w+|\d+) (?:days?|hours?|weeks?|months?|years?) ago)\b|昨天|去年|上周|上个月|上次|[一二三四五六七八九十\d]+天前/iu.test(
        text
      );
    const signal =
      Number(timeText.test(text)) +
      Number(dated) * (plan.interval ? 1.8 : 1) +
      Number(number) * 0.8 +
      Number(personalTime) * 0.55 +
      Number(current) * 1.1 +
      Number(changed) * 1.8 +
      Number(recounted) * 0.6;
    const asks = /[?？]\s*$/.test(text) && !/[。！!]|[.]\s+[A-Z]/u.test(text);
    const score = matches.map((m, i) =>
      m.length
        ? m.length +
          (1.3 * m.length) / plan.groups[i].length +
          signal * 0.86 +
          (personal.test(text) ? 0.4 : 0) -
          (asks ? 1 : 0)
        : 0
    );
    const terms = matches.flat().map((t) => t.term);
    rows.push({
      item,
      text,
      terms,
      score,
      signal,
      dated,
      asks,
      coverage: Math.max(...matches.map((m, i) => m.length / plan.groups[i].length)),
    });
  }
  return rows;
}

// Only refill lower positions. Do not manufacture an independent vote for an
// assisted hit or displace verified, protected, or manually pinned evidence.
export function sessionAccounts(retrieval, query, selected, before, ctx, limit, history, speaker) {
  const response = responseDetail(retrieval, query, selected, ctx, limit, safeText, assistedItem);
  if (response || history?.decision || history?.brief || speaker === "assistant") return response || selected;
  const plan = history?.passage ?? passageRequest(query);
  if (plan?.circle) return coverEvents(retrieval, query, plan, selected, ctx, limit, safeText, assistedItem);
  const intent =
    plan && limit >= 5 && limit <= 16 && !history?.window && !eventList(query) && evidenceIntent(query, plan);
  const local = intent ? [] : undefined;
  const restored = restoreAccounts(retrieval, selected, before, plan, ctx, limit, safeText, assistedItem, local);
  const result = coverEvents(retrieval, query, plan, restored, ctx, limit, safeText, assistedItem);
  const complete = (items) =>
    history?.window ? items : unseenAccounts(retrieval, query, items, ctx, limit, safeText, assistedItem);
  if (!intent || !result.length) return complete(result);

  // Cross-session coverage can introduce sessions that weren't available to
  // the first local pass. Reuse its accepted rows and read at most twelve
  // further turns, only from these newly identified locations.
  const key = (item) =>
    item.session_id && item.session_id !== "default" && item.layer === "episodic" && memoryProject(item) === ctx.project
      ? JSON.stringify([ctx.project, item.session_id])
      : null;
  const visited = new Set(local.map((r) => r.key));
  const fresh = result.filter((x) => x.recallHint?.via === "history-coverage" && key(x) && !visited.has(key(x)));
  if (fresh.length) localPassages(retrieval, plan, fresh, [], ctx, safeText, local, 12);
  const rows = local.filter((r) => !r.item.protected && !restrictedAccount(r.item, ctx.cfg));
  if (!rows.length) return complete(result);
  const current = result.map((item) => ({
    id: item.id,
    key: key(item),
    role: item.role,
    via: item.recallHint?.via,
    text: item.role === "user" ? safeText(item, ctx.cfg, ctx.at, ctx.project) : item.body,
    fixed:
      item.protected ||
      item.matchedAlias ||
      item.verification_state === "verified" ||
      item.temporalMatch ||
      item.decisionContext ||
      item.verbatim ||
      item.matchedSubQueries?.length,
  }));
  const out = result.slice();
  for (const { slot, r } of detailChoices(plan, intent, category(query), rows, current, limit)) {
    const next = assistedItem(retrieval, r, ctx.at);
    next.recallHint.via = "session-detail";
    pointToAccount(next, r.text, plan, r.pair ? r.text : r.sentence);
    if (slot < 0) out.push(next);
    else out[slot] = next;
  }
  return complete(out);
}

export function completeHistory(retrieval, selected, fused, plan, ctx, limit) {
  if (!plan || limit > 16 || retrieval.sqliteStore.schemaVersionMismatch) return selected;
  if (plan.timeline) {
    return topicRows(retrieval.db, plan, ctx, safeText, limit).map((row) => {
      const hit = assistedItem(retrieval, row, ctx.at);
      const { title, text, position, clock, statedAt } = row;
      const start = hit.body.indexOf(text, checkedIngestEnvelope(hit.body).headLen);
      return {
        ...hit,
        title,
        preview: text,
        abstract: text,
        previewRole: "user",
        previewRange: [start, start + text.length],
        previewLines: [1, 1 + (text.match(/\n/gu) || []).length],
        recallHint: {
          ...hit.recallHint,
          via: "topic-history",
          bounded: true,
          position,
          clock,
          statedAt,
          ...(row.basisId ? { basisId: row.basisId } : {}),
        },
      };
    });
  }
  if (plan.brief) {
    const notes = shortRecords(retrieval.db, plan.brief, ctx, safeText);
    if (notes.length) {
      const fixed = selected.filter(x=>x.protected || x.matchedAlias || x.verification_state==="verified" || x.decisionContext);
      const front = notes.map(note=>{
        const hit = assistedItem(retrieval,note,ctx.at);
        hit.recallHint.via = note.short ? "short-statement" : "later-statement";
        const start=note.item.body.indexOf(note.text,checkedIngestEnvelope(note.item.body).headLen);
        return {...hit,preview:note.text,abstract:note.text,previewRole:"user",previewRange:[start,start+note.text.length],previewLines:[1,1+(note.text.match(/\n/gu)||[]).length]};
      });
      const combined=[...fixed,...front,...selected];
      return combined.filter((x,i)=>combined.findIndex(r=>r.id===x.id)===i).slice(0,limit);
    }
    if (plan.briefOnly) return selected;
  }
  if (plan.passageOnly) return selected;
  const pool = pastEvents(retrieval, plan, ctx, fused);
  const boundaries = ends(plan, pool);
  if (boundaries.length) {
    const head = boundaries.map(({ row, via }) => {
      const item = assistedItem(retrieval, row, ctx.at);
      item.recallHint.via = via;
      item.recallHint.bounded = true;
      return item;
    });
    // Only reorder explicit requests for first/last mentions. Keep a
    // manually pinned or verified row even with a small result limit.
    const fixed = selected.filter((x) => x.protected || x.verification_state === "verified" || x.matchedAlias);
    const ordered = [...fixed, ...head, ...selected];
    const unique = ordered.filter((x, i) => ordered.findIndex((y) => x.id === y.id) === i).slice(0, limit);
    return attachReplies(retrieval, unique, plan, pool, ctx, limit);
  }
  if (plan.window) return attachReplies(retrieval, selected, plan, pool, ctx, limit);
  const rank = new Map(fused.map((x, i) => [x.id, i]));
  const byId = new Map(pool.map((row) => [row.item.id, row]));
  const fixed = Math.ceil(limit / 2);
  const result = selected.slice();
  const slot = [];
  for (let i = limit - 1; i >= fixed; i--) {
    const x = result[i];
    if (
      !x ||
      (x.layer === "episodic" &&
        x.role === "assistant" &&
        !x.protected &&
        !x.matchedAlias &&
        x.verification_state !== "verified")
    )
      slot.push(i);
  }
  // If both endpoints of a duration have concrete dates, allow one
  // irrelevant lower hit to give way, even in a user-only conversation.
  if (
    !slot.length &&
    plan.interval &&
    plan.groups.length === 2 &&
    pool.some((r) => r.dated && r.coverage >= 0.6 && !selected.some((x) => x.id === r.item.id))
  ) {
    const spare = result.findLastIndex(
      (x, i) =>
        i >= fixed &&
        x.layer === "episodic" &&
        x.role === "user" &&
        !x.protected &&
        !x.matchedAlias &&
        x.verification_state !== "verified" &&
        !byId.has(x.id)
    );
    if (spare >= 0) slot.push(spare);
  }
  if (!slot.length) return attachReplies(retrieval, selected, plan, pool, ctx, limit);
  const retained = result.filter((x, i) => !slot.includes(i));
  const used = new Set(retained.map((t) => t.id));
  const known = new Set(retained.map((t) => byId.get(t.id)?.text));
  // One project can reuse another project's session id. Ranking should
  // neither join them nor treat anonymous/default conversations as one.
  const contextKey = (x) =>
    x.session_id && x.session_id !== "default" ? JSON.stringify([x.session_id, memoryProject(x)]) : null;
  const sessionIndex = new Map(pool.map((r) => [r.item.id, contextKey(r.item)]));
  // If only a reply represents a session, prefer one concrete personal
  // account from it over a near tie. Never boost questions or create a
  // separate source of corroboration. All candidates already passed scope.
  const withoutUser = new Set(selected.filter((x) => x.role === "assistant" && x.layer === "episodic").map(contextKey));
  withoutUser.delete(null);
  for (const x of selected) if (x.role === "user") withoutUser.delete(contextKey(x));
  const sessions = new Map();
  for (const x of retained) {
    const key = contextKey(x);
    if (!key) continue;
    const session = sessions.get(key) || { hits: 0, topical: 0 };
    session.hits++;
    session.topical = Math.max(session.topical, byId.get(x.id)?.coverage || 0);
    sessions.set(key, session);
  }
  const added = [];
  for (let i = 0; i < Math.min(3, slot.length); i++) {
    let best,
      high = 0;
    const seen = plan.groups.map((_, j) => [...used].filter((id) => byId.get(id)?.score[j] >= 2).length);
    for (const row of pool) {
      if (used.has(row.item.id) || known.has(row.text)) continue;
      const pos = rank.get(row.item.id) ?? 100;
      const key = sessionIndex.get(row.item.id);
      const session = sessions.get(key);
      const near =
        session && !plan.interval && session.topical >= 0.6 && row.terms.length >= 2
          ? 1.35 * Math.min(session.hits, 2)
          : 0;
      const source = !row.asks && row.signal >= 1.5 && withoutUser.has(key) ? 0.4 : 0;
      const score =
        Math.max(...row.score.map((s, j) => s / (1 + 0.45 * seen[j]))) + 0.42 / (1 + pos * 0.1) + near + source;
      if (score > high && Math.max(...row.score) >= 2.25) {
        high = score;
        best = row;
      }
    }
    if (!best) break;
    const { item, text } = best;
    used.add(item.id);
    known.add(text);
    sessions.delete(sessionIndex.get(item.id));
    withoutUser.delete(sessionIndex.get(item.id));
    const original = fused[rank.get(item.id)];
    if (original) added.push(original);
    else added.push(assistedItem(retrieval, best, ctx.at));
  }
  // Spend unused capacity before evicting any existing result. Fill low
  // positions in score order, with no gaps and no increase to the limit.
  const replace = Math.max(0, added.length + result.length - limit);
  for (const [i, x] of added.entries()) {
    if (i < replace) result[slot.pop()] = x;
    else result.push(x);
  }
  return attachReplies(retrieval, result.filter(Boolean), plan, pool, ctx, limit);
}

// Look only at a few matching user anchors. Cross-project FTS ranking never
// gives permission to connect two projects or two anonymous conversations.
function collectReplies(retrieval, plan, pool, ctx) {
  const links = new Map();
  if (!plan.decision || retrieval.sqliteStore.schemaVersionMismatch) return links;
  const { db } = retrieval;
  const cfg = { ...ctx.cfg, intimateGuardEnabled: true };
  const conflict = conflictCheck(db, ctx.at);
  const anchors = pool
    .filter((r) => r.coverage >= 0.5 && r.text.length <= 240)
    .sort((a, b) => b.coverage - a.coverage || b.item.created_at - a.item.created_at)
    .slice(0, 5);
  const quotes = (row) => statement(row, cfg, ctx.at);
  for (const candidate of anchors) {
    const anchor = retrieval.sqliteStore.getNodeById(candidate.item.id);
    if (!anchor || !quotes(anchor) || anchor.body !== candidate.item.body) continue;
    const project = memoryProject(anchor);
    if (ctx.project && ctx.project !== project) continue;
    const context = { at: ctx.at, project, bySession: true, conflict, warn: () => {} };
    const replies = followConversation(db, anchor, cfg, context, quotes).filter(
      (r) => !plan.window || r.created_at <= plan.window.endSec
    );
    if (!replies.length) continue;
    links.set(anchor.id, { anchor, replies });
    if (links.size >= 2) break;
  }
  // Only one named project and an explicit "did I switch?" question may
  // surface a cross-session lead. Never attach generic word similarity in
  // the automatic path. Explicit trace expansion remains available.
  if (
    !links.size &&
    plan.revision &&
    ctx.project &&
    plan.groups.length === 1 &&
    plan.labels[0] &&
    !anchors.some((r) => ["revision", "withdrawal", "rejection", "hold"].includes(decisionSignal(r.text)))
  ) {
    const label = plan.labels[0];
    const direct = anchors
      .filter((r) => ["choice", "preference"].includes(decisionSignal(r.text)) && r.text.toLowerCase().includes(label))
      .sort((a, b) => b.item.created_at - a.item.created_at);
    const prior = direct[0];
    if (prior && direct[1]?.item.created_at === prior.item.created_at) return links;
    if (prior && label.length >= 2 && label.length <= 40) {
      const anchor = retrieval.sqliteStore.getNodeById(prior.item.id);
      const quote = anchor && quotes(anchor);
      if (quote && quote.excerpt === prior.text && memoryProject(anchor) === ctx.project && !conflict(anchor)) {
        const hard = { at: ctx.at, project: ctx.project, conflict, warn: () => {} };
        const filter = { words: [label], matches: (s) => s.toLowerCase().includes(label) };
        const leads = possibleChanges(db, cfg, hard, filter, { ...quote, id: anchor.id, created_at: anchor.created_at });
        if (leads.length === 1 && ["category", "options", "habit"].includes(leads[0].via)) {
          links.set(anchor.id, {
            anchor,
            replies: [{ ...leads[0], anchorId: anchor.id, signal: leads[0].via === "habit" ? "update" : "revision" }],
          });
        }
      }
    }
  }
  return links;
}

function assistedItem(retrieval, row, at) {
  // The pool contains both raw SQLite rows and projected lexical hits.
  // Project only once so tags, project and aliases cannot be discarded.
  const item = row.item;
  const summary = Object.hasOwn(item, "extra_json") ? retrieval.formatNodeSummary(item, at) : item;
  return {
    ...summary,
    body: item.body,
    score: 0,
    termCoverage: 0,
    matchedChannels: ["assist"],
    recallHint: { kind: "history", via: "personal-mention", terms: row.terms, caution: true },
  };
}

// Preserve normal ranking. If the anchor already ranked, add an independently
// checkable citation. Otherwise use a vacant/lower slot for one anchor only.
function attachReplies(retrieval, result, plan, pool, ctx, limit) {
  const links = collectReplies(retrieval, plan, pool, ctx);
  if (!links.size) return result;
  const hits = result.slice();
  let added = false;
  for (const [id, { replies }] of links) {
    let index = hits.findIndex((hit) => hit.id === id);
    if (index < 0) {
      if (plan.window || added) continue;
      index =
        hits.length < limit
          ? hits.length
          : hits.findLastIndex(
              (x, i) =>
                i >= Math.ceil(limit / 2) &&
                x.layer === "episodic" &&
                x.role === "assistant" &&
                !x.protected &&
                !x.matchedAlias &&
                x.verification_state !== "verified"
            );
      // A long series of unrelated "I changed my mind" turns may
      // crowd out the one literal topic. In an explicit single-topic
      // lookup keep the quoted lead AND make room for its source.
      if (
        index < 0 &&
        plan.revision &&
        links.size === 1 &&
        ctx.project &&
        plan.labels?.length === 1 &&
        replies.length === 1 &&
        replies[0].caution &&
        limit >= 4
      ) {
        const used = new Set([replies[0].id, ...(replies[0].basis || []).map((q) => q.id)]);
        const label = plan.labels[0];
        index = hits.findLastIndex(
          (x, i) =>
            i >= Math.ceil(limit / 2) &&
            !used.has(x.id) &&
            x.role === "user" &&
            x.layer === "episodic" &&
            !x.protected &&
            !x.decisionContext &&
            !x.matchedAlias &&
            !x.temporalMatch &&
            x.verification_state !== "verified" &&
            memoryProject(x) === ctx.project &&
            x.termCoverage < 0.5 &&
            !String(x.body || "")
              .toLowerCase()
              .includes(label)
        );
      }
      if (index < 0) continue;
      hits[index] = assistedItem(
        retrieval,
        pool.find((r) => r.item.id === id),
        ctx.at
      );
      added = true;
    }
    hits[index] = {
      ...hits[index],
      decisionContext: {
        replies,
        caution: true,
        notice: "仅为可能相关的后续原话。option 是此前给出的候选，不能据此断定最终选择或执行操作。",
      },
    };
  }
  return hits;
}

function replyPreview(link, exclude, cfg) {
  const last = link.replies.at(-1);
  if (!last || exclude?.has(last.id) || exclude?.has(link.anchor.id)) return;
  const option = last.option;
  if (option && exclude?.has(option.id)) return;
  if (last.basis?.some(item => exclude?.has(item.id))) return;
  const possible = ["category","options","habit"].includes(last.via);
  const title = possible ? "可能相关的改口，需核对话题" : "后续原话，需核对语境";
  const text = `${resolveOwnerLabel(cfg)}「${last.excerpt}」` + (option ? ` · 前文候选${option.ordinal || ""}「${option.excerpt}」` : "");
  if (text.length > 150) return;
  return {
    id: last.id,
    layer: "episodic",
    created_at: last.created_at,
    title,
    abstract: text,
    preview: text,
    score: possible ? 2.55 : 4.5,
    termCoverage: 1,
    historyQuote: true,
  };
}

// The hosts use synchronous lexical retrieval, independently from cg_recall.
// Include at most three compact excerpts for explicit recollection questions.
// Each has its own date and ID. Never use an assistant summary as user text.
// Only an explicit, past-tense account list uses this strict quote-only
// route. Dates, decisions, quoted replies and manual as-of lookups win.
export function accountList(query, cue, history) {
  if (history?.timeline && !cue?.recordWindow) return history;
  if (cue?.recordWindow || history?.decision || history?.brief || history?.first || history?.last) return;
  const list = eventList(query);
  if (list) return { list };
}

export function automaticHistory(engine, plan, hits, { cfg, project = "", excludeIds, limit = 3 } = {}) {
  if (!plan || !engine.retrieval || engine.sqliteStore.schemaVersionMismatch) return hits;
  if (plan.list) return automaticList(engine, plan.list, { cfg, project, excludeIds }, safeText);
  const ctx = { at: Date.now() / 1000, scope: { sql: "", args: [] }, cfg, project };
  if (plan.timeline)
    return topicRows(engine.db, plan, { ...ctx, excludeIds }, safeText, limit).map(({ item, text, statedAt, title }) => ({
      id: item.id,
      session_id: item.session_id,
      layer: "episodic",
      title,
      created_at: statedAt,
      abstract: text,
      preview: text,
      historyQuote: true,
      termCoverage: 1,
      score: 4.4,
    }));
  hits = hits.filter((x) => historyVisible(x, cfg, ctx.at, project));
  if (plan.brief) {
    const notes = shortRecords(engine.db, plan.brief, { ...ctx, excludeIds }, safeText);
    if (notes.length)
      return notes.map(({ item, text, short, statedAt }) => ({
        id: item.id,
        session_id: item.session_id,
        layer: item.layer,
        created_at: statedAt,
        title: short ? "以往的简短原话（以当时表述为准）" : "同一问题的用户原话（请对照日期）",
        abstract: text,
        preview: text,
        historyQuote: true,
        termCoverage: 1,
        score: 3.8,
      }));
    if (plan.briefOnly) return hits;
  }
  const pool = (plan.passageOnly ? [] : pastEvents(engine.retrieval, plan, ctx, hits)).filter(
    (r) => !excludeIds?.has(r.item.id) && r.coverage >= 0.4
  );
  if (!pool.length && !plan.passage) return hits;
  const links = collectReplies(engine.retrieval, plan, pool, ctx);
  const quotes = new Map(),
    seen = new Set();
  for (const link of links.values()) {
    const preview = replyPreview(link, excludeIds, cfg);
    if (preview) {
      quotes.set(preview.id, preview);
      break;
    }
  }
  for (const { row, via } of ends(plan, pool)) {
    const { text, item, coverage } = row;
    if (quotes.size >= 3 || text.length > 156 || /[<>`]/u.test(text)) continue;
    seen.add(text);
    quotes.set(item.id, {
      id: item.id,
      session_id: item.session_id,
      layer: "episodic",
      created_at: item.created_at,
      title: via === "early-mention" ? "较早记录中的用户原话" : "较晚记录中的用户原话",
      abstract: text,
      preview: text,
      historyQuote: true,
      termCoverage: coverage,
      score: 4.4,
    });
  }
  for (let round = 0; pool.length && round < 3 && quotes.size < 3; round++) {
    const i = round % plan.groups.length;
    let chosen,
      best = 0;
    for (const row of pool) {
      const { item, text, score } = row;
      if (quotes.has(item.id) || seen.has(text) || text.length > 156 || /[<>`]/u.test(text)) continue;
      const linked = links.has(item.id);
      const direct = plan.decision && !!decisionSignal(text);
      if (!linked && !direct && (row.asks || (row.signal === 0 && !personal.test(text)))) continue;
      const value = score[i] + (linked ? 4 : direct ? 1 : 0);
      if (score[i] > 0 && value > best) {
        chosen = row;
        best = value;
      }
    }
    if (chosen) {
      const { item, text, coverage } = chosen;
      seen.add(text);
      quotes.set(item.id, {
        id: item.id,
        session_id: item.session_id,
        layer: "episodic",
        created_at: item.created_at,
        title: "当时的用户原话",
        abstract: text,
        preview: text,
        historyQuote: true,
        termCoverage: coverage,
        score: Math.min(4.25, 1.5 + best * 0.55),
      });
    }
  }
  if (!plan.window) automaticAccounts(engine, plan.passage, hits, { ...ctx, excludeIds }, safeText, quotes, seen);
  return quotes.size ? [...quotes.values(), ...hits.filter((x) => !quotes.has(x.id))] : hits;
}

// Only invoked for a personal history query with at least 512 postings.
// An unbounded ORDER BY BM25 across a common term is expensive inside a
// prompt hook. Check both ends plus distinct query terms (including rare
// names between the two ends). Historical ties are ordered by record time.
export function historyPostings(db, query, plan, scope, limit) {
  if (!plan || plan.passageOnly || plan.briefOnly || !db.prepare("SELECT rowid FROM nodes_fts WHERE nodes_fts MATCH ? LIMIT 1 OFFSET 511").get(query)) return;
  const ranges = [
    [query, "ASC", 96],
    [query, "DESC", 192],
  ];
  // Issue separate, small posting reads so a rare word is not hidden by
  // a generic one. Accept only terms from the actual lexical query.
  for (const subject of plan.groups.flat().slice(0, 6)) {
    const original = `"${subject.term.replaceAll('"', '""')}"`;
    const posting = query.includes(subject.fts) ? subject.fts : query.includes(original) ? original : null;
    if (posting && posting !== query) ranges.push([posting, "DESC", 24]);
  }
  const cte = ranges
    .map(
      ([, order, cap], i) => `k${i} AS MATERIALIZED
    (SELECT id,-bm25(nodes_fts) AS score FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rowid ${order} LIMIT ${cap})`
    )
    .join(",");
  const subset = ranges.map((_, i) => `SELECT * FROM k${i}`).join(" UNION ALL ");
  const sql = `WITH ${cte}, all_hits AS (${subset}), wanted AS MATERIALIZED
    (SELECT id,MAX(score) AS best FROM all_hits GROUP BY id)
    SELECT n.*, w.best AS fts_score FROM wanted w CROSS JOIN nodes n ON n.id=w.id
    WHERE n.lifecycle_state='active'${scope.sql}
    ORDER BY fts_score DESC, n.created_at DESC, n.id LIMIT ?`;
  const rows = db.prepare(sql).all(...ranges.map((r) => r[0]), ...scope.args, limit);
  // Sparse scoped data can lie in the middle, so use the normal fallback.
  if (rows.length >= Math.min(limit, 16)) return rows;
}

// Stop / DSH store a combined proposal or two adjacent speaker-labelled
// turns. Read the latest few positions, including hidden barriers. Do not
// skip over a more recent conversation to find a convenient older answer.
export function sessionChoice(engine, cfg, session, project = "", excludeIds, recentIds) {
  if (!session || session === "default" || !engine.sqliteStore || engine.sqliteStore.schemaVersionMismatch) return [];
  if (engine.sqliteStore.ingestInterrupted(session)) return [];
  const { db } = engine,
    at = Date.now() / 1000;
  const steps = db
    .prepare(
      `SELECT id,created_at FROM nodes INDEXED BY idx_nodes_session_time
    WHERE session_id=? AND session_id NOT IN ('', 'default') AND created_at BETWEEN ? AND ?
    ORDER BY created_at DESC, rowid DESC LIMIT 6`
    )
    .all(session, at - 1800, at);
  if (steps.length < 2 || steps[0].created_at === steps[1].created_at) return [];
  const get = db.prepare(`SELECT * FROM nodes WHERE id=? AND ${turnWhere}`);
  const last = get.get(steps[0].id);
  if (
    !last ||
    last.role !== "user" ||
    memoryProject(last) !== project ||
    !safeText(last, cfg, at, project) ||
    excludeIds?.has(last.id) || recentIds?.has(last.id)
  )
    return [];
  const conflict = conflictCheck(db, at);
  if (conflict(last)) return [];
  const ctx = { at, project, conflict, bySession: true };
  const quote = statement(last, cfg, at);
  if (!quote) return [];
  const signal = changeReply(quote.excerpt)?.signal || decisionSignal(quote.excerpt);
  if (
    !signal ||
    !["choice", "revision", "reference", "leaning", "preference", "withdrawal", "hold", "rejection"].includes(signal)
  )
    return [];
  const prior = get.get(steps[1].id);
  if (
    !prior ||
    prior.created_at === steps[2]?.created_at ||
    memoryProject(prior) !== project ||
    excludeIds?.has(prior.id)
  )
    return [];
  const index = prior.role === "assistant" ? 2 : 1;
  if (!steps[index] || steps[index].created_at === steps[index + 1]?.created_at) return [];
  let anchor = get.get(steps[index].id);
  if (!anchor || anchor.role !== "user" || memoryProject(anchor) !== project || excludeIds?.has(anchor.id)) return [];
  const follow = (row) => followConversation(db, row, cfg, ctx, (r) => statement(r, cfg, at));
  let found = follow(anchor).find((r) => r.id === last.id);
  if (!found) return [];
  // An immediate correction can reuse the earlier menu only if the same
  // forward walk first resolves the intervening answer, then this change.
  // Any missing, hidden, tied or excluded turn breaks this wider link.
  let changedOption = false;
  if (!found.option && ["revision", "withdrawal", "hold", "rejection"].includes(signal)) {
    for (let i = index + 1; i <= index + 2 && steps[i]; i++) {
      if (steps[i].created_at === steps[i + 1]?.created_at || excludeIds?.has(steps[i].id)) break;
      const before = get.get(steps[i].id);
      if (!before || memoryProject(before) !== project) break;
      if (before.role === "assistant") continue;
      const [first, second] = follow(before);
      if (first?.option && first.id === anchor.id && second?.id === last.id) {
        changedOption = signal === "revision" && second.option?.id === first.option.id &&
          second.option.ordinal !== first.option.ordinal && recentIds?.has(first.id);
        anchor = before;
        found = second;
      }
      break;
    }
  }
  const preview = replyPreview({ anchor, replies: [found] }, excludeIds, cfg);
  if (!preview) return [];
  // Stop tracks previously injected IDs separately from hard exclusions.
  // A new, fully resolved correction may cite a *different* option once.
  // Never repeat the previous answer or a cooled anchor in that case.
  if (recentIds?.has(anchor.id) || recentIds?.has(prior.id) || recentIds?.has(found.option?.id)) {
    return changedOption ? [preview] : [];
  }
  const snippet = statement(anchor, cfg, at)?.excerpt;
  if (!snippet || snippet.length > 156 || /[<>`]/u.test(snippet)) return [];
  return [
    preview,
    {
      id: anchor.id,
      layer: "episodic",
      created_at: anchor.created_at,
      session_id: session,
      title: "此前用户原话",
      abstract: snippet,
      preview: snippet,
      score: 3.5,
      termCoverage: 1,
      historyQuote: true,
    },
  ];
}
