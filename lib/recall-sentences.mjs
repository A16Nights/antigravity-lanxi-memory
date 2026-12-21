// Small, local language aids for recall. A discarded or unreadable optional
// file must only cost coverage. No query, record or profile is saved here.
import { readFileSync } from "node:fs";

function optional(name) {
  try { return readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r", ""); }
  catch { return ""; }
}

let scripts;
function convert(word, direction) {
  if (!/[\u3400-\u9fff]/.test(word)) return word;
  if (!scripts) {
    const [a, b, old = b] = optional("recall-scripts.txt").split("\n");
    const forward = new Map(), back = new Map(), alternate = new Map();
    if (a && a.length === b?.length && a.length === old?.length && /^[\u3400-\u9fff]+$/.test(a + b + old)) {
      for (let i = 0; i < a.length; i++) {
        forward.set(a[i], b[i]);
        alternate.set(a[i], old[i]);
        back.set(b[i], a[i]);
        back.set(old[i], a[i]);
      }
    }
    scripts = [forward, back, alternate];
  }
  if (direction === 1) word = word.replaceAll("聯繫", "联系").replaceAll("關係", "关系").replaceAll("週末", "周末").replaceAll("瞭解", "了解");
  const map = scripts[direction];
  let out = "";
  for (const c of word) out += map.get(c) ?? c;
  return out;
}

export function simplify(word) { return convert(word, 1); }
export function variants(forms) {
  const words = new Set(forms);
  for (const w of forms) {
    const primary = convert(w, 0);
    if (primary.includes("聯")) words.add(primary.replaceAll("聯系", "聯繫"));
    if (primary.includes("關")) words.add(primary.replaceAll("關系", "關係"));
    if (primary.includes("了解")) words.add(primary.replaceAll("了解", "瞭解"));
    if (primary === w) continue;
    words.add(primary);
    if (/[为启里钟周]/.test(w)) words.add(convert(w, 2));
  }
  return [...words];
}

// Sorted UTF-8 table. Keep just one string in memory and find record
// boundaries by binary search. All outputs are revalidated before MATCH.
let glossary;
function lookup(word) {
  glossary ??= optional("recall-words.txt");
  let low = 0, high = glossary.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const pos = mid === low ? low : glossary.lastIndexOf("\n", mid - 1) + 1;
    const end = glossary.indexOf("\n", mid);
    if (end < mid) break;
    const line = glossary.slice(pos, end), tab = line.indexOf("\t");
    const key = line.slice(0, tab);
    if (key === word && tab > 0) return line.slice(tab + 1);
    if (key > word) high = pos;
    else low = end + 1;
  }
}

function* stems(word) {
  yield word;
  if (word.length < 4) return;
  if (/(?:ies|ied)$/.test(word)) yield word.slice(0, -3) + "y";
  if (/s$/.test(word) && !/ss$/.test(word)) yield word.slice(0, -1);
  if (/(?:ches|shes|sses|xes|oes)$/.test(word)) yield word.slice(0, -2);
  if (/(?:ing|ed|est|er)$/.test(word)) {
    const root = word.replace(/(?:ing|ed|est|er)$/, "");
    if (root.endsWith("i")) yield root.slice(0, -1) + "y";
    if (/([b-df-hj-np-tv-z])\1$/.test(root)) yield root.slice(0, -1);
    yield root;
    yield root + "e";
  }
}

function dictionary(raw) {
  for (const variant of stems(raw)) {
    let word = variant, line = lookup(word);
    if (line && /^=[a-z]{2,24}$/.test(line)) {
      word = line.slice(1);
      line = lookup(word);
    }
    if (line && /^[\u3400-\u9fff]{1,5}(?: [\u3400-\u9fff]{1,5}){0,4}$/.test(line)) {
      return { word, forms: line.split(" ") };
    }
  }
}

