// A matched session supplies candidate locations, never evidence on its own.
// Prefer an attributed measure or event to advice and repeated questions.
// No SQL, model state or new source of truth here.
import { recallMatcher } from "./tokenizer.mjs";

const generic =
  /^(?:use|using|attend(?:ed)?|visit(?:ed)?|do|was|own|have|set|bought|time|exercise|trying|working|currently|used|many|number|pages|new|last|help|tell|event|attending|total|before|days|friend|friends|months?|years?|related|money|average|per|different|device|types?|other|from|did|items?|things?|services?|times?|以前|最近|现在|什么时候|之前|上次|后来|我家|当时|总共|多少|那次|哪些|几个|什么|分别|一共|买过|去过|用过|花费|开始|还是|刚才|时间|有没有|了几|几次|几天|我有|我的|入手|东西)$/iu;
const retract =
  /说错|改口|作废|更正|收回|不算|取消了|退掉|没买|没去|没花|没参加|不是我|别记|虚构|仅供|举例|示例|例子|假如|如果|假设|据说|转述|请忽略|\b(?:retract|incorrect|correction|ignore|cancelled|canceled|fictional|pretend|hypothetical|suppose|never mind|didn['’]t|hadn['’]t|not really|actually no|instead of|for example)\b/iu;
const uncertain =
  /可能|准备|计划|以后|打算|想要|还没|尚未|不确定|希望|建议|推荐|别人|同事|朋友|他家|她家|[“”「」]|(?:邻居|哥哥|弟弟|姐姐|妹妹|妈妈|爸爸).{0,3}(?:花|去|有|在|买|参加)|\b(?:they|their|he|she|hers?|his|my (?:friend|sister|brother|neighbor|colleague|coworker|wife|husband|son|daughter)|probably|might|would like|going to|planning|considering|thinking (?:of|about)|available to|need advice|may have|without ever|if i|hope to|should i|advice|any tips|recommend|for someone|want to)\b/iu;
