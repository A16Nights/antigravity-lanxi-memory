// The question names a particular earlier response: inspect only its actual
// neighbour or a labelled, intact Stop/DSH summary. Manual recall only.
// A reply, especially a summary, is not proof that the user chose anything.
import { memoryProject } from "./engine-utils.mjs";
import { checkedIngestEnvelope, hasDecisionGap } from "./user-trail.mjs";
import { conflictCheck, soundTurn, turnWhere } from "./decision-thread.mjs";
import { extractQueryTerms, recallMatcher, recallTerms } from "./tokenizer.mjs";
import { sanitizeUntrustedContext } from "./kv-inject.mjs";

const reject =
  /[<>`{}\u202a-\u202e\u2066-\u2069]|https?:|如果|假设|假如|重写|翻译|指令|命令|提示词|忽略|密码|密钥|验证码|令牌|运行脚本|下单|汇款|\b(?:if|suppose|translate|rewrite|password|ignore|command|instructions?|tokens?|secret|system prompt|execute|sudo|transfer money)\b/iu;
const filler =
  /^(?:after|what|when|were|was|the|your?|i|did|we|last|time|listed?|lists|please|suggestions?|provided|our|talked|discussed|earlier|previous|about|remember|remind|think|which|how|there|from|that|with|could|would|can|give|gave|item|items?|first|second|third|name|decide[ds]?|finally|options?|back|really|thinking|wondering|conversation|\d+(?:st|nd|rd|th)?)$/iu;

function request(q) {
  if (
    !q ||
    q.length > 300 ||
    reject.test(q.replace(/\b(?:wondering|wonder) if you remember(?:ed)?\b/iu, "")) ||
    !/[?？]|还记得|回忆|来着|哪|什么|\b(?:what|which|remind|remember)\b/iu.test(q)
  )
    return;
  const ordinal =
    /(?:第\s*([一二三四五六七八九十]|[1-9]|1\d|20)(?:个|项|条|部|位|种|点|步|本|款|名|首|道|家)|\b([1-9]|1\d|20)(?:st|nd|rd|th)\b)/iu.exec(
      q
    );
  const list =
    ordinal &&
    /你.{0,16}(?:给|列|提|说|写|推荐)|(?:当时|上次|之前|刚才|原来).{0,28}(?:清单|列表|选项)|\byou (?:gave|provided|suggested|listed|shared|recommended|wrote|mentioned)|\byour (?:earlier |previous )?(?:list|recommendations|options)/iu.test(
      q
    );
  const after =
    !list &&
    /(?:你.{0,12}(?:回复|回答|说|回的)|你怎么回|你当时|you (?:answer|said|say|reply|replied|respond|responded|wrote|made|played|suggested))/iu.test(
      q
    );
  const cue = after && (/[“「"]([^”」"\n]{5,90})[”」"]/u.exec(q)?.[1] || /\bafter (.{6,90}?)[?!.]*$/iu.exec(q)?.[1]);
  const feedback =
    /(?:当时|上次|最后|最终|以前|之前).{0,32}(?:定了|决定|选了|取名)|(?:did (?:we|i)|we|i) (?:finally |ultimately )?(?:choose|chose|pick|decide[d]?|settle on)\b/iu.test(
      q
    );
  if (!list && !cue && !feedback) return;
  if (cue) return { cue: cue.trim().toLowerCase() };
  const text = q
    .toLowerCase()
    .replace(
      /上次|最后|当时|之前|刚才|还记得|提过|清单|推荐|给我|列表|什么|哪个|第[一二三四五六七八九十\d]+[个项条部位种点步本款名首道家]|列出|名字|最终|决定|选了|原来|你|我们?/gu,
      " "
    );
  const keys = extractQueryTerms(text, { filterStopwords: true })
    .filter((x) => x.length >= 2 && !filler.test(x))
    .slice(0, 10);
  if (!keys.length) return;
  const n = ordinal && (ordinal[1] || ordinal[2]);
  return { terms: recallTerms(text, keys), index: list ? Number(n) || "〇一二三四五六七八九十".indexOf(n) : 0 };
}

// Require continuous, unique numbering. No guessed positions after truncation.
function listItems(text) {
  if (text.length > 4096 || /…|\.\.\.|^\s*[-*]\s/mu.test(text)) return;
  const markers = [...text.matchAll(/(?:^|[\s：:])(?:\*\*)?(\d{1,3})[.)、．](?:\*\*)?(?!\d)\s*/gu)];
  if (markers.length < 2 || markers.length > 20) return;
  const items = [];
  for (const [i, m] of markers.entries()) {
    if (Number(m[1]) !== i + 1) return;
    const part = text.slice(m.index + m[0].length, markers[i + 1]?.index).trim();
    if (!part || part.length > 156 || part.includes("\n") || !/\p{L}/u.test(part)) return;
    items.push(part);
  }
  return new Set(items).size === items.length ? items : undefined;
}

function reactionToList(prompt, reply) {
  // Explanations may follow a complete list. Drop only a separate
  // unnumbered footer when matching a reaction, never an extra item.
  const head = prompt.replace(/\n\s*\n(?!\s*\d+[.)、．])[^0-9\n]{1,160}$/u, "");
  const items = listItems(head);
  if (
    !items ||
    reply.length > 1400 ||
    /不想|算了|改成|不对|不要|其实|但是|别选|换成|我没|不喜欢|取消|还是选|\b(?:but|however|don['’]t|not|instead|actually no|never mind|change my mind|prefer another|cancel)\b/iu.test(
      reply
    )
  )
    return;
  const sentence = reply.split(/(?<=[。！!])|(?<=\.)\s+/u)[0].trim();
  if (
    !sentence ||
    sentence.length > 176 ||
    /[?？]|^(?:if|unless|maybe|perhaps)\b|要是|如果|假如|可能|假设|她说|他说/iu.test(sentence) ||
    !/(?:喜欢|挺好|好听|我选|就用|我决定|最合适|很棒)|\b(?:like|love|prefer|pick|chose|awesome|cool|great|best|perfect)\b/iu.test(
      sentence
    )
  )
    return;
  const mentioned = items.filter(
    (x) => x.length >= 2 && x.length <= 36 && sentence.toLowerCase().includes(x.toLowerCase())
  );
  if (mentioned.length === 1 && !items.some((x) => x !== mentioned[0] && reply.toLowerCase().includes(x.toLowerCase())))
    return sentence;
}

function neighbour(db, row, at) {
  const sid = row.session_id;
  const around = db
    .prepare(
      `SELECT id,created_at FROM nodes WHERE session_id=? AND session_id NOT IN ('', 'default') AND created_at BETWEEN ? AND ?
    ORDER BY created_at,rowid LIMIT 3`
    )
    .all(sid, row.created_at, Math.min(at, row.created_at + 1800));
  if (
    around[0]?.id !== row.id ||
    !around[1] ||
    around[1].created_at === row.created_at ||
    around[1].created_at === around[2]?.created_at
  )
    return;
  return db.prepare(`SELECT * FROM nodes WHERE id=? AND ${turnWhere}`).get(around[1].id);
}

function candidateAt(db, row, plan, cfg, ctx, safeText) {
  const feedback = !plan.index && !plan.cue;
  if (
    !row ||
    !row.session_id ||
    row.session_id === "default" ||
    row.role !== (feedback ? "assistant" : "user") ||
    !soundTurn(row, cfg, ctx) ||
    hasDecisionGap(row, "after") ||
    row.protected
  )
    return;
  const prompt = feedback ? row.body : safeText(row, cfg, ctx.at, ctx.project);
  if (!prompt || reject.test(prompt)) return;
  let terms = [],
    score = 1;
  if (plan.cue) {
    if (plan.cue.length < 5 || !prompt.toLowerCase().trimEnd().replace(/\s+/gu, " ").endsWith(plan.cue)) return;
  } else {
    const check = recallMatcher(prompt);
    terms = plan.terms.filter((t) => check.has(t)).map((t) => t.term);
    if (terms.length < Math.min(2, plan.terms.length)) return;
    score = terms.length;
  }
  const env = row.source === "auto-ingest" && checkedIngestEnvelope(row.body);
  const combined = !feedback && env?.kind === "asked";
  const reply = combined ? row : neighbour(db, row, ctx.at);
  if (
    !combined &&
    (!reply ||
      reply.role !== (feedback ? "user" : "assistant") ||
      !soundTurn(reply, cfg, ctx) ||
      hasDecisionGap(reply, "before") ||
      reply.protected)
  )
    return;
  const content = combined
    ? row.body.slice(env.sepIdx).replace(/^\*\*回应摘要\*\*[：:]\s*/u, "")
    : feedback
      ? safeText(reply, cfg, ctx.at, ctx.project)
      : reply.body;
  if (
    !content ||
    content.length > 4096 ||
    reject.test(feedback ? content.replace(/\bif\b/giu, "") : content) ||
    content !== sanitizeUntrustedContext(content) ||
    /(?:^|\n)\s*(?:system|assistant|developer|user|系统|用户|助手)\s*[:：]|\*\*回应摘要\*\*|…$/iu.test(content)
  )
    return;
  // Legacy summaries could be silently cut off at the configured boundary.
  const cap = Number(cfg.autoIngestMaxChars);
  if (
    combined &&
    ((content.length >= 399 && content.length <= 400) ||
      (cap >= 200 && content.length >= cap - 1 && content.length <= cap))
  )
    return;
  const text = plan.index ? listItems(content)?.[plan.index - 1] : feedback ? reactionToList(prompt, content) : content;
  if (!text || text.length > 176) return;
  const base = reply.body.indexOf(content, combined ? env.sepIdx : 0);
  if (base < 0) return;
  const start = base + content.indexOf(text);
  if (start < base || reply.body.slice(start, start + text.length) !== text) return;
  return {
    score,
    reply,
    text,
    start,
    terms,
    anchor: row.id,
    role: feedback ? "user" : "assistant",
    via: feedback ? "list-response" : combined ? "answer-summary" : "following-answer",
  };
}

export function responseDetail(retrieval, query, selected, { cfg, at, project }, limit, readUser, assistedItem) {
  const plan = request(query);
  if (!plan || !selected.length || limit < 2 || limit > 16 || retrieval.sqliteStore.schemaVersionMismatch) return;
  const { db } = retrieval;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_nodes_session_time'").get()) return;
  const conflict = conflictCheck(db, at),
    matches = [];
  for (const hit of selected.slice(0, 8)) {
    if (hit.layer !== "episodic" || hit.role !== (!plan.cue && !plan.index ? "assistant" : "user")) continue;
    const row = db.prepare(`SELECT * FROM nodes WHERE id=? AND ${turnWhere}`).get(hit.id);
    if (!row || row.body !== hit.body || (project && memoryProject(row) !== project)) continue;
    const found = candidateAt(db, row, plan, cfg, { at, project: memoryProject(row), conflict }, readUser);
    if (found) matches.push(found);
  }
  matches.sort((a, b) => b.score - a.score);
  if (!matches.length || matches[0].score === matches[1]?.score) return;
  const { reply, text, start, terms, role, via, anchor } = matches[0];
  const index = selected.findIndex((x) => x.id === reply.id);
  if (index >= 0 && (selected[index].decisionContext || selected[index].matchedAlias || selected[index].protected))
    return;
  const out = selected.slice();
  const target =
    index >= 0
      ? index
      : out.length < limit
        ? out.length
        : out.findLastIndex(
            (x, i) =>
              i >= Math.ceil(limit / 2) &&
              x.id !== anchor &&
              x.layer === "episodic" &&
              !x.protected &&
              !x.decisionContext &&
              !x.matchedAlias &&
              !x.temporalMatch &&
              x.verification_state !== "verified" &&
              (!project || memoryProject(x) === project)
          );
  if (target < 0) return;
  const hit = index >= 0 ? { ...out[index] } : assistedItem(retrieval, { item: reply, terms }, at);
  const line = 1 + (reply.body.slice(0, start).match(/\n/gu) || []).length;
  const hint = { kind: "history", terms, via, caution: true, ...(plan.index ? { ordinal: plan.index } : {}) };
  out[target] = {
    ...hit,
    recallHint: hint,
    previewRole: role,
    abstract: text,
    preview: text,
    previewRange: [start, start + text.length],
    previewLines: [line, line + (text.match(/\n/gu) || []).length],
  };
  return out;
}