// Common conversational senses that a general dictionary often ranks
// below a formal or unrelated sense. FTS receives whole English words or
// Han bigrams, never an isolated single-character search key.
const everyday = new Map(Object.entries({
  comb: "梳子 头梳", cheese: "奶酪 芝士 乳酪 起司", towel: "毛巾 手巾 浴巾", helmet: "头盔 安全帽",
  sweater: "毛衣 针织衫", sock: "袜子 短袜", blanket: "毛毯 毯子", pillow: "枕头 靠垫",
  wallet: "钱包 皮夹", key: "钥匙 键 关键 按键", plane: "飞机 航班",
  mobile: "手机 移动", lift: "电梯 搭车", bag: "袋子 书包 包 袋",
  luggage: "行李", suitcase: "行李箱 箱子 皮箱 拉杆箱", jacket: "夹克 外套", glasses: "眼镜 玻璃杯",
  breakfast: "早餐 早饭", vegetable: "蔬菜 青菜 菜",
  medicine: "药品 吃药 药", fruit: "水果", meal: "吃饭 一餐 饭",
  doctor: "医生 大夫", nurse: "护士", patient: "病人 患者 耐心", class: "上课 班级 同学 课",
  test: "测试 考试 试验", exam: "考试 测验", college: "大学 学院", school: "学校 上学",
  daughter: "女儿", son: "儿子", wife: "妻子 老婆 太太", husband: "丈夫 老公 先生",
  baby: "宝宝 婴儿 小孩", friend: "朋友 好友", grandfather: "爷爷 外公 祖父", grandmother: "奶奶 外婆 祖母",
  dislike: "不喜欢 讨厌", hate: "讨厌 不喜欢 憎恨 恨", enjoy: "喜欢 享受 玩得开心",
  prefer: "更喜欢 喜欢 宁愿 偏好", bored: "无聊 厌倦", angry: "生气 愤怒", hungry: "饿了 肚子饿 饿",
  sorry: "对不起 抱歉 不好意思", ill: "生病 不舒服 病", swim: "游泳 游水", lost: "丢了 迷路 失去 输了",
  catch: "赶上 接住 抓住 抓 赶", borrow: "借用 借来 借", lend: "借给 借出 借", carry: "带着 携带 拿着 带",
  pick: "挑选 选择 捡起 接", fall: "掉下 摔倒 落下 秋天", pass: "通过 经过 递给", reach: "到达 够到 联系",
  return: "回来 返回 归还 回去 还", break: "打破 坏了 休息",
  bus_stop: "公交车站 车站 公交站", post_office: "邮局", phone_number: "电话号码 手机号 电话",
  traffic_jam: "堵车 塞车 交通堵塞", take_place: "发生 举行", take_out: "拿出 带走", get_off: "下车 下飞机",
  get_back: "回来 回到 回去", get_home: "到家 回家", go_home: "回家", come_home: "回家 回到家",
  look_up: "查找 查阅 抬头", look_forward: "期待 盼望", run_out: "用完 没了", put_on: "穿上 戴上 放上",
  sit_down: "坐下", stand_up: "站起来 起立", fall_asleep: "睡着 入睡", right_away: "马上 立刻 立即",
  ask: "询问 请问 问过 问", explain: "解释 说明 讲解", repeat: "重复 再说 复述", discuss: "讨论 商量",
  join: "参加 加入", invite: "邀请 请客", invitation: "邀请 请柬", attend: "参加 出席 上课", accept: "接受 接受了 同意",
  choose: "选择 挑选 选", choice: "选择 选项", call_back: "回电 回电话 打回", pay_for: "付款 付钱 花钱",
  lock: "上锁 锁上 锁", repair: "修好 修理 维修", fix: "修理 修好 解决", move: "搬家 移动 搬到 搬",
  close: "关上 关闭 关掉 关", climb: "爬山 爬上 爬", dance: "跳舞 舞蹈", kiss: "亲吻 接吻 吻",
  wash: "洗澡 清洗 洗", clean: "打扫 干净 清洁", bring_back: "带回 拿回来 还给",
  arrive_home: "到家 回到家", dress: "穿衣服 连衣裙 裙子", wear: "穿着 戴着 穿 戴",
  afford: "买得起 买不起 负担得起 负担不起 能力", expensive: "昂贵 很贵 太贵 贵", free: "免费 有空 自由",
  snow: "下雪 大雪 雪", wind: "大风 刮风 风", sun: "太阳 阳光", sky: "天空 天上", star: "星星 明星 星",
  warm: "暖和 温暖 暖",
  tall: "很高 高大 身高 高", short: "短暂 很短 短 矮", tall_building: "高楼 大楼", dark: "黑暗 天黑 黑",
  early: "很早 早点 提前 早", late: "迟到 太晚 晚了 晚",
  difficult: "困难 很难 难", possible: "可能 做到", impossible: "不可能 做不到", trouble: "麻烦 困难 出事 问题",
  strong: "强壮 坚强 强大 强", weak: "虚弱 软弱 弱", afraid: "害怕 担心 不敢 怕 恐怕", lucky: "幸运 运气好 走运 运气 幸好",
  proud: "自豪 骄傲 为荣", surprised: "惊讶 吃惊 意外", surprise: "惊喜 惊讶 意外", terrible: "糟糕 可怕 很差",
  laugh: "笑了 大笑 嘲笑 笑", smile: "微笑 笑着 笑", cry: "哭了 哭泣 大哭 哭", forgive: "原谅 宽恕",
  wrong: "错误 不对 犯错 错", safe: "安全 平安", dangerous: "危险 很危险", honest: "诚实 老实",
  birthday: "生日 过生日", holiday: "假日 假期 放假 休假 节日",
  noon: "中午 正午", midnight: "午夜 半夜 凌晨", today: "今天 今日", dawn: "黎明 清晨 天亮",
  this_morning: "今天早上 今天上午 今早 今晨", this_afternoon: "今天下午 今天午后",
  this_evening: "今晚 今天晚上 今天傍晚", this_week: "本周 这周 这个星期 本星期",
  this_month: "本月 这个月 这月", this_year: "今年 本年",
  next_door: "隔壁 邻居", next_time: "下次 下一次", last_time: "上次 上一次 最后一次",
  tomorrow_morning: "明早 明天早上 明天上午 明晨", tomorrow_evening: "明晚 明天晚上 明天傍晚",
  yesterday_morning: "昨天上午 昨天早上 昨早", yesterday_evening: "昨晚 昨天晚上 昨日傍晚",
  all_night: "整晚 整夜 一整夜 通宵", every_night: "每天晚上 每晚 夜夜",
  every_morning: "每天早上 每天上午 每早 每天清晨",
  just_now: "刚才 刚刚", no_longer: "不再 再也不", so_far: "到目前为止 至今 目前",
  at_least: "至少 起码", more_than: "超过 多于", less_than: "不到 少于 低于",
  at_home: "在家 家里", at_work: "上班 工作中 工作时 在工作 工作", at_school: "在学校 在校 上学",
  high_school: "高中 中学", primary_school: "小学", elementary_school: "小学",
  living_room: "客厅 起居室", dining_room: "餐厅 饭厅", front_door: "前门 大门",
  good_morning: "早安 早上好", good_night: "晚安", thank_you: "谢谢 感谢", of_course: "当然 自然",
  spring: "春天 春季", summer: "夏天 夏季 暑假", autumn: "秋天 秋季", winter: "冬天 冬季 寒假",
  january: "一月 一月份", february: "二月 二月份", march: "三月 三月份", april: "四月 四月份",
  may: "五月 五月份", june: "六月 六月份", july: "七月 七月份", august: "八月 八月份",
  september: "九月 九月份", october: "十月 十月份", november: "十一月 十一月份", december: "十二月 十二月份",
  last_week: "上周 上个星期 上星期", last_year: "去年 上一年", next_week: "下周 下个星期 下星期",
  next_year: "明年 下一年", next_month: "下个月 下月", last_month: "上个月 上月",
  all_day: "整天 一整天 全天", every_month: "每月 每个月", every_year: "每年", once: "一次 曾经 以前", twice: "两次 两遍",
  sometimes: "有时 偶尔", often: "经常 常常 常", recently: "最近 近来", suddenly: "突然 一下子 忽然",
  before: "之前 以前 先", after: "之后 以后 后来", enough: "足够 够了 够", answer: "回答 答案 答复", call: "电话 打给 叫 称为", phone: "电话 手机 打电话",
  tell: "告诉 说", speak: "说话 讲话 说", say: "说 讲", talk: "谈话 说话 聊天 说",
  read: "阅读 读书 看书 读", write: "写信 写作 写", letter: "信件 来信 信",
  see: "看到 看见 见到 看", look: "看看 看起来 看上去 看", watch: "观看 收看 看",
  hear: "听到 听见 听", listen: "听听 听", sound: "听起来 声音", sing: "唱歌 演唱 唱",
  come: "过来 回来 到来 来", leave: "离开 出发 走", stay: "停留 留下 住 待",
  bring: "带来 带回 拿来 带", send: "发送 发给 寄给 寄", buy: "购买 买了 买",
  sell: "出售 卖掉 卖", eat: "吃饭 吃了 吃", drink: "喝酒 饮料 喝",
  sleep: "睡觉 睡着 入睡 睡 睡眠", wake: "醒来 叫醒 醒", bed: "睡觉 上床 床",
  sit: "坐下 坐在 坐", stand: "站在 站起来 站", walk: "走路 散步 步行 走",
  run: "跑步 奔跑 跑", drive: "开车 驾驶", ride: "乘坐 骑车 骑", fly: "飞行 飞机 飞",
  work: "工作 上班 干活", study: "学习 读书 研究", learn: "学习 学会 学",
  wait: "等待 等等 等", find: "找到 发现 找", meet: "见面 遇到 见到",
  hope: "希望 盼望", worry: "担心 担忧 发愁", forget: "忘了 忘记", remember: "记得 记住",
  think: "觉得 认为 以为 想", know: "知道 认识 了解", understand: "理解 明白 懂",
  feel: "觉得 感觉 感到", sure: "确定 肯定 确实", believe: "相信 认为", miss: "想念 错过 想你 错失 怀念",
  love: "喜欢 爱情 爱", like: "喜欢 像", happy: "高兴 开心 幸福", sad: "难过 伤心 悲伤",
  accident: "事故 意外 车祸 意外事件", injury: "受伤 伤势 伤害",
  tired: "疲劳 疲倦 很累 累了 疲惫", sick: "生病 不舒服 病了 恶心 病", hurt: "受伤 受了伤 伤害 疼 伤",
  live: "居住 生活 住在 住", home: "回家 家里 在家 家", house: "房子 住宅 家",
  boy: "男孩 男生", girl: "女孩 女生", kid: "孩子 小孩", child: "孩子 儿童 小孩",
  man: "男人 男子 人", woman: "女人 女士 妇女", people: "人们 大家 人",
  cat: "小猫 猫咪 猫", dog: "小狗 狗狗 狗", dad: "爸爸 父亲 爸", mom: "妈妈 母亲 妈",
  father: "父亲 爸爸 爸", mother: "母亲 妈妈 妈", brother: "兄弟 哥哥 弟弟", sister: "姐妹 姐姐 妹妹",
  book: "书籍 书本 书", picture: "照片 图片 图画 相片 画像", news: "新闻 消息", car: "汽车 车子 车",
  room: "房间 屋子 室", window: "窗户 窗子 窗", water: "喝水 水", money: "金钱 钱",
  music: "音乐 乐曲",
  light: "灯光 电灯 灯 光线 光", remind: "提醒", set: "设置 设定", cancel: "取消 撤销", message: "消息 短信 信息",
  appointment: "预约 约会 约定", schedule: "日程 安排 时间表 计划 行程", event: "活动 事件 事项", rain: "下雨 雨天 雨 降雨",
  day: "一天 日子 天", time: "时间 时候 几点", night: "晚上 夜里 夜", tonight: "今晚 今天晚上",
  soon: "很快 马上 不久", ago: "以前 之前",
  long: "很长 很久 多久 长", fast: "很快 快速 快", far: "很远 多远 远",
  hard: "努力 困难 很难 难", easy: "容易 简单 轻松", busy: "忙碌 很忙 忙 没空",
  big: "很大 巨大 大", small: "很小 小", old: "以前 旧 老", young: "年轻 小时候",
  beautiful: "漂亮 美丽 好看", right: "正确 右边 对",
  cheap: "便宜 低价",
  happen: "发生 出事", seem: "好像 似乎 看起来", agree: "同意 赞成 一致", plan: "计划 打算",
  job: "工作 职业", staff: "员工 人员 职员", teach: "教学 教书 教", lesson: "课程 功课 教训 课",
  bring_up: "抚养 提出", turn_up: "出现 调高", turn_down: "拒绝 调低", get_up: "起床 起来",
  look_for: "寻找 找到 找", look_after: "照顾 照看 照料", pick_up: "接送 接到 捡起 拿起", take_care: "照顾 保重",
  take_off: "起飞 脱下", give_up: "放弃 戒掉", find_out: "发现 查明", go_out: "出去 外出",
  come_back: "回来 回去", go_back: "回去 返回", last_night: "昨晚 昨天晚上", right_now: "现在 马上",
  how_much: "多少钱 多少 多贵", how_many: "多少 几个", how_often: "多久 经常 几次",
  how_far: "多远", how_long: "多久 多长", how_old: "多大 几岁", how_tall: "多高 身高",
  every_day: "每天 天天", every_week: "每周 每星期", each_other: "互相 彼此",
  gift: "礼物 礼品 天赋", present: "礼物 礼品 现在 出席", color: "颜色 色彩", dirty: "弄脏 很脏 脏",
  same: "一样 相同 同样", win: "获胜 赢得 胜利 赢", lose: "失去 输了 丢了 输", game: "游戏 比赛",
  team: "队伍 球队 团队", cost: "花费 费用 多少钱", pay: "付款 支付 付钱 付", price: "价格 价钱 售价",
  abroad: "国外 出国 海外", trip: "旅行 旅程 出差", place: "地方 地点 位置",
  visit: "拜访 参观 访问 看望", arrive: "到达 抵达 到了", arrive_at: "到达 抵达",
  chance: "机会 可能", suggest: "建议 提议", promise: "承诺 答应 保证", suppose: "认为 以为",
  idea: "主意 想法 点子", different: "不同 不一样", scare: "害怕 吓到 吓 怕",
  strange: "奇怪 陌生", careful: "小心 注意 仔细", mistake: "错误 犯错 弄错 失误 错",
  full: "吃饱 满了 充满 饱", upstairs: "楼上 上楼", downstairs: "楼下 下楼",
  bird: "小鸟 鸟儿 鸟", fish: "钓鱼 鱼", hand: "双手 手", eye: "眼睛 眼", head: "头部 脑袋 头",
  bus: "公交车 巴士 公共汽车", film: "电影 影片 胶片", paper: "论文 报纸 纸",
  fault: "过错 错误 故障 错", afraid_of: "害怕 怕", think_of: "想起 考虑 想到", think_about: "考虑 想想",
  weekend: "周末 双休日", weekday: "工作日 平日", yesterday: "昨天 昨日", tomorrow: "明天 明日",
  christmas: "圣诞节 圣诞", easter: "复活节", halloween: "万圣节 万圣夜", thanksgiving: "感恩节",
  christmas_day: "圣诞节 圣诞", christmas_eve: "平安夜 圣诞夜", new_year: "新年 元旦", spring_festival: "春节 农历新年",
  study_abroad: "留学 出国留学", get_married: "结婚", feel_like: "想要 觉得", in_time: "及时 赶上",
  on_time: "准时 按时", traffic_light: "红绿灯 信号灯", bus_station: "汽车站 车站", train_station: "火车站 车站",
  high_speed: "高速 高速的", far_away: "遥远 很远", long_ago: "很久以前 很久之前 从前",
  take_part: "参加 参与", take_over: "接手 接管 负责", take_away: "带走 拿走 外卖", take_turns: "轮流",
  get_along: "相处 合得来", figure_out: "弄清楚 弄明白 想出", clean_up: "收拾 清理 打扫", carry_on: "继续",
  get_lost: "迷路 走丢 走失", let_down: "失望 辜负", calm_down: "冷静 平静", make_sure: "确保 确认 一定",
  watch_out: "小心 当心", hurry_up: "快点 赶快 快一点", come_in: "进来 进屋",
  dream: "做梦 梦 梦想",
  fail: "失败 不及格 没能",
  rest: "休息 剩下 其余",
  enter: "进入 进去 进来",
  photo: "照片 相片 合影", camera: "相机 照相机",
  train: "火车 列车 训练",
  // Common personal objects and daily tasks. Prefer the phrase over a
  // partial gloss of one component, e.g. "contact lenses" or "rice cooker".
  pajamas: "睡衣 睡裤", jeans: "牛仔裤", trousers: "长裤 裤子", pants: "裤子 长裤",
  sneaker: "运动鞋 球鞋", sandal: "凉鞋", slipper: "拖鞋", boot: "靴子 长靴", glove: "手套",
  scarf: "围巾 丝巾", mask: "口罩 面罩", belt: "皮带 腰带",
  cap: "帽子 鸭舌帽 瓶盖", hat: "帽子 帽", raincoat: "雨衣", coat: "外套 大衣",
  backpack: "背包 双肩包 书包", handbag: "手提包 手袋", purse: "钱包 手提包", wristwatch: "手表 腕表",
  ring: "戒指 铃声 响", necklace: "项链", bracelet: "手链 手镯", sunglasses: "太阳镜 墨镜",
  contact_lenses: "隐形眼镜 隐形眼镜片", eyeglasses: "眼镜", toothbrush: "牙刷", toothpaste: "牙膏",
  floss: "牙线", razor: "剃须刀 刮胡刀", shaver: "剃须刀 电动剃须刀", soap: "肥皂 香皂",
  shampoo: "洗发水 洗发露", conditioner: "护发素 调节剂", hair_dryer: "吹风机 电吹风",
  lotion: "乳液 护肤液", moisturizer: "保湿霜 润肤霜",
  sunscreen: "防晒霜 防晒乳", lipstick: "口红 唇膏", perfume: "香水", makeup: "化妆品 化妆 彩妆",
  mattress: "床垫", bedsheet: "床单", quilt: "被子 棉被", duvet: "羽绒被 被子", curtain: "窗帘 帘子",
  cushion: "垫子 靠垫 坐垫", carpet: "地毯", rug: "小地毯 地毯", bookshelf: "书架", wardrobe: "衣柜 衣橱 衣物",
  shelf: "架子 搁板", closet: "衣柜 壁橱", stool: "凳子", vase: "花瓶", candle: "蜡烛",
  detergent: "洗衣液 洗涤剂 洗衣粉", tissue: "纸巾 面巾纸", mop: "拖把", broom: "扫帚 扫把",
  vacuum_cleaner: "吸尘器", dishwasher: "洗碗机", freezer: "冰柜 冷冻柜", refrigerator: "冰箱",
  air_fryer: "空气炸锅", rice_cooker: "电饭煲 电饭锅", coffee_maker: "咖啡机", toaster: "烤面包机 吐司机",
  blender: "搅拌机 料理机", kettle: "水壶 烧水壶", microwave: "微波炉", pan: "平底锅 锅",
  plate: "盘子 餐盘", cup: "杯子 杯", mug: "马克杯 杯子", bottle: "瓶子 水瓶 瓶", jar: "罐子 玻璃罐",
  fork: "叉子 分叉", spoon: "勺子 汤匙", chopsticks: "筷子", bowl: "碗 饭碗", knife: "刀具 菜刀 刀",
  butter: "黄油 奶油", yogurt: "酸奶 酸乳", yoghurt: "酸奶 酸乳",
  bread: "面包", toast: "吐司 烤面包 干杯", cereal: "麦片 谷物", oats: "燕麦 燕麦片", porridge: "稀饭 粥",
  dumpling: "饺子 水饺", noodle: "面条 面", soup: "汤 羹", sandwich: "三明治", salad: "沙拉 色拉",
  snack: "零食 小吃 点心", cookie: "曲奇 饼干", biscuit: "饼干", dessert: "甜点 甜品", pastry: "糕点 酥皮",
  juice: "果汁 汁", soda: "汽水 苏打水", water_bottle: "水瓶 水壶 水杯", lunch_box: "饭盒 便当盒",
  charger: "充电器 充电头", cable: "线缆 数据线 电缆", adaptor: "适配器 转接头", adapter: "适配器 转接头",
  speaker: "音箱 扬声器 发言人", microphone: "麦克风 话筒", earphone: "耳机", earbuds: "耳塞 耳机",
  webcam: "摄像头 网络摄像头", router: "路由器", printer: "打印机", monitor: "显示器 监视器 监控",
  mouse: "鼠标 老鼠", battery: "电池 电量", flashlight: "手电筒 手电", fan: "风扇 电扇 粉丝",
  tent: "帐篷", sleeping_bag: "睡袋", racket: "球拍", scooter: "滑板车 踏板车", skateboard: "滑板",
  violin: "小提琴", flute: "长笛 笛子", drum: "鼓 鼓声", pencil: "铅笔", fountain_pen: "钢笔",
  notebook: "笔记本 笔记簿", diary: "日记 日记本", calendar: "日历 日程表 日程 行事历 月历", envelope: "信封",
  passport: "护照", subway: "地铁", taxi: "出租车 计程车 打车 的士",
  bicycle: "自行车 单车 脚踏车", motorcycle: "摩托车", elevator: "电梯", escalator: "扶梯 自动扶梯",
  monday: "星期一 周一 礼拜一", tuesday: "星期二 周二 礼拜二", wednesday: "星期三 周三 礼拜三",
  thursday: "星期四 周四 礼拜四", friday: "星期五 周五 礼拜五", saturday: "星期六 周六 礼拜六",
  sunday: "星期天 星期日 周日 礼拜天", afternoon: "下午 午后", morning: "早上 上午 早晨", evening: "晚上 傍晚",
  wake_up: "叫醒 起床 睡醒", check_in: "入住 登记 签到", check_out: "退房 结账 查看",
  ticket: "车票 门票 机票 船票 票", airport: "机场 飞机场", station: "车站 站台 站点 站",
  flight: "航班 班机 飞机",
  mail: "邮件 邮箱 信件", email: "电子邮件 邮件 电邮", text: "短信 消息 文字",
  meeting: "会议 见面 开会 约会",
  alarm: "闹钟 闹铃 警报", timer: "定时器 计时器 倒计时", reminder: "提醒 备忘",
  weather: "天气 气象", temperature: "温度 气温", hot: "很热 炎热 太热 热 辣", cold: "很冷 寒冷 太冷 感冒 冷",
  song: "歌曲 首歌 歌", play: "播放 放一 演奏 玩", radio: "收音机 电台 广播",
  dinner: "晚餐 晚饭", lunch: "午餐 午饭", cook: "做饭 做菜 烹饪 煮", restaurant: "餐厅 餐馆 饭店 餐",
  asleep: "睡着 睡了 入睡", awake: "醒着 清醒", nap: "午睡 小睡 打盹 睡一觉",
  scared: "害怕 怕 惊慌", nervous: "紧张 不安", lonely: "孤单 孤独 寂寞",
  alive: "活着 活的 在世 活", dead: "死了 死的 去世 死",
  interrupt: "打断 打扰 中断", instead: "反而 改成",
  apologize: "道歉 对不起",
  argue: "争论 争吵 吵架", probably: "可能 大概 也许",
  welcome: "欢迎 不客气", impatient: "不耐烦 没耐心",
  interesting: "有趣 有意思", stupid: "愚蠢 笨 傻", hurry: "赶紧 快点 急忙",
  secret: "秘密 保密", excuse: "借口 原谅 打扰", lie: "说谎 撒谎 躺 谎言", truth: "真相 实话 事实",
  party: "聚会 派对 政党",
  hang: "挂在 挂",
  tie: "领带 系上 绑 平局",
  sport: "运动 体育", club: "俱乐部 社团", shop: "商店 店铺 购物 店", market: "市场 超市 菜场",
  vacation: "度假 假期 休假",
  in_touch: "联系 联络", come_across: "遇到 碰到", set_out: "出发 动身 启程", set_off: "出发 启程 引发",
  work_out: "健身 锻炼 解决 算出", hang_out: "出去玩 闲逛", grow_up: "长大 成长", fall_down: "摔倒 跌倒 掉下",
  move_in: "搬进 搬来", move_out: "搬走 搬出", wait_for: "等候 等待 等", go_away: "走开 离开",
  give_back: "归还 还给", pay_back: "还钱 报答", turn_around: "转身 掉头 回头", love_letter: "情书",
  air_conditioner: "空调 冷气", washing_machine: "洗衣机", credit_card: "信用卡", ice_cream: "冰淇淋 雪糕",
  clock: "时钟 钟表 钟", hour: "小时 钟头", minute: "分钟 分", second: "秒钟 第二 秒",
  time_zone: "时区", list: "清单 列表 名单 目录", shopping: "购物 买东西 逛街", grocery: "杂货 食品 日用品",
  shopping_list: "购物清单 购物单 购物列表 采购清单", grocery_list: "购物清单 采购清单 食品清单",
  checklist: "清单 检查表 核对表", task: "任务 待办", note: "笔记 备忘录 记录 便条",
  add: "添加 加入 加上 加到", remove: "移除 删除 去掉 拿走", delete: "删除 删掉", save: "保存 存储 存钱 节省",
  display: "显示 展示 屏幕", show: "显示 给我看 看看 演出 节目", search: "查找 搜索 查询 搜寻",
  check: "查看 检查 查一下 确认 核对", latest: "最新 最近", current: "目前 当前 现在", update: "更新 最新消息 进展",
  alert: "提醒 警报 提示",
  contact: "联系人 联络 联系 通讯录", subject: "主题 标题 科目", inbox: "收件箱 信箱 邮箱", sender: "发件人 寄件人",
  reply: "回复 答复 回信", email_address: "电子邮箱 邮箱地址 电子邮件地址 电邮地址", address: "地址 住址",
  customer: "顾客 客户 用户", customer_service: "客服 客户服务 服务中心", telephone: "电话 手机",
  forecast: "预报 预测 天气预报", cloud: "云朵 乌云 多云 云", cloudy: "多云 阴天", sunny: "晴天 晴朗 阳光",
  rainy: "下雨 雨天 有雨", windy: "有风 刮风 大风", storm: "暴风雨 风暴", thunder: "打雷 雷声 雷雨",
  lightning: "闪电 雷电", fog: "大雾 雾气 雾", hurricane: "飓风", degree: "温度 程度 度",
  outdoors: "户外 室外 外面", umbrella: "雨伞 带伞 伞",
  depart: "出发 离开 发车", travel: "旅行 旅游 出行", traffic: "交通 路况 车流", route: "路线 线路 路程",
  departure: "出发 起飞 发车", arrival: "到达 抵达", delay: "延误 晚点 推迟", platform: "站台 月台 平台",
  timetable: "时刻表 时间表 班次", downtown: "市区 市中心", hotel: "酒店 宾馆 旅馆 饭店",
  supermarket: "超市 超级市场", hospital: "医院", office: "办公室 办公",
  delivery: "快递 送货 外送 配送 外卖", takeaway: "外卖 外带 打包", deliver: "送到 送货 配送 派送 寄送",
  package: "包裹 快递 包装 套餐", parcel: "包裹 快递", takeout: "外卖 外带", address_book: "通讯录 地址簿",
  bookstore: "书店", homework: "作业 功课", concert: "音乐会 演唱会", movie: "电影 影片", episode: "一集 剧集 插曲",
  video: "视频 录像 影片", track: "曲目 歌曲 跟踪 追踪", tune: "曲子 曲调 旋律", album: "专辑 相册 唱片",
  artist: "艺术家 歌手 艺人 画家", channel: "频道 电视台 频道号", podcast: "播客", series: "系列 剧集 电视剧",
  television: "电视 电视机", title: "标题 名字 名称 书名", volume: "音量 声音", lyrics: "歌词", singer: "歌手 歌星",
  online: "线上 网上 在线", download: "下载", upload: "上传", remote_control: "遥控器 遥控",
  dim: "调暗 暗一点 昏暗", brighten: "调亮 亮一点", brightness: "亮度", hall: "大厅 走廊 门厅 礼堂",
  bedroom: "卧室 房间 睡房", kitchen: "厨房", bathroom: "浴室 洗手间 卫生间", lamp: "台灯 电灯 灯光 灯",
  light_bulb: "灯泡", coffee: "咖啡", coffee_shop: "咖啡店 咖啡馆", tea_bag: "茶包 袋泡茶",
  bank_account: "银行账户 银行帐户 银行账号", payment: "付款 支付 缴费", bill: "账单 帐单 费用",
  health: "健康 身体", energy: "精力 能量 能源", charge: "充电 收费 费用 负责",
  animal: "动物", pet: "宠物", bell: "铃声 门铃 钟声",
  ice: "冰块 冰", favorite: "最喜欢 最爱 喜爱", favourite: "最喜欢 最爱 喜爱",
  next_episode: "下一集 下集", last_episode: "上一集 上集 最后一集",
  one_way: "单向 单程 单行", part_time: "兼职 业余", full_time: "全职 全日制",
  well_known: "著名 有名 众所周知", long_term: "长期 长远", short_term: "短期", second_hand: "二手 旧货",
  in_love: "恋爱 相爱 爱上", used_to: "以前 曾经 过去", sign_up: "注册 报名",
  right_eye: "右眼", left_eye: "左眼", right_hand: "右手", left_hand: "左手", good_bye: "再见 告别",
  where: "哪里 哪儿 什么地方", why: "为什么 为何 怎么", how: "怎么 如何 怎样", when: "什么时候 何时",
  what: "什么", nobody: "没人 没有 人", nothing: "什么都 没有", everyone: "大家 每个人",
}));
const skip = new Set((
  "a an the and or but so nor for on at from by as to of in with per than via if then else into out over about of off " +
  "i me my mine myself he him his himself she her hers herself they theirs their them themselves we us our ours ourselves " +
  "you your yours yourself yourselves it its itself this that these those is was has am are been be were being have had " +
  "does did do can will may should must might would could shall no not don t ll ve re m s d isn didn wasn won " +
  "please ok yes hey hi oh just really only also very still too more most much many there here any every other all some " +
  "which who whom whose enough such up down let get go make take give put new good better best great nice want need " +
  "going made took got given gave getting making back last next one two three another each quite even doing done once any more already ever myself lot"
).split(" "));
const light = new Set("where when why how what everyone nobody nothing day soon long time old small big early late right fast hard easy wrong far hot cold say see tell like think know set play look come".split(" "));
const subjects = { i: "我", you: "你", he: "他", she: "她", we: "我们", they: "他们" };

