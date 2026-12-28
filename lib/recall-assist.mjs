// Local, bounded query expansion for explicit recall. Expanded terms do not
// create additional graph or embedding requests. Short menu labels are
// stripped of recognized accelerators before the normal lexical search.
import { phoneticHints } from "./recall-phonetic.mjs";
import { assertion, compatible, chinesePlan, namedRecipient, personalGlosses, sentencePlan, sentenceHint, simplify, variants } from "./recall-sentences.mjs";
import { affinity, associates, topicVector } from "./recall-links.mjs";
import { concepts, statusForms, topicForms, relatedTerms, equivalents, practicalTerms } from "./recall-lexicon.mjs";
import { extractQueryTerms, recallMatcher } from "./tokenizer.mjs";
import { hasCoverageIntent, speakerIntent } from "./retrieval-enhancements.mjs";
import { isIntimateProtectedRow } from "./intimate-guard.mjs";
import { isSessionQuarantined } from "./pollution-guard.mjs";
import { memoryProject } from "./engine-utils.mjs";

// Separate intent, attribution and wording. A recommendation can be
// implicit ("what should I cook?") or about somebody else.
const REQUESTS = [
  /(?:我(?:应该|想要|想|打算|该|准备)?|帮我)(?:用|穿|吃|看|买|点|买点|带|挑|选|听|学|养|换).{0,12}(?:什么|哪[种些款个本双家]|怎么选|怎么挑|好不好|合适吗)|(?:买|挑|选|找|养|换).{1,12}(?:推荐一下|怎么[选挑]|哪[种些款个]|有什么建议|好不好)|(?:什么|哪种|哪款).{1,8}(?:适合我|符合我)|怎么安排.{0,6}适合我/,
  /^(?:what (?:to (?:eat|cook)|should (?:i|we) (?:have|order)) for (?:breakfast|brunch|lunch|dinner|supper|dessert)|any (?:meal|lunch|dinner|snack|breakfast) ideas)\b|我(?:今天|最近|现在|今晚)?想吃点东西/,
  /^(?:我|我们)?(?:今天|明天|晚上|今晚|早上|中午|明早|明晚|这顿|一会儿|周末)?(?:早餐|早饭|午餐|午饭|晚餐|晚饭|外卖|夜宵|宵夜|下午茶)?(?:该|要|可以)?(?:吃|点|做|喝)(?:点|些|个)?(?:什么|啥)(?:比较)?(?:好|合适|呢|呀|啊|好呢)?[?？。]?$/,
  /\b(?:what(?:'s| is| would be) (?:a|the) (?:good|best|ideal)|(?:is|are) there (?:anything|any)\b.{0,56}\bi (?:should|could|might|can)|how (?:can|could|should) i\b.{0,38}\bmy)\b/,
  /\b(?:why (?:do|does|would|is|are)\b.{0,54}\b(?:my|me)|what (?:might|could|can) (?:i do|help me)|what (?:are|would be) some\b.{0,72}\b(?:i|for me|my))\b/,
  /(?:有没(?:有)?|能不能|帮我|我想).{0,14}(?:适合|合适|好用|挑一|选个|好点子|好去处|该怎么|值得|安排)|(?:我|自己).{0,14}(?:怎么选|怎么挑|带什么|适合什么|怎么安排|买哪个|选哪个|吃什么|喝什么|去哪儿|玩什么|去哪玩)/,
  /\b(?:how can i|what (?:could|should|can) i do to) (?:cope (?:with|when)|recover|recharge|feel|handle|reduce|relieve|avoid|strengthen|overcome|relax|wind down|boost|regain)\b/,
  /\b(?:what kinds? of|are there any)\b.{0,72}\b(?:worth|gentle|fun|useful|relaxing|popular|activities|exercises|exhibitions|events|experiences|strategies|suggestions)\b/,
  /\b(?:what (?:are some|kind of|type of)|are there any|what's a good)\b.{0,72}\b(?:creative|fun|easy|helpful|reliable|recommended|useful|effective|practical|simple|unique|exciting|friendly|interesting|trusted|engaging|relaxing|activities|choices|strategies|ideas|methods|products|brands|popular|places|resources|alternatives|restaurants)\b/,
  /\b(?:how can i|what can i do to) (?:best |better |effectively |easily |naturally )?(?:find|get|handle|deal with|incorporate|improve|navigate|manage|adapt|maintain|ensure|optimize|stay|support|choose|pick|balance|make|boost|keep|prepare|develop|enjoy)\b/,
  /\b(?:what (?:are some|kinds? of|types? of)|what's (?:a|the) (?:good|best|ideal)|(?:are there|do you have) any)\b.{0,80}\b(?:for me|my|i (?:could|can|should|might)|that (?:would|might|can)|ways|choices|options|worth|try|visit|explore|buy|join|choose)\b/,
  /\b(?:how can i (?:build|keep|create|balance|make|adapt|plan|organize|incorporate|add|spend|maintain|reduce|start|pick|enjoy)|i(?:'m| am) (?:hoping|looking|planning) to (?:upgrade|replace|try|find|buy|get|improve|visit|choose|explore|start|pick))\b/,
  /我(?:准备|打算|最近|想|考虑).{0,18}(?:买|换|试|挑|选|添置|入手).{1,20}(?:怎么[挑选]|选哪|哪[个款种些]|有没|适合|合适|好用)|哪[些个种款].{0,14}(?:适合我|合我口味)/,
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
  /(?:帮我|帮忙|替我)(?:再|也)?(?:挑|选|找|安排|规划)|推荐|建议我|给我.{0,8}(?:选|挑|找|建议)|适合我|我该|按我|符合我|^(?:个人)?(?:偏好|喜好|口味|忌口)/,
  /我.{0,16}(?:偏好|喜欢|优先|喜好|爱好|习惯|最爱|钟爱|口味|爱吃|过敏|忌口|常用|讨厌)|我(?:平时|一般|通常|更|不太)(?:爱|选|用|吃|喝)/,
];
// Keep dietary requirements visible on short meal requests. Restrict
// the extra terms to food questions, and do not mix pets with diners.
function mealRequest(text) {
  if (/\b(?:dog|puppy|kitten|cat|pet|shampoo|cosmetics?|furniture|detergent|dishwasher|wash(?:ing)? (?:the )?dishes|recipe for success)\b|猫|狗|宠物|洗碗|餐具|护肤|化妆/.test(text)) return false;
  return /\b(?:breakfast|lunch|dinner|supper|brunch|desserts?|meals?|snacks?|restaurants?|menus?|foods?|cuisines?|dishes|dining|recipes?|eat|eating|cook|cooking|bak(?:e|ing))\b|(?:早|午|晚)(?:餐|饭)|餐厅|餐馆|饭店|点餐|点菜|吃饭|做饭|做菜|火锅|菜谱|食谱|美食|外卖|夜宵|宵夜|零食|甜品|甜点|(?:吃|点)(?:点|些|个)?(?:什么|啥|东西)/.test(text);
}
const EDIBLE = /\b(?:eat|diet|foods?|ingredients?|dishes|snacks?|protein bars?|intolerance|lactose|vegetarian|gluten|dairy|peanuts?|seafood|shellfish|nuts?|spicy|wheat|eggs?)\b|不吃|过敏|忌口|乳糖|不耐受|素食|海鲜|花生|坚果|麸质|乳制品|贝类|吃辣/;
const OTHER_USE = /\b(?:cosmetics?|perfumes?|cosmetic|beauty|skincare|pollen|ragweed|dust|latex|pet dander|mould|mold|cat hair|dog hair|cat fur|dog fur|shampoo|cleanser|makeup|moisturi[sz]er|hair products?)\b|\b(?:pets?|cats?|dogs?|pupp(?:y|ies)|kittens?)(?:'s|s')? (?:diet|food|allerg(?:y|ies)|meals?|treats?)\b|\ballergic to (?:cats?|dogs?)\b|护肤|化妆|洗发|粉尘|灰尘|花粉|尘螨|宠物|猫毛|狗毛|猫粮|狗粮/;
const DIET_WORDS = ["diet", "food", "foods", "gluten", "intolerance", "allergy", "peanut", "vegan", "allergic", "dairy", "vegetarian", "nuts", "seafood"];
const DIET_HAN = ["忌口", "不吃", "过敏", "饮食", "不耐受", "素食", "海鲜", "花生", "乳糖", "坚果", "麸质", "吃素"];
function requestOnly(clause) {
  const s = clause.trim().replace(/[?？。.!！]+$/, "").toLowerCase();
  if (/^(?:especially|particularly|ideally|preferably|in particular|with (?:a |an )?focus on|尤其是?|最好是?)[ ,，]?.{1,80}$/.test(s) &&
      !/\b(?:but|also|how|where|what|which|can you|could you|as well as)\b|还有|另外|以及|推荐|如何|哪|同时/.test(s)) return true;
  if (/^(?:请|麻烦)?(?:帮我|给我)?(?:推荐|建议|挑选|挑|选)(?:一下|下)(?:吧|呢|好吗|可以吗)?$/.test(s)) return true;
  if (/^(?:哪(?:个|种|款|些)(?:更|最|比较)?适合我|哪个比较好|怎么挑|怎么选)(?:呢|呀)?$/.test(s)) return true;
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
const RELATION = /(?:爸妈|父母|家人|爸爸?|妈妈?|儿子|女儿|孩子|小孩|兄弟|姐妹|哥哥?|弟弟?|姐姐?|妹妹?|爷爷|奶奶|外公|外婆|老婆|老公|妻子|丈夫|爱人|对象|伴侣|男友|女友|闺蜜|同事|同学|朋友|室友|领导|上司|老板|客户|顾客|叔叔|舅舅|姑姑|阿姨|表[哥姐弟妹]|堂[哥姐弟妹]|侄[女儿]|亲戚|邻居|他|她)/;
const OTHER_PERSON = new RegExp(`(?:^|我的?|我家|给|替|帮|为|向|是|按)${RELATION.source}`);
const RELATION_EN = /(?:[\w-]+ ){0,2}(?:friends?|colleagues?|co-?workers?|partner|spouse|wife|husband|dad|mom|mum|mother|father|sister|brother|boyfriend|girlfriend|son|daughter|kids?|boss|client|guest|customer|parents?|children|uncles?|aunts?|cousins?|siblings?|nieces?|nephews?|grandparents?|grandmothers?|grandfathers?|relatives?|roommates?|neighbors?|neighbours?)/;
const BENEFICIARY = new RegExp(String.raw`\bfor (?:(?:my |his |her |their |our )?${RELATION_EN.source}|him|her|them|someone)\b`);
const RESET_TASTE = /(?:不要|不用|不必|别|忽略|无视|跳过|不考虑|不需要).{0,8}我的?.{0,6}(?:偏好|喜好|习惯|口味)|\b(?:ignore|disregard|forget|without|don't use|do not use)\b.{0,32}\bmy\b.{0,18}\b(?:preferences?|taste|habits?|interests?)\b/;
const NEW_REQUEST = /(?:^|请|让|麻烦|拜托|希望|要不|[，。！？\s])你(?:推荐|建议)(?!过|了|的|清单|列表|给我的)(?:我|一|个|几|些|点|什么|哪|如何|怎么|适合|一下|款|部|本|种|给我)/;
// A group activity can still be the user's own plan. Explicit recipients
// and reported tastes always take precedence over this exception.
const MY_CONTACT = new RegExp(String.raw`\bmy ${RELATION_EN.source}\b`);
const TOGETHER = /\b(?:i|we)\b.{0,56}\b(?:with my|hosting|inviting|joining|meeting|visiting|together with)\b|\bmy .{1,32} and i\b/;
const FACT_REQUEST = [
  /\b(?:how (?:many|much)\b.{0,90}\b(?:do|does|have|did|had|was|were|am|are|is)|what (?:is|was|were) (?:my |the )?(?:(?:minimum|maximum|total|exact) (?:cost|amount|number|price|quantity)|(?:first|last|earliest|latest) \w+ (?:i|that i) (?:had|used|got|bought|tried|saw|visited|met|did)))\b/,
  /(?:我|我们).{0,14}(?:一共|总共|合计|第一次|最早|上次).{0,18}(?:多少|几次|什么时候|哪天|什么问题)/,
  // “For me” or “my favourite” can qualify a factual date, total or price.
  /\b(?:how (?:many|much|long)|what (?:percentage|date|year|price|amount|time)|when)\b.{0,72}\b(?:did|had|was|were|has|have)\b/,
  /(?:花了|用了|过了|经过了|距离).{0,18}(?:多久|多少天|几天|多长时间)|(?:花了多少钱|打了几折)/,
];
const NON_PERSONAL = [
  OTHER_PERSON, BENEFICIARY, RESET_TASTE,
  /\b(?:his|her|their|your) (?:\w+ ){0,2}(?:dogs?|pupp(?:y|ies)|cats?|kittens?|pets?)\b|(?:他家|她家|别人的|你家的?)(?:小猫|小狗|猫|狗|宠物)/,
  /\b(?:told|gave|asked|last time|did i (?:ask|recommend|request|say|tell|suggest)|did we|did (?:he|she|they)|can you recall|can you remember|was my|you said|you mentioned)\b|你(?:上次|刚才|说过)|我(?:说过|问过)|当时提到/,
  new RegExp(String.raw`\b(?:his|her|their|our) ${RELATION_EN.source}\b`),
  /\b[a-z]+'s (?:favou?rite|taste|preference)/,
  /(?:他|她)的(?:喜好|口味|偏好)|(?:^|[，。 ])(?:给|帮|为|替)(?!我)[\u3400-\u9fff]{1,5}推荐/,
  /(?:你|助手).{0,8}(?:建议过|推荐过|说过)|\byou (?:previously |once )?(?:suggested|recommended)\b|\bdid you (?:recommend|suggest|tell)\b/,
];
const STATEMENTS = [
  /\bi (?:am |['’]m )?(?:unwilling|unable) to (?:eat|drink|wear|use|tolerate)|\bi (?:am |['’]m )?(?:opposed|averse) to\b|\bi have (?:absolutely )?no (?:interest|tolerance) (?:in|for)\b/,
  /\bi (?:have (?:a |an )?(?:(?:strong|firm|deep|particular) )?(?:dislike|objection|aversion|intolerance)|(?:adhere|stick) to (?:a |an )?(?:strict |specific )?(?:diet|routine)|(?:strongly |generally |always )?try to avoid)\b/,
  /\bi (?:refuse to|steer clear of|stay away from|am not a fan of|have (?:a |an )?(?:strong |deep |severe |particular )?(?:preference|aversion|allergy|intolerance)|follow (?:a )?(?:strict )?\w+ diet)\b/,
  /\bi(?:'m| am) (?:a |strictly |a strict )(?:vegan|vegetarian)\b|\bi (?:exclusively|only) (?:read|watch|listen to|wear|play|buy|order|book)\b/,
  /我(?:一般|通常|平时|这人|自己|本人)?(?:只接受|不能接受|受不了|不太能接受|一向偏爱|更倾向于|严格避免|一律不|从不碰|不耐受)|我对.{1,16}(?:不耐受|很敏感)/,
  /\bi (?:really |strongly |greatly |actively |deeply |firmly |strictly |exclusively |usually |also |always |generally |typically |personally |only |never |just |still |now |absolutely |especially |particularly |tend to |don't |do not |no longer |can't |cannot ){0,3}(?:like|love|prefer|enjoy|hate|dislike|avoid|want|eat|drink|use|choose|stand|tolerate|need)\b/,
  /\b(?:i(?:'m| am) (?:a fan of|into|allergic|sensitive|intolerant|vegan|vegetarian)|my (?:favou?rite|preference|go-to|usual|diet|taste|style|allergy))\b/,
  /(?:我|用户)(?:本人|自己|平时|一般|经常|通常|一直|特别|非常|更|最|比较|很|也|都|只|从来|现在|不|不再|不能|不太|不怎么){0,4}(?:喜欢|偏爱|喜爱|爱吃|爱喝|爱用|爱听|爱读|爱看|习惯|偏好|讨厌|排斥|忌口|过敏|接受|想要|吃|喝|用|选择)/,
  /(?:我|用户)[^，。！？\n]{1,14}(?:偏好|偏爱|优先考虑|只选|最爱|首选|最喜欢|更喜欢|最看重|最在意)|(?:我|用户)对.{1,16}过敏|(?:我|用户)的(?:口味|喜好|偏好|饮食习惯|最爱)/,
];
const CHANGE = /\b(?:i (?:no longer|stopped|switched|now)|(?:but |and )?now i|i(?:'ve| have) switched)\b|(?:我|现在|已经)(?:改用|改为|改喝|改吃|不再|换成)|以前.{1,48}现在/;
const PAST = /\b(?:i used to|i previously|i once|my old)\b|我(?:过去|以前|曾经|原来)/;
const LIMIT = /\b(?:i (?:really |strongly |firmly |strictly |usually |always |only )?(?:avoid|never|hate|dislike|refuse|can't|don't|cannot|do not)|(?:prefer|try) (?:not to|to avoid)|aversion|intolerance|not a fan of|allergic|intolerant|allergy|sensitive to|without|no (?:added|extra|more))\b|(?:我|用户)(?:从来|绝对|很|特别)?(?:不|讨厌|拒绝)|过敏|忌口|不耐受|受不了|一律不|从(?:来)?不|不加|不爱|不喝|不吃|不喜欢|不碰|避免|不要|睡不好|不舒服|头(?:疼|痛)|心慌|\b(?:gives? me (?:a |an )?(?:headache|rash|stomachache)|makes? me (?:dizzy|sick|nauseous|uncomfortable))\b/;
const QUESTION = /\bi need (?:some )?help (?:to |with |[a-z]+ing\b)|\b(?:do|would|should|can|did|could) i (?:really |strongly |normally |usually )?(?:like|prefer|enjoy|avoid|hate|dislike|want|eat|use|need)\b|我.{0,10}(?:什么|哪些).{0,6}(?:不耐受|很敏感)|\bi (?:really )?like (?:the|that|your) (?:idea|suggestion)\b|我对.{0,8}(?:什么|哪).{0,6}(?:过敏|不耐受)|我.{0,8}(?:喜欢|偏好|讨厌|爱喝|爱吃|爱看).{0,10}(?:什么|哪|谁|吗)|(?:哪些|哪个|什么).{0,8}(?:偏好|喜好|喜欢)|(?:是否|是不是).{0,10}(?:喜欢|偏爱|讨厌)/;
const PERSONAL_CONTEXT = /\b(?:my|mine|i(?:'m|'ve|'d| am| have| was| recently| own| bought| just| started| got| work| live| plan| want| went| took| tried| found| made| ordered| spend| keep| usually| often| tend)|as an? )\b|(?:我的|我有|我在|我买|我想|我最近|我家|用户有|用户在)/;
// Quotations, pasted prompts and other people's wishes are not first-party evidence.
const PET_REPORT = /\b(?:feed(?:ing)?|give|giving) (?:my|our|the) (?:pets?|cats?|dogs?|kittens?|pupp(?:y|ies))\b|\b(?:my|our|her|his|their) (?:dogs?|cats?|pets?|puppy|kitten|bird)(?:'s|s')? (?:has|have|is|are|likes?|needs?|loves?|prefers?|eats?|diet|food|allergies|meals?|treats?)\b|\bfor (?:my|our|the) (?:pet|puppy|kitten|cat|dog)s?\b|(?:我家|我的|给|替|帮|她家|他家)(?:宠物|猫咪?|狗狗?|小狗|小猫)(?:的|吃|喂|对|过敏|喜欢|不吃|选|买|有|需要|不能)/;
const PET_TOPIC = /\b(?:dogs?|pupp(?:y|ies)|kittens?|cats?|pets?)\b|宠物|小狗|狗狗|猫咪|小猫|猫粮|狗粮/;
const REPORTED = [
  PET_REPORT,
  new RegExp(String.raw`\b(?:(?:my|his|her|their|our) ${RELATION_EN.source}|he|she|they)(?:'s| is| are| was| were| has| have| had)? (?:(?:typically|originally|often|usually|recently|still|already|currently|always|just|only|really|never|formerly|also) ){0,2}(?:wanted|loved|preferred|enjoyed|liked|disliked|hated|needed|avoided|switched|started|using|wearing|ordering|buying|trying|considering|eating|drinking|watching|reading|choosing|picking)\b`),
  /(?:他|她|同事|朋友|家人|客户|爸爸|妈妈|父母|孩子)(?:很|更|最|也|不|特别|一直|经常|刚刚?|已经|最近|以前|之前|原来|现在|正在|常常){0,2}(?:想要|改用|换了|选了|买了|爱吃|喜欢|常用|在用|用着|戴着|爱喝)/,
  new RegExp(String.raw`\b(?:(?:my|his|her|their|our) ${RELATION_EN.source}|he|she|they)(?:'s| is| are| was| were)? (?:also |really |currently |usually |only |always |still |very |especially ){0,2}(?:prefers?|loves?|dislikes?|hates?|likes?|looks? for|looking for|interested in|planning to|wants?|needs?|enjoys?|avoids?|favou?rite|allergic to|sensitive to)\b`),
  // "My colleague uses X" contains a possessive, but the habit and choice
  // belong to the other person. Keep group activities ("my friends and I").
  new RegExp(String.raw`\b(?:(?:my|his|her|their|our) ${RELATION_EN.source}|he|she|they) (?:(?:also|always|often|usually|recently|just|only|sometimes|really|never) ){0,2}(?:uses?|used|wears?|wore|keeps?|kept|buys?|bought|orders?|ordered|has|owns?|owned|sticks? to|chose|chooses?|picks?|picked|went with|opted for|decided on)\b`),
  /\b(?:my |her |his |their )?(?:friend|boss|colleague|partner|roommate|girlfriend|boyfriend|wife|husband|son|daughter|sister|brother|mom|mother|dad|father|parents?|client|customer|kids?|he|she|they)(?:'s)? (?:really |also |always |strongly |strictly |usually )?(?:likes?|enjoys?|prefers?|loves?|hates?|avoids?|dislikes?|favou?rite|wants?|is allergic|can't|doesn't)\b/,
  /(?:他|她|同事|朋友|家人|客户|爸爸|妈妈|父母|孩子)(?:的|很|更|最|也|不|特别){0,2}(?:爱|喜欢|喜好|偏好|讨厌|过敏|忌口|不耐受|受不了)/,
];
// A message may contain a task, a draft, or someone else's words.
// None of those are first-person evidence. An attached document may
// contribute a context-only match with its own provenance.
const EDIT = /^(?:(?:hey|hi|hello|please)[,! ]+)?(?:(?:can|could|will|would) you |i (?:was asked|need|want|have) to |help me |please )?(?:please |help me (?:to )?)?(?:translate|rewrite|rephrase|proof-?read|paraphrase|summari[sz]e|edit|polish|refine|smooth out)\b|^(?:请你?|麻烦|能否|能不能|可以)?(?:再|试着)?(?:帮我|帮忙|给我|替我)?(?:翻译|润色|校对|改写|重写)/;
const EXAMPLE = /(?:^|[.?!。！？]\s*)(?:for example\b|as an example\b|pretend\b|imagine\b|suppose\b|role[ -]?play\b|let's say\b|举个例子|比如说|假设|假装|设想)/;
const COMPOSE = /^(?:(?:hey|hi|hello|please)[,! ]+)?(?:(?:can|could|will|would) you |help me |please )?(?:please |help me (?:to )?)?write (?:an? |the |me |my )?(?:story|script|dialogue|poem|scene|roleplay|character|speech|essay|letter|email)\b|^(?:请你?|麻烦|能否|能不能|可以)?(?:再|试着)?(?:帮我|帮忙|给我|替我)?(?:代写|写一篇|写一段|编个故事|举个例子)/;
function editing(text) {
  return EDIT.test(text) ||
    /^(?:(?:hey|hi|hello|please)[,! ]+)?(?:(?:can|could|will|would) you |please )?(?:help (?:me )?(?:to )?)?(?:translate|rewrite|polish|refine|rephrase|edit|improve|smooth|make)\b.{0,68}\b(?:writing|text|paragraph|wording|language|phrased|phrasing|my (?:post|note|essay|letter)|read (?:a bit )?(?:better|more|smoother)|more polished|sound (?:more|less|better)|email|message|introduction|draft|more smoothly)\b/.test(text);
}
function writing(text) {
  return editing(text) || EXAMPLE.test(text) || COMPOSE.test(text);
}
function attachedDraft(text) {
  if (!editing(text)) return;
  const line = /(?:\n\s*\n|[?？:：]\s*\n)/.exec(text);
  if (!line || line.index > 380) return;
  const body = text.slice(line.index + line[0].length).trim();
  if (body.length < 64 || /^(?:>|```|example|sample|for example|fiction|imagine|示例|例子|比如)/.test(body)) return;
  return body.replace(/^["“「]/, "").trim();
}
const FRAMED = /(?:["“‘「『]|(?:^|\s)')\s*(?:i\b|my\b|我|用户)|^(?:can|could|would) you (?:please )?(?:translate|rewrite|summari[sz]e)\b/;
const CONDITIONAL = /\bi (?:may|might|could|would possibly) (?:prefer|choose|pick|enjoy|like|love|select|go with)\b|(?:我|用户)(?:也许|可能|说不定)(?:会|更)?(?:喜欢|偏爱|选择|选第)|\b(?:if|imagine|suppose|assuming|pretend|say) (?:that )?(?:i|my)\b|(?:假设|假如|如果|要是|比如|举例|假装)(?:说|一下)?(?:我|用户)/;
const QUOTED = /^(?:>|["“]|```|rewrite |translate |summari[sz]e |web search results|here (?:is|are) the |改写|润色|翻译|这是.{0,8}原文)|(?:said|says|wrote|说|写道)[,:：，\s]+["“]?i\b|[：“]\s*我/;
// Experiences and choices can be relevant without stating a preference.
// A concrete change to equipment is not necessarily a change in taste.
const EXPERIENCE = /\bi (?:still |clearly |vividly |also |recently |just |once |already )?(?:remember|recall|replaced|upgraded|fixed|installed|tested|compared|experimented|tried)\b|\bi(?:'ve| have) (?:already |just |recently |actually |also )?(?:been (?:experimenting|testing|trying)|replaced|upgraded|installed|tested|compared)\b|我(?:还|刚刚?|最近|已经|曾经)?(?:记得|记着|试过|试了|尝试过|换了|更换过|升级了|安装了|测试过)/;
// An actual choice can be useful even when the user never said “prefer”.
// Keep it as context. An option in an assistant answer is not a choice.
const CHOICE = /\b(?:let's|let us) (?:go with|choose|pick|take|opt for|settle on)\b|\bi (?:(?:think|guess) i(?:'ll|'d| would)|would) (?:really )?(?:prefer|select|opt for|pick|choose)\b|\bi(?:'ll| will| would|'d| think i'll| think i will| have decided to|'ve decided to) (?:go with|take|choose|pick|stick (?:to|with)|opt for|settle on)\b|\bi (?:chose|picked|settled on|opted for|decided on|went with|decided to (?:go with|choose|pick|take))\b|\b(?:works? (?:best |better |well )?for me|suits? me (?:best|better|well)|is my (?:first )?choice)\b|(?:我(?:这次|还是|决定|打算|想|更想|最终|就|会|宁愿){0,3}(?:选|要第|挑|订|定了|买了|用第)|(?:就|那就|还是)选第?[一二三四五六\d]|更适合我|正合我意)/;
// An option label alone is enough in an answer. "Option A costs more"
// or "the second one isn't right" do not express a decision.
const ORDINAL = /^(?:(?:i (?:think|guess|feel)|i'll (?:take|pick|choose|go with)|let's (?:do|go with)|i (?:prefer|choose|pick)) )?(?:the )?(?:option [a-f1-9]|(?:first|second|third|fourth|last) (?:choice|one|option))(?:$|[,!.]| please\b| (?:sounds?|seems?) (?:(?:most|more|very|really) )?(?:good|great|right|best|better|perfect|ideal|lovely|exciting|fantastic|amazing|appealing|wonderful|excellent|like (?:the |a )?(?:best|good|great|perfect))\b| works?\b| (?:is|would be) (?:great|perfect|right|better|best|fine|my (?:choice|pick|favorite)|the (?:best|most|right|one|perfect))\b)|^(?:那|好|嗯|就|还是|我|选|要){0,5}第[一二三四五六\d][个项款种套](?:$|[！。吧，,!.]|比较好|不错|适合我|更好)/;
const DECLINE = /\b(?:not sure|not decided|haven't (?:decided|chosen)|still deciding|which one|don['’]t (?:want|like)|never mind|changed my mind|none of|maybe|can't decide|let me think|unrelated|different topic|by the way|other question)\b|还没决定|不确定|再想想|算了|都不要|不选|没选|不喜欢|不要第|换个话题|另外|顺便|对了/;
const HESITATION = /\b(?:not|no|neither|never|perhaps|may|might|undecided|uncertain|reject|refuse|avoid|wrong|terrible|unsuitable|too (?:much|expensive))\b|n['’]t\b|也许|可能|没想好|拿不准|不要|不合适|不好|不太|不行|不想|不考虑|不会选|不选|太贵/;
// A rejection or uncertainty about the chosen option cancels a lead.
// A separate sentence about the alternatives need not invalidate a
// positive decision. A retraction still applies to the complete reply.
// “I'll take the one with more storage” does not identify the product.
// Require an actual topic or an eligible adjacent offer before using it.
function refersToOption(text) {
  return CHOICE.test(text) &&
    /\b(?:that|this|the) (?:[\w'-]+ ){0,4}(?:one|option|choice)\b|(?:那|这|第[一二三四五六\d])(?:一)?(?:个|种|款|台|项|套|条)|前者|后者/.test(text);
}
function selects(text) {
  if (!text || /[?？]/.test(text) || QUESTION.test(text) || DECLINE.test(text) ||
      CONDITIONAL.test(text) || REPORTED.some(re => re.test(text)) || OTHER_PERSON.test(text) ||
      BENEFICIARY.test(text) || MY_CONTACT.test(text) || writing(text) || QUOTED.test(text) || FRAMED.test(text)) return false;
  if (/\b(?:on second thought|take (?:it|that) back|(?:it|that|this) (?:doesn't work|isn't (?:right|for me))|cancel (?:it|that|my)|actually[ ,]+(?:no\b|i (?:don't|won't))|i (?:won't|can't|reconsidered)|i(?:'m| am) (?:unsure|undecided))\b|反悔|取消|还是算了|才怪|收回|再考虑/.test(text)) return false;
  text = text.split(/[.!。！\n]/, 1)[0].trim();
  if (HESITATION.test(text) || /\b(?:if|unless|whether|considering|hypothetically)\b|如果|假如|要是/.test(text)) return false;
  return CHOICE.test(text) || ORDINAL.test(text) ||
    /\b(?:the|this|that) (?:[a-z0-9'-]+ ){0,6}(?:option|one|choice|idea) sounds? (?:good|perfect|great|best|right)\b/.test(text) ||
    /\bi(?:'m| am) (?:going|sticking) with\b|\bi (?:think |guess )?i(?:'ll|'d| will) (?:choose|select|pick|go with|take|opt for)\b|\bi (?:like|prefer) (?:the )?(?:option|first|second|third|last|fourth)\b|(?:决定|打算|就|还是|喜欢|倾向于)选?(?:第[一二三四五六\d]|方案|选项)/.test(text);
}
const HABIT = /\bi(?:'ve| have) (?:always|consistently|repeatedly|found that|been (?:sticking|going|wearing|taking|ordering|avoiding|doing))\b|\bi (?:stick to|keep (?:going|coming) back to|tend to (?:go for|pick|choose)|can['’]t (?:deal with|handle)|stay away from)\b|我(?:每次|每逢|惯常|反复|往往|总会|从没|老是|一贯|这些年|隔三差五|一直没|离不开|受不了)|(?:对我来说|我一).{1,16}(?:受不了|难受|不舒服|就会|就特别|就[头睡难心])/;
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
  don people both most but its not making worth love someone themselves kind kinds type types common easily particularly
  above low day week while all either able year across especially yet anyone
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
STRICT.add("not connected");
function requiredConcept(c) {
  return c.required || c.group.place || STRICT.has(c.group.en[0]);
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
  const foodText = text.replace(/\bhot dogs?\b/g, "food");
  const pet = PET_TOPIC.test(foodText);
  const howTo = /^how (?:do|can|should) i use /.test(text) &&
    !/\b(?:normally|usually|typically|like|prefer|recommend|suggest|best for me)\b/.test(text);
  const personal = !howTo && !namedRecipient(query) && !writing(text) && !FRAMED.test(text) && REQUESTS.some(re => re.test(text)) && !NON_PERSONAL.some(re => re.test(text)) &&
    !REPORTED.some(re => (!pet || re !== PET_REPORT) && re.test(text)) && !RECAP.some(re => re.test(text)) &&
    (!MY_CONTACT.test(text) || TOGETHER.test(text)) &&
    (speakerIntent(query) !== "assistant" || (NEW_REQUEST.test(text) && !/(?:以前|上次|上回|那次|当时|曾经).{0,2}你|来着|推荐[过了的]|建议[过了的]/.test(text)));
  const factual = personal && FACT_REQUEST.some(re => re.test(text));
  // Capitalized Windows names the platform. Retain it as a literal
  // qualifier, rather than translating the plural of "window".
  const recognized = concepts(maskReservations(text), personal)
    .filter(c => !(c.value === "windows" && query[c.at] === "W"));
  const spans = recognized.filter(c => {
    if (STRICT.has(c.group.en[0]) && cancelled(text, c.at) === true) {
      c.cancelled = true;
      return true;
    }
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
    const short = /(?:什么|(?:哪一?|几|一)(?:种|类|款|本|辆|双|道|些)|(?:买|换|选|挑|推荐|看|送|给我)[本辆双道])([茶书车鞋菜])(?=[好呢呀吗啊?？。！，,\s]|适合|合适|去|用来|$)/.exec(text);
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
    const light = groups.some(c => /^(?:lights?|lamp|lighting)$/.test(c.group.en[0])) &&
      groups.some(c => /^(?:turn|switch) (?:on|off)$/.test(c.value));
    groups = groups.map(c => {
      const english = c.other === c.group.zh;
      const key = english ? c.group.en[0] : c.value;
      const aliases = {
        enable: ["打开"], disable: ["关闭"], 打开: ["enable"], 关闭: ["disable"],
        start: ["启动"], 启动: ["start", "starts"], remove: ["删除"], 删除: ["remove", "removes"],
        stream: ["推流"], 推流: ["stream"], "color scheme": ["颜色方案"], confirmation: ["确认"],
        回放: ["replay", "replays"],
        ...(light ? {
          enable: ["打开", "开灯", "点亮", "开一下"], disable: ["关闭", "关灯", "关掉", "熄灭"],
          light: ["灯光", "电灯", "的灯", "台灯", "开灯", "关灯", "室灯", "厅灯"],
        } : {}),
      };
      const label = key === "lights" ? "light" : key;
      const more = Object.hasOwn(aliases, label) ? aliases[label] : [];
      const other = unique([...c.other, ...more]);
      const required = light && /^(?:bedroom|kitchen|living room|office|bathroom|hallway|garage)$/.test(key);
      return { ...c, other: english ? other : statusForms(other), required };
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
  // Segment a short shopping request before extracting Han bigrams.
  // A boundary such as “换|牙刷” must not create an unrelated personal
  // topic like “换牙”. Do not strip a second subject or comparison.
  const shopping = personal && !factual && !groups.length && (!subQueries.length || preamble) &&
    /^我(?:最近|这次)?(?:准备|打算|想要|想|考虑|计划)?(?:换|更换|换掉|买|挑|选|入手|添置)(?:一?[个把款台套件副双只张床支块条种顶辆])?(?:新[的款]?|好用的)?([\u3400-\u9fff]{2,6})[，,。 ]+([^，,。！？?]+)[。！？?]?$/.exec(text);
  const isolated = shopping && requestOnly(shopping[2]) && !/[和或与及、]/.test(shopping[1]);
  const subjectText = isolated ? shopping[1] :
    /\bwork (?:well |best |better )?for (?:me|my)\b/.test(text) ? cleaned.replace(/\bwork\b/g, " ") : cleaned;
  const words = personal ? unique(extractQueryTerms(subjectText, { filterStopwords: true })
    .filter(w => !NOISE.has(w) && !/^(?:without|anything|something|since|between|things|sort|themselves|etc)$/.test(w) && w.length >= 2 && w.length <= 36 && (han.test(w) || /^[a-z]{3,}$/.test(w)))).slice(0, 7) : [];
  const topics = unique([...groups.map(c => c.value), ...words]);
  const focus = topics.length > 1
    ? topics.filter(w => !/^(?:colleagues?|friends?|coworkers?|guests?|style|同事|朋友|客人|风格)$/.test(w)) : topics;
  const meal = personal && !factual && !pet && mealRequest(foodText);
  let related = personal ? relatedTerms(focus).filter(w =>
    !words.includes(w) && !groups.some(g => g.local.includes(w))) : [];
  if (pet && personal && !factual) {
    const animals = han.test(text) ? ["宠物", "猫咪", "狗狗"] : ["pet", "pets"];
    related = unique([...related, ...animals.filter(w => !words.includes(w) && !groups.some(g => g.local.includes(w)))]);
  }
  const direct = personal ? unique([...words, ...groups.flatMap(c => c.local)]) : [];
  if (!personal && !han.test(text)) {
    groups = groups.map(c => ({ ...c, other: variants(c.other) }));
  }
  const bridges = unique(groups.flatMap(c => c.other));
  let relatedOther = personal ? relatedTerms(bridges).filter(w => !bridges.includes(w)) : [];
  if (personal && bridges.length && !relatedOther.length && related.length) {
    relatedOther = equivalents(related).filter(w => !direct.includes(w) && !bridges.includes(w));
  }
  if (!direct.length && !bridges.length && !meal) return;
  const mixed = han.test(text);
  if (meal && groups.length < 2) {
    const supplement = (base, terms, skip) => unique([...base.slice(0, 8), ...terms, ...base.slice(8)]).filter(w => !skip.includes(w)).slice(0, 21);
    related = supplement(related, mixed ? DIET_HAN : DIET_WORDS, direct);
    relatedOther = supplement(relatedOther, mixed ? DIET_WORDS : DIET_HAN, bridges);
  }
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
  // A complete predicate and a possessive pronoun can precede the
  // particle too. "她拿走了我的..." is not a name to require verbatim.
  const predicate = subject && /^(?:我|他|她|你|它).+(?:了|过|着|是|给|对)?(?:我|他|她|你|它)们?$|^.{1,2}是很/.test(subject[1]);
  if (!personal && subject && !predicate && !/怎么|如何|哪|谁|什么|请|能否|不要|需要|可以|是否/.test(subject[1]) &&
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
  const claimed = new Set([...direct, ...bridges, ...related, ...relatedOther]);
  const more = personal && !factual ? topicForms(focus, claimed) : [];
  // A constraint can retrieve an experience as extra context. Use
  // the same term and row budgets as the inflection fallback.
  const needs = personal && !factual && !anchors.length && !subjectGroup ? practicalTerms(text) : [];
  if (needs.length) {
    const additions = needs.filter(w => !claimed.has(w) && !more.includes(w));
    more.unshift(...additions.filter(w => han.test(w) === mixed).slice(0, 6), ...additions.filter(w => han.test(w) !== mixed).slice(0, 5));
    more.length = Math.min(more.length, 24);
  }
  // A dictionary expansion on an unrecognized subject may retrieve a
  // useful experience, but it cannot by itself establish a preference.
  if (personal && !factual && !groups.length && !anchors.length && !names.length &&
      (!subQueries.length || (preamble && isolated)) && query.length <= 96) {
    const residual = (isolated ? [subjectText] : words).filter(w => !GLUE.has(w) && !/^(?:kind|sort|type|options?|things?|anything|anywhere|well|really|kindly|like|liking|favourite|favorite|recommend|order|suit|best|better|ways?|style|tips?|learn|suggest|advice|examples?|ideas?|place|looking|help|good|款式|风格|我该|该买|适合|帮忙)$/.test(w));
    if (residual.length && residual.length <= 2) {
      for (const term of personalGlosses(residual)) if (!claimed.has(term) && more.length < 24) more.push(term);
    }
  }
  const spill = personal && !factual ? related.filter(w => !keys.includes(fts(w))) : [];
  // Keep the direct family ahead of alternate scripts for related topics.
  // A query with many translated topics must not crowd out its own subject.
  const spellings = personal && !factual ? variants([...direct, ...bridges, ...more.filter(w => han.test(w))]).filter(w => !claimed.has(w) && !more.includes(w)) : [];
  // New experience terms share a slot with script variants rather than
  // displacing a known plural from an otherwise English topic.
  const slots = needs.length ? 32 : 24;
  const extras = unique([...spill, ...more].slice(0, slots).concat(spellings)).slice(0, 32);
  // Similar topics are a poor tie-breaker for a date or a schedule.
  const schedule = /\b(?:what|which) (?:day|time|date|month|year|hour|weekday)\b.{0,48}\b(?:do|does|did|will|was|were|is|are|am|have)\b/.test(text);
  const topicsForRanking = !mixed && personal && !factual && !anchors.length && !subjectGroup && !schedule
    ? { focus, extras, claimed } : undefined;
  const tail = extras.length ? any(extras) : "";
  const supplement = tail && tail !== "()" ? [...required, tail].join(" AND ") : "";
  return { topicsForRanking, needs, meal, pet, personal, preamble, factual, groups, words, related, relatedOther, more, supplement, anchors, names, subjectGroup, match: [...required, lookup].join(" AND ") };
}

// Keep technical commands and personal prompts on their stricter paths.
// A second lookup, if any, spends only the remaining row budget.
export function planRecallAssist(query, clauses = []) {
  const plan = combinedPlan(query, clauses);
  if (plan) {
    plan.direction = assertion(query);
    if (plan.direction === "mixed") return;
  }
  return plan;
}

// A comma between adjectives, or between the setup and its consequence,
// need not break bilingual lookup. Only collapse coverage for one clear
// personal request. Independent questions keep their own evidence slots.
function continuation(text) {
  if (!/[,，]/.test(text) || hasCoverageIntent(text) ||
      /[;；]|[.!?。！？].*\S|以及|还有|同时|并且|对比|比较|区别|另外|分别|与.+的关系|\b(?:compare\w*|versus|vs|both|separately|also)\b/i.test(text)) return false;
  const [, ...tails] = text.split(/[,，]/);
  return tails.length <= 2 && tails.every(t => !/^\s*(?:(?:and|but|then|so)\s+)?(?:\b(?:a|an|some|another|what|how|where|which|whose|when|who|why|can|could|would|should|do|did|does|are|is|was|were|will|any|show|give|tell|help|find|please|recommend|suggest|explain|check|list|compare|remind|send|set|play|add|book|cancel|order|open|close|delete|buy|i|we|my)\b|(?:然后|再|还|也|而且)?(?:我|怎么|什么|如何|谁|请|有没|能否|能不|可以|推荐|帮|查|找|要|给|想|哪|打开|关闭|删除))/i.test(t));
}

function combinedPlan(query, clauses) {
  if (!query || query.length > 256 || !query.isWellFormed()) return;
  // Normalize only lookup text. Length and positions are unchanged. Resolve
  // prohibitions before trying a smaller plan for an object such as "通知".
  const simple = simplify(query);
  const base = planAssist(simple, clauses.map(simplify));
  if (base?.personal) return base;
  if (clauses.length) {
    if (base || clauses.length !== 2 || !/[,，]/.test(simple) || hasCoverageIntent(simple) ||
        /[;；]|以及|还有|同时|并且|对比|比较|区别|另外|\b(?:vs|versus|compare\w*|both|also|separately)\b/i.test(simple)) return base;
    const single = planAssist(simple);
    if (single?.personal) {
      if (!single.factual && continuation(simple) && !han.test(simple) && /\b(?:what|which|can|could|how|any|suggest|recommend|should|might)\b/i.test(clauses[0])) {
        return { ...single, preamble: true };
      }
      return base;
    }
    if (single?.groups.some(requiredConcept) ||
        /[.?!。！？].*\S|[,，]\s*(?:(?:but|then|and)\s+)?(?:what|how|why|can|where|which|who|do|is|are|请|怎么|如何|谁|哪)\b/i.test(simple) ||
        !/(?:[,，]\s*(?:but|so|because|and|though|yet|not|she|he|they|it|i|we|you|no)\b|\b(?:when|while|if|although|in order to|before|after)\b|[，,]\s*(?:他|她|所以|但|而|就|却|因此|我|不)|(?:当|如果|虽然|为了|时候))/i.test(simple)) return base;
  }
  if (han.test(query)) {
    if (/[a-z0-9]/i.test(query) || base?.anchors.length || hasCoverageIntent(simple) ||
        concepts(simple).some(requiredConcept)) return base;
    const sentence = chinesePlan(simple, fts);
    if (!sentence) return base;
    return { ...(base || { personal: false, groups: [], anchors: [] }), sentence };
  }
  if (base?.groups.some(requiredConcept) || concepts(query.toLowerCase()).some(requiredConcept) ||
      hasCoverageIntent(query) || /(?:\b(?:not|no|never|failed|stop|unable|prevent|avoid|refuse|disabled|off|on|against|don['’]t|won['’]t|can['’]t)\b[^\n]{0,32}\b(?:play|switch|turn|show|delete|sync|activate|cancel|send)\b)/i.test(query)) return base;
  const sentence = sentencePlan(query, base, fts);
  if (!sentence) return base;
  // Probe for the exact quantity first. A broader term-only plan could
  // consume all candidate slots or reintroduce a conflicting amount.
  if (sentence.counted) return { personal: false, groups: [], anchors: [], sentence };
  return { ...(base || { personal: false, groups: [], anchors: [] }), sentence };
}

// A request for new suggestions may not name a speaker. Favor the user's
// already matching turns over generic answers. This adds no candidates and
// confers no preference label. Only rely on an attested span in mixed rows.
export function userContext(item, hint, cfg) {
  if (item.extra?.user_edited) return false;
  if (item.role !== "user" || item.verification_state === "doubted" ||
      isIntimateProtectedRow(item, cfg) || isSessionQuarantined(item.session_id, cfg.quarantinedSessions)) return false;
  if (item.source === "auto-ingest" || item.source === "verbatim-ingest") {
    return !!hint && hint.kind !== "translation";
  }
  if (hint?.kind === "preference" && !hint.related && !hint.via) return true;
  const text = simplify(item.body.slice(0, 2884).trim().replaceAll("’", "'").toLowerCase());
  if (hint?.via === "draft") return true;
  const attached = attachedDraft(text);
  // Keep lexical matches from an attached message competitive. This
  // role multiplier never turns the document into personal evidence.
  if (attached) return !writing(attached) && !FRAMED.test(attached) && !OTHER_PERSON.test(attached) && !REPORTED.some(re => re.test(attached)) &&
    !CONDITIONAL.test(attached) && !QUOTED.test(attached) && !BENEFICIARY.test(attached);
  return !!text && !writing(text) && !QUOTED.test(text) && !FRAMED.test(text) && !OTHER_PERSON.test(text) &&
    !BENEFICIARY.test(text) && !REPORTED.some(re => re.test(text)) && !CONDITIONAL.test(text);
}

// Both hosts store a user request and an assistant summary in a role=user row.
// Never infer authorship from the title, tags or the response part of that row.
export function userPassage(item, cfg) {
  if (item.extra?.user_edited) return "";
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
const maskReservations = text => text
  // The object of a restaurant booking is not a spreadsheet table.
  .replace(/\b(?:book(?:s|ing|ed)?|reserv(?:e|es|ing|ed)) (?:(?:a|the|my|your|our) )?tables?\b/gi,
    s => /^(?:book|reserve) a table$/i.test(s) ? s : " ".repeat(s.length))
  .replace(/(\b(?:hotels?|rooms?|flights?|tickets?|tables?|seats?|taxis?|trains?) (?:(?:would|can|should|could|do|did|will) (?:i|we|you)|to) )book\b/gi, (_, prefix) => prefix + "    ")
  .replace(/\bbooks?(?= (?:(?:a|an|the|my|your|our|cheap|return|next|new) ){0,3}(?:hotels?|rooms?|flights?|tickets?|trains?|seats?|taxis?|appointments?|reservations?)\b)/gi, s => " ".repeat(s.length));
// Inspect a short, contiguous prefix. Do not cross punctuation or a field
// boundary. "取消静音" contains the full Chinese word for "mute" but reverses it.
const DENIED_ACTION = /(?:不(?:再|用|必|应(?:该)?|能|得|要|可(?:以)?|建议|允许|需要|支持|准|该)?|无须|无需|没有|尚未|未曾?|禁止|避免|请?勿|别|取消|撤销|解除)(?:再|直接|立即|手动|自动|随意|强制|重复|配置|进行|继续|尝试|重新|永久){0,2}[ \t]*$/;
const DENIED_EN = /\b(?:not|never|avoid|without|no longer|cannot|(?:do|does|did|ca|wo|should|must|would|is|are|was|were)n['’]t)[ \t]+(?:(?:ever|directly|automatically|manually|immediately|permanently|just|actually|try to)[ \t]+){0,2}$/i;
// Failure messages can match across languages, but should not be
// promoted as instructions for carrying out the action (or vice versa).
// An explicit cancellation and the underlying operation are separate
// search intents. Do not treat "do not cancel" as an affirmative example.
function cueText(text) {
  return han.test(text) ? simplify(text) : text;
}
function cancelled(text, at) {
  const before = cueText(text.slice(Math.max(0, at - 64), at));
  const match = /(?:\bcancel(?:led|ed|ling|ing)?[ \t]+(?:the |this |a )?(?:(?:pending|file|document|current|automatic) ){0,2}|取消(?:了|对)?[ \t]*)$/i.exec(before);
  if (!match) return;
  const lead = before.slice(0, match.index);
  return !DENIED_ACTION.test(lead) && !DENIED_EN.test(lead);
}
function failedAction(text, at, length, action) {
  const before = cueText(text.slice(Math.max(0, at - 32), at));
  const after = cueText(text.slice(at + length, at + length + 18));
  return /(?:无法|没能|未能|不能|\b(?:cannot|can['’]t|could not|unable to|failed to)[ \t]+(?:be[ \t]+)?)$/i.test(before) ||
    (/^(?:[\u3400-\u9fff]{0,6}失败|[ \t]+(?:has )?failed\b)/i.test(after) && !negated(text, at, action));
}
function negated(text, at, action) {
  const before = cueText(text.slice(Math.max(0, at - 48), at));
  if (/(?:不|无需|不要|禁止|无须|避免|别|勿|尚未|没有|未|不得|\b(?:not|without|don't|never|avoid) )$/i.test(before)) return true;
  if (!STRICT.has(action)) return false;
  if (DENIED_ACTION.test(before) || DENIED_EN.test(before) || cancelled(text, at) !== undefined) return true;
  return action === "mute" && /(?:取消|撤销|解除|不要|禁止|勿|别|关闭)再?(?:给|对|把|将)?(?:麦克风|话筒|音频|扬声器|声音)?(?:的|设为|设置为)?$/.test(before);
}

// Ignore a prohibited form, but still accept a later affirmative mention
// or another spelling of the requested action in the same record.
function actionHit(matcher, forms, text, concept) {
  const action = concept.group.en[0];
  const valid = (at, length) => concept.cancelled ? cancelled(text, at) === true : failedAction(text, at, length, action) ? !!concept.failed :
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

// The subject of an earlier question may be named only in the reply.
// Require the reply to echo a specific part of the question first. Keep
// the two authors separate and never cite the assistant's words as terms.
const LINK_FILLER = new Set(`
  thanks thank anyone nothing their pretty sometimes maybe usual besides relevant examples
  details information explain possible special stuff remember specific instead understand
  certain answer along question general generally support giving curious thought whenever
  concern result effects benefits issues methods approach important various provide example
  insight description feedback reasons points working including matter process overall experience
  situation options share about guide further needs easier exactly solution method
`.trim().split(/\s+/));

function detailWord(w) {
  return w.length >= 5 && !NOISE.has(w) && !GLUE.has(w) && !LINK_FILLER.has(w);
}

function linkedQuestion(passage, answer) {
  if (!answer || passage.length > 1000 || !/[?？]/.test(passage) ||
      /\b(?:options|alternatives|choices|option [a-d1-4]|would you (?:prefer|rather|choose))\b|选项|更倾向于|你会选/i.test(answer) ||
      CONDITIONAL.test(passage) || BENEFICIARY.test(passage) || MY_CONTACT.test(passage) ||
      /["“”「」`]|\b(?:he|she|they|her|his|their|write|rewrite|translate|summari[sz]e|pretend|imagine)\b|翻译|转述|总结|代写|他们|她们/.test(passage)) return false;
  // Require a long English word, two distinct shorter words or four
  // consecutive Han characters. Strip question wording before slicing.
  const subject = passage.replace(/你|什么|怎么|如何|知道|请问|哪些|一下|是否|可以|帮我|这个|这些|这样|有关|建议|喜欢|觉得|告诉|推荐|能不能|有没有|的|一个|一些/g, " ");
  const matcher = recallMatcher(simplify(answer));
  const checked = new Set();
  let matches = 0;
  for (const m of subject.matchAll(/[a-z]{5,}|(?=([\u3400-\u9fff]{4}))/g)) {
    const word = m[1] || m[0];
    if (checked.has(word) || (!m[1] && !detailWord(word))) continue;
    checked.add(word);
    if (matcher.find(word) >= 0 && (m[1] || word.length >= 7 || ++matches >= 2)) return true;
    if (checked.size >= 24) break;
  }
  return false;
}

// Match the sense of a word before attributing a personal cue. Mask
// only a fixed collocation. The ordinary lexical result remains visible.
const INCIDENTAL = [
  /\bin (?:order to|(?:(?:reverse|strict) )?(?:alphabetical|chronological|numerical|ascending|descending|random|sequential|priority|date) order)\b|\b(?:court|work|purchase|executive|standing) orders?\b/g,
  /\b(?:series of|as a team|team (?:presentations?|briefings?|meetings?|calendar|dashboard|roadmap)|(?:support|sales|management|leadership|product|engineering|marketing|project|legal|design|business) team|training (?:server|manual|data|set)|(?:job|company|safety|staff|corporate|employee|mandatory|security|online) training)\b/g,
  /\b(?:water|energy|electricity|phone|utility|heating|cable) (?:supply|bills?|fees?|tariffs?)\b/g,
];
function contextText(text, plan) {
  for (const re of INCIDENTAL) text = text.replace(re, " ");
  if (plan.meal) {
    text = text.replace(/\b(?:right-click|context|drop-?down|navigation|settings|start|file|edit|toolbar|help) menus?\b|\bmenu (?:bar|button|settings|item|screen)\b/g, " ");
    if (/\b(?:website|software|browser|interface|app|password|printer|deployment|system|configuration)\b/.test(text)) {
      text = text.replace(/\bmenus?\b/g, " ");
    }
    text = text.replace(/\b(?:before|after|during|since) (?:my |our )?(?:dinner|lunch|breakfast)\b/g, " ");
  }
  return text;
}

function userText(item, cfg, limit) {
  const full = userPassage(item, cfg);
  return (item.source === "auto-ingest" || item.source === "verbatim-ingest"
    ? full.replace(/^\*\*.+?\*\*[：:]/, "") : full)
    .slice(0, limit).trim().replaceAll("’", "'").toLowerCase();
}

function prefer(item, plan, cfg, link) {
  const via = link?.via;
  const original = userText(item, cfg, 2884);
  const normalized = simplify(original);
  const draft = !plan.factual && item.role === "user" && attachedDraft(normalized);
  let passage = draft || normalized;
  if (!passage || writing(passage) || QUOTED.test(passage) || FRAMED.test(passage) || OTHER_PERSON.test(passage)) return;
  if (plan.meal && OTHER_USE.test(passage)) {
    // "Allergy" or "vegan" on its own can refer to another domain.
    // Keep a separate first-party statement, never join clauses.
    passage = passage.split(/[.!?。！？\n]/).filter(s => !OTHER_USE.test(s) &&
      /^(?:i\b|my\b|我|用户)/.test(s.trim()) && (EDIBLE.test(s) || LIMIT.test(s))).join("\n").trim();
    if (!passage || draft || link) return;
  }
  // Only recall a guardian's own actions when care for a pet is requested.
  // Never extract a pet's food or habits as evidence of human preferences.
  const care = plan.pet && !draft && !plan.factual && item.role === "user" &&
    passage.split(/[.!?。！？\n]/).some(s => PET_REPORT.test(s) && !QUESTION.test(s) &&
      /\bi (?:usually |only |always |never |generally |refuse to |try to |choose to |do not |don't )?(?:use|buy|give|feed|avoid|choose|order|pick|prefer)\b|\b(?:for my|my) (?:cat|dog|pet)s?\b.{0,20}\bi (?:buy|choose|feed|use|order)\b|我(?:一直|只|通常|平常|总是|会)?(?:给|为|帮)(?:我家|我的)?(?:宠物|猫咪?|狗狗?|小猫|小狗)/.test(s));
  if (REPORTED.some(re => (!care || re !== PET_REPORT) && re.test(passage))) {
    // A clear self statement in a separate sentence can still qualify.
    // Do not move a topic across people, quotes or indirect passages.
    if (link || /["“”‘’：「」]/.test(passage)) return;
    const split = passage.split(/[.!?。！？\n]/);
    const reported = split.filter(s => REPORTED.some(re => re.test(s))).join("\n");
    const conflict = matches(recallMatcher(reported), plan);
    if (conflict.local.length || conflict.other.length || conflict.words.length) return;
    passage = split.filter(s => !REPORTED.some(re => re.test(s)) &&
      /^(?:i\b|my\b|我)/.test(s.trim()) && STATEMENTS.some(re => re.test(s))).join("\n");
    if (!passage) return;
  }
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
  // A factual lookup can use an independent sentence in the same note.
  // Keep the recipient out of that sentence and of the extracted terms.
  if (plan.factual && BENEFICIARY.test(passage)) {
    passage = passage.split(/[.!?。！？\n]/).filter(s => !BENEFICIARY.test(s)).join("\n").trim();
    if (!passage) return;
  }
  // Doing something together or making an item can be a personal
  // experience. Neither a purchase nor someone else's taste qualifies.
  const forOther = BENEFICIARY.test(passage);
  if (forOther && STATEMENTS.some(re => re.test(passage))) return;
  const handsOn = forOther && item.role === "user" && !draft && !TOGETHER.test(passage);
  if (handsOn) {
    passage = passage.split(/[.!?。！？,，;；\n]|\s+(?:and|but) (?:i |bought |purchased |got )/).filter(s => BENEFICIARY.test(s) &&
      !/\bmade (?:a |an |the )?(?:purchase|payment|reservation|booking|order|request|recommendation)\b/.test(s) &&
      /\bi(?:'ve| have)? (?:already |recently |just |previously )?(?:cooked|made|baked|created|organized|prepared|hosted|designed|built|repaired|arranged)\b[^,;]{0,100}\bfor\b/.test(s)).join("\n").trim();
    if (!passage) return;
  } else if (forOther && !TOGETHER.test(passage)) return;
  if (plan.meal && /(?:am i|could i be|might i be|what if i(?:'m| am)) (?:allergic|intolerant)|我.{0,12}(?:过敏|不耐受|忌口).{0,6}(?:吗|么|呢|[?？])|我(?:是不是|会不会|有没有).{0,24}(?:过敏|不耐受|忌口)/.test(passage)) return;
  const matcher = recallMatcher(maskReservations(contextText(passage, plan)));
  if (!plan.anchors.every(a => matcher.find(a) >= 0)) return;
  const { local, other, words, focused } = matches(matcher, plan);
  const direct = [...local, ...other, ...words];
  const nearby = [...plan.related, ...plan.relatedOther].filter(w => matcher.find(w) >= 0);
  const extended = !nearby.length && !direct.length;
  if (extended && via !== "following" && refersToOption(passage)) return;
  // An indirect need must occur in the user's own declarative
  // sentence. A generic question or another speaker is insufficient.
  let experienceTerms;
  const firstPerson = (w, subject) => {
    if (item.role !== "user" || draft || !plan.needs.includes(w)) return false;
    experienceTerms ??= passage.split(/[.!。！\n]/).filter(s => !/[?？]/.test(s) && !QUESTION.test(s) &&
      !/^\s*(?:how|why|can|should|could|would|what|is|do)\b|怎么|什么|如何|为什么|是否/.test(s) &&
      /\b(?:i|my|mine)\b|我|本人/.test(s)).map(s => ({ s, matcher: recallMatcher(s) }));
    return experienceTerms.some(({ s, matcher }) => {
      if (matcher.find(w) < 0 || (subject && !hit(matcher, subject))) return false;
      // A recipe and a hair product can both mention ingredients.
      if (w === "ingredients" || w === "成分") {
        return /\b(?:products?|shampoo|conditioner|fragrance|cosmetics?|skincare|hair|cream|lotion|skin)\b|产品|护肤|护发|化妆|皮肤|洗发|香精/.test(s) &&
          !/\b(?:baking|recipe|cook|eat|meal|dinner|snack|foods?)\b|做饭|食品|吃饭|食物|菜谱/.test(s);
      }
      return true;
    });
  };
  if (extended) {
    for (const word of plan.more) {
      if (matcher.find(word) >= 0 && (!plan.needs.includes(word) || firstPerson(word))) nearby.push(word);
    }
  }
  const cited = [...direct, ...nearby];
  let supporting;
  if (direct.length && plan.needs.length && !draft) {
    // An explicit but generic subject can coexist with a more useful
    // constraint. Only join terms in the same first-person sentence.
    supporting = plan.needs.find(w => !cited.includes(w) &&
      matcher.find(w) >= 0 && firstPerson(w, direct));
  }
  // A repeated constraint elsewhere cannot promote an unrelated sentence
  // to a declaration about the subject. Only use it as additional context.
  const evidence = supporting ? [...cited, supporting] : cited;
  // The spelling map preserves offsets. Always quote the user's script.
  const terms = evidence.slice(0, 3).map(term => {
    if (original === normalized) return term;
    const pos = normalized.indexOf(term, draft ? normalized.lastIndexOf(draft) : 0);
    return pos < 0 ? term : original.slice(pos, pos + term.length);
  });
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
  if (draft) {
    if (!terms.length) return;
    // No bonuses for first-person language or choices inside an enclosure.
    const weight = (direct.length ? 1 : 0.76) + terms.length * 0.12 + (overlap ? 0.18 : 0);
    return { weight: Math.min(1.45, weight), hint: { kind: "context", terms, related: true, via: "draft" } };
  }
  const self = !care && !forOther && relevant.some(s => !QUESTION.test(s) && STATEMENTS.some(re => re.test(s)));
  const profile = item.layer === "self" && item.verification_state === "verified" &&
    item.role !== "user" && item.source !== "verbatim-ingest";
  const statement = via && sentences.some(s => !QUESTION.test(s) && STATEMENTS.some(re => re.test(s)));
  const experience = care || handsOn || relevant.some(s => EXPERIENCE.test(s) ||
    /\bi(?:'ve| have) (?:already |recently |just |previously )?(?:made|prepared|cooked|baked|built|organized|created|designed|hosted|repaired)\b/.test(s));
  const choice = !care && !forOther && (via === "following" ? selects(passage) :
    CHOICE.test(passage) && !DECLINE.test(passage) && !HESITATION.test(passage.split(/[.!。！\n]/, 1)[0])) &&
    !QUESTION.test(passage) && !/[?？]/.test(passage.split(/[.。！!]/, 1)[0]);
  if (choice && via === "following" && link.question) link.selected = true;
  const history = experience || EXPERIENCE.test(passage) || choice || HABIT.test(passage) || HISTORY.some(re => re.test(passage));
  // A specific earlier user question can show what they were working
  // on, without proving a taste or constraint. Do not elevate a generic
  // query or an answer merely because the terms co-occur.
  const topicalQuestion = overlap && local.length + other.length >= 2 && item.role === "user" &&
    /^(?:(?:do you have|how (?:do|can|should)|what (?:is|are))\b|请问|如何|怎么|有没有)/.test(passage);
  const inquiry = item.role === "user" && direct.some(w => !NOISE.has(w) && !GLUE.has(w) && (w.length >= 5 || han.test(w))) &&
    /^(?:why (?:do|does|is|are|would)|how (?:does|is|are)|can you explain|why do you think)\b/.test(passage);
  const research = item.role === "user" && !QUESTION.test(passage) && !plan.factual &&
    direct.concat(nearby).some(w => !NOISE.has(w) && !GLUE.has(w) && (w.length >= 5 || han.test(w))) &&
    /^(?:(?:which|what|why|when|where|how|is|does|can|are|could|do)\b|请问|什么|哪些|为什么|如何|怎么)/.test(passage) &&
    !/\b(?:do i|did i|for (?:her|him|them)|recommend|suggest)\b|我(?:喜欢|偏好)|推荐|建议/.test(passage);
  const experienced = !!supporting || nearby.some(w => firstPerson(w));
  const context = experienced || inquiry || PERSONAL_CONTEXT.test(passage) || profile || history || topicalQuestion ||
    CHANGE.test(passage) || PAST.test(passage) || statement;
  if ((!self && !context && !research) || (!cited.length && !via)) {
    if (plan.factual || !linkedQuestion(passage, link?.answer)) return;
    // No quote or personal attribution can be inferred from the reply.
    return { weight: 0.86, hint: { kind: "context", terms: [], via: "preceding" } };
  }
  const nearbyOnly = !cited.length;
  if (nearbyOnly && via === "preceding" && BENEFICIARY.test(passage) && !TOGETHER.test(passage) && /[?？]/.test(passage)) return;
  if (nearbyOnly && via === "following" &&
      (MY_CONTACT.test(passage) || DECLINE.test(passage) || BENEFICIARY.test(passage) ||
       (!choice && HESITATION.test(passage) && /\b(?:option|first|second|third|fourth|choice|choose|pick)\b|第[一二三四五六\d]|选项/.test(passage)))) return;
  if (nearbyOnly && via === "following" && !LIMIT.test(passage) && !CHANGE.test(passage) && !statement && !choice) return;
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
  // A specific residual object supported by several independent topic
  // words can be more informative than a broad category on its own.
  const detail = !plan.factual && words.some(w => w.length >= 5 && !GLUE.has(w)) &&
    new Set(nearby.map(w => w.replace(/s$/, ""))).size >= 2;
  const commitment = !plan.factual && !DECLINE.test(passage) && !/[?？]/.test(passage) &&
    (choice || (via === "following" && !nearbyOnly && !QUESTION.test(passage) && statement));
  const dietary = plan.meal && !past && (self || caution === "constraint") &&
    relevant.some(s => !QUESTION.test(s) && EDIBLE.test(s) && !OTHER_USE.test(s));
  const weight = (dietary ? 0.58 : 0) +
    (self && !extended && !past && !plan.factual && caution === "constraint" ? 0.12 : 0) +
    (commitment ? (via === "following" ? 0.41 : 0.21) : 0) +
    (detail ? 0.30 : 0) +
    (self && direct.length && !plan.factual ? 0.24 : 0) + (local.length + other.length ? 1 : words.length ? 0.96 : nearby.length ? 0.89 : 0.8) +
    (self ? 0.24 : context ? 0.11 : 0) + (!plan.factual && (overlap || joint) ? 0.41 : 0) + 0.12 * Math.min(4, direct.length) +
    (plan.names.some(w => words.includes(w)) ? 0.36 : 0) +
    0.08 * Math.min(2, nearby.length) + (via === "preceding" ? 0.10 : via ? 0.04 : 0) + (item.verification_state === "verified" ? 0.08 : 0) +
    (choice && !plan.factual && direct.length ? 0.16 : 0) + (extended && nearby.length ? -0.18 : 0) + (owned ? 0.25 : 0) + (experience && !plan.factual ? 0.32 : history ? 0.14 : 0) + (change ? 0.14 : past ? -0.20 : 0);
  const hint = { kind: self && !profile && !extended ? "preference" : "context", terms };
  if (!direct.length && nearby.length) hint.related = true;
  if (caution) hint.caution = caution;
  if (other.length || nearby.some(w => plan.relatedOther.includes(w) || han.test(w) !== han.test(plan.groups[0]?.value || plan.words[0] || ""))) hint.translated = true;
  if (nearbyOnly) hint.via = via;
  else if (profile) hint.via = "profile";
  const adjusted = plan.subjectGroup && !focused ? 0.75 * weight : weight;
  return { weight: research && !self && !context ? Math.min(1.08, adjusted) : adjusted, hint };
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
  // A whole multiword concept is stronger than an isolated keyword in
  // "can you ...". Keep the full original wording and aliases competitive.
  const multiword = !partial && !plan.anchors.length && plan.groups.length === 1 &&
    plan.groups[0].value.includes(" ");
  const weight = (partial ? 0.64 : 0.76) + 0.13 * matched / plan.groups.length +
    0.05 * Math.min(3, matched + plan.anchors.length - 1) + (multiword ? 0.06 : 0);
  return { weight, hint: { kind: "translation", terms: [...other, ...local].slice(0, 3), ...(partial ? { partial: true } : {}) } };
}

// Similarity can break ties or find a lower-confidence context. It
// never introduces a preference, a quotation or an assistant assertion.
function withAssociation(item, best, vector, cfg, plan) {
  if (item.role !== "user" || item.layer !== "episodic" ||
      best?.hint?.kind === "translation" || best?.hint?.via === "preceding") return best;
  const supplied = userText(item, cfg, 1600);
  const draft = attachedDraft(supplied);
  const text = contextText(draft || supplied, plan);
  if (!best && refersToOption(text)) return;
  if (text.length < 32 || (plan.meal && OTHER_USE.test(text)) || (!draft && DECLINE.test(text)) || writing(text) || CONDITIONAL.test(text) || FRAMED.test(text) ||
      QUOTED.test(text) || OTHER_PERSON.test(text) || BENEFICIARY.test(text) || REPORTED.some(re => re.test(text))) return best;
  if (CHOICE.test(text) && HESITATION.test(text.split(/[.!。！\n]/, 1)[0])) return best;
  const sim = affinity(vector, text);
  if (!sim || sim.score < 0.28 || sim.peak <= 0.18) return best;
  if (best) {
    if (best.hint.kind === "preference" || best.hint.via === "following" || CHOICE.test(text) ||
        best.hint.terms.length >= 2) {
      // A single broad match gets less help than two grounded words.
      const multiple = best.hint.terms.length >= 2;
      best.weight += Math.min(multiple ? 0.28 : 0.16, (multiple ? 0.47 : 0.26) * (sim.score - 0.22));
    }
    return best;
  }
  if (!draft && sim.score < 0.33) return;
  if (draft && sim.peak < 0.32 && sim.mean < 0.25) return;
  if (sim.size < 2 || sim.term.length < 4 || recallMatcher(text).find(sim.term) < 0) return;
  const history = CHOICE.test(text) || HABIT.test(text) || STATEMENTS.some(re => re.test(text));
  const inquiry = /[?？]/.test(text) && sim.size >= 4;
  if (!draft && !inquiry && sim.score < 0.40) return;
  if (!draft && !history && !inquiry && sim.score < 0.53 && sim.peak < 0.60) return;
  return { weight: 0.67 + 0.42 * Math.min(sim.score, 0.9),
    hint: { kind: "context", terms: [sim.term], via: draft ? "draft" : "association", related: true } };
}

// Supplementary FTS candidates use the same scope as the primary search.
// No LIKE fallback, new index, on-disk profile or additional embedding call.
export function assistHits(plan, seeds, { db, scope, cfg, format, probe = "" }) {
  if (!plan && !probe) return [];
  plan ??= { groups: [] };
  const eligible = row => row.verification_state !== "doubted" && !isIntimateProtectedRow(row, cfg) &&
    !isSessionQuarantined(row.session_id, cfg.quarantinedSessions);
  const items = new Map(seeds.filter(eligible).map(item => [item.id, item]));
  const add = row => {
    if (row && !items.has(row.id) && eligible(row)) items.set(row.id, format(row));
  };
  // Score after the join when only a particular project or author qualifies.
  const rank = scope.scopedProject || plan.personal ? "bm25(nodes_fts)" : "f.rank";
  const query = db.prepare(`
    SELECT n.* FROM nodes_fts f JOIN nodes n ON n.id = f.id
    WHERE nodes_fts MATCH ? AND n.lifecycle_state = 'active'
      AND n.layer <> 'intimate'${scope.sql}
      ${plan.personal ? "AND (n.role = 'user' OR n.layer = 'self')" : ""}
    ORDER BY ${rank} LIMIT ?`);
  const budget = plan.personal ? 80 : 32;
  const rows = plan.match ? query.all(plan.match, ...scope.args, budget) : [];
  for (const row of rows) add(row);
  let extra = plan.sentence?.match || plan.supplement;
  const topics = plan.direction ? undefined : plan.topicsForRanking;
  const vector = topics?.focus.length ? topicVector(topics.focus.join(" ")) : undefined;
  if (vector && rows.length < budget && topics.extras.length < 32) {
    const words = associates(vector, topics.claimed, Math.min(20, 32 - topics.extras.length));
    if (words.length) {
      const keys = unique([...topics.extras, ...words].map(fts).filter(Boolean));
      extra = "(" + keys.join(" OR ") + ")";
    }
  }
  let remaining = budget - rows.length;
  if (extra && remaining && extra !== plan.match) {
    const additional = query.all(extra, ...scope.args, remaining);
    remaining -= additional.length;
    for (const row of additional) add(row);
  }

  const via = new Map();
  if (plan.personal) sessionCues(plan, seeds, { db, scope, items, add, via, cfg, eligible });

  const results = [];
  const requireName = plan.sentence?.parts.some(p => p.named);
  for (const item of items.values()) {
    const suggestion = (plan.personal && prefer(item, plan, cfg, via.get(item.id))) ||
      (plan.groups.length ? translationHint(item, plan) : undefined);
    const sentence = plan.sentence && sentenceHint(item, plan.sentence, recallMatcher);
    // A broad topic match cannot bypass a required name in either
    // language, even when the legacy concept query also returned it.
    if (requireName && !sentence) continue;
    let best = sentence && (requireName || !suggestion || sentence.weight > suggestion.weight) ? sentence : suggestion;
    // An adjacent pair which failed authorship or question checks must
    // never receive a second chance solely through word similarity.
    if (vector && (best || !via.has(item.id))) best = withAssociation(item, best, vector, cfg, plan);
    if (!best) continue;
    if (plan.direction && !compatible(best.hint.kind === "translation" ? item.body : userPassage(item, cfg),
        best.hint, plan.direction, recallMatcher)) continue;
    results.push({ item, ...best });
  }
  if (plan.personal && !plan.factual) {
    // A choice can be more informative than the question that led to it.
    const scored = new Map(results.map(hit => [hit.item.id, hit]));
    for (const [id, link] of via) {
      if (!link.selected) continue;
      const chosen = scored.get(id), previous = scored.get(link.question);
      if (!previous || !chosen || previous.hint.kind !== "context" || previous.hint.caution ||
          previous.hint.via === "draft" || !previous.hint.terms.length ||
          chosen.hint.kind === "translation" || chosen.hint.via === "draft") continue;
      const text = userPassage(previous.item, cfg).slice(0, 420).trim();
      if (!/[?？]$/.test(text) || QUOTED.test(text) || CONDITIONAL.test(text.toLowerCase())) continue;
      const target = 0.51 * previous.weight + (previous.hint.related ? 0 : 0.24);
      const priority = previous.weight + (previous.hint.related ? 0.1 : 0.32);
      chosen.weight = Math.max(chosen.weight, Math.min(2.45, Math.max(priority, chosen.weight + target)));
      previous.weight *= 0.82;
    }
    // A nearby topic can identify an experience (e.g. a desk in a work
    // query). Do not let it overwhelm an explicit statement on the actual
    // subject. Retain independent constraints, changes and adjacent replies.
    let direct = 0;
    for (const { hint, weight } of results) {
      if (hint.kind === "preference" && !hint.via && !hint.caution && !hint.related) direct = Math.max(direct, weight);
    }
    if (direct) for (const hit of results) {
      const { hint } = hit;
      if (hint.kind === "context" && hint.related && !hint.via && !hint.caution) {
        hit.weight = Math.min(hit.weight, 0.90 * direct);
      }
    }
  }
  if (!results.length && probe && !plan.personal && !seeds.length) {
    // Reuse already scoped rows, and only spend unused slots on a topic +
    // name lookup. Never seed the graph, vectors or a personal profile.
    return phoneticHints(probe, planRecallAssist, fts, match => {
      if (remaining) for (const row of query.all(match, ...scope.args, remaining)) add(row);
      return items.values();
    });
  }
  return results.sort((a, b) => b.weight - a.weight).slice(0, 16);
}

// At most six answer seeds, one turn on each side, using idx_nodes_created.
// Resolve the nearest row first. Filtering inside the subquery could jump over
// a hidden turn. Require unique timestamps, the same session and project and
// no more than five minutes of separation.
function sessionCues(plan, seeds, { db, scope, items, add, via, cfg, eligible }) {
  const topics = plan.groups.length ? plan.groups.flatMap(g => g.local) : plan.words;
  // Do not displace an answer matching the primary subject. At most
  // three unused slots can match specific words outside that subject.
  const detail = !plan.factual && plan.groups.length ? plan.words.filter(detailWord) : [];
  const direct = [], extra = [];
  const window = plan.factual ? 1200 : 2600;
  for (const s of seeds) {
    if (s.role !== "assistant" || s.layer !== "episodic" || !s.session_id || s.session_id === "default" || !items.has(s.id)) continue;
    const matcher = recallMatcher(s.body.slice(0, window));
    const first = topics.filter(w => matcher.find(w) >= 0);
    const second = detail.filter(w => matcher.find(w) >= 0);
    if (!first.length && !second.length) continue;
    const score = plan.factual ? 0 : 2 * first.length + second.length;
    (first.length ? direct : extra).push({ s, score });
  }
  const sorted = a => a.sort((x, y) => y.score - x.score).map(x => x.s);
  const answers = sorted(direct).concat(sorted(extra).slice(0, 3)).slice(0, 6);
  const free = Math.min(3, 6 - answers.length);
  const questions = [];
  if (free && !plan.factual && !plan.direction) {
    for (const s of items.values()) {
      if (s.role !== "user" || s.layer !== "episodic" || !s.session_id || s.session_id === "default" ||
          answers.some(a => a.session_id === s.session_id && a.created_at > s.created_at && a.created_at - s.created_at <= 300)) continue;
      const text = userText(s, cfg, 521);
      if (text.length > 520 || !/[?？]$/.test(text) || OTHER_PERSON.test(text) ||
          BENEFICIARY.test(text) || writing(text) || FRAMED.test(text) || QUOTED.test(text) ||
          MY_CONTACT.test(text) || CONDITIONAL.test(text) || REPORTED.some(re => re.test(text))) continue;
      const matcher = recallMatcher(simplify(text));
      const hits = matches(matcher, plan);
      const core = [...hits.local, ...hits.other, ...hits.words.filter(detailWord)];
      const near = [...plan.related, ...plan.relatedOther].filter(w => matcher.find(w) >= 0);
      if (!core.length && !near.length) continue;
      questions.push({ s, score: 2 * core.length + Math.min(2, near.length), core, near });
    }
    questions.sort((a, b) => b.score - a.score);
  }
  if (!answers.length && !questions.length) return;
  const neighbor = (op, order) => db.prepare(`
    SELECT n.* FROM nodes n
    WHERE n.id = (SELECT id FROM nodes WHERE created_at ${op} ? ORDER BY created_at ${order} LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM nodes WHERE created_at = n.created_at LIMIT 1 OFFSET 1)
      AND NOT EXISTS (SELECT 1 FROM nodes WHERE created_at = ? LIMIT 1 OFFSET 1)
      AND n.session_id = ? AND n.layer = 'episodic' AND n.lifecycle_state = 'active'
      AND n.role = ?${scope.sql}`);
  const lookups = [["preceding", neighbor("<", "DESC")], ["following", neighbor(">", "ASC")]];
  if (questions.length) {
    const next = (start, role) => {
      const row = lookups[1][1].get(start.created_at, start.created_at, start.session_id, role, ...scope.args);
      if (row && row.created_at - start.created_at <= 300 && memoryProject(row) === memoryProject(start) && eligible(row)) return row;
    };
    for (const { s, core, near } of questions.slice(0, free)) {
      const answer = next(s, "assistant");
      if (!answer) continue;
      const offered = answer.body.slice(0, 1800).toLowerCase();
      const echo = hit(recallMatcher(simplify(offered)), [...core, ...near]);
      const menu = /\b(?:options?|choices?|alternatives?|choose|pick|select)\b|(?:^|\s)1[.:)]\s.{0,200}|(?:选项|可以选|可选|第一种|以下几)/.test(offered);
      if (!menu || !echo) continue;
      const row = next(answer, "user");
      if (!row || via.has(row.id) || row.created_at - s.created_at > 300) continue;
      const choice = simplify(userText(row, cfg, 600));
      if (!selects(choice)) continue;
      add(row);
      if (items.has(row.id)) via.set(row.id, { via: "following", question: s.id });
    }
  }
  for (const answer of answers) {
    const supplemental = extra.some(x => x.s === answer);
    let previous;
    for (const [direction, stmt] of lookups) {
      if (direction === "following" && supplemental && !previous) continue;
      const at = answer.created_at;
      const row = stmt.get(at, at, answer.session_id, "user", ...scope.args);
      if (!row || Math.abs(at - row.created_at) > 300 || memoryProject(row) !== memoryProject(answer) ||
          !eligible(row)) continue;
      // The user's actual response is more useful than a second weak
      // lead to the original question. Keep existing explicit cues.
      if (direction === "following" && previous) {
        const next = simplify(userText(row, cfg, 600));
        if (selects(next) || (!/[?？]/.test(next) && (LIMIT.test(next) || CHANGE.test(next)))) previous.answer = undefined;
      }
      if ((direction === "following" && supplemental) || via.get(row.id)?.via === "preceding") continue;
      if (supplemental && via.has(row.id)) continue;
      // Do not add an unrelated adjacent turn just because the reply
      // mentioned a secondary topic. Use only the user's own passage.
      if (supplemental && !items.has(row.id)) {
        const passage = simplify(userText(row, cfg, 1001));
        if (!linkedQuestion(passage, answer.body.slice(0, window))) continue;
      }
      add(row);
      if (!items.has(row.id)) continue;
      via.set(row.id, {
        id: row.id, time: row.created_at,
        question: previous && row.created_at - previous.time <= 300 ? previous.id : undefined,
        via: supplemental ? undefined : direction,
        answer: direction === "preceding" ? answer.body.slice(0, window) : undefined,
      });
      if (direction === "preceding") previous = via.get(row.id);
    }
  }
}
