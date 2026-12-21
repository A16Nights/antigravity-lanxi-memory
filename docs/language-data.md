# 离线语言数据与第三方声明

三份本地 UTF-8 表合计 384,810 字节，约 375.8 KiB。中英词义和字形表共 182,983 字节，英文关联表另占 201,827 字节。它们只含公共语言数据。辅助检索不上传查询，无需运行时下载、Python、OpenCC 程序、独立向量服务或语言模型。插件已有的可选 AI 通道由原设置控制。

| 文件 | 内容 | 字节 | 上游与许可 |
| --- | --- | ---: | --- |
| [recall-words.txt](../lib/recall-words.txt) | 6,000 个英文词条，另有 323 个不规则拼写指向词根 | 173,135 | [ECDICT](https://github.com/skywind3000/ECDICT/tree/39cfb9672c0906b63569e0453c2e6abfb9ab182a) · [MIT 全文](licenses/ECDICT-MIT.txt) |
| [recall-scripts.txt](../lib/recall-scripts.txt) | 1,066 个简体字、首选繁体字及备用字形，按相同位置对应 | 9,848 | [OpenCC 字典](https://github.com/BYVoid/OpenCC/tree/d2d21fda6606efb7b39bcc0225a8d2e567836651/data/dictionary) · [Apache-2.0 全文](licenses/OpenCC-Apache-2.0.txt) |
| [recall-links.txt](../lib/recall-links.txt) | 8,000 个英文词，每词 96 位，按需启用 | 201,827 | [Stanford GloVe 预训练词向量](https://github.com/stanfordnlp/GloVe#download-pre-trained-word-vectors) · [PDDL 1.0](https://opendatacommons.org/licenses/pddl/1-0/) |

## 来源和修改

**ECDICT** 由 Linwei 以 MIT 许可发布，版权声明为 `Copyright (c) 2025 Linwei`。蓝汐从固定版本的 [ecdict.csv](https://github.com/skywind3000/ECDICT/blob/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv) 中选取短英文词，按来源中的语料频率、基础教育词汇标签排序。只留每个词至多三个短汉语释义，过滤括注、整段解释及非汉字条目，合并部分变形。其余字段没有进入产品。按英文拼写排序，使用制表符分隔，`=` 指向基础拼写。详细条件见交接资料内 `verify/build-glossary.py`。

**Open Chinese Convert (OpenCC) Dictionary** 采用 Apache-2.0 许可。蓝汐修改了 [STCharacters.txt](https://github.com/BYVoid/OpenCC/blob/d2d21fda6606efb7b39bcc0225a8d2e567836651/data/dictionary/STCharacters.txt) 和 [TSCharacters.txt](https://github.com/BYVoid/OpenCC/blob/d2d21fda6606efb7b39bcc0225a8d2e567836651/data/dictionary/TSCharacters.txt) 的字表布局，按用到的字符截取双向首选可回查的单字映射，对「为、启、里、钟、周」保留另一组首选字形。文件末尾附修改说明。不能用这份子集完成繁简全文转换，地区用词、异体字和多义字仍应核对原文。

**Stanford GloVe** 使用 Jeffrey Pennington、Richard Socher、Christopher D. Manning 等人项目发布的 [2024 Wikipedia + Gigaword 5，100 维文件](https://downloads.cs.stanford.edu/nlp/data/wordvecs/glove.2024.wikigiga.100d.zip)。上游[说明](https://github.com/stanfordnlp/GloVe#download-pre-trained-word-vectors)将预训练词向量按 Open Data Commons PDDL 提供。蓝汐不包含上游训练程序。输入 ZIP 的 SHA-256 为 `74adc1abefd41fe686fae7d92f37be7bdb93e3cf9e46ce0c93bdd5d982cc76e2`。

离线重建脚本 `verify/build-links.py` 用固定 ECDICT 输入筛出常用英文词，排除别名、通用问法以及查询过滤词。按 GloVe 原文件顺序保留 8,000 个可用词，每个向量取前 96 维，按本表的逐维平均值比较后只保留符号位。每行是英文拼写、制表符和 12 字节的 Base64 编码。没有使用评测问题、答案或个人记忆来选词、训练或建表。相关词可能只是在同一话题下常见，也可能含有语料偏差。请回看实际发言。

保留 ECDICT、OpenCC 的许可文件及本说明，便于核对衍生数据来源。其余代码沿用项目原有许可。原始词向量、原始 CSV、完整 OpenCC 字典和评测语料均不随插件分发。

## 运行与降级

- 仅在需要时读取相对当前模块的文件。英文查询在已排序的字符串中二分查词。反向检索首次需要时按前两个汉字建立偏移表。表内没有用户文本，不会为每个项目或用户复制一份数据库。
- 简繁匹配用于找线索。返回的证据词、片段、高亮和读取范围仍指向存储的原文。仅按语言相近选中的结果不能单独得到 `SUFFICIENT`。
- 英文个人建议查询在符合条件时才读取关联表。每次从公开词表取不超过 10 个查询词，每条待核对的用户片段取不超过 24 个词，用位差比较相似性。二进制签名载荷共 96,000 字节，运行时另有词条和索引的内存开销。不会生成个人向量库，也不会把搜索过的内容加入词表。
- 仅保留基础轻量配置时，分发者可省略 `lib/recall-links.txt`。保留 `lib/recall-links.mjs`。文件不存在、超过读取上限、行数异常或摘要不符时跳过关联评分，仍可使用短句、字形、上下文及原检索。校验前自动把 CRLF 转为 LF。替换文件后需要重启宿主进程。
- `assist: false` 为单次查询关闭所有这类辅助。精确原文和调用方明确提供替代词时也跳过自动扩展。若打包采用白名单，请检查 `lib/recall-*.txt`、`lib/recall-*.mjs` 与 `docs/licenses/*.txt`。

## 核对生成文件

以下 SHA-256 对应 UTF-8 无 BOM、LF 换行的文件。检出为 CRLF 会改变摘要。

```text
18d2e1b0edf6f07b367b5e3c72b874f12d23bef97cfa320adf5246aeab702385  lib/recall-words.txt
10a7461062274ed43322d0bb5ad1b6338fb544a5a3b4678c62b4e54c84fbcf32  lib/recall-scripts.txt
d374bf61dfc387a60fb934b6123da80d4b5ec378626cdc61f4804102a1e20819  lib/recall-links.txt
```

[检索示例、评分口径和限制](recall-assist.md)
