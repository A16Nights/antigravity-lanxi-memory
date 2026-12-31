import { transcriptRows } from "./decision-thread.mjs";

// One explicit naming statement, from one already validated user row.
// Never infer a nickname from co-occurrence or remember this as an alias.
const proposed =
  /想|打算|准备|可能|可以|希望|计划|要不|还没|将会|将来|曾经|之前|以前|叫过|不叫|不再|别叫|暂时|临时|好像|或者|以及|[、和与]|帮|朋友|同事|邻居|别人|店里|游戏|角色|如果|据说|故事|小说|比如|改名|改叫|不对|开玩笑|错了|举例|参考|假装|决定要|应该|大概|刚才说|听说|有人|姓[氏名]|我爸|我妈|我姐|我哥|我弟|我妹|舍友|室友|妹妹|姐姐|弟弟|哥哥|另[一外]|第[二三]|两[个台只盆件]/u;
const pattern =
  /^(?:我们?|咱们?)(?:我的|(?:我|咱)们?家的?|家里的?|的|家|给|[这那一][台件个辆本把盆只条支棵艘座部副]|刚刚|刚|今天|终于|领养的|养的|新买的){0,6}([\u3400-\u9fff]{2,14}?)(?:的)?(?:名字叫|[取起](?:了?个)?名字(?:叫|为)|[取起]名(?:叫|为)?|叫[做作]|名叫)[「“《]?([\u3400-\u9fff]{2,8})[」”》]?[。！!. ]*$/u;
const vague =
  /^(?:小猫|狗狗|名字|时间|开始|以后|过去|现在|今天|明天|自己|主人|朋友|大家|妈妈|爸爸|开心|这个|那个|好的|什么|宝贝|宝宝|家人|小狗|这里|那里|以前|东西|一起|我们|刚刚|小孩|你们|他们|他们家|它们|已经|最近|那时候|那个东西)$/u;
// Accept plain 叫 only as the predicate of a personally owned animal.
// It can equally be a verb ("叫醒我", "叫得很响") in ordinary speech.
const pet = /小猫|猫咪|猫猫|小狗|狗狗|仓鼠|小兔子|鹦鹉|柯基|柴犬|小鸟|兔子|金鱼|乌龟|龙猫|刺猬/u;
const simple =
  /^(?:我(?:家的?|们家|养的|的|家养的)|咱家(?:的)?)(?:[这那]只)?([\u3400-\u9fff]{2,4})叫[「“]?([\u3400-\u9fff]{2,4})[」”]?[。！!. ]*$/u;
// Treat a change as evidence against the old link, never as a new
// binding. The new utterance may contain only the object and its new name.
const changedName =
  /(?:现在|如今|从此|以后|往后|后来|今后|从今天起|从现在起|目前|已经|早就|不再|再也不)(?:就|都|只|统一)?叫|改名|改叫|更名|改称|(?:换|改)(?:了|过)?(?:一个?|个)?新?名字|改成叫|名字(?:改|变|换|现在是)/u;
const uncertainOwner =
  /[没未不谁]|^[他她你]|[他她你](?:的|们|家|养|那[台盆只艘把]|买)|是否|能否|否认|拒绝|本来|原先|考虑|要给|同学|说|建议|打算|提议|爷爷|奶奶|父亲|母亲|舅舅|阿姨|亲戚|老板/u;
const calling =
  /^(?:了|得|我|咱|他|她|它|人|个|声|喊|唤|醒|出|过|起|不|太|来|去|到|的|几|两|一|整|那么|好|停|很|有|大声|小声)|[声晚天次遍着啊啦了]$/u;

// This is a short user statement, stored only under captureShortContext.
// It invalidates the old evidence without creating a permanent alias.
export function shortRename(text) {
  const m =
    /^(?:我(?:家的?|的|给|们家)|咱家(?:的)?)([\u3400-\u9fff]{2,6}?)(?:(?:现在|如今|以后|从此|已经)?(?:改名(?:为|叫)|更名为|改叫|改称)|(?:现在|如今|以后|不再)叫)([\u3400-\u9fff]{2,5}?)了?$/u.exec(
      text
    );
  if (!m) return false;
  const [, topic, name] = m;
  return !proposed.test(topic) && !uncertainOwner.test(topic) && !vague.test(name) && !calling.test(name);
}

export const namingCue =
  /取名|起名|名字|名叫|叫作|叫做|改名|更名|改叫|改称|也叫|同名|重名|名为|叫[「“]?[\u3400-\u9fff]{2,4}[」”]?[。！!. ]*$/u;