function tokens(raw) {
  return raw.replaceAll("’", "'").replace(/\b(?:can't|won't|cannot)\b/gi, "not")
    .replace(/n['’]t\b/gi, " not").replace(/['’](?:ve|ll|re|d|s|m)\b/gi, "")
    .match(/[a-z]+/gi) || [];
}

const measure = {
  dog: "只条", cat: "只", bird: "只", fish: "条", letter: "封", book: "本", car: "辆台",
  song: "首", hand: "只双", room: "间", paper: "张", water: "杯瓶", shirt: "件", shoe: "双",
  pen: "支枝", pencil: "支枝", umbrella: "把", cup: "个只", desk: "张", hat: "顶", bowl: "个只",
  bag: "个只", ticket: "张", bus: "辆", bed: "张", knife: "把", wine: "杯瓶", ball: "个只",
  door: "扇", tree: "棵", flower: "朵", river: "条", picture: "张", bike: "辆", chair: "把",
};
const unique = xs => [...new Set(xs)];
// Common, case-sensitive given names. Do not read lower-case common
// nouns as names or discard an unrecognized capitalized qualifier.
const givenNames = new Map(Object.entries({
  Adam: "亚当", Alex: "亚历克斯 艾利克斯", Alice: "爱丽丝 艾丽丝", Amy: "艾米", Andrew: "安德鲁",
  Anna: "安娜", Ann: "安妮", Annie: "安妮", Beth: "贝丝", Betty: "贝蒂", Bob: "鲍勃",
  Carl: "卡尔", Catherine: "凯瑟琳", Charles: "查尔斯", Charlie: "查理", Chris: "克里斯",
  Daniel: "丹尼尔", David: "大卫 戴维", Diana: "戴安娜", Edward: "爱德华",
  Elizabeth: "伊丽莎白", Emily: "艾米丽", Emma: "艾玛", Eric: "埃里克 艾瑞克", Eva: "伊娃",
  George: "乔治", Harry: "哈里 哈利", Helen: "海伦", Henry: "亨利", Jack: "杰克", James: "詹姆斯",
  Jason: "杰森", Jennifer: "詹妮弗", Jenny: "珍妮", Jim: "吉姆", Jimmy: "吉米",
  John: "约翰", Julia: "朱莉娅", Kate: "凯特", Kelly: "凯莉", Kevin: "凯文",
  Linda: "琳达", Lisa: "丽莎", Lucy: "露西", Maria: "玛丽亚", Mary: "玛丽 玛莉",
  Michael: "迈克尔 麦克", Mike: "迈克 麦克", Nancy: "南希", Nick: "尼克", Oliver: "奥利弗",
  Paul: "保罗", Peter: "彼得", Richard: "理查德", Robert: "罗伯特", Sam: "萨姆 山姆",
  Sarah: "莎拉 萨拉", Sophia: "索菲娅", Steve: "史蒂夫", Susan: "苏珊", Ted: "泰德",
  Thomas: "托马斯", Tim: "蒂姆 提姆", Tom: "汤姆", Tony: "托尼", William: "威廉",
}));

