// A personal description need not be in a dictionary. Require the speaker
// to have explicitly equated that exact description with a named place.
// Two bounded probes, no graph, no persistent alias or new user attribute.
import { boundedTurns } from "./decision-thread.mjs";

const description =
  /((?:小时候|读书时|读小学时|读中学时|上小学时|上中学时|小学时|中学时|大学时|上学时|上大学时|以前|从前|当年|曾经|过去|最早|第一次|每年|从小)[\u3400-\u9fff]{1,9}的地方)(?:了|啦|啊|看看|走走|一趟|了呢|转转|逛逛|看一看|玩|玩了)?[。！!~～ ]*$/u;
const unsafe =
  /[?？…“”「」]|[你他她您]|同学|朋友|同事|室友|邻居|亲戚|我(?:哥|姐|爸|妈|弟|妹|爷爷|奶奶|外公|外婆|儿子|女儿|家人)|转述|别人|故事|文章|听说|报道|照片|想象|假设|比如|举例|如果|说错|记错|曾误|其实|不对|改口|改成|并非|没去|从没|从未|好像|可能|大概|另[一外]|地址|门牌|住址|密码|电话|证件|住在|搬家|搬到|改名|更名|改叫|不再|已拆|拆掉|停业|搬走|翻译|推荐|示例|[和与、]|或者|还是说|两个|一起|顺便|附近|旁边|隔壁|对面/u;

export function describedPlace(first) {
  if (!first || first.length > 52 || !first.includes("的地方") || unsafe.test(first)) return;
  const m = description.exec(first);
  if (!m) return;
  const pre = first.slice(0, m.index);
  if (
    !/^(?:(?:我(?:们)?|咱们|今天|明天|下周|周末|这周末|这个周末|今晚|这次|这回|准备|打算|想|还|要|又|再|重新|决定|终于|刚才|刚刚?|刚好|也|就|能|可以|[，,]){1,9})(?:去|回到|回|路过|经过|走到|来到)(?:了|我)?$/u.test(
      pre
    ) ||
    !/我|咱|又|再|重新/u.test(pre) ||
    /的地方.*的地方|不|没|想象|别人/u.test(first)
  )
    return;
  const phrase = m[1];
  const key = phrase.slice(0, -3);
  if (key.length < 4 || key.length > 12 || /没|不|谁|什么|喜欢的|那个|某个|那次|记得/u.test(key)) return;
  return { phrase, key };
}

// Only a short affirmative equivalence may supply a place. A competing
// answer, correction or an overfull posting list defeats the inference.
export function placeBinding(db, clue, ctx, check) {
  const rows = boundedTurns(db, [clue.key], { ...ctx, limit: 12 });
  if (!rows) return;
  let link;
  for (const item of rows) {
    const row = check(item);
    if (!row || !row.text.includes(clue.phrase)) continue;
    if (row.veto) return;
    const [before, after, ...more] = row.text.split(clue.phrase);
    if (!/^(?:我|我们|咱们|我记得我)$/u.test(before) || more.length || unsafe.test(row.text)) return;
    const named = /^(?:就|原来)?是([\u3400-\u9fff]{2,9})[。！!. ]*$/u.exec(after)?.[1];
    if (
      !named ||
      !/(?:[馆堂寺桥店场庄巷街园山城岛谷院镇村溪河湾湖港]|小屋|大院|书屋|茶室|海边|公园|学校|球场|码头|故乡|老家|外婆家|外公家|奶奶家|爷爷家)$/u.test(
        named
      ) ||
      /^(?:公园|学校|球场|图书馆|海边|码头|书店|老家|故乡|那|这|某|一个|一家|一座|一间|别的|别处|一所|一片|个|好|不|以前|原来|另外|附近|我家)$/u.test(
        named
      ) ||
      /^(?:那|这|某|一[家个座所片间]|别的|以前|原来|附近|没|不)|[和或又也还再]/u.test(named)
    )
      return;
    if (link && link.text !== row.text) return;
    link = { ...row, named };
  }
  return link;
}

export function placeExperience(db, clue, query, ctx, check) {
  // Keep the second turn about the place itself, not a new person or
  // object at it. A bare "那里" does not independently corroborate it.
  if (
    !/^(?:那里|那儿|那个地方)(?:现在|最近|真|怎么|一定|应该|已经|还(?:是)?|果然|变得?|这么|那么|依然|仍然|很|又|可真|一点|有点|会不会|能不能|没|一切){0,5}(?:热|冷|凉快|漂亮|好看|热闹|安静|清静|美|美丽|开门|营业|开放|关门|老样子|下雪|下雨|起雾|人多|有很多人|有变化|变化|变样|变了|没变|在吗|存在|有人|在|能去|去得了|能进去)(?:了|啊|呢|吗|呀|吧|没有|很大|多大|好大|不小|这么大|一样|了吗){0,2}[。！？!?~～]*$/u.test(
      query
    )
  )
    return;
  const binding = placeBinding(db, clue, ctx, check);
  if (!binding) return;
  const rows = boundedTurns(db, [binding.named], { ...ctx, limit: 12 });
  if (!rows) return;
  let memory;
  for (const item of rows) {
    const row = check(item);
    if (!row || row.text === binding.text || !row.text.includes(binding.named)) continue;
    if (row.veto) return;
    const { text } = row;
    if (/不是|不对|弄错|说错|记错|以前叫|改名|搬走|不再|拆掉|改成|从没|没去|并非|作废|只是例子/u.test(text)) return;
    const [head, tail, ...more] = text.split(binding.named);
    if (
      /^(?:的)?(?:外|前面|门口|后面|背后|站|店|路|街|小学|酒店|餐厅|车站|附近|旁|隔壁|对面|同名|导览|分店|网站|公众号|模型|海报|展览)/u.test(
        tail
      )
    )
      continue;
    if (
      more.length ||
      unsafe.test(text) ||
      text.length > 100 ||
      !/^(?:(?:以前|小时候|当年|上次|从前|读书时|大学时|那年|第一次)[，,]?)?我(?:们)?(?:小时候|第一次|以前|从小|上次|那年|从前|过去|曾经|当年|每年|读书时|上学时|小学时|中学时|大学时|读小学时|读中学时|上小学时|上中学时|上大学时|最早|经常|总是|常常|常|去过|还记得|曾){0,4}(?:在|到|去|回到|来到|走到|去过|回过)$/u.test(
        head
      ) ||
      !/以前|小时候|从小|上次|那年|从前|过去|曾经|当年|读书时|大学时|第一次|每年|经常|常常|总是|最早|过|了/u.test(
        head + tail
      ) ||
      /准备|打算|想去|希望|明天|计划|下次|下周|只是|视频里|梦见|梦里/u.test(text) ||
      tail.length < 4
    ) {
      // An unparsed personal episode can still make a second one ambiguous.
      if (/[我咱]/u.test(head) && /在|去|到|游|过|了/u.test(text)) return;
      continue;
    }
    if (memory && text !== memory.text) return;
    memory = row;
  }
  if (memory) return { memory, binding };
}