export function explicitName(text) {
  if (typeof text !== "string" || text.length > 70 || proposed.test(text)) return;
  const formal = pattern.exec(text);
  const m = formal || simple.exec(text);
  if (!m) return;
  if (!formal && (m[1].match(pet)?.[0] !== m[1] || calling.test(m[2]))) return;
  const topic = m[1].replace(/(?:刚刚?|昨天|今天|上周|上个月|最近|去年|终于)$/u, "");
  const name = m[2];
  if (
    topic.length < 2 ||
    uncertainOwner.test(topic) ||
    changedName.test(text) ||
    vague.test(name) ||
    name.includes(topic) ||
    topic.includes(name) ||
    /叫|好听|挺好|好看|可以|怎么样|的是|还是|的话|这个|的名字/u.test(name)
  )
    return;
  return { topic, name };
}
export function addressesName(first, name) {
  const start = first.indexOf(name);
  if (start < 0 || start !== first.lastIndexOf(name) || proposed.test(first) || namingCue.test(first)) return false;
  const pre = first.slice(0, start),
    tail = first.slice(start + name.length);
  return (
    /(?:^|我家|我家的|家里的|我养的|我的|[把给抱带为牵陪找喂让]|刚才|今天|昨天|上午|中午|下午|晚上|夜里|最近|今天早上|看见|看到|找到|抱起|抱着|带着|牵着|想起|刚刚)$/u.test(
      pre
    ) &&
    /^(?:[，。！ ]|又|吃|蹭|跳|叫|钻|跑|爬|刚|好像|怎么|最近|今天|以前|现在|好久|还在|终于|突然|很|特别|有点|好|开始|看|上|在|已经|放|搬|从|送|拿|抱|带|擦|洗|换|清|修|收|推|挪|浇|喂|去|到|买|做|晒|缝|理|添|戴|穿|剪|睡|长|不肯|没事|发芽|开花|$)/u.test(
      tail
    )
  );
}

// A matching old record can be perfectly valid as a historical quote
// and still be a poor basis for an implicit present-day reference.
const retired =
  /卖[了掉]|送[走人出]|领走|抱走|退掉|丢[了失]|报废|走失|去世|转让给|赠给|归还了|不再(?:养|用|是我的|属于)|不属于我|转送给|送给别人|被.{0,4}收养了/u;

const otherOwner =
  /(?:我[爸妈哥姐弟妹]|爸爸|妈妈|哥哥|弟弟|姐姐|妹妹|邻居|他|她|室友|朋友|同学|同事|爷爷|奶奶|外公|外婆)(?:养|家|有|的|那|买)/u;
export const retiredReference = (text) => retired.test(text) && !otherOwner.test(text);

// Search both directions on demand. Looking for the old name alone misses
// "my cat was renamed X" when X is the only name in the correction. No
// binding survives a query, a saturated probe, or an ambiguous attribution.
export function nameEvidence(db, link, source, at, check) {
  const { topic, name } = link;
  const phrase = (s) => "(" + [...new Set([s.slice(0, 2), s.slice(-2)])].map((t) => '"' + t + '"').join(" AND ") + ")";
  const keys = db
    .prepare(
      `WITH p AS MATERIALIZED (
    SELECT id FROM nodes_fts WHERE nodes_fts MATCH ? LIMIT 65)
    SELECT n.rowid k,(SELECT count(*) FROM p) total FROM p CROSS JOIN nodes n ON n.id=p.id
    WHERE n.role='user' AND n.layer='episodic' AND n.source='auto-ingest' AND n.lifecycle_state='active'
      AND n.session_id NOT IN ('','default') AND n.created_at<=? LIMIT 17`
    )
    .all(phrase(name) + " OR " + phrase(topic), at);
  if (!keys.length || keys.length > 16 || keys[0].total >= 65) return;
  const pool = transcriptRows(
    db,
    keys.map((r) => r.k),
    at,
    { userOnly: true, shortLimit: 4800, large: 2 }
  );
  if (pool.length !== keys.length) return;
  let verified = false;
  const extra = [];
  for (const item of pool) {
    const row = check(item);
    if (!row) continue;
    const t = row.text;
    if (item.id === source.item.id) {
      verified = t === source.text;
      continue;
    }
    const same = t.includes(name);
    if (!same && !t.includes(topic)) continue;
    if (retiredReference(t) || changedName.test(t)) return;
    // A direct mention of a unique name can cite its own later introduction
    // despite a different earlier name for that noun. Do not infer that the
    // objects are identical. Only trust strictly ordered host timestamps;
    // a general timeline question supplies no direct-name timestamps.
    if (!same && row.hostAt < source.hostAt) {
      const earlier = explicitName(t);
      if (earlier?.topic === topic && earlier.name !== name) continue;
    }
    if (
      /改名|换了?名字|改叫|改称|改成叫|更名|不(?:再)?叫|重新(?:起|取)|叫作|叫做|起名|取名|名叫|名字叫|名为|改成了|改口|说错|作废|更正|原来叫|以前叫|也叫|同名|重名/u.test(
        t
      ) ||
      t.includes("叫" + name) ||
      t.includes(topic + "叫") ||
      t.includes("叫「" + name) ||
      t.includes("叫“" + name)
    )
      return;
    if (!same) continue;
    if (/不是|那是|指的是|另一|别人|朋友|邻居|室友|同事|家人|同学|他家|她家|其实是|已经送走/u.test(t)) return;
    if (nameContext(link, t)) extra.push(row);
  }
  if (verified) return extra;
}
export function nameContext({ topic }, text) {
  return (
    !pet.test(topic) ||
    !/(?:烤箱|煎锅|下锅|平底锅|食谱|配方|烘焙|煮熟|煎熟|烤熟|做甜[点品]|做点心|做早餐|吃完|吃掉|价格|打折|下单|一份|一盒|一包|一袋|一块|一盘|好吃|好喝|加糖|加热|冷藏|解冻|保质期|过期|充电|电池|开机|停产|重启|发芽|开花|浇水)/u.test(
      text
    )
  );
}
