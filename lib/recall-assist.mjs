// Local, bounded query expansion for explicit recall. Expanded terms do not
// create additional graph or embedding requests. Short menu labels are
// stripped of recognized accelerators before the normal lexical search.
import { concepts, relatedTerms, equivalents } from "./recall-lexicon.mjs";
import { extractQueryTerms, recallMatcher } from "./tokenizer.mjs";
import { hasCoverageIntent, speakerIntent } from "./retrieval-enhancements.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { isSessionQuarantined } from "./pollution-guard.mjs";
import { memoryProject } from "./engine-utils.mjs";

// Separate intent, attribution and wording. A recommendation can be
// implicit ("what should I cook?") or about somebody else.
const REQUESTS = [
  /\b(?:what|which) (?:are|would be) some (?:[a-z-]+ ){0,3}(?:ways|options|activities|places|products|courses|exercises|things)\b/,
  /\b(?:how (?:can|could|should) i (?:choose|find|improve|prepare|manage|ensure|stay)|i(?:'m| am) (?:in need of|considering|shopping for))\b/,
  /我(?:打算|需要|想要|准备).{1,24}(?:怎么选|怎么挑|哪[些个款种家]|好用吗|合适吗)|我.{0,8}(?:不吃|少吃|不能喝|听不了|受不了|不耐受)/,
  // Deliberation and first-person troubleshooting use past experience as
  // context. A question asking about somebody else's setup is excluded below.
  /\bi(?:'m| am) (?:trying to decide|debating|unsure|not sure) (?:whether|if|which)\b|\b(?:is|would) it (?:be )?worth\b.{0,45}\b(?:my|me)\b/,
  /\b(?:would (?:it|that) be|is it|it (?:would|might|could) be) (?:a (?:good|bad) idea|worth(?:while)?|wise|better)\b.{0,70}\b(?:my|me|i)\b/,
  /\b(?:i(?:'ve| have)? (?:just |recently )?(?:noticed|found)|my)\b.{0,90}\b(?:my|seems?|keeps?|getting)\b.{0,90}\b(?:why|reason|cause|explain|what (?:could|might|would))\b/,
  /(?:我的?.{1,16}(?:最近|突然|好像|变得|变慢|变快|总是|老是)|我(?:发现|注意到)).{0,56}(?:为什么|原因|怎么回事|怎么解决|怎么办)|(?:我在考虑|我想).{1,28}(?:合适吗|值得吗|好不好)/,
  /\b(?:what|where|which|how|any|that)\b.{0,100}\b(?:for me|i (?:can|could|should|might|would)|my (?:current|new|next|upcoming|own))\b/,
  /\b(?:what|which) (?:are|is) (?:some |a |the )?(?:good|great|best|top|fun|interesting|effective|useful|highly recommended|must-try|popular|affordable|suitable|new)\b/,
  /\b(?:do you (?:know|have) any|i(?:'d| would) like to (?:find|buy|try|choose)|help me (?:plan|shop|prepare)|what about my)\b/,
  /有什么(?:适合|好|值得|不错|比较)|我(?:适合|可以试|能试|想买|想挑|想找)|有什么.+(?:适合|好用)/,
  /\b(?:recommend(?:ations?)?|suggest(?:ions?)?|any (?:\w+ ){0,2}(?:tips|advice|ideas)|(?:tips|advice|ideas) (?:for|on|about))\b/,
  /\b(?:should i|(?:could|would|can) i (?:try|buy|use|visit|wear|eat|watch|read|choose|pick|go|order|do|serve|cook|get|make))\b/,
  /\b(?:would (?:suit|fit) me|help me (?:find|pick|choose|select|decide)|i(?:'m| am) (?:looking for|interested in)|do you think .{0,24}\bmy)\b/,
  /\b(?:my (?:favou?rites?|preferences?|taste|diet|style|interests?)|my\b.{0,48}\b(?:allergies|preferences?|habits?|taste|favou?rites?))\b/,
  /\b(?:what|which|do|did|would).{0,48}\bi (?:usually |normally |might )?(?:like|prefer|enjoy|avoid|love|dislike|hate)\b/,
  /\b(?:what|which).{0,48}\b(?:am i (?:allergic|sensitive|intolerant)|(?:good|best|suitable) .{0,24}for me)\b/,
  // Routine, ownership or constraints can be the subject even without "prefer".
  /\b(?:what|which|when|how|where)\b.{0,48}\b(?:do i (?:usually |normally |typically |generally |always |regularly )?(?:use|take|order|wear|watch|play|choose|listen to|look for|drink|read|go|eat)|(?:do i|i) .{0,30}regularly|matters? to me|my (?:preferred|usual|requirements?|priority|priorities))\b/,
  /我(?:平时|平常|一般|通常|日常|经常|常常|每[天周月]|现在).{0,15}(?:什么|哪|怎么|如何|几|多[大小少])|我.{0,14}(?:看重|在意|要求|讲究|首选|常看|常听|常喝|常玩|爱听|爱看|爱喝|爱读)/,
  /推荐|建议我|给我.{0,8}(?:选|挑|找|建议)|适合我|我该|按我|符合我|^(?:个人)?(?:偏好|喜好|口味|忌口)/,
  /我.{0,16}(?:偏好|喜欢|优先|喜好|爱好|习惯|最爱|钟爱|口味|爱吃|过敏|忌口|常用|讨厌)|我(?:平时|一般|通常|更|不太)(?:爱|选|用|吃|喝)/,
];
function requestOnly(clause) {
  const s = clause.trim().replace(/[?？。.!！]+$/, "").toLowerCase();
  if (/^(?:what (?:could|might|would) (?:explain|cause) (?:this|that|it)|(?:any idea )?why (?:is|was) (?:this|that)|what (?:should|can) i (?:do|try)|怎么回事|为什么(?:呢)?|什么原因|怎么办)$/.test(s)) return true;
  // A hesitant tail with no object does not introduce a second subject.
  if (/^(?:(?:but|and) )?(?:i(?:'m| am) )?(?:not sure|unsure|undecided|can(?:not|'t) decide)(?: (?:what|which)(?: one| ones)? to (?:pick|choose|use|buy|get|try|do))?[.!? ]*(?:any (?:tips|suggestions|recommendations|ideas|advice))?$/.test(s) ||
      /^(?:但(?:是)?|不过)?(?:我)?(?:还)?(?:没想好|不确定|不知道|拿不准)(?:该|要)?(?:怎么选|选哪(?:个|款|种|家)|买哪个)?(?:有(?:什么)?建议吗)?$/.test(s)) return true;
  return /^(?:请|那)?(?:(?:按|按照|根据|结合|考虑到)?我的?(?:口味|习惯|偏好|喜好|忌口)|(?:你|您)?(?:有|还有|有没有)?(?:什么|哪些)?(?:好的?)?(?:推荐|建议)(?:吗|呢)?|帮我选一下)$/.test(s) ||
    /^(?:(?:do you have |have you got )?any (?:tips|advice|recommendations|suggestions|ideas)(?: for me)?|(?:what|which) (?:would|do|could) you (?:suggest|recommend)(?: for me)?|(?:based on|given) my (?:preferences|taste|interests))$/.test(s);
}
// Looking up a previous answer should keep the original ordering. Do not
// confuse "your recommendations" with "recommend something based on my past tastes".
const RECAP = [
  /\b(?:remind me|repeat|recap|revisit|refresh my memory|you (?:had |previously )?(?:shared|gave|listed|mentioned|suggested|recommended))\b/,
  /\b(?:from your|of your|the assistant's|those|previous|earlier|prior|past|last)\b[^.!?,]{0,56}\b(?:recommendations?|suggestions?|advice|tips|picks)\b/,
  /(?:^|\b(?:what|which|where|when|who|how)\b[^.!?]{0,45} )\b(?:was|were|did|had)\b[^.!?]{0,90}\b(?:recommend(?:ed|ations?)?|suggest(?:ed|ions?)?|advice|tips)\b/,
  /回顾|复述|重复一下|找回|你.{0,10}(?:为我|给我)(?:的.{0,10}(?:推荐|建议)|.{0,6}(?:推荐[过的了]|建议[过的了]|提过))|(?:上次|上回|当时|曾经|之前|以前).{0,8}(?:推荐的|推荐清单|给我的建议)/,
];
const SINGLE_TOPICS = { 茶: "茶叶", 书: "图书", 车: "汽车", 鞋: "鞋子", 菜: "食谱" };
// “给我爸” has a first-person pronoun but a different beneficiary.
// Apply the same boundary to requests and to notes about another person.
const RELATION = /(?:爸妈|父母|家人|爸爸?|妈妈?|儿子|女儿|孩子|小孩|兄弟|姐妹|哥哥?|弟弟?|姐姐?|妹妹?|爷爷|奶奶|外公|外婆|老婆|老公|妻子|丈夫|爱人|对象|伴侣|男友|女友|闺蜜|同事|同学|朋友|室友|领导|上司|老板|客户|顾客|他|她)/;
const OTHER_PERSON = new RegExp(`(?:^|我的?|我家|给|替|帮|为|向|是|按)${RELATION.source}`);
const RELATION_EN = /(?:[\w-]+ ){0,2}(?:friends?|colleagues?|co-?workers?|partner|spouse|wife|husband|dad|mom|mum|mother|father|sister|brother|boyfriend|girlfriend|son|daughter|kids?|boss|client|guest|customer|parents?|children)/;
const BENEFICIARY = new RegExp(String.raw`\bfor (?:(?:my |his |her |their |our )?${RELATION_EN.source}|him|her|them|someone)\b`);
const RESET_TASTE = /(?:不要|不用|不必|别|忽略|无视|跳过|不考虑|不需要).{0,8}我的?.{0,6}(?:偏好|喜好|习惯|口味)|\b(?:ignore|disregard|forget|without|don't use|do not use)\b.{0,32}\bmy\b.{0,18}\b(?:preferences?|taste|habits?|interests?)\b/;
const NEW_REQUEST = /(?:^|请|让|麻烦|拜托|希望|要不|[，。！？\s])你(?:推荐|建议)(?!过|了|的|清单|列表|给我的)(?:我|一|个|几|些|点|什么|哪|如何|怎么|适合|一下|款|部|本|种|给我)/;
// A group activity can still be the user's own plan. Explicit recipients
// and reported tastes always take precedence over this exception.
const MY_CONTACT = new RegExp(String.raw`\bmy ${RELATION_EN.source}\b`);
const TOGETHER = /\b(?:i|we)\b.{0,56}\b(?:with my|hosting|inviting|joining|meeting|visiting|together with)\b|\bmy .{1,32} and i\b/;
const FACT_REQUEST = [
  // “For me” or “my favourite” can qualify a factual date, total or price.
  /\b(?:how (?:many|much|long)|what (?:percentage|date|year|price|amount|time)|when)\b.{0,72}\b(?:did|had|was|were|has|have)\b/,
  /(?:花了|用了|过了|经过了|距离).{0,18}(?:多久|多少天|几天|多长时间)|(?:花了多少钱|打了几折)/,
];
const NON_PERSONAL = [
  OTHER_PERSON, BENEFICIARY, RESET_TASTE,
  /\b(?:told|gave|asked|last time|did i (?:ask|recommend|request|say|tell|suggest)|did we|did (?:he|she|they)|can you recall|can you remember|was my|you said|you mentioned)\b|你(?:上次|刚才|说过)|我(?:说过|问过)|当时提到/,
  new RegExp(String.raw`\b(?:his|her|their|our) ${RELATION_EN.source}\b`),
  /\b[a-z]+'s (?:favou?rite|taste|preference)/,
  /(?:他|她)的(?:喜好|口味|偏好)|(?:^|[，。 ])(?:给|帮|为|替)(?!我)[\u3400-\u9fff]{1,5}推荐/,
  /(?:你|助手).{0,8}(?:建议过|推荐过|说过)|\byou (?:previously |once )?(?:suggested|recommended)\b|\bdid you (?:recommend|suggest|tell)\b/,
];
const STATEMENTS = [
  /\bi (?:refuse to|steer clear of|stay away from|am not a fan of|have (?:a |an )?(?:strong |deep |severe |particular )?(?:preference|aversion|allergy|intolerance)|follow (?:a )?(?:strict )?\w+ diet)\b/,
  /\bi(?:'m| am) (?:a |strictly |a strict )(?:vegan|vegetarian)\b|\bi (?:exclusively|only) (?:read|watch|listen to|wear|play|buy|order|book)\b/,
  /我(?:一般|通常|平时|这人|自己|本人)?(?:只接受|不能接受|受不了|不太能接受|一向偏爱|更倾向于|严格避免|一律不|从不碰|不耐受)|我对.{1,16}(?:不耐受|很敏感)/,
  /\bi (?:really |strongly |firmly |strictly |exclusively |usually |also |always |generally |typically |personally |only |never |just |still |now |absolutely |especially |particularly |tend to |don't |do not |no longer |can't |cannot ){0,3}(?:like|love|prefer|enjoy|hate|dislike|avoid|want|eat|drink|use|choose|stand|tolerate|need)\b/,
  /\b(?:i(?:'m| am) (?:a fan of|into|allergic|sensitive|intolerant|vegan|vegetarian)|my (?:favou?rite|preference|go-to|usual|diet|taste|style|allergy))\b/,
  /(?:我|用户)(?:本人|自己|平时|一般|经常|通常|一直|特别|非常|更|最|比较|很|也|都|只|从来|现在|不|不再|不能|不太|不怎么){0,4}(?:喜欢|偏爱|喜爱|爱吃|爱喝|爱用|爱听|爱读|爱看|习惯|偏好|讨厌|排斥|忌口|过敏|接受|想要|吃|喝|用|选择)/,
  /(?:我|用户)[^，。！？\n]{1,14}(?:偏好|偏爱|优先考虑|只选|最爱|首选|最喜欢|更喜欢|最看重|最在意)|(?:我|用户)对.{1,16}过敏|(?:我|用户)的(?:口味|喜好|偏好|饮食习惯|最爱)/,
];
const CHANGE = /\b(?:i (?:no longer|stopped|switched)|(?:but |and )?now i|i(?:'ve| have) switched)\b|(?:我|现在|已经)(?:改用|改为|改喝|改吃|不再|换成)|以前.{1,48}现在/;
const PAST = /\b(?:i used to|i previously|i once|my old)\b|我(?:过去|以前|曾经|原来)/;
const LIMIT = /\b(?:i (?:really |strongly |firmly |strictly |usually |always |only )?(?:avoid|never|hate|dislike|refuse|can't|don't|cannot|do not)|(?:prefer|try) (?:not to|to avoid)|aversion|intolerance|not a fan of|allergic|intolerant|allergy|sensitive to|without|no (?:added|extra|more))\b|(?:我|用户)(?:从来|绝对|很|特别)?(?:不|讨厌|拒绝)|过敏|忌口|不耐受|受不了|一律不|从(?:来)?不|不加|不爱|不喝|不吃|不喜欢|不碰|避免|不要/;
const QUESTION = /\b(?:do|would|should|can|did|could) i (?:really |strongly |normally |usually )?(?:like|prefer|enjoy|avoid|hate|dislike|want|eat|use|need)\b|我.{0,10}(?:什么|哪些).{0,6}(?:不耐受|很敏感)|\bi (?:really )?like (?:the|that|your) (?:idea|suggestion)\b|我对.{0,8}(?:什么|哪).{0,6}(?:过敏|不耐受)|我.{0,8}(?:喜欢|偏好|讨厌|爱喝|爱吃|爱看).{0,10}(?:什么|哪|谁|吗)|(?:哪些|哪个|什么).{0,8}(?:偏好|喜好|喜欢)|(?:是否|是不是).{0,10}(?:喜欢|偏爱|讨厌)/;
const PERSONAL_CONTEXT = /\b(?:my|mine|i(?:'m|'ve|'d| am| have| was| recently| own| bought| just| started| got| work| live| plan| want| went| took| tried| found| made| ordered| spend| keep| usually| often| tend)|as an? )\b|(?:我的|我有|我在|我买|我想|我最近|我家|用户有|用户在)/;
// Quotations, pasted prompts and other people's wishes are not first-party evidence.
const REPORTED = [
  /\b(?:my |her |his |their )?(?:friend|boss|colleague|partner|roommate|girlfriend|boyfriend|wife|husband|son|daughter|sister|brother|mom|mother|dad|father|parents?|client|customer|kids?|he|she|they)(?:'s)? (?:really |also |always |strongly |strictly |usually )?(?:likes?|enjoys?|prefers?|loves?|hates?|avoids?|dislikes?|favou?rite|wants?|is allergic|can't|doesn't)\b/,
  /(?:他|她|同事|朋友|家人|客户|爸爸|妈妈|父母|孩子)(?:的|很|更|最|也|不|特别){0,2}(?:爱|喜欢|喜好|偏好|讨厌|过敏|忌口|不耐受|受不了)/,
];
// Keep the ordinary lexical result, but do not attribute a sentence that
// the user is presenting as an example, translation task or hypothetical.
const FRAMED = /(?:["“‘「『]|(?:^|\s)')\s*(?:i\b|my\b|我|用户)|^(?:can|could|would) you (?:please )?(?:translate|rewrite|summari[sz]e)\b/;
const CONDITIONAL = /\b(?:if|imagine|suppose|assuming|pretend|say) (?:that )?(?:i|my)\b|(?:假设|假如|如果|要是|比如|举例|假装)(?:说|一下)?(?:我|用户)/;
const QUOTED = /^(?:>|["“]|```|rewrite |translate |summari[sz]e |web search results|here (?:is|are) the |改写|润色|翻译|这是.{0,8}原文)|(?:said|says|wrote|说|写道)[,:：，\s]+["“]?i\b|[：“]\s*我/;
// Experiences and choices can be relevant without stating a preference.
// A concrete change to equipment is not necessarily a change in taste.
const EXPERIENCE = /\bi (?:still |clearly |vividly |also |recently |just |once |already )?(?:remember|recall|replaced|upgraded|fixed|installed|tested|compared|experimented|tried)\b|\bi(?:'ve| have) (?:already |just |recently |actually |also )?(?:been (?:experimenting|testing|trying)|replaced|upgraded|installed|tested|compared)\b|我(?:还|刚刚?|最近|已经|曾经)?(?:记得|记着|试过|试了|尝试过|换了|更换过|升级了|安装了|测试过)/;
const HISTORY = [
  /\bi(?:'ve| have) (?:been (?:using|playing|working|doing|learning|practicing)|already|owned|bought|used|tried|started|played)|\bi (?:work|live|grew up|own|bought|usually|often|regularly|recently|just got)\b/,
  /我(?:家有|用的|有一|买了|常用|一直|经常|平时|已经|常[看听喝读玩吃穿坐]|每[天周月年]|通勤|日常|订[餐票房]|(?:只|通常|一般|总是|经常)?(?:选|挑|坐|点|穿|戴|玩|听|订))/,
  /\bi (?:(?:always|normally|typically|only|usually|often|exclusively|regularly) (?:order|wear|play|watch|read|take|ride|book|use|listen|choose)|look for|go .{1,24}every)\b/,
];
const NOISE = new Set(`
  a an the any my me i we our you your for to from and of or with about it that this these those in on at
  is are do during if out up myself can could would will should have has did was were how when where which
  what why who as please help find give tell get looking usually normally never often personally actually
  been having doing think getting look quite anxious excited visit store over serve complement simple item
  idea way things many still always only also well going some other something anything much few best new
  good great nice interesting current recent recently upcoming lately time today tonight weekend really bit
  more tips helpful recommendations recommendation recommend suggest suggestions suggestion advice ideas want
  like prefer favorite favourite preference preferences enjoy use need trying try planning thinking consider
  next around make might suitable popular effective useful ways options highly recommended must
  feeling feels stuck trouble difficulties unsure sure wondering extra one ones
  seems reason noticed problem better else even there soon decide whether now buy wait
  does after before became becoming again into everything since already
  matter matters regularly take choose suit avoid dislike hate watching priority typically generally preferred
  我有 我最 我对 我看 我用 我挑 我选 我爱 几本 哪些 主要 经常 现在 在意 讲究 要求 这次 看重
  推荐 建议 适合 喜欢 偏好 喜好 口味 习惯 我想 我的 适合我 几个 一些 一款 一家 平时 一般 比较 通常 相关 最好 好的 可以 帮我
`.trim().split(/\s+/));

// Title casing in a menu or at the beginning of a sentence does not turn
// a function word into a product name. Keep unknown names, IDs and numbers.
const GLUE = new Set(`
  according across against among another because between both by does down each either every far first
  here if into its just last less long most many may near no not now off once one onto opposite others
  out per previous related same since so such than then there through too under until upon via was
  whose within without yes yet an also during ago again already as well back still but different
  currently done else extra next only should show read list view open change set start check allow choose
  hide get turn enable disable see remove add click press drag hold keep reset make use switch select
  automatically always available custom advanced default selected all specify load configure failed
  after before right left top bottom for must multiple other please enter unable cannot using your used
`.trim().split(/\s+/));
// General descriptors are helpful for sorting, but do not require them to
// appear verbatim next to a specific subject. A polarity or a named entity
// must never be replaced by a bare topic as a result of this relaxation.
const DESCRIPTORS = new Set(`
  option property parameter value advanced custom automatic standard global general basic help panel list
  name title text content note position selection show select example member type part description detail
  status current original setting settings action group purpose information method
`.trim().split(/\s+/));
const STRICT = new Set(`
  offline online local remote enable enabled disable disabled disconnect connected disconnected
  lock unlock add remove deletion open close start stop pause mute unmute input output select
  horizontal vertical upload download import export before after save copy rename replace failed installation uninstall
`.trim().split(/\s+/));
function requiredConcept(c) {
  return c.group.place || STRICT.has(c.group.en[0]);
}
function standalone(c, rest) {
  return !DESCRIPTORS.has(c.group.en[0]) && !STRICT.has(c.group.en[0]) && rest.every(x =>
    !requiredConcept(x) && (DESCRIPTORS.has(x.group.en[0]) || (!c.group.extended && x.group.extended)));
}

const unique = xs => [...new Set(xs)];
const han = /[\u3400-\u9fff]/;
const phrase = /^(?:[a-z0-9]+(?:[ -][a-z0-9]+){0,3}|[\u3400-\u9fff]{2,12})$/;

// FTS uses the same CJK bigrams as the existing index. Never put caller input
// into MATCH syntax. Recheck the actual phrases on the surviving rows.
function fts(word) {
  if (!phrase.test(word) || word.length > 48) return "";
  if (!han.test(word)) return '"' + word.replaceAll("-", " ") + '"';
  return "(" + [word.slice(0, 2), ...(word.length > 2 ? [word.slice(-2)] : [])]
    .map(w => '"' + w + '"').join(" AND ") + ")";
}

// In “what X do I prefer when doing Y?” and “做 Y 时我喜欢哪种 X？”,
// the activity sets the scene. Keep its ordinary matches, but reserve the
// preference boost for X if the grammar isolates one unambiguous topic.
function focusGroup(text, groups) {
  if (groups.length < 2) return;
  const en = /\b(?:what|which)\s+(.{1,48}?)\s+(?:do|would|should|can) i\b.{0,60}\b(?:when|while|during|for|on|at|in)\b/.exec(text);
  const zh = /(?:喜欢|偏好|偏爱|常用|惯用|习惯|爱用)[^，。！？]{0,10}(?:什么|哪)/.exec(text);
  const possible = en ? groups.filter(c => c.at >= en.index && c.at < en.index + en[0].indexOf(en[1]) + en[1].length)
    : zh ? groups.filter(c => c.at >= zh.index + zh[0].length) : [];
  if (possible.length === 1) return possible[0].group;
}

// A plan followed by a request about the same topic can share a lookup.
// Never combine a comparison, an unrelated request or a separate fact.
function sharedTheme(parts) {
  const [first, second] = parts.map(q => concepts(q.toLowerCase(), true).map(c => c.value));
  const related = relatedTerms(first);
  return first.length && second.length && second.every(w => first.includes(w) || related.includes(w));
}

// A menu mnemonic such as "(&F)" is a single key, not an independent
// lexical match. Only clean short, recognized labels, never paths, R&D,
// literal strings or requests with caller-supplied alternatives.
export function menuQuery(query) {
  if (typeof query !== "string" || query.length > 96 || !query.includes("&")) return query;
  const text = query.trim();
  const tail = /^([a-z\u3400-\u9fff -]+)\s*(?:\(&[a-z]\)|（&[a-z]）)(?:[：:]|…|\.{3})?$/i.exec(text);
  if (tail && concepts(tail[1].toLowerCase()).length) return tail[1].trim();
  if (/^[a-z]*&[a-z]+$/i.test(text)) {
    const name = text.replace("&", "");
    if (concepts(name.toLowerCase())[0]?.value.length === name.length) return name;
  }
  return query;
}

export function planAssist(query, subQueries = []) {
  if (!query || query.length > 256 || /[`"“”\\/_=#@%+{}]|:(?!$)|--\w|\w\.\w/.test(query) || !query.isWellFormed()) return;
  const text = query.replace(/[A-Z]/g, c => c.toLowerCase()).replaceAll("’", "'");
  const howTo = /^how (?:do|can|should) i use /.test(text) &&
    !/\b(?:normally|usually|typically|like|prefer|recommend|suggest|best for me)\b/.test(text);
  const personal = !howTo && !FRAMED.test(text) && REQUESTS.some(re => re.test(text)) && !NON_PERSONAL.some(re => re.test(text)) &&
    !REPORTED.some(re => re.test(text)) && !RECAP.some(re => re.test(text)) &&
    (!MY_CONTACT.test(text) || TOGETHER.test(text)) &&
    (speakerIntent(query) !== "assistant" || (NEW_REQUEST.test(text) && !/(?:以前|上次|上回|那次|当时|曾经).{0,2}你|来着|推荐[过了的]|建议[过了的]/.test(text)));
  const factual = personal && FACT_REQUEST.some(re => re.test(text));
  // Capitalized Windows names the platform. Retain it as a literal
  // qualifier, rather than translating the plural of "window".
  const recognized = concepts(maskReservations(text), personal)
    .filter(c => !(c.value === "windows" && query[c.at] === "W"));
  const spans = recognized.filter(c => {
    if (STRICT.has(c.group.en[0]) && failedAction(text, c.at, c.value.length, c.group.en[0])) {
      // Only mark this occurrence, never the shared vocabulary entry.
      c.failed = true;
      return true;
    }
    return !negated(text, c.at, c.group.en[0]);
  });
  // Removing a negated operation must not leave a positive search for the
  // object alone. A second, explicit operation ("preview, don't save") is OK.
  if (!personal && recognized.length !== spans.length &&
      recognized.some(c => !spans.includes(c) && STRICT.has(c.group.en[0])) &&
      !spans.some(c => STRICT.has(c.group.en[0]) || /^(?:dry run|preview)$/.test(c.group.en[0]))) return;
  // Keep independent clauses separate. Two different expressions for
  // the same concept (or a personal preamble) can still share one lookup.
  let preamble = false;
  if (subQueries.length) {
    if (hasCoverageIntent(query)) return;
    const distinct = new Set(spans.map(c => c.group));
    const restatements = distinct.size === 1 && subQueries.every(q =>
      concepts(q.toLowerCase(), personal).some(c => distinct.has(c.group)));
    preamble = personal && subQueries.length === 2 && (subQueries.some(requestOnly) ||
      (/\b(?:i'm|i am|i was|we're) (?:planning|preparing|considering|thinking)\b|我(?:准备|打算|想要)/.test(subQueries[0].toLowerCase()) &&
       /^(?:any (?:suggestions|advice|recommendations|tips|ideas) (?:for|on|about)|(?:可以|能否)?(?:给我|帮我)?推荐)/i.test(subQueries[1]) &&
       sharedTheme(subQueries)));
    if (!restatements && !preamble) return;
  }
  // Dates, surroundings and travel plans seldom identify the subject of a recommendation.
  let groups = [...new Map(spans.map(c => [c.group, c])).values()];
  if (personal && groups.length > 1) {
    const focused = groups.filter(c => !/^(?:preference|preferences|偏好|喜好|口味|兴趣|爱好|weekend|evening|morning|vacation|travel|trip|home|friend|family|event|events|city|location|local|城市|当地|周末|早上|晚上|旅行|旅游|出行|家人|朋友)$/.test(c.value));
    if (focused.length) groups = focused;
  }
  // In "喝什么茶", the isolated noun isn't indexed as a separate Han token.
  // Route a short question to multi-character topics, never a one-character LIKE.
  if (personal) {
    const short = /(?:什么|(?:哪一?|几|一)(?:种|类|款|本|辆|双|道|些))([茶书车鞋菜])(?=[好呢呀吗啊?？。！\s]|$)/.exec(text);
    if (short) {
      const [topic] = concepts(SINGLE_TOPICS[short[1]]);
      if (topic && !groups.some(c => c.group === topic.group)) {
        groups = groups.filter(c => !/^(?:偏好|喜好|口味|兴趣|爱好)$/.test(c.value));
        groups.push(topic);
      }
    }
  }
  if (groups.length > 6 || (!personal && !groups.length)) return;
  // 打开 / 关闭 names either a window operation or a switch in UI prose.
  // Add the switch reading only when another concept identifies the object.
  if (!personal && groups.length > 1) {
    groups = groups.map(c => {
      const alias = {
        enable: "打开", disable: "关闭", 打开: "enable", 关闭: "disable",
      }[c.other === c.group.zh ? c.group.en[0] : c.value];
      return typeof alias === "string" ? { ...c, other: [...c.other, alias] } : c;
    });
  }
  const rest = text.split("");
  for (const { at, value } of spans) rest.fill(" ", at, at + value.length);
  // Generic activity requests often have no other subject. Keep the term
  // for outdoor and travel questions, but focus on the routine for a daypart.
  const routine = groups.some(c => /^(?:evening|morning|bedtime|晚上|早上|睡前)$/.test(c.value));
  const residual = (routine ? rest.join("").replace(/\bactivit(?:y|ies)\b|活动/g, " ") : rest.join("")).replace(/(?:请问|能否|请|帮我|给我|推荐|建议|适合我|按我|按照|喜欢|不爱|想要|想买|平时|一般|常用|自己|口味|偏好|哪个|哪家|哪种|哪部|几个|几种|一[个家杯部些台本份种款套]|好用|比较|之前|习惯|我的)/g, " ");
  // A destination in a routine phrase is context, not a second subject.
  const cleaned = /\bcommut(?:e|ing)\b/.test(text)
    ? residual.replace(/\b(?:to|from|after|before)\s+work\b/g, " ") : residual;
  const words = personal ? unique(extractQueryTerms(cleaned, { filterStopwords: true })
    .filter(w => !NOISE.has(w) && w.length >= 2 && w.length <= 36 && (han.test(w) || /^[a-z]{3,}$/.test(w)))).slice(0, 7) : [];
  const topics = unique([...groups.map(c => c.value), ...words]);
  const focus = topics.length > 1
    ? topics.filter(w => !/^(?:colleagues?|friends?|coworkers?|guests?|style|同事|朋友|客人|风格)$/.test(w)) : topics;
  const related = personal ? relatedTerms(focus).filter(w =>
    !words.includes(w) && !groups.some(g => g.local.includes(w))) : [];
  const direct = personal ? unique([...words, ...groups.flatMap(c => c.local)]) : [];
  const bridges = unique(groups.flatMap(c => c.other));
  let relatedOther = personal ? relatedTerms(bridges).filter(w => !bridges.includes(w)) : [];
  if (personal && bridges.length && !relatedOther.length && related.length) {
    relatedOther = equivalents(related).filter(w => !direct.includes(w) && !bridges.includes(w));
  }
  if (!direct.length && !bridges.length) return;
  const mixed = han.test(text);
  // In a request for ideas a place or brand is a useful tie-breaker.
  // It must not suppress personal constraints that do not mention it.
  const names = [];
  const anchors = unique([...query.matchAll(/[a-z0-9]+/gi)].filter(m => {
    const word = m[0].toLowerCase();
    if (rest[m.index] === " " || NOISE.has(word)) return false;
    const name = /^[A-Z][a-z]+$/.test(m[0]) && !GLUE.has(word);
    if (name && personal && !factual && m.index && words.includes(word)) names.push(word);
    return mixed || m[0] === "Windows" || (name && !personal) || /\d|[A-Z]{2}|[a-z][A-Z]/.test(m[0]);
  }).map(m => m[0].toLowerCase()));
  // A short, unrecognised Chinese subject in "海盐的备份" can identify
  // a particular customer. Do not silently drop it when expanding "备份".
  const subject = /^(?:请问|查找|查看|查询|找找)?([\u3400-\u9fff]{2,5})的\s+/.exec(rest.join(""));
  if (!personal && subject && !/怎么|如何|哪|谁|什么|请|能否|不要|需要|可以|是否/.test(subject[1]) &&
      !/^(?:自己|现在|以前|过去|之前|原来|最初|平时|默认|当前|上次|最近|最新|历史|用户|我们|你们|所有|最终|最后|常用)$/.test(subject[1])) {
    anchors.push(subject[1]);
  }
  if (anchors.length > 4) return;
  // Share the query budget across both languages. Reserve the front of it for
  // exact concepts, then alternate themes so a long English list cannot hide Han terms.
  const themes = Array.from({ length: Math.max(related.length, relatedOther.length) },
    (_, i) => [related[i], relatedOther[i]]).flat().filter(Boolean);
  const keys = unique([...direct, ...bridges, ...themes].map(fts).filter(Boolean)).slice(0, 40);
  if (!keys.length) return;
  const any = xs => "(" + unique(xs.map(fts).filter(Boolean)).join(" OR ") + ")";
  const required = anchors.map(fts).filter(Boolean);
  // Narrow common two-part terms in the index, before unrelated "backup"
  // hits can fill the pool for "offline backup". Retain phrase fallbacks.
  let lookup = "(" + keys.join(" OR ") + ")";
  if (!personal && groups.length === 2) {
    const [a, b] = groups;
    const pairs = [`(${any(a.other)} AND ${any([...b.local, ...b.other])})`,
      `(${any(a.local)} AND ${any(b.other)})`, ...groups.flatMap(c => c.other.filter(w => w.includes(" ") ||
        (han.test(w) && w.length >= 3 && c.group.en[0].includes(" "))).map(fts).filter(Boolean))];
    if (standalone(a, [b])) pairs.push(any(a.other));
    if (standalone(b, [a])) pairs.push(any(b.other));
    lookup = "(" + pairs.join(" OR ") + ")";
  }
  const subjectGroup = personal ? focusGroup(text, groups) : undefined;
  return { personal, preamble, factual, groups, words, related, relatedOther, anchors, names, subjectGroup, match: [...required, lookup].join(" AND ") };
}

// Both hosts store a user request and an assistant summary in a role=user row.
// Never infer authorship from the title, tags or the response part of that row.
export function userPassage(item, cfg) {
  const body = item.body;
  if (item.source === "auto-ingest") {
    const part = /^\*\*用户(?:问题|记录)\*\*[：:]/.exec(body);
    return part && item.role === "user" ? body.split("**回应摘要**", 1)[0].trimEnd() : "";
  }
  if (item.source === "verbatim-ingest" && item.role === "both") {
    const user = `**${cfg.verbatimUserLabel || "用户原话（完整保留）"}**：`;
    if (!body.startsWith(user)) return "";
    const answer = `**${cfg.verbatimAssistantLabel || "回应原话（完整保留）"}**：`;
    return body.split(answer, 1)[0].split(/\r?\n\r?\n\*\*[^\r\n]+\*\*[：:]/, 1)[0].trimEnd();
  }
  if (item.role === "user") return body;
  // Protected self records may be verified automatically. Only an explicit
  // profile label qualifies, and its provenance stays distinct from user speech.
  if (item.layer === "self" && item.verification_state === "verified" &&
      /^(?:(?:用户(?:本人)?的?)?(?:偏好|喜好|习惯|忌口|口味)[：:]|用户(?:本人)?(?:喜欢|偏爱|喜爱|习惯|偏好|忌口|讨厌|不喜欢|常用|对.{1,16}过敏)|(?:user(?:'s)? )?(?:preferences?|likes|dislikes|habits|dietary restrictions):|(?:the )?user (?:prefers|likes|dislikes|avoids|is allergic to)\b)/i.test(body)) return body;
  return "";
}

// Suppress the verb in "book a table" without removing other occurrences
// (e.g. "book a room near the book fair") or shifting evidence offsets.
const maskReservations = text => text.replace(/\bbooks?(?= (?:(?:a|an|the|my|your|our|cheap|return|next|new) ){0,3}(?:hotels?|rooms?|flights?|tickets?|tables?|trains?|seats?|appointments?|reservations?)\b)/gi, s => " ".repeat(s.length));
// Inspect a short, contiguous prefix. Do not cross punctuation or a field
// boundary. "取消静音" contains the full Chinese word for "mute" but reverses it.
const DENIED_ACTION = /(?:不(?:再|用|必|应(?:该)?|能|得|要|可(?:以)?|建议|允许|需要|支持|准|该)?|无须|无需|没有|尚未|未曾?|禁止|避免|请?勿|别|取消|撤销|解除)(?:再|直接|立即|手动|自动|随意|强制|重复|配置|进行|继续|尝试|重新|永久){0,2}[ \t]*$/;
const DENIED_EN = /\b(?:not|never|avoid|without|no longer|cannot|(?:do|does|did|ca|wo|should|must|would|is|are|was|were)n['’]t)[ \t]+(?:(?:ever|directly|automatically|manually|immediately|permanently|just|actually|try to)[ \t]+){0,2}$/i;
// Failure messages can match across languages, but should not be
// promoted as instructions for carrying out the action (or vice versa).
function failedAction(text, at, length, action) {
  const before = text.slice(Math.max(0, at - 32), at);
  const after = text.slice(at + length, at + length + 18);
  return /(?:无法|没能|未能|不能|\b(?:cannot|can['’]t|unable to|failed to)[ \t]+)$/i.test(before) ||
    (/^(?:[\u3400-\u9fff]{0,6}失败|[ \t]+(?:has )?failed\b)/i.test(after) && !negated(text, at, action));
}
function negated(text, at, action) {
  const before = text.slice(Math.max(0, at - 48), at);
  if (/(?:不|无需|不要|禁止|无须|避免|别|勿|尚未|没有|未|不得|\b(?:not|without|don't|never|avoid) )$/i.test(before)) return true;
  if (!STRICT.has(action)) return false;
  if (DENIED_ACTION.test(before) || DENIED_EN.test(before)) return true;
  return action === "mute" && /(?:取消|撤销|解除|不要|禁止|勿|别|关闭)再?(?:给|对|把|将)?(?:麦克风|话筒|音频|扬声器|声音)?(?:的|设为|设置为)?$/.test(before);
}

// Ignore a prohibited form, but still accept a later affirmative mention
// or another spelling of the requested action in the same record.
function actionHit(matcher, forms, text, concept) {
  const action = concept.group.en[0];
  const valid = (at, length) => failedAction(text, at, length, action) ? !!concept.failed :
    !concept.failed && !negated(text, at, action);
  const found = forms.find(word => {
    for (let at = matcher.find(word); at >= 0; at = matcher.find(word, at + word.length)) {
      if (valid(at, word.length)) return true;
    }
    return false;
  });
  if (found || action !== "unmute" || !han.test(forms[0])) return found;
  // The index already checks the first and last CJK bigrams. Allow a short
  // audio object between them and return the exact text for highlighting.
  for (const m of text.matchAll(/(?:取消|解除)(?:对|给)?(?:麦克风|话筒|音频|扬声器|声音)的?静音/g)) {
    if (valid(m.index, m[0].length)) return m[0];
  }
}
const hit = (matcher, words) => words.find(w => matcher.find(w) >= 0);
function matches(matcher, plan, actionText) {
  const local = [], other = [];
  let focused = false;
  for (const c of plan.groups) {
    const lookup = actionText && STRICT.has(c.group.en[0]) ? actionHit : hit;
    const a = lookup(matcher, c.local, actionText, c);
    const b = a ? null : lookup(matcher, c.other, actionText, c);
    if (a) local.push(a);
    if (b) other.push(b);
    if ((a || b) && c.group === plan.subjectGroup) focused = true;
  }
  const words = plan.words.filter(w => matcher.find(w) >= 0);
  return { local, other, words, focused };
}

function prefer(item, plan, cfg, via) {
  const full = userPassage(item, cfg);
  let passage = (item.source === "auto-ingest" || item.source === "verbatim-ingest"
    ? full.replace(/^\*\*.+?\*\*[：:]/, "") : full)
    .slice(0, 2884).replaceAll("’", "'").toLowerCase();
  if (!passage || QUOTED.test(passage.trim()) || FRAMED.test(passage) || REPORTED.some(re => re.test(passage)) ||
      OTHER_PERSON.test(passage)) return;
  // Conditionals only qualify the sentence in which they occur.
  // Quoted prompts, by contrast, may span several sentences.
  if (CONDITIONAL.test(passage)) {
    const parts = passage.split(/[.!?。！？\n]/);
    const hypothetical = matches(recallMatcher(parts.filter(s => CONDITIONAL.test(s)).join("\n")), plan);
    // A related term in a different sentence cannot turn the hypothetical
    // subject into a real preference. Snippets could also pick its first use.
    if (hypothetical.local.length || hypothetical.other.length || hypothetical.words.length) return;
    passage = parts.filter(s => !CONDITIONAL.test(s)).join("\n").trim();
    if (!passage) return;
  }
  // Doing something together is still a possible activity cue. A statement
  // about something wanted for another person cannot establish a personal taste.
  if (BENEFICIARY.test(passage) && STATEMENTS.some(re => re.test(passage))) return;
  const matcher = recallMatcher(maskReservations(passage));
  if (!plan.anchors.every(a => matcher.find(a) >= 0)) return;
  const { local, other, words, focused } = matches(matcher, plan);
  const direct = [...local, ...other, ...words];
  const nearby = [...plan.related, ...plan.relatedOther].filter(w => matcher.find(w) >= 0);
  const cited = [...direct, ...nearby];
  const sentences = passage.split(/[.!?。！？\n]/).filter(Boolean);
  // Check the actual word in the sentence. A mention of "tea" later
  // in a note does not make "I like my team" a preference about tea.
  let overlap = false;
  const relevant = sentences.filter(s => {
    if (!cited.some(w => s.includes(w))) return false;
    const sentence = recallMatcher(s);
    if (direct.length > 1 && direct.filter(w => sentence.find(w) >= 0).length > 1) overlap = true;
    return hit(sentence, cited);
  });
  const self = relevant.some(s => !QUESTION.test(s) && STATEMENTS.some(re => re.test(s)));
  const profile = item.layer === "self" && item.verification_state === "verified" &&
    item.role !== "user" && item.source !== "verbatim-ingest";
  const statement = via && sentences.some(s => !QUESTION.test(s) && STATEMENTS.some(re => re.test(s)));
  const experience = EXPERIENCE.test(passage);
  const history = experience || HISTORY.some(re => re.test(passage));
  // A specific earlier user question can show what they were working
  // on, without proving a taste or constraint. Do not elevate a generic
  // query or an answer merely because the terms co-occur.
  const topicalQuestion = overlap && local.length + other.length >= 2 && item.role === "user" &&
    /^(?:(?:do you have|how (?:do|can|should)|what (?:is|are))\b|请问|如何|怎么|有没有)/.test(passage);
  const context = PERSONAL_CONTEXT.test(passage) || profile || history || topicalQuestion ||
    CHANGE.test(passage) || PAST.test(passage) || statement;
  if ((!self && !context) || (!cited.length && !via)) return;
  const nearbyOnly = !cited.length;
  if (nearbyOnly && via === "following" && !LIMIT.test(passage) && !CHANGE.test(passage) && !statement) return;
  const qualified = nearbyOnly ? [passage] : relevant;
  const change = CHANGE.test(passage);
  const past = !change && qualified.some(s => PAST.test(s));
  const caution = change ? "change" : past ? "past" : qualified.some(s => LIMIT.test(s)) ? "constraint" : "";
  // A possession or recurring habit is a stronger lead than a generic request.
  const owned = cited.some(term => {
    for (let at = matcher.find(term), n = 0; at >= 0 && n < 4; at = matcher.find(term, at + 1), n++) {
      const before = passage.slice(Math.max(0, at - 45), at);
      if (/\bmy (?:(?!(?:and|for|on|in|of|to|at|with|before|after|or|about) )[a-z0-9-]+ ){0,4}$|我(?:自己)?的[^。！？，、\s]{0,6}$/.test(before)) return true;
    }
    return false;
  });
  // A directly matched place and a nearby subject ("desk lamp",
  // "卧室衣柜") are more specific together than an incidental place.
  // When the question already isolates its subject, a phrase about
  // the background activity should not outrank the requested object.
  const joint = plan.groups.length > 1 && !plan.subjectGroup && !overlap &&
    direct.some(a => nearby.some(b => {
      const gap = han.test(a) && han.test(b) ? "" : " ";
      return matcher.find(a + gap + b) >= 0 || matcher.find(b + gap + a) >= 0;
    }));
  const weight = (local.length + other.length ? 1 : words.length ? 0.96 : nearby.length ? 0.89 : 0.8) +
    (self ? 0.24 : context ? 0.11 : 0) + (!plan.factual && (overlap || joint) ? 0.41 : 0) + 0.12 * Math.min(4, direct.length) +
    (plan.names.some(w => words.includes(w)) ? 0.36 : 0) +
    0.08 * Math.min(2, nearby.length) + (via === "preceding" ? 0.10 : via ? 0.04 : 0) + (item.verification_state === "verified" ? 0.08 : 0) +
    (owned ? 0.25 : 0) + (experience && !plan.factual ? 0.32 : history ? 0.14 : 0) + (change ? 0.14 : past ? -0.20 : 0);
  const hint = { kind: self && !profile ? "preference" : "context", terms: cited.slice(0, 3) };
  if (!direct.length && nearby.length) hint.related = true;
  if (caution) hint.caution = caution;
  if (other.length || nearby.some(w => plan.relatedOther.includes(w))) hint.translated = true;
  if (nearbyOnly) hint.via = via;
  else if (profile) hint.via = "profile";
  return { weight: plan.subjectGroup && !focused ? 0.75 * weight : weight, hint };
}

export function translationHint(item, plan) {
  const text = [item.title, item.heading, item.rel_path, item.body.slice(0, 2500), item.body.length > 2500 ? item.body.slice(-384) : "",
    ...(Array.isArray(item.aliases) ? item.aliases : []), ...(Array.isArray(item.tags) ? item.tags : [])].join("\n");
  const matcher = recallMatcher(maskReservations(text));
  if (!plan.anchors.every(a => matcher.find(a) >= 0)) return;
  const { local, other } = matches(matcher, plan, text);
  if (!other.length) return;
  const matched = local.length + other.length;
  // A specific multiword equivalent can be useful even when a second
  // qualifier is absent. Keep this fallback below a complete phrase match.
  const partial = matched < plan.groups.length;
  if (partial) {
    const omitted = plan.groups.filter(c => !other.some(w => c.other.includes(w)) && !local.some(w => c.local.includes(w)));
    if (omitted.some(requiredConcept)) return;
    const single = matched === 1 && plan.groups.find(c => c.other.includes(other[0]));
    const focused = single && standalone(single, omitted);
    const longForm = single && (other[0].includes(" ") || (han.test(other[0]) &&
      other[0].length >= 3 && single.group.en[0].includes(" ")));
    if (!focused && ((single && !longForm) || matched * 2 < plan.groups.length)) return;
  }
  const weight = (partial ? 0.64 : 0.76) + 0.13 * matched / plan.groups.length + 0.05 * Math.min(3, matched + plan.anchors.length - 1);
  return { weight, hint: { kind: "translation", terms: [...other, ...local].slice(0, 3), ...(partial ? { partial: true } : {}) } };
}

// Supplementary FTS candidates use the same scope as the primary search.
// No LIKE fallback, new index, on-disk profile or additional embedding call.
export function assistHits(plan, seeds, { db, scope, cfg, format }) {
  if (!plan) return [];
  const eligible = row => row.verification_state !== "doubted" && !isIntimateProtectedRow(row, cfg) &&
    !isSessionQuarantined(row.session_id, cfg.quarantinedSessions);
  const items = new Map(seeds.filter(eligible).map(item => [item.id, item]));
  const add = row => {
    if (row && !items.has(row.id) && eligible(row)) items.set(row.id, format(row));
  };
  // Score after the join when only a particular project or author qualifies.
  const rank = scope.scopedProject || plan.personal ? "bm25(nodes_fts)" : "f.rank";
  const rows = db.prepare(`
    SELECT n.* FROM nodes_fts f JOIN nodes n ON n.id = f.id
    WHERE nodes_fts MATCH ? AND n.lifecycle_state = 'active'
      AND n.layer <> 'intimate'${scope.sql}
      ${plan.personal ? "AND (n.role = 'user' OR n.layer = 'self')" : ""}
    ORDER BY ${rank} LIMIT ?`).all(plan.match, ...scope.args, plan.personal ? 80 : 32);
  for (const row of rows) add(row);

  const via = new Map();
  if (plan.personal) sessionCues(plan, seeds, { db, scope, items, add, via });

  const results = [];
  for (const item of items.values()) {
    const suggestion = (plan.personal && prefer(item, plan, cfg, via.get(item.id))) ||
      (plan.groups.length && translationHint(item, plan));
    if (suggestion) results.push({ item, ...suggestion });
  }
  return results.sort((a, b) => b.weight - a.weight).slice(0, 16);
}

// At most six answer seeds, one turn on each side, using idx_nodes_created.
// Resolve the nearest row first. Filtering inside the subquery could jump over
// a hidden turn. Require unique timestamps, the same session and project and
// no more than five minutes of separation.
function sessionCues(plan, seeds, { db, scope, items, add, via }) {
  const topics = plan.groups.length ? plan.groups.flatMap(g => g.local) : plan.words;
  const answers = seeds.filter(s => s.role === "assistant" && s.layer === "episodic" &&
    s.session_id && s.session_id !== "default" && items.has(s.id) &&
    hit(recallMatcher(s.body.slice(0, 1200)), topics)).slice(0, 6);
  if (!answers.length) return;
  const neighbor = (op, order) => db.prepare(`
    SELECT n.* FROM nodes n
    WHERE n.id = (SELECT id FROM nodes WHERE created_at ${op} ? ORDER BY created_at ${order} LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM nodes WHERE created_at = n.created_at LIMIT 1 OFFSET 1)
      AND NOT EXISTS (SELECT 1 FROM nodes WHERE created_at = ? LIMIT 1 OFFSET 1)
      AND n.session_id = ? AND n.layer = 'episodic' AND n.lifecycle_state = 'active'
      AND n.role = 'user'${scope.sql}`);
  const lookups = [["preceding", neighbor("<", "DESC")], ["following", neighbor(">", "ASC")]];
  for (const answer of answers) {
    for (const [direction, stmt] of lookups) {
      const at = answer.created_at;
      const row = stmt.get(at, at, answer.session_id, ...scope.args);
      if (!row || Math.abs(at - row.created_at) > 300 || memoryProject(row) !== memoryProject(answer) ||
          via.get(row.id) === "preceding") continue;
      add(row);
      if (items.has(row.id)) via.set(row.id, direction);
    }
  }
}