const firstPerson = /\b(?:i|i['’]ve|my|mine|our|we)\b|我|咱/iu;
const when =
  /\b(?:today|yesterday|last (?:night|weekend|month|week|year)|(?:hours?|months?|weeks?|days?|years?) ago|recently|since|just|lately|earlier)\b|[今昨明前][天晚早]|上周|上个月|去年|那天|当时|最近|前几天|刚刚|年前|天前|周前|月前|年初|年底/iu;
const routine =
  /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekly|every (?:week|day|month|morning|night)|daily)\b|每(?:周|天|星期|个月)|(?:周|星期|礼拜)[一二三四五六日天]/iu;
const habit =
  /\b(?:usually|always|every|attend|take|joined|started|go to|training|class(?:es)?)\b|每|都去|坚持|经常|固定|报名|参加|上课|训练/iu;
const own =
  /\b(?:my (?:own |new |old |first |current )?(?!friends?\b)|i (?:own|have|keep|bought|got)|i['’]ve (?:got|been (?:using|playing|wearing)))\b|我(?:家|的|有|养了|买了|平时用|一直用|收藏了)/iu;
const event =
  /\b(?:i|we)(?:['’]ve| have)? (?:(?:just|also|finally|actually|already|recently|previously|even|once|personally|first|really) ){0,3}(?:had|saw|took|got|bought|went|did|made|paid|spent|met|flew|gave|tried|baked|rode|won|ran|set up|\w{4,}ed)\b|(?:我|我们|我家)(?:上周|昨[天晚]|刚刚|刚|已经|曾经|之前|还|也|又|去年|自己|亲自|终于|最近|在.{1,9}?)?(?:买|花|用|付|修|跑|去|换|收到|养|练|做|看|参加|报名|办|入手|学|订|装|升级|搭|到|吃|喝)(?:了|过|好|完|到)/iu;
const numbered =
  /\b(?:i|we) (?:(?:currently|also|actually|already|now|still|only) )?(?:have|own|collect|keep|completed|bought|took|finished|attended) (?:about |over |exactly )?(?:[1-9]\d{0,3}|one|two|three|four|five|six|seven|eight|nine|ten|a dozen)\b|\bmy (?:previous |first |last )?\d{1,3} [a-z]|(?:我|咱)(?:家|现在|已经|一共|总共|目前|自己|最近|还|有过|以前){0,3}(?:有|买了|收藏了|参加了|上了|报了|做了|去过|完成了|跑了|养了|收了)(?:大约|整整|将近)?[\d一二三四五六七八九十百千两]+[门项个台本次件套条只匹块场堂节把张枚辆盆趟种天周月年]/iu;
const price =
  /[$¥￥€£]\s*\d|[\d一二三四五六七八九十百千万]+(?:\.\d+)?\s*(?:dollars?|euros?|yuan|usd|块|元|日元|人民币)/iu;
const payment =
  /\b(?:i|we) (?:spent|paid|bought|ordered)|\b(?:and |it )(?:spent|paid|cost)\b|我.{0,20}(?:花了|用了|付了|买了|支付|实付|付款|交了)/iu;

// Count only details bound to a subject in the same statement. Trim an
// unrelated trailing request for *matching*, never for the returned quote.
const attribution =
  /他(?:的|说)|她(?:的|说)|他们|她们|代购|转发|复制|引用|原文|台词|文案|假装|冒充|希望|听说|建议我|推荐我|据说|他们说|别人说|没打算|并没有|我没有|我没|未曾|并非|没有买|从未|从没|发给我|发来|朋友的|\b(?:someone else|a friend['’]s|he said|she said|my friend['’]s|did not|have not|would have|could have|not mine|not my|never had|never owned|quote|quoted|asked me to|said that)\b/iu;
const attended =
  /\b(?:i|we) (?:actually |recently |also |just |finally )?(?:attended|visited|joined|took part in|participated in|went to|got to|volunteered|saw|met|flew|had (?:a chance|the opportunity) to|was (?:at|in))\b|我.{0,12}(?:去过|参加了|去了|出席了|报名了|在.{1,12}看了)/iu;
const acquired =
  /\b(?:i|we) (?:also |actually |recently |just )?(?:got|bought|received|purchased|ordered|acquired|picked up|was given)\b|我(?:们|也|刚刚?|最近|去年|之前)?(?:买了|入手|收到了|添了|买过|得到了)/iu;
const repair = /\b(?:replaced|fixed|repaired|swapped|exchanged|traded in|upgraded)\b|修好|修了|换了|换掉|更换|升级/iu;
function scoreSentence(plan, intent, full, related) {
  const sentence = full
    .split(
      /(?:\s+-\s+|,\s*so\s+(?=something|i['’]m)|[,，]?\s+(?:and |but |so )?(?:i['’]m (?:thinking of|considering|wondering)|i (?:want to|need to|was wondering)|do you|can you)|[，,](?:请问|能不能|你能|现在想|我想问|要不|打算))/iu
    )[0]
    .trim();
  if (
    sentence.length < 4 ||
    sentence.length > 460 ||
    !firstPerson.test(sentence) ||
    uncertain.test(sentence) ||
    /[?？]$|^(?:what|how|where|when|why|do|you|can|could|would|is|which|should)\b|^(?:帮|请|怎么|如何|你)|\b(?:would|might|should|haven['’]t|hasn['’]t|not yet|(?:i|we) will|i['’]ll|intend to|want to|need help)\b/iu.test(
      sentence
    )
  )
    return;
  const match = recallMatcher(sentence);
  const exact = plan.terms.filter((t) => !generic.test(t.term) && t.term.length >= 2 && match.has(t));
  const category = related.filter((t) => match.has(t));
  const terms = [...new Set([...exact, ...category].map((t) => t.term))];
  const dated = when.test(sentence);
  const weight = (n) => ({
    terms,
    weight: n + Number(dated) + Number(!!category.length) * 0.3 + Math.min(2, exact.length) * 0.25,
    sentence: full,
  });
  if (
    intent.age &&
    /\b(?:i['’]m|i am|i turned) \d{1,3}(?=[,.!]| years? old\b|$)|我(?:今年|那年|刚满|当时|现在)?[\d一二三四五六七八九十百]+岁/iu.test(
      sentence
    )
  )
    return weight(10);
  if (!terms.length || (intent.price && !price.test(sentence))) return;
  if (intent.calendar && !intent.calendar.test(sentence)) return;
  if (intent.price && payment.test(sentence)) {
    // Do not transfer the cost across a second purchase or an accessory.
    if (
      /\b(?:but|and|while|although|instead|wanted|want|another|for my friend)\b|[、和与]|而是|另外|还想|打算|不包括|没花|退款/iu.test(
        sentence
      )
    )
      return;
    return weight(11);
  }
  if (intent.count && !intent.age && numbered.test(sentence)) {
    const amount = sentence.match(numbered);
    const object = sentence
      .slice(amount.index + amount[0].length - 1)
      .split(/[.!?，。、,;:]|\b(?:and|for|but|to|while|with|because|when|during|which|that)\b/iu)[0]
      .trim()
      .slice(0, 60);
    if (
      /\b(?:cases?|covers?|sleeves?|chargers?|batteries|accessor(?:y|ies)|holders?|adapters?|bags?|straps?|stickers?|stands?|boxes|manuals?|posters?|photos?)\b|(?:的)?(?:配套|练习册|手册|封皮|收纳|照片|外套|保护壳|教程|配件|贴纸|充电器|支架|挂件|玩具)/iu.test(
        object
      ) &&
      ![...category, ...exact].some((t) => object.toLowerCase().endsWith(t.term.toLowerCase()))
    )
      return;
    const owns = recallMatcher(object);
    if ([...exact, ...category].some((t) => owns.has(t))) return weight(12);
  }
  if (
    intent.habit &&
    routine.test(sentence) &&
    habit.test(sentence) &&
    /\b(?:i (?:usually |always |also |actually )?(?:attend|take|go to|participate|join|have|run|started)|we go|(?:just|recently) (?:started|joined))\b|我(?:每|固定|一般|经常|最近|通常|上周).{0,14}(?:去|上|练|打|学|参加|报名)/iu.test(
      sentence
    )
  )
    return weight(11);
  if (intent.repair && !repair.test(sentence)) return;
  // Account for the surrounding event, not merely "I went" or a brand name.
  if (
    intent.experience &&
    category.length &&
    /\b(?:seen |visited |treated |prescribed .{1,30})by my\b|\bmy (?:flight|visit|appointment|consultation) (?:to|with|from)\b|(?:我去|我在).{0,16}(?:看了|看过|见过|坐过|去过)/iu.test(
      sentence
    ) &&
    dated
  )
    return weight(10.6);

  if (intent.purchase && acquired.test(sentence) && (dated || category.length)) return weight(11);
  if (intent.own && own.test(sentence)) {
    const phrase =
      /\bmy (?:[a-z][\w-]* ){0,6}[a-z][\w-]*|(?:我(?:家里|的|家|有|一直用|收藏了|养了))[\u3400-\u9fff]{1,16}/giu;
    for (const poss of sentence.matchAll(phrase)) {
      const noun = recallMatcher(poss[0]);
      if (![...category, ...exact].some((t) => noun.has(t))) continue;
      if (
        /(?:^|[\s,])(?:i['’]ve been|i have been) (?:playing|using|wearing|taking|keeping|riding)\b|我(?:一直在用|一直用|平时用|家有|有|养了|收藏了|经常穿|在用)/iu.test(
          sentence
        )
      )
        return weight(11);
    }
  }
  if (
    intent.experience &&
    attended.test(sentence) &&
    (category.length || /\b(?:by the way|speaking of|incidentally|actually)\b|另外|对了|顺便说/iu.test(sentence)) &&
    (dated || /\b(?:at the|with|after|during|where)\b|当时|参加|之前|去年|去了/iu.test(sentence))
  )
    return weight(10);
}
export function evidenceIntent(query, plan) {
  if (
    !plan ||
    !plan.span ||
    !(plan.quantity || plan.sequence) ||
    /(?:你说|你给|你推荐|你建议|你列|助手|帮我|翻译|举例|如果|假设)|\b(?:you|your|assistant|imagine|example|hypothetical)\b/iu.test(
      query
    )
  )
    return;
  // Elapsed time needs an actual time unit, not a possession count.
  // Age and weekly frequency have their own evidence tests below.
  const duration =
    /\bhow (?:many|much|long) (?:hours?|seconds?|days?|months?|minutes?|years?|weeks?|time)\b|多久|几小时|多少(?:时间|小时|天|周|个月|分钟)|几(?:天|分钟|个月)/iu.test(
      query
    );
  const count = /\b(?:how many|number of|total|sum)\b|几[个回次件门项种场堂把张台家只]|多少|合计|一共|总共|哪些/iu.test(
    query
  );
  const own =
    /\b(?:do i (?:currently |now |still )?have|own|in my collection|do i use|acquire)\b|我(?:目前|现在|平时|家里|还|曾经|都|一直)*(?:有|收藏|养|用|持有|买过|拥有)/iu.test(
      query
    );
  const age =
    /\b(?:my age|how (?:old|many years) (?:am|was|will|would) i|older than me)\b|我.{0,6}(?:几岁|多大|年龄)/iu.test(
      query
    );
  if (
    duration &&
    !age &&
    !/\b(?:days?|times?) (?:a|per|each|every) (?:week|month|year)\b|(?:每|一)(?:周|月|星期|年)/iu.test(query)
  )
    return;
  const price = plan.measure === "price";
  const habit =
    /\b(?:how often|per week|a week|attend|typically|typical|class(?:es)?|routine|exercise|training)\b|每周|每个星期|每星期|一周|平时|每月|上课|健身|运动|训练/iu.test(
      query
    );
  const experience =
    /\b(?:when did|last time|what is the order|attend(?:ed)?|visit(?:ed)?|meet|acquire|replace|fix|purchase|buy|flew|travel)\b|买过|修过|去过|参加|看过|经历|几次|几场|哪天|什么时候/iu.test(
      query
    );
  const purchase = /\b(?:buy|bought|acquire|purchase|receive)\b|买过|入手|收过|收到/iu.test(query);
  const repair = /\b(?:fix|replace|repair|upgrade)\b|更换|修过|换过|升级/iu.test(query);
  const month =
    /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b|(?:1[0-2]|[1-9])月/iu.exec(
      query
    );
  const calendar = month && new RegExp(/月/u.test(month[0]) ? "(?<![0-9])" + month[0] : "\\b" + month[0] + "\\b", "iu");
  const performance =
    experience &&
    /\b(?:concerts?|musical events?|live performances?|gigs?)\b|演唱会|音乐会|音乐节|现场演出/iu.test(query);
  const subscription =
    /\b(?:streaming|subscription|video|music) (?:platform|service|app)s?\b|流媒体|视频会员|影视平台/iu.test(query) &&
    /\b(?:start(?:ed)?|using|latest|recently|last|subscribed?)\b|开始|订阅|最近|用过/iu.test(query);
  const kitchen = /\bkitchen\b|厨房|厨具/iu.test(query);
  const replace = repair && /\breplace\b|更换|换过/iu.test(query);
  if (count || own || age || price || habit || experience || purchase || repair || subscription || plan.compare)
    return {
      count,
      own,
      age,
      price,
      habit,
      experience,
      purchase,
      repair,
      calendar,
      performance,
      attendance: count && /\battend(?:ed)?\b|参加过|去过/iu.test(query),
      subscription,
      replace,
      kitchen,
    };
}

// Established activity can be incidental to a request ("... for my
// Tuesday ... class"). It needs both an independently specific subject
// and a first-person fact. Do not turn a request into a statement of use.
const speculative =
  /可能|仅仅|将来|想买|还想|想去|打算|准备|计划|希望|以后|同事|朋友|他们|他家|她的|从未|从没|并未|我没|没能|想学|暂时不|没打算|假设|\b(?:will|shall|would|might|should|planning|considering|want(?:ing)? to|about to|intend to|hope to|hoping to|supposed to|used to|wish|future|next|upcoming|dream|hypothetical|never|not|no longer|instead|don't|if|wanna|their|she|my (?:friend|brother|sister|neighbor|partner|child|son|daughter))\b/iu;
function incidental(plan, intent, related, parts) {
  if (!intent.habit && !intent.own && !intent.subscription && !intent.performance && !intent.replace) return;
  const text = parts.join(" ");
  const match = recallMatcher(text);
  const words = plan.terms.filter((t) => !generic.test(t.term) && match.has(t));
  const terms = [...new Set([...words, ...related.filter((t) => match.has(t))].map((t) => t.term))];
  const make = (sentence, reason, weight = 10.8) => ({ sentence, terms: terms.length ? terms : [reason], weight });
  for (const part of parts) {
    const s = part.trim();
    if (!s || s.length > 360 || speculative.test(s)) continue;
    if (
      intent.habit &&
      !intent.price &&
      routine.test(s) &&
      /(?:\bmy (?:[a-z]+\s+){1,7}(?:class|session|lesson|practice|workout|training|rehearsal|appointment|shift)\b|我(?:的|每周|每星期).{0,16}(?:课|训练|排练|值班))/iu.test(
        s
      ) &&
      /\b(?:with [a-z]+|at [0-9]|[0-9]+:[0-9]+)\b|[上下]午|晚上|[点时]半|[一二三四五六七八九十\d]点/iu.test(s) &&
      terms.length &&
      [...words, ...related].some((t) => recallMatcher(s).has(t))
    )
      return { ...make(s, "schedule", 11.4), scheduled: true };
    if (
      intent.own &&
      !intent.price &&
      !intent.calendar &&
      !/[?？]/u.test(s) &&
      /(?:\bmy (?:[a-z-]{2,18} ){0,3}[a-z-]+[.!]?$|(?:我的|我家的)[\u3400-\u9fff]{2,12}。?$)/iu.test(s) &&
      !/(?:\b(?:looking for|need|choose|help|buying) (?:a|another|the|my|one|some new)\b|正在挑|想要)/iu.test(s)
    ) {
      const obj = s.split(/\bmy |我的|我家的/iu).at(-1);
      const detail = parts.find(
        (p) =>
          p.trim() !== s &&
          !speculative.test(p) &&
          /\b(?:i['’]ve got|i (?:own|keep|have installed|keep using|have been using))\b|我(?:已经有|已经在用|每天都用|还养了|已经装了)/iu.test(
            p
          )
      );
      if (detail && words.some((t) => recallMatcher(obj).has(t))) return { ...make(s, "owned"), pair: true };
    }
    if (
      intent.performance &&
      !/[?？]/u.test(s) &&
      /\b(?:music|bands?|songs?|playlists?|shows?|performances?|concerts?)\b|音乐|乐队|歌曲|演出|歌手/iu.test(text) &&
      /(?:\bi(?:['’]ve| have)?\b[^?!.]{0,92}\b(?:saw|seen|watched) (?:them|her|him|[a-z]+(?: [a-z]+){0,3}) live (?:at|with|in|on)\b|我.{0,18}(?:看了|去听了|听过).{1,14}现场)/iu.test(
        s
      )
    )
      return { ...make(s, "live"), live: true };
    if (
      intent.subscription &&
      !/[?？]/u.test(s) &&
      (/\b(?:using|subscribed to) [A-Z][\w+.-]*/u.test(s) || /我/u.test(s)) &&
      /\b(?:streaming|watch(?:ed|ing)?|shows?|subscriptions?|episodes?)\b|追剧|看剧|会员|看电影|追番/iu.test(text) &&
      /(?:\bi(?:['’]ve| have) (?:also |recently )?been (?:using|subscribed to) [A-Z][\w+.-]*(?: [A-Z][\w+.-]*){0,3} (?:for (?:a few |a couple of |a |several |[0-9]+ |[a-z]+ )(?:days?|weeks?|months?|years?)|since (?:[A-Z][a-z]+|[0-9]{4}))\b|我(?:开始|已经|一直).{0,6}(?:在用|订阅|开通).{2,18}(?:个月|星期|周|年)了)/iu.test(
        s
      )
    )
      return make(s, /订阅|开通/u.test(s) ? "订阅" : /subscribed/iu.test(s) ? "subscribed" : "using");
    if (
      intent.replace &&
      !/[?？]/u.test(s) &&
      /(?:\b(?:i|we) (?:recently |just )?(?:donated|sold|discarded|retired|gave away|threw out|traded in) (?:my|our|the) old\b|我.{0,12}(?:捐了|扔了|送走|淘汰)旧)/iu.test(
        s
      ) &&
      /\b(?:upgrad(?:e|ed)|new one|replacement)\b|升级|新款|换新/iu.test(s) &&
      (related.some((t) => recallMatcher(s).has(t)) ||
        (intent.kitchen &&
          /\b(?:coffee maker|espresso machine|rice cooker|bread maker|tea kettle|coffee grinder)\b|咖啡机|电饭锅|面包机|豆浆机|研磨机/iu.test(
            s
          )))
    )
      return {
        ...make(
          s,
          s.match(
            /coffee maker|espresso machine|rice cooker|bread maker|tea kettle|coffee grinder|咖啡机|电饭锅|面包机|豆浆机|研磨机/iu
          )?.[0] || "upgrade",
          11.2
        ),
        replaced: true,
      };
  }
}

// A relative date can belong to a repeated description instead of the
// query's name. Require the same completed action and a distinctive object
// in one already ranked user statement from the very same session.
const timedAction =
  /\b(?:i|we)(?:['’]ve| have)? (?:(?:recently|just|also|finally|already) ){0,2}((?:set up|upgraded|installed|replaced|purchased|bought|adopted|completed|finished|started|joined|moved to) (?:my|our|the|a|an) (?:[a-z][\w-]* ){1,4}[a-z][\w-]*) (?:about |roughly |nearly )?[\d]+ (?:days?|weeks?|months?|years?) ago\b|(?:我|我们)(?:也|又|最近|刚|刚刚|已经|上次|之前){0,2}((?:装好|买了|完成了|收养了|升级了|换了|搬到|报名了)[\u3400-\u9fff]{3,14}?)(?:已经|到现在|距今|大概|差不多|有){1,3}[\d一二三四五六七八九十两]+(?:个?月|星期|天|周|年)了/iu;
function datedRepeat(plan, intent, r, parts, current) {
  if (!plan.compare || !plan.sequence || intent.price || intent.calendar) return;
  for (const p of parts) {
    const s = p.trim();
    const z = timedAction.exec(s);
    if (!z || s.endsWith("?") || s.endsWith("？") || speculative.test(s.slice(0, z.index + z[0].length))) continue;
    const action = (z[1] || z[2]).toLowerCase();
    if (
      /\b(?:thing|one|other|next|old|new|first|last|time|project|work)\b$|(?:这个|那个|之前|东西|哪些|另外|这样|一样|工作|事情)$/u.test(
        action
      )
    )
      continue;
    for (const x of current) {
      if (
        x.id === r.id ||
        !x.text ||
        x.role !== "user" ||
        x.key !== r.key ||
        !x.text.toLowerCase().includes(action) ||
        retract.test(x.text)
      )
        continue;
      const cited = x.text.split(/[。！？!?.\n]/u).find((t) => t.toLowerCase().includes(action));
      if (
        !cited ||
        /[“”]|假如|想要|希望|打算|计划|没有|朋友|别人|\b(?:friend|colleague|their|not|never|wish|thinking of|hope to|if|planning to|would|should)\b/iu.test(
          cited.split(/, (?:i['’]m|and i|so i)/iu)[0]
        )
      )
        continue;
      const match = recallMatcher(cited);
      const anchors = plan.terms.filter((t) => !generic.test(t.term) && t.term.length >= 2 && match.has(t));
      if (anchors.length < 2) continue;
      return { terms: [action], weight: 11.2, sentence: s };
    }
  }
}

// Two consecutive statements by the *same* speaker within one turn can
// identify an object and then date its acquisition, even when the latter
// only says "it". A single explicit candidate is required in the first part.
function attachedDetail(plan, intent, related, parts) {
  if (!intent.own && !intent.purchase) return;
  const terms = [...related, ...plan.terms.filter((t) => t.term.length > 2 && !generic.test(t.term))];
  for (let i = 1; i < parts.length; i++) {
    const a = parts[i - 1].trim(),
      b = parts[i].trim();
    if (
      !a ||
      a.length > 180 ||
      !b ||
      b.length > 200 ||
      /[?？]$|朋友|同事|别人|家人|他们|她的|他的|两[只个件台本]|\b(?:our|their|(?:my|a|his|her) friend|his|her|two|another|want|hope|wish|would buy|plan to|imagined)\b/iu.test(
        a
      ) ||
      !/\bmy\b|我(?:的|自己|家)/iu.test(a) ||
      uncertain.test(b.split(/,\s*(?:and|so) i /iu)[0]) ||
      /[?？]$/u.test(b)
    )
      continue;
    if (
      !(
        (intent.purchase &&
          acquired.test(b) &&
          /\b(?:it|this one|that one)\b|它|这[个台只项]/iu.test(b) &&
          when.test(b)) ||
        (intent.own &&
          /\b(?:i['’]ve|i have) been (?:using|wearing|playing) (?:it |the same |this |these )|我一直(?:戴|用|弹|骑|穿)[着的]?它/iu.test(
            b
          ))
      )
    )
      continue;
    const tail = a.split(/\bmy\b|我的|我自己|我家/iu).at(-1);
    if ((a.match(/\bmy\b|我的|我自己|我家/giu) || []).length !== 1) continue;
    if (!tail || tail.length > 80 || /[、和与]|\band\b/iu.test(tail)) continue;
    const check = recallMatcher(tail);
    const obj = [...new Set(terms.filter((t) => check.has(t)).map((t) => t.term))];
    if (
      obj.length !== 1 &&
      !(
        obj.length === 2 &&
        /^[a-z -]{3,30}$/iu.test(tail.trim()) &&
        [obj.join(" "), obj.slice().reverse().join(" ")].includes(tail.trim().toLowerCase())
      )
    )
      continue;
    return { terms: obj, weight: 10.5, sentence: "", pair: true };
  }
}

// Prefer replacing advice or a repeated question in the same session.
// Do not displace another quantity, a dated report or a uniquely relevant
// account just because the new turn shares a word with the question.
function spareCost(old, r, plan, intent, related, repeated) {
  const same = old.key === r.key;
  if (old.role === "assistant") return same ? 0.5 : 2;
  const s = old.text;
  if (old.role !== "user" || !s || numbered.test(s)) return Infinity;
  if (
    intent.subscription &&
    /\b(?:i(?:['’]ve| have)? (?:also |just |recently |already )?(?:been using|started using|subscribed|signed up|joined|switched|use|tried|am using)|we (?:have|use|subscribed))\b|我.{0,10}(?:开通|续订|订阅|加入|一直用|在用|开始用|用过)/iu.test(
      s
    )
  )
    return Infinity;
  const anchor = recallMatcher(s);
  const matches =
    related.some((x) => anchor.has(x)) ||
    plan.terms.some((t) => !generic.test(t.term) && t.term.length >= 2 && anchor.has(t));
  const asking =
    /\b(?:i['’]ll|i['’]ve been (?:thinking|meaning)|thanks|advice|tips|recommend|could you|can you|wondering|i['’]m thinking)\b|建议|谢谢|怎么|打算/iu.test(
      s
    );
  if (
    !matches &&
    !intent.age &&
    r.terms.length &&
    (asking || repeated) &&
    (!intent.price || !price.test(s)) &&
    !attended.test(s)
  )
    return 1.4;
  if (
    (same || repeated) &&
    asking &&
    numbered.test(r.sentence) &&
    !/\b(?:i (?:have|own|bought|collected)|we have|acquired)\b|我有|买到|我收藏|我家有|我买过/iu.test(s)
  )
    return 2.2;
  // A time stamp or personal event on its own is not topical evidence:
  // e.g. another kind of appointment in a question about weekly classes.
  const onlyAction =
    r.replaced &&
    !related.some((t) => anchor.has(t)) &&
    !plan.terms.some(
      (t) => !generic.test(t.term) && !/^(?:fix|replace|repair|upgrade|更换|换过|升级)$/iu.test(t.term) && anchor.has(t)
    ) &&
    /\b(?:thinking of|considering|planning to|i want to|i might)\b|要不要|考虑|打算/iu.test(s);
  if (
    (!matches || onlyAction) &&
    !intent.price &&
    !intent.calendar &&
    !same &&
    (onlyAction || !price.test(s)) &&
    (!r.scheduled || !routine.test(s)) &&
    !numbered.test(s) &&
    /[?？]|\b(?:help|thinking|advice|tips|interested)\b|帮我|打算|请问/iu.test(s) &&
    ((r.scheduled && !habit.test(s)) ||
      (r.live && !/\b(?:music|band|gig|singer|show|seen|listening|live|saw|song)\b|乐|歌|演出|表演|现场/iu.test(s)) ||
      (r.replaced && !repair.test(s)))
  )
    return 1.7;
  // A commentary and a first-hand account may quote the same title.
  // For attendance counts, prefer the one that also names the venue.
  // Keep both when a date, named venue or separate visit is at stake.
  if (
    intent.attendance &&
    repeated &&
    !old.via &&
    !when.test(s) &&
    !routine.test(s) &&
    !price.test(s) &&
    !/\d|另一次|另一场|还去|another|also attended/iu.test(s) &&
    r.sentence &&
    attended.test(r.sentence)
  ) {
    const atVenue =
      /(?:\b(?:at|during) (?:the )?(?:[A-Z][\w-]+ ){1,6}(?:Festival|Theatre|Theater|Museum|Conference|Concert|Gallery|Auditorium|Exhibition|Arena|Hall)\b|在[\u3400-\u9fff]{2,14}(?:展览|电影节|音乐节|展会|大会|剧院|美术馆|博物馆))/u;
    const title = r.sentence.match(/["“《「]([^"“”《》「」\n]{4,64})["”》」]/u)?.[1];
    if (
      title &&
      s.includes(title) &&
      atVenue.test(r.sentence) &&
      !atVenue.test(s) &&
      /\b(?:conversation|talk|story|interesting|inspired|standout|impression|amazing|enjoyed|impressed)\b|印象|对话|聊天|感动|感想/iu.test(
        s
      )
    )
      return 2;
  }
  if (price.test(s) || attended.test(s) || event.test(s)) return Infinity;
  if ((same || repeated) && asking && r.weight >= 11 && !acquired.test(s)) return 1.4;
  if (
    when.test(s) ||
    routine.test(s) ||
    /\d{1,4}[-./月]\d{1,2}|\b(?:january|february|march|april|june|july|august|september|october|november|december|by the way|remember|had)\b|参加|曾经|过了|几个|[年月日]前/iu.test(
      s
    )
  )
    return Infinity;
  if (
    (asking || /[?？]|\b(?:thinking of|looking for|considering|planning|help me)\b|如何|能不能/iu.test(s)) &&
    !acquired.test(s)
  )
    return same ? 1 : repeated ? 2 : 4;
  return (same || repeated) && !old.via && !own.test(s) ? (same ? 2 : 4) : Infinity;
}

export function detailChoices(plan, intent, related, rows, current, limit) {
  if (!intent || limit < 5 || limit > 16 || !rows.length) return [];
  const sessions = new Map(),
    taken = new Set(),
    seen = new Set(),
    prior = new Map();
  for (const x of current) {
    if (x.key) sessions.set(x.key, (sessions.get(x.key) || 0) + 1);
    taken.add(x.id);
    seen.add(x.text);
  }
  const options = [];
  for (const r of rows) {
    if (!r.key || !sessions.has(r.key) || !r.text || retract.test(r.text) || r.text.length > 1400) continue;
    if (intent.calendar && !intent.calendar.test(r.text)) continue;
    if (
      attribution.test(r.text) ||
      /不属实|取消|假装|门槛|截图|据说|段子|别人说|后来退|没去|没花|不会去|还没|不再|\b(?:didn['’]t|never bought|did not|not actually|says? i|will (?:buy|go)|misremembered|was joking)\b/iu.test(
        r.text
      )
    )
      continue;
    const parts = r.text.split(/(?<=[。！？!?\n])|(?<!\b(?:Dr|Ms|Mr|Mrs|St))\.(?=\s|$)/u);
    let best = intent.calendar
      ? undefined
      : datedRepeat(plan, intent, r, parts, current) ||
        attachedDetail(plan, intent, related, parts) ||
        incidental(plan, intent, related, parts);
    for (const p of parts) {
      const score = scoreSentence(plan, intent, p.trim(), related);
      if (score && (!best || score.weight > best.weight)) best = score;
    }
    if (
      best &&
      !best.terms.length &&
      (!intent.age || !current.some((x) => x.key === r.key && /\bage|years? old|年龄|几岁|多大/iu.test(x.text || "")))
    )
      best = undefined;
    if (taken.has(r.id)) prior.set(r.id, best);
    else if (best && !seen.has(r.text)) options.push({ ...r, ...best });
  }
  const added = new Set(),
    used = new Set(),
    moves = [];
  for (const r of options.sort((a, b) => b.weight - a.weight)) {
    if (r.live && moves.some((m) => m.r.live)) continue;
    if (moves.length >= 2) break;
    if (added.has(r.key) || seen.has(r.text) || !sessions.get(r.key)) continue;
    let slot = -1,
      low = current.length + moves.filter((m) => m.slot < 0).length < limit ? 0 : Infinity;
    if (low > 0)
      for (let i = 2; i < current.length; i++) {
        const old = current[i];
        if (
          used.has(i) ||
          !old.key ||
          old.fixed ||
          (old.via && !["session-detail", "personal-mention"].includes(old.via)) ||
          prior.get(old.id)
        )
          continue;
        const cost = spareCost(old, r, plan, intent, related, sessions.get(old.key) >= 2) + (limit - i) * 0.12;
        if (cost < low) {
          slot = i;
          low = cost;
        }
      }
    if (!Number.isFinite(low) || r.weight < 9.1 + low * 0.35) continue;
    if (slot >= 0) {
      used.add(slot);
      const old = current[slot];
      sessions.set(old.key, sessions.get(old.key) - 1);
    }
    sessions.set(r.key, (sessions.get(r.key) || 0) + 1);
    added.add(r.key);
    seen.add(r.text);
    moves.push({ slot, r });
  }
  return moves;
}
