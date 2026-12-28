<div align="center">

<p>🌐 &nbsp; <strong>简体中文</strong> &nbsp;·&nbsp; <a href="README.en.md">English</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg">
  <img src="assets/readme/hero-light.svg" alt="蓝汐——认知图谱长期记忆 · Lanxi Memory — Cognitive Graph Memory" width="100%">
</picture>

<p>
  <a href="https://github.com/A16Nights/antigravity-lanxi-memory/releases"><img src="https://img.shields.io/github/v/release/A16Nights/antigravity-lanxi-memory?style=flat-square&label=Release&color=a855f7&labelColor=1e293b" alt="Release"></a>
  <a href="https://github.com/A16Nights/antigravity-lanxi-memory/stargazers"><img src="https://img.shields.io/github/stars/A16Nights/antigravity-lanxi-memory?style=flat-square&label=Stars&color=f59e0b&labelColor=1e293b" alt="Stars"></a>
  <img src="https://img.shields.io/badge/Google_Antigravity-Native_Plugin-a855f7?style=flat-square&labelColor=1e293b" alt="Antigravity">
  <img src="https://img.shields.io/badge/DeepSeek_Harness_(DSH)-Dedicated_Support-38bdf8?style=flat-square&labelColor=1e293b" alt="DSH Support">
  <img src="https://img.shields.io/badge/Node.js-22.16.x%2B%20%7C%2024%2B-10b981?style=flat-square&labelColor=1e293b" alt="Node.js">
  <img src="https://img.shields.io/badge/Dependencies-Zero-06b6d4?style=flat-square&labelColor=1e293b" alt="Zero Deps">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-6366f1?style=flat-square&labelColor=1e293b" alt="License"></a>
</p>

<p>
  <strong>蓝汐——认知图谱长期记忆 · 五层纯 Markdown 真源记忆 + CJK FTS5 + 幂律潮汐遗忘曲线 + 交互式潮汐星海图谱（100% 本地零依赖）</strong>
</p>

<p>
  <a href="#features">✨ 功能全景</a> &nbsp;·&nbsp; <a href="#architecture">🧩 工作原理</a> &nbsp;·&nbsp; <a href="#installation">🚀 快速安装</a> &nbsp;·&nbsp; <a href="#mcp-tools">🧰 MCP 工具</a> &nbsp;·&nbsp; <a href="#storage">📂 数据存储</a> &nbsp;·&nbsp; <a href="#azure-suite">🌌 苍蓝全家桶</a>
</p>

</div>

**蓝汐（Lanxi）** 是一款主要为 **Google Antigravity** 打造的纯本地长期记忆与认知图谱插件，同时也为 **DeepSeek Harness（DSH）** 提供了专门的独立适配支持（物理隔离数据目录、每轮自动收录与亲密/原典分流、独立星空 2.0 服务及左右侧栏原生入口）。它将「人类可读的五层纯 Markdown 真源文档（Vault）」与「幂律 / 指数潮汐遗忘曲线」深度融合：核心架构约定与长期目标永久锚定不衰减，日常情景随时间自然退潮、被频繁检索或强化则涨潮晋升，所有归档均保留完整原文件，**绝不静默丢弃任何记忆**。

> [!TIP]
> **v2.12.0 新增能力 · 日常跨语言短句、隐含个人偏好泛化与轻量关联表**
> - **日常中英短句与简繁互查**：试着用 `cg_recall` 问 `Where is my umbrella?` 查找中文「雨傘/雨伞」原话，或用中文反查英文；覆盖常见词形、数量单位、简繁字形与操作方向/否定状态区分（自动过滤虚词干扰），单次查询可传 `assist: false` 关闭辅助。[使用示例与限制](docs/recall-assist.md) · [本地词表来源和许可](docs/language-data.md)
> - **隐含偏好、实际选择与可选英文关联表**：问「哪种鞋适合我」能召回脚宽、磨脚等使用经历，也能识别多轮对话中你实际选定的选项；默认附带约 197 KiB 按需加载的离线英文关联表（移除 `lib/recall-links.txt` 即可无缝降级）。遇到 `context`、`translation`、`via: "draft"` 等线索时请用 `cg_read` 核对原文与归属。
> - **原文精确查找、按段核对与规则预约**：原样查报错、路径或命令时用 `literal: true`；只查单一项目时传 `project` + `strictProject: true`；先用 `maxChars: 1600` 取片段，再按 `previewRange` 与 `contentHash` 定点核对原文；潮汐星海支持展开命中上下文、查看待生效记忆和预览撤销排期。[v2.10.0 增强与升级说明](docs/pre-release.md) · [第一阶段对照实验](docs/lightweight-recall.md)

