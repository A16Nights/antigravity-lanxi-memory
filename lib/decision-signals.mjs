import { shortReference, acceptsProposal } from "./decision-reference.mjs";

// Surface cues, not a parser. Never infer an option's value, owner or duration.
// A memory write is much harder to undo than a missed hint, so disallow
// automatic replacement even if only part of the note is speculative.
function either(...patterns) {
  return new RegExp(patterns.map(pattern => pattern.source).join("|"), "iu");
}

const unclear = either(
  /[?？]|(?:吗|么|呢)[。！\s]*$|(?:如果|假如|假设|要是|一旦|除非|可能|也许|或许|是否|能否|可否|要不要|能不能|要不|可不可以|可以考虑|考虑|比如|例如|示例|举例|举个例|据说|有人说|建议|提议|备选|候选|打算|计划|拟将|预计|待定|待确认|不确定|尚未|未决定|没决定|想过|想要?试|试试看|以后再|等.*再)/u,
  /\b(?:if|unless|perhaps|possibly|maybe|might|may|could|would|should|consider(?:ing)?|recommend(?:ed|ing)?|suggest(?:ed|ing)?|propos(?:e|al|ed)|plan(?:ning)? to|hypothetical|example|suppose|what about|not sure|thinking of|undecided)\b/u,
);
const quoted = either(
  /[‘“”「」『』"\x60]|(?:^|\s)>|(?:他|她|它|他们|别人|朋友|同事|客户|同学|同伴|经理|主管|大家|老板|助手|家人|妈妈|爸爸|室友|对方)(?:刚才|已经|昨天|现在|之前|最终)?(?:(?:都)?说|想|要|让|喜欢|选|决定|建议|推荐|改|的)/u,
  /(?:帮|替|给)(?:他|她|别人|朋友|同事|家人|客户|妈妈|爸爸)/u,
  /\b(?:he|she|they|someone else|my (?:friend|wife|partner|boss|client|mother|father|brother|sister|husband|manager|teammate|colleague)|on behalf of|assistant|quoted?|said|says)\b/u,
);
const provisional = either(
  /暂时?|临时|这次|本次|仅限|只限|先用|先选|先改|试用|今天|明天|下周|下个月|即将|到时|等到|将会|准备|想(?:把.{1,16})?(?:改[成用为]|换成)|待验证|还没定|回头再/u,
  /\b(?:temporary|temporarily|for now|for today|(?<!as of )today|just this once|this time|tomorrow|next (?:week|month)|trial|tentatively|will switch|going to switch|not yet)\b/u,
);
const negated = either(
  /(?:不要|没(?:有)?|不(?!再(?:使用|采用))(?:是|再|能|要|会|想|应|准|该|需|得|打算|决定)?|禁止|未曾?|无需|别|避免|从未|拒绝|不能|还没|曾经|当时|曾想|据说|反对).{0,10}(?:改|切换|替换|取代|迁移|换成|弃用|废弃|升级|推翻|不再|选择|决定|选用|使用|采用)/u,
  /\b(?:not|never|no need to|do not|don['’]t|haven['’]t|didn['’]t|hasn['’]t|wasn['’]t|was going to|used to|previously|formerly)\b/u,
);

export function uncertainReplacement(text) {
  return retract.test(text) || /(?:否决|驳回|撤回|撤销|勿|并非|而非|取消|不变|沿用|照常|不应|不再提|辟谣|传闻|传言|商量|讨论|评估|权衡|对比|比较|了解|优缺点|怎么|怎样|如何|演示|样例|引用|疑问|猜测|不同意|禁止|预计|意向|实验性|仅在|仅对)|\b(?:discuss(?:ion|ed|ing)?|rumou?red|against|veto(?:ed)?|denied|declined|rejected|rolled back|explore|evaluate|considered|cancel(?:led|ed)?|hypothetically|demonstration|sample|allegedly|reportedly)\b/iu.test(text) ||
    task.test(text) || historical.test(text) || unclear.test(text) || quoted.test(text) || provisional.test(text) || negated.test(text) ||
    /(?:不改|照旧|未改|维持原|保持原|仍然使用|不要换|拒绝|不建议|先不|无需|暂缓|明年|下月|将于|若|可以改|可改|拟改|试改)|\b(?:without|instead of switching|keep using|unchanged|declined|future|planned|pending)\b/iu.test(text);
}

// Avoid attributing a reported decision, rewriting request, or retrospective
// mention to the user as a new choice.
const task = either(
  /(?:教我|告诉我|请问|我该不该|(?:你|您)(?:能|觉得|认为)|我没(?:有)?说)/u,
  /\b(?:do i|how (?:can|do|would) i|i want you to|can you help me)\b|(?:帮|替|给)我(?:挑|选|写|翻译|改写)|(?:请|麻烦)?(?:把|将)(?:这段|下面|这行|这页|这句|以下|这份)/u,
  /(?:翻译|改写|转述|原话|仿写|示范|引述)|(?:我选|我用|我要).{0,8}(?:哪[个一款种]|什么|怎么)|不是我|我要(?:看|问|了解|知道|确认|求)|我选(?:择)?(?:困难|不了|错了)/u,
  /(?:疑问|例)句/u,
  /\b(?:translate|rewrite|rephrase|paraphrase|tell me|which one i|what i (?:chose|picked)|help me (?:pick|choose))\b/u,
);
const historical = either(
  /(?<!把)(?:上次|以前|当时|曾经|之前|昨天|记得|原来|最初)(?:我|我们)?(?:改|换|选|决定|用|喜欢|订|爱)|我选过|我用过/u,
  /\b(?:yesterday|previously|initially|at first|once|last (?:week|time|month)) i\b/u,
);
const retract = either(
  /我收回|撤回|撤销|作废|放弃(?:改|换|迁移|切换)|取消(?:改|切换|迁移)|取消(?:之前|刚才|上次|原来|订单|预订|决定|选择|方案|了|吧|[。，！]|$)|不算(?:了|数)|算了.{0,4}不(?:买|要|选|订|用)/u,
  /\b(?:cancel(?:led)? (?:it|that|my|the)|scratch that|take (?:it|that) back|retract|disregard (?:my|the) (?:last|previous)|forget (?:my|the) (?:previous|last))\b/u,
);
const pause = either(
  /^(?:别|不)(?:改|换)了[。！!.\s]*$|先别|先不(?:选|买|定|要|订|下单|改|做|用)|暂缓|搁置|等.{1,18}再决定|还没(?:有)?(?:做决定|决定|想好|选好|定)|没(?:有)?决定/u,
  /再考虑|再想想|以后再说|待定|别急着/u,
  /\b(?:hold off|put .* on hold|postpone|haven['’]t decided|not decided|wait for now|undecided|let me think)\b/u,
);
const revise = either(
  /改(?:了)?主意|改变(?:了)?主意|反悔了|想法变了|还是换[个一]|重新决定|改成|改为|改用|改选|改回|改买|改订|换成|换回|换用|重新选|更正|纠正一下|(?:不要|不选|不用).{1,35}[，,](?:现在|还是|就|我)*(?:用|选)/u,
  /\b(?:changed my mind|had a change of heart|on second thought|i (?:now |finally )?(?:opted|went) for .{1,50} instead|change (?:it|that|my order) to|switch(?:ed)? (?:back )?to|go back to|instead,? i|(?:i['’]ll|let['’]s) (?:take|go with|use) .{1,50} instead|correction(?=:))\b/u,
);
const update = either(
  /(?:有变动|情况变了|现在变成|已(?:经)?(?:换了|转到|迁到|搬到|搬去)|现已|更新一下|从现在起|最新安排|新规定)/u,
  /\b(?:things (?:have )?changed|(?:has|have) (?:now )?changed|(?:just|now|recently) (?:moved|started|joined|became|switched)|as of (?:now|today)|i (?:moved|relocated) to|no longer (?:work|live)|quick correction)\b/u,
);
// The activity sometimes separates the speaker and the choice verb.
const routineSubject = /^(?:我|我们)(?:每天|平时|早上|晚上)?(?:上下班|上班|通勤|早[餐饭]|午[餐饭]|晚[餐饭]|锻炼|运动)(?:时|一般|通常|都)?(喜欢|偏好|偏爱|选择?|用)(?:[^\s，、。！？?]{1,15})[。！!]?$/u;
const choose = either(
  /(?:就|确定|决定|最终|最后|还是|重新|先)(?:选择?|挑|定|采用|用|买|要|订|按)|我(?:选择?|挑|采用|决定(?!不)|定下|订下|买定|要(?:这|那|第))|(?:以后|今后|往后)(?:都|默认|统一)(?:用|采用|选)/u,
  /决定了|拍板|定下来|定了|按.{1,20}(?:来|执行|办)/u,
  /^(?:选择?|用|采用|买|订|定)(?:第|[A-Z0-9]|方案)/u,
  /\b(?:i (?:choose|chose|pick|picked|decided (?:on|to)|settled on|want to go with)|i['’]ve (?:chosen|decided|picked|settled on)|i['’]ll (?:take|go with|pick|use|choose|stick with)|let['’]s (?:do|go with|use|take|pick|choose)|my (?:choice|pick|decision) is|i will (?:choose|use|go with|take))\b/u,
);
const reject = either(
  /不要了|不要再|不再(?:用|选|买|考虑|使用|采用|喜欢)|拒绝(?:使用|采用|选择)|不要(?:这个|那个|方案|第)|不选|别用|不用了|不买了/u,
  /\b(?:i (?:no longer (?:want|use|like|prefer)|don['’]t want|won['’]t use)|no more|please avoid)\b/u,
);
const like = either(
  /我(?:现在|更|最|一直|还是|比较)?(?:喜欢|偏好|偏爱|倾向于|更想要)/u,
  /\bi (?:still |now |really |generally )?(?:prefer|love|like)\b/u,
  /\bi['’]m (?:really )?into\b/u,
);
// Approval and comparative fit can point back to an option, but do not
// establish a commitment. Keep them out of automatic supersession.
const leaning = either(
  /\b(?:i['’]ll|let['’]s) go for\b|\b(?:i['’]m|i am) (?:more )?(?:inclined|partial) (?:to|towards?)\b/u,
  /\b(?:sound(?:s)? (?:intriguing|(?:more|most) (?:interesting|appealing|exciting|fun|promising)|like (?:a|an) (?:fun|great|ideal|perfect|exciting) (?:choice|option|activity|fit|idea))|(?:would be|seems?|is) (?:like )?(?:a (?:safer|great|good) (?:choice|option|match|fit)|the (?:most (?:effective|helpful|accessible|engaging|enjoyable|comfortable|sensible)|way to go)))\b/u,
  /(?:第[一二三四五六1-6][项个款种套]|前者|后者|这个|那个|方案[A-F])(?:对我来说)?(?:好像|感觉|看着|听着|似乎)?(?:比较|最|更|挺)?(?:合适|适合我|合我的心意|合心意|靠谱|合我胃口|好一点|不错|可以|好些)(?:了|啊|吧)?[。！!.\s]*$/u,
  /\b(?:i (?:think|feel|find)|for me|(?:the |this |that )?(?:first|second|third|fourth|latter|former|option|choice|version|plan)\b).{0,90}\b(?:(?:appeals? to|suit(?:s)?|fits?|works? (?:best |better |well )?for|appealing to|attractive to|resonates? with|stands? out to) me|(?:the )?(?:most|more|very|really|especially|particularly) (?:appealing|attractive|interesting|exciting|practical|enticing|promising|intriguing)|(?:the |my )?(?:best|right|better|perfect|ideal) (?:approach|match|fit|solution|pick|bet|move|path|route|option|choice)|my favou?rite)\b/u,
  /\b(?:i would (?:prefer|rather|like to (?:go with|pick|choose|take|try))|i['’]d (?:like to go with|pick|choose)|i['’]m (?:going with|drawn to|most interested in)|i think .{1,60} (?:would (?:work|suit|fit)|sounds? like (?:a|the) .{1,15} fit))\b/u,
  /(?:听起来|看起来|我觉得|我看|我感觉|比较|好像).{0,48}(?:不错|更好|挺好|合适|适合我|靠谱|可行|最合心意)|(?:我)?(?:偏向于?|更想选|倾向选)/u,
  /\b(?:i['’]d (?:prefer|rather|go with|like to (?:try|choose|take))|i(?:['’]m| am) leaning (?:towards?|to)|sounds? (?:pretty |really )?(?:good|great|nice|amazing|ideal|perfect|appealing|best|interesting|fantastic|excellent|fun|like (?:a (?:good|great|better|lot of fun)|the (?:best|right|better)))|(?:seems?|looks?|would be|would work|is|works?) (?:like |to be )?(?:a |the |my )?(?:best|better|ideal|perfect|right|most (?:effective|suitable|appealing|practical|comfortable)|good fit|great fit)(?: (?:choice|fit|option|one|solution|for me|way to go)|(?=[.,!]|$))|(?:is |seems like )the way to go for me)\b/u,
);
// Anaphoric feedback needs the original proposal. Never interpret a bare
// "yes", "thanks" or "ok" as a choice or as permission to act.
// A first-person commitment can still point to an unnamed object.
// The proposal parser, not this signal, determines whether it is identifiable.
const commits = /^(?:(?:yes|yeah|okay|ok|sure|well|great|perfect|then)[.! ,]+)?i(?:['’]ll| will) (?:go with|choose|pick) (?:this|that)(?: one)?[.!]?$/iu;
const feedback = either(
  /^(?:(?:嗯+|好[的啊]?|行|可以|那|对)[，,。.!\s]*)?(?:就(?:这个|那个|这样|按这个|要这个|选这个|定这个|这么办|这么定)|这个(?:可以|不错|挺好|好|行|合适)|这样(?:可以|挺好|就行)|按你说的(?:来|办)|没错就是它)(?:吧|了)?(?:[，,。！!\s]|$)/u,
  /^(?:(?:yes|yeah|okay|ok|sure|well|great|perfect)[.! ,]+)?(?:that(?: one)?(?:['’]s| is| will be| would be| seems| sounds| looks)? (?:a (?:good|great) (?:choice|fit)|really |pretty |very |just )?(?:fine|perfect|good|right|correct|great|nice|ideal|okay|ok|excellent|what i (?:need|want)|the one)|(?:that|it|this)(?: one)? (?:will )?(?:work(?:s)?|do(?:es)?)(?: (?:well |fine )?for me)?|(?:let['’]s (?:go with|take)|i['’]ll (?:take|have|try)) (?:this|that|it)(?: one)?|(?:yes[ ,]+)?(?:that|this) one|please (?:book|reserve) (?:it|that|this))(?=[!.,]|\s*$)/u,
);
const reference = either(
  /^(?:就按原计划|维持原样|还是之前的(?:版本|方案)|照原样来)(?:吧)?[。！!.]?$/u,
  /^(?:use (?:this|that) one|let['’]s (?:keep|stick with) the original(?: plan| choice| version)?)[.!]?$/u,
  /^(?:那就|选|就选|还是|要)?(?:第[一二三四五六七八九十1-9]个?|[A-D]|前者|后者|这个|那个|老样子|照旧)(?:吧|了)?[。！!.]?$/u,
  /^(?:the )?(?:first|second|third|fourth|latter|former)(?: one| option)?(?: please)?[.!]?$/u,
);

// A refusal of a change differs from an affirmative change following a refusal.
// An explicit correction after the comma can override the refused alternative.
const corrected = /[，,]\s*(?:(?:现在|还是|就|我)+\s*)?(?:改[用成为选回买订]|换[成为回用]|(?:please\s+)?switch (?:back )?to\b)/iu;
const noWithdrawal = /(?:不|没|别|禁止|勿|无需|拒绝).{0,9}(?:撤[回销]|取消|收回|作废|放弃)|\b(?:not|don['’]t|never|won['’]t|didn['’]t)\b.{0,20}\b(?:cancel|retract|disregard|take (?:it|that) back)\b/iu;
const undo = /(?:撤[回销]|取消|放弃|我收回).{0,14}(?:改|换|迁移|切换)|\bchanged my mind,\s*(?:please )?(?:don['’]t|do not) do it\b/iu;

// A quoted title or a later explanation about other options is not
// an attributed statement. Allow only a low-confidence first-person lead,
// never a new commitment or a change inferred from someone else's words.
function personalLead(text) {
  const first = text.split(/(?<=[。！？!?])|(?<=\.)\s+|[\n；;]/u)[0];
  if (
    /[?？]|(?:翻译|引用|转述|示例|据说|别人|朋友|助手)|\b(?:quote|said|wrote|reply|replied|told|says|translated?|rewrite|instead of|not|never|example|might|if|unless|maybe|would you|pretend|but)\b/iu.test(
      text
    ) ||
    /(?:不选|没选|还是算了|撤回|算了)|\b(?:scratch that|never mind|cancel|changed my mind|retract|kidding)\b/iu.test(text)
  )
    return;
  const plain = first.replace(/"([\p{L}\p{N} &.'’,-]{1,64})"|“([\p{L}\p{N} &.'’,-]{1,64})”/gu, " title ");
  if (quoted.test(plain) || task.test(plain) || historical.test(plain) || negated.test(plain)) return;
  if (
    /^(?:i think )?(?:i['’]ll (?:take|go with|go for|pick|choose)|let['’]s (?:go with|choose|go for)|i (?:choose|prefer|pick))\s+\S/iu.test(
      plain
    ) ||
    (/^(?:i think |the |option )/iu.test(plain) && leaning.test(plain))
  )
    return "leaning";
}

export function decisionSignal(text) {
  const s = text.trim();
  if (!s || s.length > 640 || (/[?？]\s*$/.test(s) && !/[.。！!]/.test(s))) return null;
  if (quoted.test(s)) return personalLead(s) || null;
  // A following request for help need not erase a completed statement.
  const clauses = s
    .split(/(?<=[。！？!?])|(?<=\.)\s+|[\n；;]/u)
    .map((x) => x.trim())
    .filter(Boolean);
  let last = null;
  for (const part of clauses) {
    if (
      task.test(part) ||
      historical.test(part) ||
      /[?？]|(?:如果|假如|假设|要是|可能|是否|能不能|能否|据说|举例|建议)|\b(?:if|unless|maybe|might|example)\b/iu.test(
        part
      )
    )
      continue;
    let mark = null;
    if (pause.test(part)) mark = "hold";
    else if (noWithdrawal.test(part)) continue;
    else if (routineSubject.test(part) && !unclear.test(part) && !negated.test(part)) {
      mark = /喜欢|偏好|偏爱/u.test(part) ? "preference" : "choice";
    }
    else if (commits.test(part)) {
      // A later explicit cancellation defeats this otherwise unambiguous
      // pronoun. A neutral follow-up request doesn't supply the missing noun.
      if (/\b(?:actually[,\s]+no|on second thought[,\s]+no|never\s*mind|forget it|scratch that|cancel (?:that|it)|just kidding|just joking|not really)\b/iu.test(s)) continue;
      if (!unclear.test(s) && !negated.test(s)) mark = "choice";
    }
    else if (
      feedback.test(part) &&
      !/不行|但是|不过|不合适|不能|不接受|不要|别改|不改|不选|撤销|撤回|取消|\b(?:but|except|not|won['’]t|doesn['’]t|too (?:big|small|expensive))\b/iu.test(
        part
      )
    )
      mark = "reference";
    else if (
      leaning.test(part) &&
      !choose.test(part) &&
      !revise.test(part) &&
      !/\b(?:not|never|he|she|they|you|their|suggest|might|maybe|example|suppose|no longer|neither|unless|except|but|isn['’]t|doesn['’]t|wouldn['’]t|don['’]t|didn['’]t)\b|不(?:怎么|够|是很)?(?:适合|合适|好|可行|靠谱)|不太|并不|不是|但是|不过|示例|或许|也许|推荐|你觉得|据说/iu.test(
        part
      )
    )
      mark = "leaning";
    else if (reference.test(part) || shortReference(part) || acceptsProposal(part)) mark = "reference";
    else if (/^never mind[.!]?$/iu.test(part)) mark = "withdrawal";
    else if (unclear.test(part)) continue;
    else if (corrected.test(part)) mark = "revision";
    else if (undo.test(part)) mark = "withdrawal";
    else if (negated.test(part)) {
      if (!reject.test(part)) continue;
      mark = "rejection";
    } else if (revise.test(part)) mark = "revision";
    else if (update.test(part)) mark = "update";
    else if (retract.test(part)) mark = "withdrawal";
    else if (reject.test(part)) mark = "rejection";
    else if (choose.test(part)) mark = "choice";
    else if (like.test(part)) mark = "preference";
    if (mark && mark !== "hold" && provisional.test(part)) mark = "tentative";
    if ((mark === "leaning" || mark === "reference") && last) continue;
    if (
      mark &&
      !(["revision", "update"].includes(last) && ["choice", "preference", "reference", "leaning"].includes(mark))
    )
      last = mark;
  }
  return last;
}