// Only treat a known person as a recipient when the original case and
// a recipient phrase agree. Do not read "for work" as a personal name.
export function namedRecipient(query) {
  return [...query.matchAll(/\b(?:[Ff]or|[Bb]uy|[Gg]et|[Gg]ive) ([A-Z][a-z]+)\b/g)]
    .some(([, name]) => givenNames.has(name));
}

const months = new Set("january february march april may june july august september october november december".split(" "));
const calendar = new Set(["christmas", "easter", "halloween", "thanksgiving", ...months]);
const festivals = new Set(["christmas_day", "christmas_eve", "new_year", "spring_festival"]);
function senses(raw, initial) {
  const lower = raw.toLowerCase();
  if (raw[0] !== lower[0]) {
    const known = givenNames.get(raw);
    if (known) return { word: raw, forms: known.split(" "), named: true };
    if (calendar.has(lower)) return { word: lower, forms: everyday.get(lower).split(" "), named: true };
    const name = everyday.has(lower) ? undefined : dictionary(raw);
    if (name) return { ...name, named: true };
    if (!initial && !everyday.has(lower)) return;
  }
  // Lower-case "march" is also a verb. Do not substitute a month for it.
  if (lower === "march" || lower === "may") return;
  for (const root of stems(lower)) {
    const own = everyday.get(root);
    if (own) return { word: root, forms: own.split(" ") };
  }
  const found = dictionary(lower);
  if (found) {
    const own = everyday.get(found.word);
    return own ? { ...found, forms: own.split(" ") } : found;
  }
}