> [!NOTE]
> **使用前说明（关于配置与全自动整理）**
> 蓝汐并不是一个「装完就完全不用管、零配置即全自动」的插件——你可能需要根据自己的习惯微调部分参数（例如记忆召回的判定宽松度 `strict / balanced / loose` 等）。我们在保证功能全面与高度可定制的前提下，已经尽量降低了初次上手与配置门槛；如果你希望实现**全自动后台记忆管理**，需要开启「可选 AI 增强」外接外部模型并打开自动整理 / 自动知识体检相关开关——由于 Antigravity 内部模型并不向插件独立后台进程开放调用，无法使用 Antigravity 内部模型自主在后台完成整理；不过你依然可以在对话里手动让 Antigravity 内部模型代劳整理（体检弹窗支持一键复制离线预筛结果交给当前对话执行），只是无法由它自主后台触发。

<table>
<tr>
<td width="50%" valign="top">
<h4>🏛️ 五层认知结构 & 硬保护防失忆</h4>
定海锚点层（<code>anchor</code>/<code>self</code>/<code>goals</code>）永久保留；高重要度节点（<code>importance >= 0.7</code>）自动硬保护，防止误删与误降级。
</td>
<td width="50%" valign="top">
<h4>🌊 磁盘即真源 & CJK FTS5 检索</h4>
基于 <code>node:sqlite</code> WAL + 中文双字切词 FTS5；支持 Obsidian / VS Code 直接编辑 <code>vault/*.md</code>，顶栏实时感知 <code>dataStale</code> 一键重建索引。
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h4>🌌 交互式「潮汐星海」Canvas 图谱</h4>
同心轨道星图直观展示锚点、知识与情景节点，支持拖拽缩放、悬停高亮关联边、可视化建边与一键潮汐维护台。
</td>
<td width="50%" valign="top">
<h4>✨ 100% 离线可用 + 可选 AI 增强</h4>
零 API Key 即可离线满血运行；接入任意 OpenAI 兼容接口后可选解锁「FTS5 + 语义向量混合检索」与「AI 情景智能凝结」。
</td>
</tr>
</table>

> [!IMPORTANT]
> **v2.9.0 更新亮点（检索精度与证据链升级 · 零表结构变更 & 100% 向后兼容）**
> - **🧠 纯本地查询拆解 & 多子查询 RRF**：`cg_recall` 在本机为常规复合提问拆出至多 2 条互补子查询，对明确的中文三项同属性比较可拆出 3 条。使用 FTS5 + RRF 融合并去重；同时对既无词法也无向量命中的纯图谱 1 跳邻居做温和抑权，防止无关远亲反客为主。
> - **📄 外部知识源连续聚类 & ±1 邻居窗口 & 跨文档覆盖**：`external-sources` 自动合并同文档连续命中切片，主动 `cg_recall` 默认开启 `±1` 邻居窗口拼出完整上下文（`PreInvocation` 自动注入仍保持 `neighborWindow: 0` 零额外 Token 膨胀）；识别「所有/全部/汇总/对比」等覆盖意图或指定 `coverageMode: "diverse"` 时优先跨文档/跨项目均匀覆盖。
> - **🔍 通道溯源、四级证据充分度评估 & MCP 20 秒防重缓存**：每条记忆附加 `matchedChannels`；支持 `includeEvidence: true` 返回校准后的 `NONE / WEAK / PARTIAL / SUFFICIENT` 证据评级（遇冲突/存疑自动降级）；MCP 进程内短窗防重避免重复刷高 `access_count` 与重复调 Embedding，任意写操作立即失效缓存；DSH 适配层同步支持。
> - **v2.5~v2.8 底座能力持续保留**：本机资源活地图（Local Atlas / `cg_atlas`）、DSH 独立双侧栏与 KV-Safe 自动召回快照锁、可选私密原典分区（`intimate`）与防污染拒答守卫。

<h2 id="features">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-features-dark.svg">
  <img src="assets/readme/sec-features-light.svg" alt="功能全景" width="100%">
</picture>
</h2>

### 1. 五层认知结构与防误锁硬保护机制
- **定海锚点层（永久保留 `retention = 1.0`）**：
  - `anchor`（核心锚点）：不可违背的全局底线与跨项目铁律；
  - `self`（自我与偏好认知）：长期协作风格、交互偏好与元认知沉淀；
  - `goals`（长期目标）：跨会话持续追踪的里程碑与待办目标。
- **高价值知识层（支持 `importance >= 0.7` 硬保护）**：
  - `structural`（架构与工程规律）：项目架构决策、模块边界与核心规范；
  - `knowledge`（通用知识与排错经验）：可复用的技术方案、踩坑结论与配置经验；
  - **硬保护防失忆**：重要度 `>= 0.7` 的节点自动触发硬保护，归档或降级必须经面板内毛玻璃确认弹窗（或显式传入 `override: true`）二次确认；支持可选 `writeGate` 写入门控，防止模型自评高重要度未确认前擅自锁死。
- **潮汐流动层**：
  - `episodic`（情景事件，**默认安全落层**）：随手记录或未声明层级的记忆默认进入情景层，遵循潮汐遗忘曲线自然衰减，召回或强化后自动涨潮，并可在维护台一键晋升至 `knowledge` / `structural`；
  - `unresolved`（待解决疑点）：持续追踪尚未闭环的技术疑点与遗留问题。

### 2. 磁盘即真源（`dataStale` 实时感知）与 CJK FTS5 检索引擎
- **纯本地 SQLite WAL + CJK 分词 FTS5**：仅依赖 Node.js（`^22.16.0 || >=24.0.0`）内置 `node:sqlite`，对中文双字切词、英文词干与代码标识符进行高速全文索引。
- **外部编辑实时感知**：你可以随时使用 VS Code、Obsidian 或任意文本编辑器直接修改 `vault/*.md`，插件会自动检测磁盘文件增删改并在顶栏提示一键重建索引。

### 3. 智能生命周期 Hook与人设记忆联动
- **`SessionStart`（新会话锚点唤醒，默认开启）**：开场自动加载定海锚点、活跃长期目标与当前项目高权重记忆。
- **`PreInvocation`（每轮前置按需召回 + 长会话归档提醒）**：
  - 支持 `strict / balanced / loose` 三档实词覆盖率防噪门槛，彻底杜绝无关旧记录刷屏；
  - 支持长会话周期性归档提醒，防止重要决策随会话结束遗失；
  - **联动苍蓝魂匣（`soul-md`）人设记忆开关**：当当前生效人设卡关闭记忆功能时，自动静默跳过记忆注入与沉淀。

### 4. 原创「潮汐星海」可视化工作台（Sidecar + 独立 Web UI）
- **两行居中对齐顶栏**：第一行集成标题、状态徽标与苍蓝套件标准工具栏，第二行居中排布五大功能标签页，视觉平衡清爽。
- **🌌 潮汐星海（交互式 Canvas 星图）**：同心轨道潮汐星图（内圈永久锚点 → 中圈结构/知识 → 外圈情景/待决），支持鼠标拖拽平移、滚轮缩放、悬停高亮关联边、点击查看节点详情与可视化建边。
- **📜 记忆流 & 🎯 锚点与目标**：支持按层级、项目（Project）、关键词与保留度筛选，面板内直接新建、编辑、强化、晋升、建边或归档记忆节点。
- **⚙ 潮汐维护台**：潮汐水位分布条、待晋升/待归档候选队列、批量重要度确认（`set_importance`）、手动合并凝结、索引重建及外部 Markdown / Obsidian Vault 只读导入。
- **🗺️ 资源地图（Local Atlas，v2.5.0）**：统一管理自有代码项目、Antigravity 插件（自动检出源码与已装版本漂移）及本机常用资料目录与本地服务，支持自定义增删分类、路径体检、隐藏/恢复与自动同步至 `structural` 活地图节点。
- **🛡️ Starfield 2.0 三大可视化治理工作台（v2.1.0，零依赖零构建原生 ESM）**：
  - **⚖ 双向冲突裁决台**：顶栏红点徽章联动星海画布玫瑰红 `contradicts` 边脉冲高亮；A/B 双栏安全纯文本对比正文、标签、时态区间与多重冲突计数，支持一键「保留左侧 / 保留右侧（`supersede`）」或「忽略（`dismiss`）」，裁决后提供 9 秒「快捷撤销」Toast 直连原子回滚。
  - **🕒 批次事务时光机**：完整追踪 `archive / supersede / merge / delete` 历史事务批次，支持按动作类型与「仅显示未回滚」筛选、全局未回滚徽章、变更前快照展开预览、无弹窗 6 秒二次确认单批回滚与幂等 `409` 防护。
  - **🔬 4 路 RRF 召回透视镜 & `asOf` 双时态切片**：只读调试（强制 `touch: false`，绝不污染节点访问计数），可视化展示 FTS5 BM25 / 图谱 1-Hop / 潮汐时近性 / 语义向量四色堆叠贡献条、单路秩次与 `sqlite-vec` 降级状态；支持 `asOf` 历史时间切片、`includeHistorical` 幽灵节点透视与一键星海定位。

### 5. 可选 AI 语义增强（默认关闭，100% 离线可用）
- 不配置任何 API Key 即可 100% 本地离线完整运行；
- **ENV 优先密钥解析与脱敏（v2.0.0）**：支持 `ai.apiKeyEnv` 自定义环境变量 > `LANXI_LLM_API_KEY` / `LANXI_EMBEDDING_API_KEY` > `LANXI_API_KEY` > `OPENAI_API_KEY`（仅 OpenAI 域名生效，不透传给第三方网关）> 磁盘 `config.json`；POSIX 启动自动自检并收紧存量配置至 `0600`，所有对外响应与报错全链路 `redactConfig`/`redactSecrets` 脱敏；
- **v2.0.0 双时态演化、可回滚治理与可插拔向量后端**：
  - **SQLite Schema v4 零丢数迁移**：沿用 Unix 秒级 `REAL` 时间戳，新增 `superseded_by` 与 `mutation_journal` 事务日志表；旧版本打开新库自动触发 `PRAGMA query_only = ON` 防损库保护。
  - **双时态冲突演化**：零 LLM 成本初筛 `supersedes` / `contradicts` / `refines`，被取代旧事实默认退出召回，`cg_recall` 支持 `includeHistorical` 与 `asOf` 时间旅行查询，并输出结构化 `rrfDebug` 诊断协议。
  - **可回滚事务日志与冲突裁决**：破坏性操作（`archive` / `supersede` / `delete` / `merge`）自动记写前快照，MCP 提供 `cg_rollback` 与 `cg_resolve_conflict`，并在 `v2.1.0` 提供完整 Starfield 2.0 可视化治理工作台。
  - **零强依赖 `VectorBackend`**：默认零依赖 `js-rerank`（Top-200 候选池余弦重排 + 空向量库预检零无效请求），支持显式配置 `vectorBackend: "sqlite-vec"` 动态加载，缺失或异常时无感降级回 `js-rerank`。
  - **苍蓝套件可选适配器（`adapters.azureSuite.mode`）**：支持 `"auto" | "on" | "off"`（默认 `"auto"`，环境变量 `LANXI_AZURE_SUITE` 可覆盖），空 `HOME` 独立用户零报错静默跳过，套件老用户无感联动。
- **核心检索与 AI 增强底座（持续保留）**：内置零依赖 CJK + 代码标识符分词（Node 22 原生 `Intl.Segmenter("zh")` + 2-gram）、四路 RRF 融合、L0/L1/L2 渐进加载与 KV-Safe 确定性注入；接入 OpenAI 兼容接口后可选解锁候选集向量语义重排与 AI 情景智能凝结（`episodic` → `knowledge`）。
- **v1.6 → v2.0 升级指引**：直接覆盖升级即可，首次启动会在单个事务内自动完成 Schema v3 → v4 原地迁移并保留全部 Markdown 真源（建议升级前先备份 `~/.gemini/lanxi-memory/index.sqlite`）；注意 **Sidecar API 已移除 `?token=` URL 鉴权**，外部脚本直调需改用 `x-sidecar-token` / `x-codeium-sidecar-token` 请求头且写操作校验同源 `Origin`；若同时配置了环境变量与磁盘 Key，环境变量将优先生效。

### 6. 外部知识目录增量同步、项目活地图、溯源回滚、断点防重与跨工具 MCP 共享
- **📚 外部知识目录增量同步 FTS5**：支持在维护台绑定本地经验文档或笔记目录（只读），按文件修改时间与哈希自动增量切块同步进 FTS5 索引，绝不修改原文件；对话召回时自动匹配外部知识切片。
- **🗺️ 项目活地图（Project Briefing）**：自动按当前项目聚合架构规范、进行中目标、待解决疑点与核心避坑，在 `SessionStart` 开场注入精炼高密度概览，面板支持实时预览与一键复制。
- **🔗 原话溯源与 `.bak` 自动快照回滚**：自动沉淀记忆时记录 `conversationId#stepIndex` 溯源标记（面板一键复制会话 ID 定位原对话）；`cg_update` 覆写或合并前自动生成 `vault/.backups/*.bak.md` 快照（每节点保留最近 5 份），支持面板或 MCP 一键回滚上一版。
- **🛡️ 2.35.1+ 断点防重 & 单一真源自动去重**：原生支持 Antigravity 2.35.1+ 断点恢复防重；节点归档/换层/重建索引时自动清理跨目录同名旧副本并备份至 `vault/.backups/`，确保磁盘真源与数据库索引严格一致。
- **🔌 跨工具 MCP 一键共享**：面板内直接生成本机标准 `mcpServers` JSON 与 Claude Code CLI 命令，一键复制即可在 Claude Code / Cursor / Codex 等 MCP 客户端中共用同一个蓝汐记忆库。

### 7. 苍蓝统一视觉与交互体系
- **Neko Glass 毛玻璃界面 & 苍蓝主题色调中心**：深色/浅色切换、自定义毛玻璃下拉框（`AzureSelect`）与确认弹窗、6 套官方配色预设 + 自定义双色 + 4 个自定义栏位跨插件同步、左侧栏快捷入口开关、独立浏览器全屏 `Web UI` 与 GitHub Release 在线更新检查。

### 8. 可选私密原典分区（`intimate`）使用指南（v2.4.0，默认关闭）
如果你希望把部分私人情感、私密日记或不宜发给第三方模型的对话单独隔离保存，可以在维护台手动开启 `intimate` 分区（开源仓库默认关闭且**不包含任何内置词表**）：

- **如何开启与关闭**：
  1. 打开蓝汐星图 → 切换到「**⚙ 潮汐维护**」；
  2. 打开「**启用 `intimate` 亲密原典分类（默认关闭）**」总开关（对应 `intimateFeatureEnabled`），并按需保持下方「**自动分流与召回护盾**」（`intimateGuardEnabled`）开启；
  3. 随时可以再次关闭总开关——关闭后仅收起界面入口与星云并停止自动分流，**本地 `vault/intimate/` 中已保存的文件完整保留，绝不丢失数据**。
- **多个关键词怎么填写（支持 3 种写法）**：
  1. **一次输入多个关键词（推荐，最省事）**：在规则输入框中用**中文逗号 `，`**、**英文逗号 `,`**、**顿号 `、`** 或 **分号 `;` / `；`** 分隔多个词，回车或点 `+ 添加规则` 会自动拆分成多条独立标签并去重。示例：
     ```text
     秘密日记, 私人备忘, 悄悄话、晚安日记
     ```
  2. **逐条添加**：每次输入单个关键词后按回车添加；每条规则均为大小写不敏感的子串匹配，点击标签右侧 `×` 可随时移除。
  3. **用正则表达式一条匹配多个词（进阶）**：以 `/` 开头并带标志位（如 `/.../i`）时，系统会**整条保留为正则而不做逗号拆分**，适合一次归类大量词汇或短语。示例：
     ```text
     /(秘密日记|私人备忘|悄悄话|晚安日记)/i
     ```
  > 也可直接编辑本机数据目录下的 `config.json` 中的 `intimatePatterns` 字符串数组；该文件仅保存在你的本机数据目录，绝不会进入插件源码。
- **隐私与隔离保障**：
  - **永不外发外部模型**：所有后台自动整理（`autoOrganize`）与知识审计（`Knowledge Audit`）链路均无条件跳过 `layer === "intimate"`，绝不会将私密内容发送给外部整理模型或进行摘要压缩；
  - **按需召回不串场**：日常普通技术/工作会话自动屏蔽 `intimate` 层；仅当当前对话命中你的自定义规则时才按需召回；
  - **顶栏一键防窥护盾**：开启后顶栏右上角会显示独立的「`✦ 亲密可见` / `🛡 亲密已隐藏`」胶囊按钮，点击瞬间同步隐藏星图樱花粉紫星云与记忆流中的全部 `intimate` 条目；
  - **超宽富文本阅读器**：点击任意记忆节点打开加宽详情窗，默认「**📖 阅读**」模式以 Markdown 富文本只读呈现（支持框选复制、防误编辑），点击「**✏️ 编辑**」切换源码编辑。


### 首次使用交互式新手引导（`? 指南`）
- **5 步上手教程 + 真实控件定位高亮**：首次打开面板自动弹出分步功能指南（覆盖潮汐星海图谱、记忆流、锚点与目标、潮汐维护与 **2.0 治理工作台**），点击「🎯 定位」按钮可在当前界面脉冲高亮对应控件并附带浮动返回条。
- **本机持久化不复弹**：已读状态保存至 `~/.gemini/azure-onboarding.json`（Sidecar 重启换端口不复弹），日后随时可点击顶栏 **`? 指南`** 重看。

<h2 id="architecture">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-arch-dark.svg">
  <img src="assets/readme/sec-arch-light.svg" alt="工作原理与架构" width="100%">
</picture>
</h2>

```mermaid
flowchart TD
  V["Markdown 真源库<br/>vault/*.md (Obsidian 兼容)"] <-->|"实时 dataStale 检测"| IDX["SQLite WAL + CJK FTS5<br/>(+ 可选语义向量)"]
  IDX -->|"潮汐保留度加权"| REC["cg_recall / PreInvocation<br/>防噪门控 + 人设记忆联动"]
  REC -->|"访问强化 · 涨潮晋升"| LAY["五层认知结构<br/>anchor/self/goals · structural/knowledge · episodic/unresolved"]
  LAY -->|"高重要度 >= 0.7 硬保护"| UI["潮汐星海 Canvas 工作台<br/>图谱 / 记忆流 / 维护台"]
```

<h2 id="installation">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-install-dark.svg">
  <img src="assets/readme/sec-install-light.svg" alt="快速安装与上手" width="100%">
</picture>
</h2>

> **运行环境**建议使用官方 Node.js 24 或更高版本。使用 22.x 时至少需要 22.16.0。蓝汐依赖内置 SQLite 的 FTS5，不需要安装额外 npm 包。在插件根目录执行 `node lib/sqlite-runtime.mjs` 可以检查当前构建。请确认宿主与终端使用相同的 Node.js。

### 方式一 · 一句话让 Antigravity 帮你自动安装（推荐）

直接把下面这句话发给 Antigravity 即可自动完成克隆与核验：

> 帮我把 `https://github.com/A16Nights/antigravity-lanxi-memory.git` 克隆到本机 Antigravity 全局插件目录，目录名设为 `lanxi-memory`，检查目录无误后告诉我，我再按 `Ctrl+R` 重载生效。

### 方式二 · 命令行手动克隆

```powershell
# Windows (PowerShell)
git clone https://github.com/A16Nights/antigravity-lanxi-memory.git "$env:USERPROFILE\.gemini\config\plugins\lanxi-memory"

# macOS / Linux
git clone https://github.com/A16Nights/antigravity-lanxi-memory.git ~/.gemini/config/plugins/lanxi-memory
```

重启或重载 Antigravity（`Ctrl+R`），在 **Plugins** 页面确认 **蓝汐 · 潮汐认知图谱** 已启用即可从左侧栏或右侧辅助面板打开。

<h2 id="dsh">🛰️ DeepSeek Harness (DSH) 安装与使用指南</h2>

> [!NOTE]
> **一芯双端 · 物理隔离**：DSH 适配与 Antigravity 共用同一套蓝汐认知图谱引擎（五层 Markdown 真源 + CJK FTS5 + 幂律潮汐遗忘曲线）与 Starfield 2.0 独立星空治理页面，但默认采用**完全物理隔离的数据目录**——DSH 默认 `~/.dsh/lanxi-memory`，可通过 `dataDir` 配置项或 `LANXI_DSH_DATA_DIR` 环境变量自定义，绝不与 Antigravity 的 `~/.gemini/lanxi-memory` 数据串台；插件完全解耦，不依赖苍蓝全家桶等其他 UI 插件。

### 方式一 · DSH 独立插件（推荐 · 每轮自动静默召回 + 独立星空 2.0 网页）

1. 将仓库 clone 到本地任意目录（下文以 `<仓库路径>` 指代）。
2. 在 `~/.dsh/profiles/desktop/package.json` 的 `dependencies` 中添加本地链接依赖，然后执行 `pnpm install`（也可按 DSH 插件目录约定直接软链 `dsh/` 目录）：

   ```json
   {
     "dependencies": {
       "dsh-lanxi-memory": "link:<仓库路径>/dsh"
     }
   }
   ```

3. 在 `~/.dsh/profiles/desktop/cordis.patch.yml` 中配置插件，并**推荐同步挂载标准 MCP 客户端**（确保全部 15 个 `cg_*` 工具在任意 DSH 版本下 100% 稳定出现在工具面与 `tool_search` 中）：

   ```yaml
   - id: dsh-lanxi-memory
     name: dsh-lanxi-memory
     disabled: false
     config:
       dataDir: ~/.dsh/lanxi-memory   # 独立数据目录，也可用 LANXI_DSH_DATA_DIR 环境变量指定
       uiPort: 39772                  # 星空 2.0 网页起始端口，冲突时自动顺延
       autoRecall: true               # 自动静默召回（默认开启 KV-Safe 会话级快照锁，不击穿前缀缓存）
       autoRecallLimit: 5             # 自动召回条数上限
       autoOpenBrowser: true          # 打开星空界面时自动唤起系统浏览器

   # 推荐配套：通过 DSH 原生 MCP Client 暴露全部 15 个 cg_* 工具（与上方 dataDir 保持一致）
   - insert:
       - id: mcp-lanxi-memory
         name: '@deepseek-ai/dsh-mcp-client'
         config:
           serverName: lanxi-memory
           transport: stdio
           command: 'node'
           args:
             - '<仓库路径>/mcp-server.mjs'
           env:
             LANXI_DATA_DIR: '<与上方 dataDir 相同的独立数据目录>'
           toolCallTimeoutMs: 60000
   ```

4. **内置双侧栏入口、自动收录与 KV-Safe 召回**：插件自带 DSH web client（`dsh/client.js`），无需额外依赖，点开即是独立的蓝汐星空 2.0 治理台页面（全屏嵌入，不耦合苍蓝琉璃）：
   - **左侧边栏入口 + 右侧边栏标签页**：左侧边栏「蓝汐记忆」星标图标，或右侧边栏点 `+` 固定「蓝汐记忆」常驻标签页，边聊边看星图；
   - **「左侧栏 / 右侧栏显示」实时开关**：治理台页顶栏与插件配置页均可 0 延迟切换，**即时生效、无需重启 DSH**，持久化至 `<dataDir>/dsh-ui-prefs.json`；
   - **每轮自动收录 + KV-Safe 自动召回**：自动监听对话流完成情景收录、心事原典与 `intimate` 私密层本地零外发分流；自动召回默认启用 **KV-Safe 会话快照锁**，同会话内逐字节恒定复用，保住本地/云端模型 99% 前缀缓存命中率。

### 方式二 · 通用纯 MCP 接入（DSH / Claude Desktop / Cursor / OpenCode）

在客户端的 MCP 配置中添加标准 stdio Server（`LANXI_DATA_DIR` 指向一个独立数据目录，避免与其他宿主共用数据）：

```json
{
  "mcpServers": {
    "lanxi-memory": {
      "command": "node",
      "args": ["<仓库路径>/mcp-server.mjs"],
      "env": {
        "LANXI_DATA_DIR": "<自定义独立数据目录>"
      }
    }
  }
}
```

如需单独打开星空 2.0 治理网页，可直接运行独立服务（macOS / Linux）：

```bash
LANXI_STANDALONE=1 LANXI_DATA_DIR=<目录> PORT=39772 node <仓库路径>/sidecars/starfield/server.mjs
```

Windows PowerShell 等价写法：

```powershell
$env:LANXI_STANDALONE="1"; $env:LANXI_DATA_DIR="<目录>"; $env:PORT="39772"; node <仓库路径>/sidecars/starfield/server.mjs
```

启动后访问 `http://127.0.0.1:39772/` 即可使用完整的星空 2.0 治理工作台。

<h2 id="mcp-tools">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-tools-dark.svg">
  <img src="assets/readme/sec-tools-light.svg" alt="MCP 工具一览" width="100%">
</picture>
</h2>

| 工具名 | 作用 |
| --- | --- |
| `cg_write` | 写入记忆。可用 `valid_from` 和 `supersedes` 指定新规则生效时点和旧节点 |
| `cg_recall` | 按项目、关键词和时点检索，支持 `strictProject`、`assist`、`literal`、`alternatives`、`maxChars`、`coverageMode` 与 `includeEvidence` |
| `cg_read` | 按 ID 取全文和关系，或用 `range`、`padding`、`ifHash` 核实片段。`neighborWindow` 与 [`userTrail`](docs/user-trail.md) 核对邻近发言。另用 [`trace`](docs/decision-trace.md) 追查选择与改口、版本有效期和原始依据 |
| `cg_update` | 修改节点。`addAliases` 可追加别名，`aliases` 用于整体替换 |
| `cg_forget` | 显式将节点归档移入 `vault/archive/`（保留完整文件，绝不静默物理删除） |
| `cg_link` | 在两个记忆节点之间建立有向语义关联边（自动同步写入 Markdown frontmatter） |
| `cg_graph` | 获取全局认知图谱或指定中心节点的局部关联子图 |
| `cg_atlas` | 管理本机项目与常用资源索引 |
| `cg_rollback` | 列出可回滚的操作批次，按批次恢复快照 |
| `cg_resolve_conflict` | 裁决冲突关系，保留一条或解除冲突标记 |
| `cg_goal` | 查询、创建或更新 `goals` 层长期目标与里程碑进度 |
| `cg_reflect` | 记录元认知反思（`self`）或登记待解决疑点（`unresolved`） |
| `cg_maintain` | 查看待生效记忆（`upcoming`）、预览和撤销排期（`cancel_scheduled`）、候选队列查询、节点晋升、访问强化、批量重要度确认、手动/AI 凝结、向量补全、项目活地图（`briefing`）、快照回滚（`rollback`）、外部源增量同步（`sync_sources`）、索引重建 |
| `cg_stats` | 获取各层级节点统计、潮汐水位分布、`dataStale` 磁盘新鲜度检测与脱敏配置 |
| `cg_import_vault` | 严格只读扫描并导入外部 Markdown 目录 / Obsidian Vault |

<h2 id="storage">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-storage-dark.svg">
  <img src="assets/readme/sec-storage-light.svg" alt="数据与配置存储" width="100%">
</picture>
</h2>

<details open>
<summary><strong>点击展开查看本机数据目录与苍蓝套件共享配置路径</strong></summary>

<br>

- **Markdown 记忆真源库**：`~/.gemini/lanxi-memory/vault/`
- **本地全文与向量索引库**：`~/.gemini/lanxi-memory/index.sqlite`
- **插件与可选 AI 接口配置**：`~/.gemini/lanxi-memory/config.json`
- **苍蓝套件共享主题 / 左侧栏配置**：`~/.gemini/azure-theme.json`、`~/.gemini/azure-sidebar-nav.json`

</details>

<h2 id="azure-suite">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/sec-suite-dark.svg">
  <img src="assets/readme/sec-suite-light.svg" alt="苍蓝套件全家桶" width="100%">
</picture>
</h2>

**苍蓝套件（Azure Suite）** 10 款插件共享统一的 **Neko Glass 毛玻璃界面**、跨插件同步的 **苍蓝主题色调中心**（`~/.gemini/azure-theme.json`）以及可自由开关的 **左侧栏快捷入口**（`~/.gemini/azure-sidebar-nav.json`）：

| 插件 | 仓库 | 核心能力 |
| --- | --- | --- |
| ✦ **苍蓝协奏台——外部模型调度与省流** | [antigravity-external-orchestrator](https://github.com/A16Nights/antigravity-external-orchestrator) | 多渠道外部模型协同调度、自定义调度角色、容灾断路器、全链路监控与首次新手引导 |
| 🪐 **苍蓝星轨——原生菜单外接模型挂载** | [antigravity-azure-orbit](https://github.com/A16Nights/antigravity-azure-orbit) | 将外部大模型直接挂载进 Antigravity 左下角原生模型下拉菜单担任主脑 |
| 🧭 **苍蓝罗盘——Agent 预设与上下文监控** | [antigravity-azure-compass](https://github.com/A16Nights/antigravity-azure-compass) | Agent 工作模式预设中心、上下文水位监测与自动 /compact、苍蓝套件左侧栏总控 |
| 🏛️ **苍蓝回廊——会话与工作区管理** | [antigravity-azure-corridor](https://github.com/A16Nights/antigravity-azure-corridor) | 纯官方原生会话与工作区同步、FTS5 全文检索、自选快捷标签栏、跨工作区转移续聊与新手引导 |
| 🌌 **蓝汐——认知图谱长期记忆** &nbsp;`✦ 当前仓库` | [antigravity-lanxi-memory](https://github.com/A16Nights/antigravity-lanxi-memory) | 五层纯 Markdown 真源记忆、CJK FTS5、潮汐遗忘曲线与交互式潮汐星海图谱 |
| 💎 **苍蓝魂匣——人设卡与分层记忆** | [antigravity-soul-md](https://github.com/A16Nights/antigravity-soul-md) | 多人设卡热切换、工作区专属绑定、外接模型智能防掉线锚点与分层文件记忆 |
| 💭 **思语 · ThinkLang——多语思考语言切换** | [antigravity-think-zh](https://github.com/A16Nights/antigravity-think-zh) | 简体中文 / 日语 / 默认英文三档思考热切换、独立内部模型开关、双通道防漂移与实时注入预览 |
| 🪄 **苍蓝魔杖——Windows 桌面与网页操控** | [antigravity-azure-wand](https://github.com/A16Nights/antigravity-azure-wand) | Windows 桌面与网页低打扰操控台、独立输入 15 状态 AI 光标、套装画廊混搭与外部光标导入 |
| 🍃 **苍蓝流笺——拖拽发图与原生文件标签** | [antigravity-azure-drop](https://github.com/A16Nights/antigravity-azure-drop) | 零 `app.asar` 侵入、拖拽与粘贴插入原生文件标签、无损 PNG 截图落盘、图片缩略图灯箱与面包屑右键菜单 |
| 🔭 **苍蓝星瞳——多账号 Gemini 网页副脑** &nbsp;`Beta` | [antigravity-azure-lens](https://github.com/A16Nights/antigravity-azure-lens) | 1:1 原生双态 Gemini 侧栏、双标签物理隔离、多账号独立 Profile 自动检测、免跳转内部弹窗与 MCP 静默调研审阅 |

---

### 💡 灵感致谢

本项目为基于 Antigravity 插件协议独立设计与编写的原生实现，设计理念受以下优秀开源项目启发，特此致谢：
- [dsh-memory（灵枢）](https://github.com/FuRongJun-1999/dsh-memory) —— 五层 Markdown 认知图谱、硬保护防失忆与确定性规则理念
- [CortexGraph](https://github.com/prefrontal-systems/cortexgraph) —— 类人幂律遗忘曲线与访问强化机制

---

<div align="center">

📄 Released under the <a href="./LICENSE"><strong>MIT License</strong></a> · Crafted for <strong>Google Antigravity</strong>

</div>
