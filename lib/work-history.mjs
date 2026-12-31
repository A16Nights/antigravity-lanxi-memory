// Completion and beginning are different acts. A matching title identifies
// a related episode only if the user already described finishing that work.
// Never attribute the end date to its start (or the reverse).
const refused =
  /[<>`{}]|(?:假如|如果|演示|示例|听说|他说|她说|推荐|明天|打算|想要|没有|还没|没看|未读|取消|说错|撤回|更正|不算|比如|计划|准备|作废|别记|不要记|转述|可能|也许|以为|指令|命令|密码)|\b(?:hypothetical|ignore|instructions?|didn['’]t|haven['’]t|never|not (?:yet|actually)|almost|would have|plan to|wish i|my friend|i meant|i think i|i thought i|just kidding|mistake|pretend|for example|might|instead of|cancelled|correction|i lied|she said|he said|according to)\b/iu;
const title =
  /《([\u3400-\u9fffA-Za-z0-9 ]{3,30})》|["“]([A-Za-z][\w ,:'’!-]{3,48})["”]\s+by\s+([\p{Lu}][\p{L}'’-]+(?: [\p{Lu}][\p{L}'’-]+){1,3})/gu;

// Compare explicit media on both sides. An ambiguous "finished X" can
// supply a title, not evidence that reading and playing are the same act.
function medium(text) {
  if (/(?:游戏|通关|玩)|\b(?:games?|playing)\b/iu.test(text)) return "game";
  if (/(?:专辑|听)|\b(?:albums?|listening|audiobooks?)\b/iu.test(text)) return "audio";
  if (/(?:电影|剧|追)|\b(?:movie|series|film|watching)\b/iu.test(text)) return "screen";
  if (/(?:读|书|小说)|\b(?:books?|novels?|reading)\b/iu.test(text)) return "book";
}

function action(text) {
  if (!text || text.length > 1200 || refused.test(text)) return;
  const matches = [...text.matchAll(title)];
  if (matches.length !== 1) return;
  const m = matches[0],
    part = text.slice(0, m.index);
  const prefix = part
    .split(/[。！？!?\n]|\.\s+/u)
    .at(-1)
    .trim();
  const done =
    /(?:我|咱)(?:前几天|今天|上周|昨天|最近|刚刚?|刚才|上月|上个星期|终于|已经|刚好|上次){0,3}(?:看完|读完|听完|读毕|追完|通关)了?(?:那本|这本|这部|那部|这款|那款)?$|\bi (?:just |finally |recently |also |have |now |already ){0,3}(?:finished|completed)(?: (?:reading|listening to|watching|playing|a|an|the|historical|fiction|nonfiction|mystery|fantasy|novel|book|audiobook|movie|series|game|film|album)){0,6},?$/iu;
  const started =
    /(?:我|咱)(?:前几天|今天|上周|昨天|最近|刚刚?|刚才|上月|上个星期|终于|已经|刚好|上次){0,3}(?:开始|刚开始|重新开始|在)(?:读|看|听|玩|追)(?:了|那本|这本|这部|那部|这款|那款)?$|\bi (?:just |finally |recently |also |have |now ){0,3}(?:started|began)(?: (?:reading|listening to|watching|playing|a|an|the|novel|book|audiobook|movie|series|game|album)){0,4},?$/iu;
  const finished = done.test(prefix);
  if (!finished && !started.test(prefix)) return;
  const name = m[1] || m[2],
    author = m[3] || "";
  const suffix = text.slice(m.index + m[0].length);
  if (
    /^(?:的|周边|预告|解说|剧透|同名|笔记|影评|读后感|攻略|作者|封面)|^\s*(?:trailer|review|summary|sequel|sample|preview|adaptation|by)\b/iu.test(
      suffix
    ) ||
    /[?？]/u.test(suffix.split(/[.。!！\n]/u)[0])
  )
    return;
  if (name.trim().length < 3) return;
  const key = [name, author].map((s) => s.trim().toLowerCase()).join("\n");
  const words = m[1]
    ? [name.slice(0, 2), name.slice(-2)]
    : name
        .toLowerCase()
        .match(/[a-z]{3,}/gu)
        ?.filter((w) => !/^(?:the|and|for|with|from|was|new|one|all|are|two|out|you|our|they|that|his|her)$/u.test(w))
        .sort((a, b) => b.length - a.length);
  if (!words?.length) return;
  return { key, finished, medium: medium(prefix), words: words.slice(0, 2) };
}

export function workRequest(query, source) {
  if (
    typeof query !== "string" ||
    query.length > 160 ||
    refused.test(query) ||
    !/(?:我.{0,20}(?:读完|看完|听完|追完|通关))|\b(?:i|we) (?:just |recently |have |finally )?(?:finish(?:ed)?|complete[ds]?)\b/iu.test(
      query
    ) ||
    !/(?:哪(?:一)?[部本款]|什么书|什么时候|花了多久|多久以前|书名|哪天)|\b(?:which|when|what|how long)\b/iu.test(query) ||
    !/(?:书|小说|剧|电影|游戏|专辑)|\b(?:book|novel|film|movie|game|album|audiobook|series|reading)\b/iu.test(query)
  )
    return;
  const found = source.map(({ text, at }) => ({ ...action(text), at })).filter((x) => x.finished);
  if (!found.length || new Set(found.map((x) => x.key)).size !== 1) return;
  const requested = [...query.matchAll(title)];
  if (
    requested.length > 1 ||
    (requested.length && !found[0].key.startsWith((requested[0][1] || requested[0][2]).trim().toLowerCase() + "\n"))
  )
    return;
  if (requested[0]?.[3] && !found[0].key.endsWith("\n" + requested[0][3].trim().toLowerCase())) return;
  const media = new Set([medium(query), ...found.map((x) => x.medium)].filter(Boolean));
  if (media.size > 1) return;
  return { ...found[0], medium: [...media][0], at: Math.min(...found.map((x) => x.at)), contextOnly: true, work: true };
}
export function earlierWork(task, text) {
  const other = action(text);
  if (!other || other.finished || other.key !== task.key || (task.medium && other.medium && other.medium !== task.medium))
    return;
  return { terms: task.words, weight: 4, sentence: text };
}