// Composition supplies real FTS bigrams for otherwise unindexed words.
// These are search keys only. Recheck on the original, unmodified text.
function compounds(parts, subject, negative) {
  const keys = [];
  for (const [i, p] of parts.entries()) {
    const singles = p.forms.filter(x => x.length === 1);
    if (!singles.length) continue;
    for (const c of singles.slice(0, 2)) {
      const adjacent = [parts[i + 1], parts[i - 1]];
      for (const x of adjacent) if (x && Math.abs(x.at - p.at) <= 3) {
        for (const term of x.forms.slice(0, 3)) keys.push(x.at > p.at ? c + term[0] : term.at(-1) + c);
      }
      if (subject) keys.push(subject.at(-1) + c);
      if (Object.hasOwn(measure, p.key)) {
        for (const m of measure[p.key]) keys.push(m + c);
        keys.push("的" + c, "小" + c);
      }
      if (negative) keys.push("不" + c, "没" + c);
      keys.push(c + "了", c + "的", "会" + c, "很" + c, "要" + c, "在" + c, "的" + c);
    }
  }
  return variants(unique(keys));
}

// Only accept a complete, small number and a known unit. A partial
// translation must not turn a two-hour timer into a twenty-hour timer.
const numerals = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const units = new Map(Object.entries({
  second: "秒 秒钟", minute: "分钟", hour: "小时 个小时 钟头 个钟头", day: "天", week: "周 个星期 星期",
  month: "个月", year: "年", dollar: "美元 美金", euro: "欧元", mile: "英里", kilometer: "公里 千米",
}));
function counted(words, at) {
  let n = numerals.indexOf(words[at]);
  let end = at + 1;
  if (n < 0) {
    const decade = tens.indexOf(words[at]);
    if (decade < 2) return;
    const rest = numerals.indexOf(words[end]);
    n = decade * 10;
    if (rest > 0 && rest < 10) { n += rest; end++; }
  }
  // A date like "the twenty second" is an ordinal, not a duration.
  if (words[end] === "second" && n !== 1) return;
  const unit = words[end]?.replace(/s$/, "");
  let suffix = units.get(unit);
  if (unit === "year" && words[end + 1] === "old") suffix = "岁";
  else if (unit === "year" && /^(?:older|younger)$/.test(words[end + 1])) suffix = "岁 年";
  if (!suffix || !n) return;
  if (unit === "year" && words[end + 1] === "old") end++;
  const digits = "零一二三四五六七八九";
  const value = n < 10 ? digits[n] : (n >= 20 ? digits[Math.floor(n / 10)] : "") + "十" + (n % 10 ? digits[n % 10] : "");
  const prefixes = n === 2 ? ["两", "二", "2"] : [value, String(n)];
  const forms = suffix.split(" ").flatMap(s => prefixes.map(prefix => prefix + s));
  if (n === 2 && unit === "hour") forms.push("俩小时");
  return { end, part: { at, key: unit, forms, counted: true } };
}

