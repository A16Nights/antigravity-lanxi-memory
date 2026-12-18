# 偏好与中英召回

本地辅助用于主动查找偏好和中英资料。沿用 Markdown 和现有 SQLite FTS5，启用这项功能无需重建索引。没有新增 npm 包、语言模型、联网请求或常驻服务。

## 如何使用

在 Antigravity 的 MCP 或 DeepSeek Harness 中主动调用 `cg_recall` 即可。潮汐星海的召回透视镜有「偏好与中英辅助」开关。自动注入沿用原检索流程。

例如，用户曾写「I always order a latte without sugar.」，助手另一次提过加糖的焦糖咖啡。可以这样查。

```json
{"query":"我平时怎么点咖啡？","includeEvidence":true,"maxChars":1600}
```

看返回片段中的 `recallHint`。这个例子里，拿铁与咖啡有关，原话还有不加糖的限制。应按用户原话核对。只看到助手推荐过某款咖啡，不能据此得出用户喜欢它。

| 你想做什么 | 调用方式 |
| --- | --- |
| 用英文查中文 | `{"query":"Turn off notifications","includeEvidence":true}` 可以找到「关闭提醒」。在词表辅助中，「打开通知」或「请勿关闭通知」不作为这个操作的正向证据 |
| 找另一种语言写下的资料 | `{"query":"离线备份","project":"work","strictProject":true}` 也能找含 `offline backup` 的记录 |
| 查旧助手建议 | 明确写「你上次给我的建议是什么」。可加 `"assist":false` 保留原检索策略 |
| 只查命令、路径或错误原文 | `{"query":"--dry-run","literal":true}` 保留大小写和内部空格 |
| 补充词表之外的名字或译名 | `{"query":"值守手册","alternatives":["on-call handbook"]}` 临时提供一到两个说法 |
| 核对时间和上下文 | 按结果 ID 调 `cg_read`。有 `previewRange` 和 `contentHash` 时可用 `range` 和 `ifHash` 核对原文。可另传 `neighborWindow` 1–3 查看同会话相邻摘要 |

问「请你推荐适合我的耳机」时可用个人线索。问「你上次推荐过哪副耳机」或「给我爸推荐一副耳机」时会尝试退出本人偏好排序。日常说法存在歧义。要可靠地关闭本次辅助，请显式传 `"assist":false`。如果不希望读到某个项目的记忆，请指定需要查询的项目并开启 `strictProject`。

`assist` 默认为布尔值 `true`。精确原文、有效的手动替代词都优先于自动辅助。关闭辅助仍保留原有关键词、别名、查询拆分和已配置的向量能力。透视镜为只读。正常的主动召回沿用原有访问计数规则，辅助候选未返回时不会因此被强化。

## 如何读结果

| 返回项 | 含义与处理 |
| --- | --- |
| `recallHint.kind = preference` | 在用户部分发现偏好或限制的措辞，可能是否定句。先看原话 |
| `kind = context` | 经历、已有设备、习惯、档案或邻近发言。不能直接认定喜欢某物 |
| `kind = translation` | 中英词表匹配。`partial` 表明只覆盖部分概念 |
| `via = preceding / following / profile` | 分别来自回答之前的用户发言、后续补充或有明确标签的个人档案。受保护的 `self` 记录可能由系统自动标为 `verified` |
| `related / translated / terms` | 表示主题关联、跨语言和最多三个匹配词。极短简报可能只保留类型和提示 |
| `caution = constraint / past / change` | 分别提示限制或否定、过去习惯、可能有变更。未出现标记也需留意原文 |

`matchedChannels` 可以包含 `assist`。它与原词共享词法分值，两者取较大者。`debug: true` 下可从 `rrfDebug.assist` 查看辅助名次、权重、是否影响该分值。原查询照常走图谱和可选向量通道，新增的词不会作为第二次向量请求发送。

仅靠辅助线索无法获得 `SUFFICIENT`。偏好查询中，助手建议、外部来源、档案转述、邻近发言、纯主题关联、跨语言和带时间或否定提示的结果都不能独立佐证当前偏好。第一次返回 `WEAK` 也可能有值得阅读的原话。需要把用户确认过的名称长期保留时，仍由调用者按原流程使用 `addAliases`。

## 哪些问法受益

