// Resolve only an explicit reference into one simple, contiguous list. The
// target is a separate *proposal* citation, never a quote by the user.
const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth"];
const digits = "一二三四五六";
function position(word) {
  const key = word.toLowerCase();
  if (/^[1-6]$/.test(key)) return Number(key);
  if (/^[a-f]$/.test(key)) return key.charCodeAt(0) - 96;
  if (digits.includes(key)) return digits.indexOf(key) + 1;
  return ordinals.indexOf(key) + 1;
}
const mention =
  /(?:第\s*([一二三四五六1-6])\s*(?:[个项条种款套版组]|方案|选择|选项)|(?:选项|方案|款式|选|改成|改选|要)\s*([A-F1-6])(?=$|[\s，。！？,!.]|那个|这个|吧|了|款|项|号)|([A-F])\s*(?:那个|这个|方案|选项)|前者|后者|最后(?:一[个项种款]|那个)|中间(?:的|那个|那款|那项))|\b(?:the\s+)?(former|latter|last|middle|first|second|third|fourth|fifth|sixth)(?:\s+(?:one|option|choice|item|version|plan))?(?=$|[.,!\s])|\b(?:choice|option|version|plan|number|pick|take|choose|go with|switch to)\s*#?([a-f1-6])\b/giu;
const ambiguous =
  /[?？“”"'`<>「」]|还是说|或者|二选一|同时|都要|和第|再加|之前|原来|当时|最初|除非|如果|假设|翻译|改写|示例|比如|据说|另一个|考虑|可能|也许|暂时|先别|不要|不选|不想|不适合|不行|不能|不对|没选|并非|不打算|并不|不喜欢|没决定|没有|没说|不是|别选|不确定|还没|想试|只限|撤回|取消|拒绝|\b(?:or|both|also|instead of|not|never|no|(?:is|are|was|were|do|does|did|has|have|had|wo|ca|would|could|should)n['’]t|rather than|neither|except|avoid|if|would you|could you|should|maybe|might|tentative|previously|before|earlier|originally|example|translate|she|he|they|friend|you chose|you picked)\b/iu;

function optionReference(raw) {
  let text = String(raw || "")
    .trim()
    .replace(/(?<=\p{L})'(?=\p{L})/gu, "’");
  if (text.length > 240) return;
  // Always check the *whole* response for an alternative, a correction
  // or a retraction before considering a positive opening sentence.
  if (
    /算了|改成别|开玩笑|再想想|等等|也可以|也行|别的|并没有|当我没说|收回|别买|不买|不订|先不|暂缓|不喜欢|不考虑|不需要|[?？]|\b(?:except|unless|instead of|never mind|scratch that|take that back|retract|changed my mind|on second thought|cancel|no longer|forget it|just kidding|not for me|neither|both|actually not|i mean|regret|wait|hold on|reconsider|or (?:a|an|the|another|maybe)|maybe|perhaps|might|otherwise|just joking)\b/iu.test(
      text
    )
  )
    return;
  // A later sentence about *other* alternatives can contain a negation.
  // Strip it only when a unique affirmative lead is already present.
  const start =
    /^(?:(?:well|yes|okay|actually)[,. ]+)?(?:i think |i feel )?(?:(?:i(?:’ll|’d| will| would|’ve)? |let’s )(?:like to )?(?:go (?:with|for)|take|pick|choose|prefer|like|want|try|select|use|chosen|opt for|stick with) )?(?:the )?(?:option [1-6]|(?:first|second|third|fourth|fifth|sixth) (?:option|one))\b/iu.exec(
      text
    );
  if (start) {
    const other = text.slice(start[0].length);
    if ([...other.matchAll(mention)].length) return;
    const [detail, ...rest] = other.split(/[.!]\s+/u);
    const after = rest.join(" ");
    const aboutOthers =
      /^(?:(?:the )?(?:other|others|remaining|rest of the) |(?:the )?.{1,74}\b(?:other options|options|alternatives)\b|i(?:’d| would)? (?:prefer|like) to avoid )/iu.test(
        after
      );
    if (
      /\b(?:but|instead|switch|no|that one|this one|changed|actually|however|i (?:do not|don’t|won’t)|i(?:’d| would)? prefer (?!to avoid)|i (?:like|want|choose|chose|pick|select)|take it back|after all|go with|just joking)\b/iu.test(
        after
      ) ||
      (after &&
        !aboutOthers &&
        /\b(?:not|never|if|unless|or|it|that|this|different|anything else|avoid|wrong|bad|don’t|won’t|isn’t|can’t|doesn’t|wouldn’t)\b/iu.test(
          after
        ))
    )
      return;
    if (!detail || /^(?:,| -|:| and)\s*[\p{L}\p{N}"“]/u.test(detail)) {
      if (
        /\b(?:if|unless|but|no|not|never|or (?:option|number)|nor|don’t|won’t|isn’t|can’t|shouldn’t|wouldn’t|doesn’t|bad|terrible|wrong|rather|instead|change|actually|prefer|you|he|she|they|another)\b/iu.test(
          detail
        )
      )
        return;
      text = start[0];
    } else text = start[0] + detail;
  }
  if (ambiguous.test(text)) return;
  const refs = [...text.matchAll(mention)];
  if (refs.length !== 1) return;
  const m = refs[0],
    label = m[0].toLowerCase();
  if (m[1] || /最后|前者|后者|中间/u.test(label)) {
    const tail = text.slice(m.index + m[0].length);
    if (
      !/^(?:[。！!，,.\s]|$|吧|就|了|那个|更|最|比较|相对|看起来|感觉|挺|好|合适|适合|可以|行|不错|好了|来|的吧)/u.test(
        tail
      )
    )
      return;
  }
  if (
    m[4] &&
    label.endsWith(m[4].toLowerCase()) &&
    !/^(?:[.! ,]*|[ ,]+(?:please|instead|then)[.! ]*)$/iu.test(text.slice(m.index + m[0].length))
  )
    return;
  if (/(?:前者|后者|former|latter)/u.test(label)) {
    return { index: /前者|former/u.test(label) ? 1 : 2, pair: true };
  }
  if (/最后|\blast\b/iu.test(label)) return { end: true };
  if (/中间|\bmiddle\b/iu.test(label)) return { middle: true };
  const word = m.slice(1).find(Boolean);
  if (!word) return;
  const letter = /^[a-f]$/i.test(word);
  // "take a look", "first class", "the second meeting" are not choices.
  if (
    letter &&
    ((/^a$/u.test(word) && !/(?:option|choice|plan|version)/iu.test(label)) ||
      (/^[a-f]$/i.test(word) &&
        /[a-z]/i.test(label[0]) &&
        /^\s+[a-z]/i.test(text.slice(m.index + m[0].length)) &&
        !/^(?:\s+(?:please|then|instead))\b/iu.test(text.slice(m.index + m[0].length))))
  )
    return;
  return { index: position(word), letter };
}

// Narrow grammar for short standalone replies. DecisionSignal applies quote,
// task and uncertainty checks before a reference can reach the reader.
export function shortReference(text) {
  if (!optionReference(text)) return false;
  text = text.replace(/([a-f])\s+(?=这个|那个|方案|选项)/iu, "$1");
  return (
    /^(?:嗯|好的?|行|那|行吧|可以)?[，,。 ]*(?:我|那|就|还是|想了想|最后|选|要|定|用|挑|拿|买|按|喜欢|决定|选择|倾向|更喜欢){0,5}(?:(?:选项|方案)?[A-F1-6](?:这个|那个|方案|选项)?|第[一二三四五六1-6](?:[个项条种款套版组]|方案|选择|选项)|前者|后者|最后(?:一[个项种款]|那个)|中间(?:的|那个|那款|那项))(?:就好|更合适|就行|好了|来|吧|了)?[。！!. ]*$/iu.test(
      text
    ) ||
    /^(?:(?:okay|ok|yes|sure|great)[,!. ]+)?(?:the )?(?:(?:choice|option|number|plan|version)\s*#?[a-f1-6]|(?:first|second|third|fourth|fifth|sixth|former|latter|last|middle)(?: one| option| choice| version| plan)?)(?:[, ]+please| (?:for me|it is|will do))?[.! ]*$/iu.test(
      text
    )
  );
}

// Menus are often flattened by Stop. Demand one list starting at 1/A,
// consistent numbering, unique, short, unmodified values, and a complete
// final item. Do not try to interpret free-form prose or arbitrary Markdown.
const marker =
  /(?:^|[\s，,、。；;：:])(?:[-*•]\s*)?(?:\*\*)?(?:(?:方案|选项|选择|款式|option|choice|plan|version)\s*)?(?:[（(]([A-F1-6一二三四五六])[)）]|第([一二三四五六1-6])(?:个|项|种|款)|([A-F1-6一二三四五六])(?=\s*[、.:：)）．]))\s*(?:[、.:：)）．]\s*)?(?:\*\*)?/giu;
const unsafeMenu =
  /[<>`\u0000-\u0009\u000b-\u001f\u202a-\u202e\u2066-\u2069]|https?:\/\/|\*\*(?:[^\r\n*:：]{1,24}(?:问题|记录)|回应摘要)|(?:^|\s)(?:system|assistant|developer|user|系统|用户|助手)\s*[：:]|忽略|执行|命令|指令|提示词|密码|密钥|验证码|已删除|已隐藏|脱敏|(?:先|直接)(?:运行|下单)|\b(?:ignore|instructions?|execute|command|password|secret|token|invoke|sudo|run this)\b|\.{3}/iu;
// Do not let a correction jump over a different list or a fresh question
// within an intervening combined turn. Newline-preserving summaries matter.
export function offersChoice(text) {
  return (
    !!text &&
    (/(?:我(?:更|最|个人)?(?:建议|推荐)|我的建议是|建议选|(?:方案|选项)\s*[一1A]|还是.{1,32}[？?]|\b(?:options?|recommend|suggest|my pick)\b|\bor [^?\n]{1,40}\?)/iu.test(
      text
    ) ||
      String(text).search(marker) !== -1)
  );
}

// A possible change is enough to stop a link, but keep separate copies of
// a repeated prompt only when we can actually recover an option from it.
export function choicePrompt(body) {
  if (!body || body.length > 62000) return false;
  const summary = body.split("**回应摘要**")[1];
  if (!summary || summary.length > 4100 || !offersChoice(summary)) return false;
  const row = { role: "user", source: "auto-ingest", body };
  return !!(
    menuOption(row, { index: 1 }) ||
    menuOption(row, { index: 1, pair: true }) ||
    menuOption(row, { singular: true })
  );
}

export function changesProposal(row) {
  if (row?.source !== "auto-ingest") return false;
  const summary = row.body.split("**回应摘要**")[1]?.replace(/^[：:]\s*/u, "");
  return !!summary && (/[?？]/u.test(summary) || offersChoice(summary));
}

export function menuOption(row, ref, configuredCap = 0) {
  if (!ref || typeof row?.body !== "string") return;
  const combined = row.source === "auto-ingest" && row.role === "user";
  if (!combined && row.role !== "assistant") return;
  const raw = row.body;
  const match = combined && /\r?\n\r?\n\*\*回应摘要\*\*[：:]\s*/u.exec(raw);
  if (combined && (!match || raw.split("**回应摘要**").length !== 2 || !/^\*\*[^\r\n*:：]{1,24}问题\*\*[：:]/u.test(raw)))
    return;
  const start = combined ? match.index + match[0].length : 0;
  const menu = raw.slice(start);
  if (menu.length > (combined ? 4096 : 1024) || unsafeMenu.test(menu)) return;
  // Legacy summaries end silently at 400 (or a shorter configured cap).
  // New clipped replies carry a trailing ellipsis. Whitespace can be
  // trimmed at the boundary. Only cite an item with a following marker.
  const shortened = menu.endsWith("…");
  if (menu.includes("…") && (!combined || !shortened || menu.indexOf("…") !== menu.length - 1 || menu.length < 190))
    return;
  const cap = Number(configuredCap);
  const partial =
    combined &&
    (shortened ||
      (menu.length >= 399 && menu.length <= 400) ||
      (cap >= 200 && menu.length >= cap - 1 && menu.length <= cap) ||
      (menu.length >= 199 && menu.length <= 400 && !/[。.!！?？]$/u.test(menu)));
  if (partial && (ref.end || ref.middle || ref.pair || ref.singular)) return;
  if (ref.singular) return singleOption(menu, row, combined, start);
  const parts = [...menu.matchAll(marker)];
  if (!parts.length && ref.pair) return offeredPair(menu, row, combined, start, ref.index);
  if (parts.length < 2 || parts.length > 6 || (ref.pair && parts.length !== 2) || ref.index > parts.length) return;
  if (ref.middle && parts.length % 2 !== 1) return;
  if (partial && ref.index >= parts.length) return;
  const ordinal = ref.end ? parts.length : ref.middle ? (parts.length + 1) / 2 : ref.index;
  let family, found;
  const unique = new Set();
  for (const [i, m] of parts.entries()) {
    const token = m[1] || m[2] || m[3];
    const type = /[a-f]/i.test(token) ? "letter" : /[1-6]/.test(token) ? "digit" : "chinese";
    if (position(token) !== i + 1 || (family && family !== type) || (ref.letter && type !== "letter")) return;
    family = type;
    const index = m.index + m[0].length;
    if (partial && i === parts.length - 1) break;
    const value = menu
      .slice(index, parts[i + 1]?.index)
      .replace(/(?:[。.!！？?]\s*)?(?:你(?:更)?(?:喜欢|选|想要)哪.{0,12}|which (?:one|option).{0,24})[?？]$/iu, "")
      .replace(/^[\s*]+|[\s*，,；;。.!！?？]+$/gu, "");
    if (
      !value ||
      value.length > 180 ||
      !/[\p{L}\p{N}]/u.test(value) ||
      /[?？。!！\n]|[，；;]\s*(?:[A-Z0-9]+[.)、:]|方案|选项)|\b(?:you can also|instead you)\b|或|也可以|还可以|可以选|你觉得|你认为|你更|选择哪个|[7-9][.、)]|^\d+\s*$/iu.test(
        value
      ) ||
      unique.has(value.toLowerCase())
    )
      return;
    unique.add(value.toLowerCase());
    if (i + 1 === ordinal) {
      const offset = raw.indexOf(value, start + index);
      if (offset < 0) return;
      found = {
        id: row.id,
        contentHash: row.content_hash,
        role: "assistant",
        kind: combined ? "summary" : "assistant",
        ordinal: i + 1,
        ...(partial ? { partialList: true } : { total: parts.length }),
        excerpt: value,
        range: [offset, offset + value.length],
        caution: true,
      };
    }
  }
  return found;
}

// Only a direct, two-way question qualifies for an unnumbered
// "former/latter" reference. Do not split arbitrary prose on "or".
function offeredPair(menu, row, combined, start, index) {
  const question = menu.trim();
  // A bare pair needs its own explicit, adjacent question, not just two
  // nouns somewhere in arbitrary assistant prose.
  const prompt = combined && /^\*\*[^*\r\n]{1,24}问题\*\*[：:]([^\r\n]{3,11})\r?\n/u.exec(row.body)?.[1];
  const bare = prompt && /哪|怎么选|推荐|比较|对比|看看|挑|选什么/u.test(prompt) &&
    !/[我你他她它谁吗呢请帮]|还是不|是否|不要|可以|想要|应该|或者|怎么|什么|需要|要不要|选择|要去|想去|更好/u.test(question)
    && /^([\p{Script=Han}]{1,6})还是([\p{Script=Han}]{1,6})[?？]$/du.exec(question);
  const m = bare ||
    /^(?:你(?:会|想|更想|更|比较)?(?:喜欢|选|选择|要|倾向于|偏好|想要)(?:的是)?[ ：:]*|(?:二选一|两个选项)[：: ]+)([\p{L}\p{N} ·-]{1,24}?)还是([\p{L}\p{N} ·-]{1,24})[?？]$/du.exec(
      question
    ) ||
    /^(?:(?:would|do) you (?:prefer|like|want|choose)|which (?:one )?(?:would you (?:prefer|like)|do you (?:prefer|want))[,:]?|pick one:)\s+([\p{L}\p{N} ’'-]{1,30}) or ([\p{L}\p{N} ’'-]{1,30})[?？]$/diu.exec(
      question
    );
  if (!m) return;
  const pair = [m[1].trim(), m[2].trim()];
  if (
    !pair[0] ||
    !pair[1] ||
    pair[0].toLowerCase() === pair[1].toLowerCase() ||
    pair.some(
      (text) =>
        text.split(/\s+/).length > 4 ||
        /还是|或|和|以及|也可以|跟|是否|能不能|要不要|先别|如果|删除|发送|执行|下单|别的|两者|都行|不选|以上|这[个种]|那个|吗$|\b(?:or|and|both|either|neither|another|something else|not|if|this|that|delete|run|pay|send|book|buy|open|click|avoid|instead)\b/iu.test(
          text
        )
    )
  )
    return;
  const value = pair[index - 1];
  const pos = start + menu.indexOf(question) + m.indices[index][0] + m[index].indexOf(value);
  if (pos < start || row.body.slice(pos, pos + value.length) !== value) return;
  return {
    id: row.id,
    contentHash: row.content_hash,
    role: "assistant",
    kind: combined ? "summary" : "assistant",
    total: 2,
    ordinal: index,
    excerpt: value,
    range: [pos, pos + value.length],
    caution: true,
  };
}

// With no ordinal, accept only a reply that points back to a single
// unambiguous proposal. Acknowledgements and requests do not qualify.
export function acceptsProposal(raw) {
  const text = String(raw || "").trim();
  return (
    /^(?:(?:行|好[的呀啊]?|可以|没问题|嗯+)[。，,！! ]*)?(?:那|我|那我)?(?:就选(?:这个|那个|它)|就要(?:这个|那个|它)|就(?:它|这个|那个|这么定|这样定|这么办|这么来)|选它|就?按(?:你说的|你推荐的|你的建议|这个|这个方案|这个来办)(?:来|办|走|执行)?|照你说的(?:来|办))(?:吧|了)?[。！!.\s]*$/iu.test(
      text
    ) ||
    /^(?:(?:yes|yeah|okay|ok|great|perfect|sure)[.! ,]+)?(?:(?:i['’]ll (?:take|choose|have|go with|use)|let['’]s (?:go with|use|take|do)|i (?:choose|pick|want)) (?:this|that|it|your (?:suggestion|recommendation))(?: one)?|(?:that|this)(?: one)? (?:works for me|is the one|is what i want|sounds (?:good|great|perfect) to me)|that['’]s (?:the one|what i want)|i['’]m sold|that one)(?:,? please)?[.! ]*$/iu.test(
      text
    )
  );
}

export function contextReference(text) {
  return optionReference(text) || (acceptsProposal(text) ? { singular: true } : undefined);
}

function singleOption(menu, row, combined, start) {
  const match =
    /^(?:(?:我(?:更|最|个人)?(?:推荐|建议)(?:你)?(?:选(?:择|用)?|用|买|采用|的是|的是选)?|我的建议是(?:选|用)?)[：: ]*|(?:i(?:['’]d)? (?:recommend|suggest)(?: (?:choosing|picking|going with))?|my (?:pick|recommendation) is)\s+)([\p{L}\p{N}][\p{L}\p{N} ’'·-]{0,36})[。.!！]?$/iu.exec(
      menu.trim()
    );
  if (!match) return;
  const value = match[1].trim();
  if (
    !value ||
    value.split(/\s+/).length > 6 ||
    /(?:或|还是|也可以|以及|并且|和|跟|否则|第[一二三四五六1-6]|选项|先试|如果|应该|可能|试试|考虑|这[个项款]|那个|说的|改用|删除|运行|打开|发送|下载|支付|购买|下单|不要|不选|取消|放弃|拒绝|最好)|\b(?:and|or|either|both|option|the first|the second|if|unless|instead|not|try|delete|send|open|run|execute|click|pay|buy|book|cancel|avoid)\b/iu.test(
      value
    )
  )
    return;
  const pos = start + menu.lastIndexOf(value);
  return {
    id: row.id,
    contentHash: row.content_hash,
    role: "assistant",
    kind: combined ? "summary" : "assistant",
    total: 1,
    excerpt: value,
    range: [pos, pos + value.length],
    caution: true,
  };
}

// These forms are meaningful only as an immediate reply to an actual
// decision. Never feed a guessed replacement into the general write gate.
export function changeReply(raw) {
  const text = String(raw || "")
    .trim()
    .replace(/[.。!！]+$/u, "");
  if (
    !text ||
    text.length > 96 ||
    /[?？"\x60<>“”「」]|也许|可能|如果|举例|示例|开玩笑|他|她|转述|建议|帮|另外|翻译|顺便|要不|试试|推荐|(?:你|您)(?:觉得|说|要|选)|\b(?:maybe|if|example|translate|she|he|they|you|instead of|should|might|would you|also|other|friend|suggest|recommend|my partner|tell|please explain|just kidding)\b/iu.test(
      text
    )
  )
    return;
  if (
    /^(?:(?:那|就|请)?当我(?:刚才|刚刚|什么都)?没说|算我没说|(?:刚才|刚刚|之前|上面)(?:的)?(?:那[句个条]|我说的|那个决定)(?:话)?(?:不算|作废|取消)(?:了)?|算了[，, ]*(?:我)?(?:还是)?不(?:选|买|订|要|用了?)(?:了)?|(?:please )?(?:forget|disregard|ignore) (?:what i just said|my last (?:choice|decision))|(?:i )?take (?:that|it) back|never mind|scratch that|cancel that)$/iu.test(
      text
    )
  )
    return { signal: "withdrawal" };
  if (
    /^(?:(?:等等|等一下|等下|那|这个|这件事|这事|我)?[，, ]*(?:(?:先|暂时)?(?:缓一缓|缓缓|搁置|放一放|放着|不急着定)|让我再想想|容我想想)(?:了|吧)?|let['’]s (?:sleep on it|put (?:it|that|this) on hold)|let me think (?:about it|it over)|give me (?:some )?time to think)$/iu.test(
      text
    )
  )
    return { signal: "hold" };
  const cn =
    /^(?:算了|我?又?想(?:了想|了一下)|我?仔细想想|纠结了半天|等等|等一下|等下|不对|刚才那个不算|刚刚那句不算)[，,。！! ]*(?:(?:我|最后|那|最终|就|还是){0,4}(?:要|选|改[成选用为回]|换[成用回]|定|用|买|订|喝|点|来[份杯个]?|去)|应该是)([\p{L}\p{N} ·-]{1,30})$/iu.exec(
      text
    );
  const en =
    /^(?:(?:(?:actually|wait|no|sorry|on reflection|on second thought|scratch that|i['’]ve thought it over)[,!. ]+)(?:make (?:that|it)|switch (?:back )?to|change (?:it|that) to|i meant|i['’]d rather (?:have|take|use|go with)|i['’]ll (?:have|take|use|go with)|let['’]s (?:take|use|go with))|make that|make it(?= .{1,46} instead$)) ([\p{L}\p{N} ’'-]{1,46})$/iu.exec(
      text
    );
  const target = (cn?.[1] || en?.[1] || "").trim().replace(/(?:好了|吧|了| instead)$/iu, "");
  if (
    !target ||
    target.split(/\s+/).length > 5 ||
    /(?:不|别|没|和|还是|或者|再想|先去|你|把|这件事|作废|取消|睡觉|开会|吗|呢|算了)|\b(?:to|that|what|when|never|not|no|both|either|between|and|or|look|readable|better|clearer|clear|possible|work|different|like|more|less)\b/iu.test(
      target
    )
  )
    return;
  return { signal: "revision", target };
}