export function sentencePlan(query, base, fts) {
  if (/\b(?:hotels?|rooms?|flights?|tickets?|tables?|seats?|taxis?|trains?) (?:(?:would|can|should|could|do|did|will) (?:i|we|you)|to) book\b/i.test(query)) return;
  if (/\b(?:books?|reserves?) (?:(?:a|an|the|my|your|our|cheap|return|next|new) ){0,3}(?:hotels?|rooms?|flights?|tickets?|tables?|trains?|seats?|taxis?|appointments?|reservations?)\b/i.test(query)) return;
  // Keep compounds atomic. Splitting "power-bank" into two labels
  // must never yield a banking result. Skip unknown hyphenated forms.
  if (/[a-z]-[a-z]/i.test(query)) {
    if (/--|(?:^|\s)-/i.test(query)) return;
    for (const [word] of query.toLowerCase().matchAll(/[a-z]+(?:-[a-z]+)+/g)) {
      if (!everyday.has(word.replace("-", "_"))) return;
    }
    query = query.replaceAll("-", " ");
  }
  if (query.length > 192 || !/^[a-zA-Z ,.!?’'-]+$/.test(query) ||
      /\w\.\w|--|[a-z][A-Z]|[A-Z]{2}|[?!].*\w/.test(query)) return;
  const raw = tokens(query);
  const command = /^(?:send|check|play|make|book|find|set|tell|give|show|schedule|cancel|remind|call|look|add|take|read|wake|listen|order|bring|pick|buy|ask)\b/i.test(query);
  if (raw.length < 2 || raw.length > 32 || !(/[?.!]$/.test(query) ||
      command || /^(?:how|help|let)\b/i.test(query) ||
      /\b(?:i|my|you|your|us|me|we|the|that|there|he|she|they|how|where|what|when|who|why|a|an|is|are|do|please|can|would|will)\b/i.test(query))) return;
  const words = raw.map(w => w.toLowerCase());
  if (raw.some((v, i) => i && /^[A-Z]/.test(v) && !skip.has(words[i]) &&
      !/^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/.test(words[i]) && !givenNames.has(v) && !calendar.has(words[i]) &&
      !festivals.has(words[i - 1] + "_" + words[i]) && !festivals.has(words[i] + "_" + words[i + 1]) && !dictionary(v))) return;
  if (words.includes("windows") || /\b(?:ignore|without|avoid|instead of|versus|vs|except|failed|failure|unable)\b/i.test(query)) return;
  if (/\b(?:not|n['’]t|don['’]t|can['’]t|won['’]t)\b/i.test(query) &&
      /\b(?:turn|switch|change|set|delete|cancel|play|send|run|call|move|play|read|use|clear|show|update)\b/i.test(query)) return;
  const negative = words.some(w => w === "not" || w === "never" || w === "no");
  const parts = [], anchors = [];
  const canCount = !words.some(w => /^(?:hundred|thousand|million|half|quarter|point|minus|zero|about|around|nearly|almost|over|under|between)$/.test(w));
  const used = new Set();
  for (let i = 0; i < words.length; i++) {
    const word = words[i], pair = word + "_" + words[i + 1];
    const count = canCount && counted(words, i);
    if (count) {
      parts.push(count.part);
      i = count.end;
      continue;
    }
    const phrase = base?.groups.find(g => g.value.includes(" ") &&
      words.slice(i, i + g.value.split(" ").length).join(" ") === g.value);
    if (phrase) {
      const size = phrase.value.split(" ").length;
      parts.push({ at: i, key: phrase.value, forms: phrase.other.slice(0, 5) });
      i += size - 1;
      continue;
    }
    const head = everyday.has(pair) ? pair :
      [...stems(word)].map(w => w + "_" + words[i + 1]).find(w => everyday.has(w));
    if (head && !(words[i + 1] === "in" && months.has(words[i + 2]))) {
      parts.push({ at: i++, key: head, forms: everyday.get(head).split(" "), named: festivals.has(head) });
      continue;
    }
    if (skip.has(word) && !(word === "may" && raw[i] === "May" && i > 0)) continue;
    const concept = base?.groups.find(g => g.value === word);
    const entry = senses(raw[i], i === 0);
    if (!entry && !concept) {
      if ((raw[i] !== word && !word.endsWith("s")) || word.length > 12) anchors.push(word);
      continue;
    }
    const key = entry?.word || word;
    if (used.has(key)) continue;
    used.add(key);
    const forms = unique([...(entry?.forms || []), ...(concept?.other || [])]).slice(0, 5);
    parts.push({ at: i, key, forms, weak: light.has(key), named: entry?.named });
  }
  if (!parts.length || anchors.length > 3) return;
  if (parts.length > 6) {
    parts.sort((a, b) => Number(!!(b.named || b.counted)) - Number(!!(a.named || a.counted)) || Number(!!a.weak) - Number(!!b.weak));
    if (parts[6].named || parts[6].counted) return;
    parts.length = 6;
    parts.sort((a, b) => a.at - b.at);
  }
  const subject = words.map(word => Object.hasOwn(subjects, word) ? subjects[word] : "").find(Boolean);
  const order = parts.slice().sort((a, b) => Number(!!a.weak) - Number(!!b.weak));
  const keys = new Set();
  for (const p of order) p.labels = variants(p.forms);
  for (let i = 0; i < 5; i++) for (const p of order) {
    const term = p.forms[i];
    if (term?.length > 1) for (const v of variants([term])) keys.add(v);
  }
  const joined = compounds(parts, subject, negative);
  const quantity = parts.find(p => p.counted);
  const probes = quantity ? quantity.labels : [...keys, ...joined];
  const clauses = unique(probes.map(word => {
    // SQLite indexes the digits and the Han unit separately.
    const match = quantity && /^(\d{1,2})([\u3400-\u9fff]+)$/.exec(word);
    if (!match) return fts(word);
    const unit = fts(match[2]), value = fts(match[1]);
    return unit ? "(" + value + " AND " + unit + ")" : value;
  }).filter(Boolean)).slice(0, 32);
  if (!clauses.length) return;
  const terms = anchors.map(fts);
  if (terms.some(k => !k)) return;
  return { parts, anchors, subject, negative, joined, command, counted: !!quantity,
    match: [...terms, "(" + clauses.join(" OR ") + ")"].join(" AND ") };
}

const generic = w => /^(?:喜歡|喜欢|愛|爱|很喜欢|更喜欢|不喜欢|討厭|讨厌|觉得|覺得|感到|喝|吃|喝酒|吃饭|買|买|买了|購買|购买|忘记|忘了|忘記|记得|記得|丢了|丟了|想|看|找|找到|有|like[sd]?|lov(?:e[sd]?|ing)|hate[sd]?|prefer(?:s|red)?|drink|eat)$/i.test(w);
export function sentenceHint(item, plan, matcher) {
  const original = item.body.slice(0, 2500);
  if (plan.reverse) return reverseHint(original, plan, matcher);
  // A single note can contain both simplified and traditional forms.
  const text = simplify(original);
  if (!/[\u3400-\u9fff]/.test(text) || !plan.anchors.every(a => matcher(text).find(a) >= 0)) return;
  const matches = [];
  let points = 0, strong = 0, names = 0, specific = false;
  for (const p of plan.parts) {
    const occurs = word => {
      if (!p.counted && !months.has(p.key)) return text.includes(word);
      for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
        if (!at || !/[0-9零〇两一二三四五六七八九十百千万点.]/.test(text[at - 1])) return true;
      }
      return false;
    };
    const labels = p.counted ? p.labels.flatMap(w => /^\d/.test(w) ? [w, w.replace(/^\d+/, "$& ")] : [w]) : p.labels;
    const term = labels.find(w => w.length >= 2 && occurs(w)) || labels.find(occurs);
    if (!term && (p.named || p.counted)) return;
    if (!term || matches.some(m => m.includes(term))) continue;
    const long = term.length > 1;
    if (p.named) names++;
    else if (!generic(term) && !p.weak) specific = true;
    if (!p.weak && long) strong++;
    points += (long ? 1 : 0.58) * (p.weak ? 0.46 : 1);
    matches.push(term);
  }
  const compound = plan.joined.find(s => text.includes(s));
  if (!matches.length || (!strong && !compound && matches.length < 2)) return;
  if (plan.negative && !negative.test(text) && !/[無无別别非未莫勿]/.test(text)) return;
  const partial = matches.length < plan.parts.length;
  // An isolated name cannot stand in for the requested activity.
  if (partial && names && matches.length === names) return;
  if (partial && ((names > 0 && !specific) || matches.every(generic)) && plan.parts.some(p => !p.named && p.forms.every(w => !generic(w)) && !p.weak)) return;
  if (partial && points < 0.8 && !(compound && plan.subject && compound.startsWith(plan.subject.at(-1)) &&
      plan.parts.every(p => p.weak || p.forms.some(w => w.length === 1 && compound.endsWith(w))))) return;
  const weight = 0.51 + 0.16 * Math.min(2, points) + 0.13 * matches.length / plan.parts.length +
    (compound ? 0.08 : 0) + (plan.subject && text.includes(plan.subject) ? 0.04 : 0);
  // Compounds are FTS probes. A bigram spanning two words must not
  // crowd the matching noun out of the visible evidence.
  const hits = matches.slice().sort((a, b) => Number(generic(a)) - Number(generic(b)) || b.length - a.length);
  if (original !== text) for (const [i, term] of hits.entries()) {
    const pos = text.indexOf(term);
    hits[i] = original.slice(pos, pos + term.length);
  }
  return { weight: Math.min(0.99, weight),
    hint: { kind: "translation", terms: hits.slice(0, 3), ...(partial ? { partial: true } : {}) } };
}