- 用户提到过自己的设备、更换过的配件或参加过的课程，后来询问选购、排障或活动建议，检索可以用这些经历缩小范围。此类结果通常标为 `context`。请保留这种不确定性，避免从「参加过」推断「一定喜欢」。
- 一段话既有计划又有「还没想好，给点建议」之类的补充时，辅助检索可沿用前面的主题。独立的第二个问题、明确比较、替他人询问、引用和假设则另行处理。比如问「我看电影喜欢开哪种字幕」时，优先找字幕偏好。
- 英语支持一些常见名词变形、短语里的动词变化和连字符，例如 `power-bank` 对应「移动电源」。中英文菜单的部分快捷键写法也可识别。复合问题可放宽一般描述词，尝试保留开关方向、离线与在线、已识别的地点、编号和专名。部分命中会提示 `partial`。
- 操作词会检查紧邻的否定词和少量修饰语。比如 `Mute microphone` 不应把「取消对麦克风的静音」作为正向辅助线索。`Unmute microphone` 能查到这种表达。搜 `Cannot export file` 时，会尝试匹配「无法导出文件」或「导出文件失败」，与正向操作和禁止语句区分。多重否定或跨句指代请核对原文。
- 上述规则只影响辅助路径。其他检索通道仍可能返回字面相关的反例。相同词在不同语言、上下文中的意思可能不同，特别是双重否定、多义词、缩写、反问和长句。查关键指令时先核对原文。

## 范围与开销

- `lib/recall-lexicon.mjs` 包含 1,582 组中英概念及地名、88 组相关话题。首次用到时构建进程内查找表。英语校验单词边界，中文使用已有双字索引再核实原短语。它适合常见说法，专名、少见术语、多义词和跨多轮推理仍可能漏掉。
- `lib/recall-assist.mjs` 在查询端限制为 256 个 UTF-16 单元、6 个概念、4 个必须保留的标识或数字等限定词。补充检索使用现有 FTS5，普通关键词扩展列表截取前 40 项，双概念匹配另用短语组合。偏好类至多返回 80 个待核对行，普通中英辅助至多 32 个，最多 16 条带提示的候选参与融合。条数上限约束交给程序的结果，数据库仍可能对更多行评分。
- 个性化排序检查用户发言，自动收录的用户部分与助手摘要分开处理。原文详情 `l2` 和 `cg_read` 仍保留完整记录。最多查看 6 个相关回答的相邻各一条用户发言，要求相同会话、相同项目、时间戳唯一且间隔不超过 300 秒。相邻用户补充若没有主题词，需要限制、变更或个人表达线索。
- 补充候选沿用项目、层级、有效期和历史过滤。私密保护、被隔离会话、已标存疑的内容不走这条辅助路径。普通检索已有的权限和可见性规则保持不变。外部文档仅在普通主动检索空命中时尝试词表兜底，偏好查询不做外部词表扩展，`asOf` 时跳过外部资料。
- 跨语言检索仅覆盖中文与英文。旧版长文索引的采样范围仍有效，短语可能在未索引的中间位置。已知原文时可用 `literal`。自动识别说话人、反问、否定、时间和语义歧义均有误判可能。

## 本地检索对照