// Reverse only full glosses, never a substring of another gloss. Index
// offsets into the same small file instead of keeping a JS object per word.
let reverse;
function reverseIndex() {
  if (reverse) return reverse;
  glossary ??= optional("recall-words.txt");
  const heads = new Uint32Array(4096), offsets = [0], next = [0];
  const hand = new Map(), irregular = new Map(), names = new Map();
  for (const [word, terms] of everyday) for (const term of terms.split(" ")) {
    if (term.length >= 2 && !light.has(word)) {
      // Hand-written readings may themselves be irregular forms.
      const alias = lookup(word);
      const value = alias?.startsWith("=") ? alias.slice(1) : word.replaceAll("_", " ");
      hand.set(term, unique([...(hand.get(term) || []), value]).slice(0, 3));
    }
  }
  for (const [name, terms] of givenNames) for (const term of terms.split(" ")) {
    if (hand.has(term) && !names.has(term)) continue;
    const aliases = unique([...(names.get(term) || []), name.toLowerCase()]);
    names.set(term, aliases);
    hand.set(term, aliases);
  }
  const hash = text => (text.charCodeAt(0) * 37 + text.charCodeAt(1)) & 4095;
  for (const m of glossary.matchAll(/[\u3400-\u9fff]{2,5}/g)) {
    const bucket = hash(m[0]);
    next.push(heads[bucket]);
    heads[bucket] = offsets.length;
    offsets.push(m.index);
  }
  for (const m of glossary.matchAll(/^([a-z]{2,24})\t=([a-z]{2,24})$/gm)) {
    irregular.set(m[2], [...(irregular.get(m[2]) || []), m[1]]);
  }
  reverse = { heads, hash, hand, irregular, names, offsets: Uint32Array.from(offsets), next: Uint32Array.from(next) };
  return reverse;
}

function meanings(text, start) {
  const { heads, hash, hand, offsets, next } = reverseIndex();
  const window = text.slice(start, start + 5);
  if (window.length < 2) return;
  const entries = [];
  for (let n = window.length; n > 1; n--) {
    const words = hand.get(window.slice(0, n));
    if (words) for (const word of words) entries.push({ word, n, priority: 0 });
  }
  for (let i = heads[hash(window)]; i; i = next[i]) {
    const at = offsets[i];
    if (!glossary.startsWith(window.slice(0, 2), at)) continue;
    const zh = /^[\u3400-\u9fff]{2,5}/.exec(glossary.slice(at, at + 5))?.[0];
    if (!zh || !window.startsWith(zh)) continue;
    const tab = glossary.lastIndexOf("\t", at), pos = glossary.lastIndexOf("\n", at) + 1;
    const word = glossary.slice(pos, tab).toLowerCase();
    if (!/^[a-z]{3,24}$/.test(word) || skip.has(word) || light.has(word)) continue;
    entries.push({ word, n: zh.length, priority: at === tab + 1 ? 1 : 2 });
  }
  if (!entries.length) return;
  entries.sort((a, b) => b.n - a.n || a.priority - b.priority);
  const n = entries[0].n, term = window.slice(0, n);
  if (reverse.names.has(term)) return { term, roots: reverse.names.get(term), named: true };
  return { term, roots: unique(entries.filter(x => x.n === n).map(x => x.word)).slice(0, 3) };
}

function inflections(word) {
  if (word.includes(" ") || word.length < 3 || givenNames.has(word[0].toUpperCase() + word.slice(1))) return [word];
  const original = word;
  // A lexical -ing noun (e.g. a building) need not mean the associated
  // activity. Keep its plural. Never append a second participle ending.
  if (/ing$/.test(word) && word.length > 5) return [word, word + "s"];
  if (/ed$/.test(word) && word.length > 4) {
    for (const stem of stems(word)) {
      if (stem !== word && stem.length >= 3 && lookup(stem) && !skip.has(stem)) {
        word = stem;
        break;
      }
    }
    if (word === original) return [word];
  }
  const plural = /[^aeiou]y$/.test(word) ? word.slice(0, -1) + "ies" : /(?:s|x|ch|sh)$/.test(word) ? word + "es" : word + "s";
  const stem = /[^aeiou][aeiou][ptgnm]$/.test(word) ? word + word.at(-1) :
    /ee$/.test(word) ? word : word.replace(/e$/, "");
  const irregular = reverse.irregular.get(word) ?? [];
  const past = /[^aeiou]y$/.test(word) ? word.slice(0, -1) + "ied" : /ee$/.test(stem) ? stem + "d" : stem + "ed";
  return unique([original, word, ...irregular, plural, ...(irregular.length ? [] : [past]), stem + "ing"]);
}

const commonHan = new Set(("自己 人们 什么 怎么 怎样 这个 这些 这种 那个 那些 这样 还是 一个 可能 是的 已经 如果 时候 非常 很多 许多 有些 " +
  "没有 不是 可以 知道 一直 总是 我们 他们 为什么 因为 到底 你的 我们 以及 现在 觉得 哪里 任何 经常 事情 一般 需要 还有 真的 应该 只是 一起 中的 其中").split(" "));

// Additional context only for a missing personal topic. Require an exact
// full gloss in reverse and never back off to a one-character Han match.
export function personalGlosses(words) {
  const found = [];
  // Reserve multi-word overrides for objects. A pair of residual
  // words in a long request does not necessarily express a verb phrase.
  const pair = words.length === 2 && !skip.has(words[0]) && !skip.has(words[1]) && everyday.get(words.join("_"));
  if (pair) return pair.split(" ").filter(w => w.length > 1);
  for (const w of words) {
    if (/^[a-z]{4,20}$/.test(w) || (w.length === 3 && everyday.has(w))) {
      if (skip.has(w) || light.has(w)) continue;
      const entry = senses(w, false);
      // A second dictionary meaning can be figurative or unrelated.
      // Only explicit conversational overrides may add alternatives.
      if (entry) found.push(...entry.forms.filter(s => s.length >= 2 && s.length <= 4)
        .slice(0, everyday.has(entry.word) ? 3 : 1));
    } else if (/^[\u3400-\u9fff]{2,5}$/.test(w) && !commonHan.has(w)) {
      const sense = meanings(w, 0);
      if (sense?.term !== w) continue;
      for (const root of sense.roots.slice(0, 2)) found.push(...inflections(root).slice(0, 2));
    }
  }
  return unique(found).slice(0, 6);
}

const singles = new Map(Object.entries({
  猫: "cat", 狗: "dog", 鸟: "bird", 鱼: "fish", 车: "car", 书: "book", 画: "picture", 肉: "meat",
  信: "letter", 雨: "rain", 雪: "snow", 树: "tree", 花: "flower", 水: "water", 灯: "light",
  茶: "tea", 酒: "wine", 伞: "umbrella", 球: "ball", 钱: "money", 鞋: "shoe", 门: "door",
  笔: "pen", 桌: "desk", 杯: "cup", 票: "ticket", 床: "bed", 刀: "knife", 碗: "bowl",
  眼: "eye", 手: "hand", 脚: "foot", 嘴: "mouth", 脸: "face", 头: "head", 包: "bag", 桥: "bridge",
}));
function singleNoun(text, at) {
  const c = text[at], root = singles.get(c);
  if (!root || !at) return;
  const previous = text[at - 1], adjacent = text[at + 1];
  if (adjacent && !/[我你他她它不没的在要能也了是会有和给到很就都被吗呢吧还可对从，。！？、,.?! ]/.test(adjacent)) return;
  if (!measure[root]?.includes(previous) && !/[的小大新旧左右]/.test(previous)) return;
  return { term: c, roots: [root] };
}

export function chinesePlan(text, fts) {
  if (text.length < 4 || text.length > 96 || !/^[\u3400-\u9fff ，。！？、,.?！!]+$/.test(text) ||
      !/[我你她他哪何吗呢么在的了有过会是否这请对从与谁?？]|(?:今天|昨天|明天|星期.|周[一二三四五六日末]|上周|下周|去年|今年|每月|每个|每周|刚刚|那天)|.{3}[。！]$/.test(text) ||
      /(?:无法|禁止|不要|请勿|未能|不能|取消|退出|停止|不允许|避免|失败)/.test(text)) return;
  const parts = [];
  for (let i = 0; i < text.length; i++) {
    const data = meanings(text, i) || singleNoun(text, i);
    if (!data) continue;
    i += data.term.length - 1;
    if (commonHan.has(data.term) || parts.some(p => p.term === data.term)) continue;
    if (parts.length === 6) {
      if (data.named) return;
      continue;
    }
    const labels = unique([...data.roots, ...data.roots.flatMap(inflections)]).slice(0, 10);
    parts.push({ ...data, labels });
  }
  if (!parts.length) return;
  const words = [];
  for (let i = 0; i < 10; i++) for (const part of parts) if (part.labels[i]) words.push(part.labels[i]);
  const keys = unique(words.map(fts).filter(Boolean)).slice(0, 32);
  if (keys.length) return { parts, reverse: true, match: "(" + keys.join(" OR ") + ")" };
}

function reverseHint(text, plan, matcher) {
  if (!/[a-z]{2}/i.test(text)) return;
  const m = matcher(text);
  const hits = plan.parts.map(p => p.labels.find(w => m.find(w) >= 0));
  if (plan.parts.some((p, i) => p.named && !hits[i])) return;
  const terms = unique(hits.filter(Boolean));
  if (!terms.length || (plan.parts.some(p => !p.named) && !hits.some((h, i) => h && !plan.parts[i].named))) return;
  const partial = terms.length < plan.parts.length;
  if (partial && plan.parts.some(p => p.named) &&
      plan.parts.some((p, i) => !p.named && !hits[i] && !p.roots.some(generic)) &&
      hits.every((h, i) => !h || plan.parts[i].named || generic(h))) return;
  const weight = 0.57 + 0.2 * terms.length / plan.parts.length + 0.06 * Math.min(3, terms.length);
  return { weight, hint: { kind: "translation", terms: terms.slice(0, 3), ...(partial ? { partial: true } : {}) } };
}

// For a short, explicit assertion the polarity belongs to the search intent.
// A request for ideas ("Which X should I try?") still needs both positive
// and negative constraints and must not be filtered this way.
const negative = /\b(?:never|cannot|not|without|avoid(?:s|ed)?|dislike[sd]?|hate[sd]?|refuse[sd]?|no longer)\b|n['’]t\b|不|没|沒|从未|從未|避免|受不了|讨厌|討厭|请勿|請勿|禁止|别再|別再/i;
const turn = /\b(?:but|however|although|yet|instead|and (?=(?:I|she|he|we|they|not|never)\b))\b|但是?|不过(?=..)|不過(?=..)|然而|可是|而且|却|卻/i;
export function assertion(query) {
  if (!query || query.length > 96 || /[?？;；]|[.。！!].+|推荐|建议|什么|哪些|哪种|怎么|如何/.test(query)) return;
  if (turn.test(query)) {
    // One direction cannot describe opposing choices. Leave the literal
    // text available to ordinary recall without inventing a translation.
    if (negative.test(query) && /\b(?:like[sd]?|love[sd]?|prefer(?:s|red)?)\b|喜欢|喜歡|偏好/i.test(query)) return "mixed";
    return;
  }
  if (/[,，]/.test(query)) return;
  if (/^(?:please )?(?:do not|don['’]t|never)\s|^(?:请勿|請勿|不要|别再|別再|禁止)/i.test(query)) return "negative";
  if (!/^(?:i |i['’](?:m|ve) |you |we |they |he |she |(?:my|our) [a-z]+ |我|你|他|她)/i.test(query)) return;
  if (negative.test(query)) return "negative";
  if (/\bcan afford\b|买得起|買得起|负担得起|負擔得起/i.test(query)) return "positive";
  if (/^(?:i|we|they|he|she|you|(?:my|our) [a-z]+) (?:really |usually |always |strongly )?(?:like[sd]?|love[sd]?|prefer(?:s|red)?|enjoy(?:s|ed)?)\b|^[我你他她](?:平时|通常|很|更|最|特别)?(?:喜欢|喜歡|爱|愛|偏好)/i.test(query)) return "positive";
}

export function compatible(body, hint, direction, matcher) {
  if (!direction || !hint.terms.length) return true;
  const parts = body.slice(0, 2884).split(/[，,。.!！?？；;\n]/).flatMap(s => s.split(turn));
  // Check the topic, not "like": the same verb can introduce two opposing
  // clauses. Prefer the last specific object if there is a tie.
  const terms = hint.terms.filter(w => !generic(w));
  const term = (terms.length ? terms : hint.terms).slice().reverse().sort((a, b) => b.length - a.length)[0];
  for (const part of parts) {
    if (matcher(part).find(term) < 0) continue;
    if (negative.test(part) === (direction === "negative")) return true;
  }
  return false;
}