下面按同一题的前 8 条中是否包含指定记录计分。R5 是上轮实验阶段，R6 对应本版（v2.11.0）合入的检索实现，两者均用于阶段对照。另列 [v2.10.0](https://github.com/A16Nights/antigravity-lanxi-memory/releases/tag/v2.10.0) 固定源码作参照。使用 Node 26.13.1、SQLite 3.54.1，关闭外部模型。最后一列表示相对 R5 新进和掉出前八条的题数。

| 检索目标 | 题数 | v2.10.0 | R5 | R6 | 新增 / 丢失 |
| --- | ---: | ---: | ---: | ---: | ---: |
| LongMemEval 偏好原话 | 19 | 10 | 12 | 19 | 7 / 0 |
| LongMemEval 全部可计分留出题 | 377 | 332 | 336 | 343 | 7 / 0 |
| LoCoMo 全部计分题 | 1,527 | 996 | 996 | 996 | 0 / 0 |
| PrefEval 显式偏好记录 | 1,000 | 382 | 543 | 646 | 116 / 13 |
| PrefEval 对应会话中的用户发言 | 1,000 | 427 | 639 | 695 | 65 / 9 |
| 其中可逐字定位的偏好原话 | 71 | 27 | 44 | 49 | 5 / 0 |
| XQuAD 英文查中文问题 | 1,190 | 181 | 283 | 413 | 135 / 5 |
| XQuAD 中文查英文问题 | 1,190 | 199 | 386 | 554 | 193 / 25 |
| OBS 英文查中文界面文案 | 985 | 131 | 290 | 583 | 299 / 6 |
| OBS 中文查英文界面文案 | 985 | 136 | 427 | 618 | 209 / 18 |

19 道偏好题已用于诊断和调优，首条命中从 7 升到 17，前五条从 10 升到 19。前八条找到的标注发言从 16/28 增至 28/28，全程没有把额外的 `cg_read` 结果计入。另有 26 题没有答案，两版均未报 `SUFFICIENT`。旧题的提升只反映这批样本上的检索表现，不能外推为问答正确率。

两种 PrefEval 设置复用同一批问题。显式组每题放入 20 条偏好和 20 道不同的干扰问题。多轮组每题取 20 个会话，命中对应会话里的用户发言仍可能没找到表达偏好的那一句。只有 71 题可以按偏好字符串逐字计分。XQuAD 以同 ID 的另一种语言问题为目标，存在重复表述。OBS 仅保留两边都唯一的干净单行文案。英文查中文且两边没有相同 ASCII 字母数字词的子集，XQuAD 从 98/983 升至 223/983，OBS 从 152/825 升至 440/825。

另外用三组资料做迁移检验。候选代码首次固定后才查看这一版的汇总结果，随后又依据操作反例和开发资料修正了否定及报错识别。最终复跑中，英文查中文的 [Windows Terminal 设置](https://github.com/microsoft/terminal/tree/f444741976fd930311db6ab1f014642da62c5d0d/src/cascadia/TerminalSettingsEditor/Resources) 从 125/458 升至 252/458，[Tatoeba 日常短句](https://github.com/facebookresearch/LASER/tree/d7e2544234c1d2a7076280944bdc2637f98ef3c2/data/tatoeba/v1) 从 95/1,000 升至 162/1,000。通用句子仍有大量漏检。[PersonaMem-v2](https://huggingface.co/datasets/bowen-upenn/PersonaMem-v2/blob/ed956dea41521fc4499acbc63f966e0fd3c053ba/benchmark/text/benchmark.csv) 按人构建候选库，命中指定片段中任一用户发言从 1,234/2,794 变为 1,256/2,794，新增 91、丢失 69。以上是自建检索协议，具体筛选、复验脚本和匿名逐题数据在本轮交接包中。

## 复跑

下载数据时请遵守各来源的许可，保留原始文件字节。基准脚本核对 SHA-256，数据文件不随插件分发。

- [LongMemEval](https://github.com/xiaowu0162/LongMemEval) 的 [S cleaned](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/tree/main) 和 [LoCoMo](https://github.com/snap-research/locomo) 的 `locomo10.json` 沿用原脚本。拆分和标注口径见 [v2.10.0 记录](pre-release.md)。
- [PrefEval 固定版本](https://github.com/amazon-science/PrefEval/tree/50795054b5ff5f418d2b768a331d71e480f93331/benchmark_dataset) 的 `explicit_preference` 下 20 个 JSON 放在 `public/`，`implicit_preference/persona-driven` 下 20 个 JSON 放在 `public/persona/`。多轮开发组按合成键的 SHA-256 前 8 位转为整数后对 5 取余，余 0 的 209 题用于开发，余下 791 题单列。
- [XQuAD 固定版本](https://github.com/google-deepmind/xquad/tree/7d30520c717524000f0d9d2f9c10a069acd9d285) 的 `xquad.en.json` 与 `xquad.zh.json`，以及 [OBS Studio 固定版本](https://github.com/obsproject/obs-studio/tree/e7f0b0d43c538f5d108aa4cbea473d57b3012a1a/frontend/data/locale) 的 `en-US.ini`、`zh-CN.ini` 也放在 `public/`。

在独立源码副本的根目录运行。下例假设数据与源码目录并列。

```sh
node --test --test-concurrency=2 "tests/*.test.mjs"
node benchmarks/longmemeval.mjs ../longmemeval_s_cleaned.json held --outcomes --neighbors
node benchmarks/locomo.mjs ../locomo10.json all --outcomes --neighbors
node benchmarks/transfer.mjs ../public all --outcomes
node benchmarks/transfer.mjs ../public all --outcomes --off
node benchmarks/dialogues.mjs ../public/persona all --outcomes
node benchmarks/dialogues.mjs ../public/persona held --outcomes
node benchmarks/assist-latency.mjs 10000 36
```

`transfer.mjs` 支持只选 `prefeval`、`xquad` 或 `obs`。关闭辅助后，这三组共 5,350 次检索的前八条 ID 和顺序与 v2.10.0 一致。多轮、LongMemEval 和 LoCoMo 也分别核对了排序摘要。计时脚本使用合成库，交替开关辅助并绕开工具缓存。具体耗时会随磁盘、机器和词频变化。
