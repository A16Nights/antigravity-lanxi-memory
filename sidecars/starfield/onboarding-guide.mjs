export const LANXI_ONBOARDING_GUIDE = {
  version: "2",
  icon: "🌌",
  title: "欢迎使用蓝汐——认知图谱长期记忆",
  subtitle: "1 分钟了解潮汐星海、记忆流、锚点目标、潮汐维护与 2.0 治理工作台（随时点顶栏「? 指南」重看）",
  steps: [
    {
      icon: "✦",
      navTitle: "潮汐星海图谱",
      title: "在交互式星海里直观看见全部长期记忆",
      desc: "蓝汐把所有长期记忆按重要度与活跃度排布在 5 条轨道上：越靠近中心越核心、越长久。",
      spotlight: {
        clickBefore: '.seg-btn[data-view="starfield"]',
        selector: "#star-canvas",
        buttonText: "定位星海画布",
        hint: "支持滚轮缩放、拖拽平移、点击任意节点查看详情与关联连线，顶部可按轨道筛选"
      },
      items: [
        {
          icon: "🪐",
          title: "五层纯 Markdown 真源",
          text: "anchor 锚点、self 自我、structural 架构、knowledge 知识、episodic 情景全部以可读 Markdown 存于本机。"
        },
        {
          icon: "🔗",
          title: "节点连线与快速搜索",
          text: "可手动建立节点间因果/依赖连线，右侧实时支持中文 CJK FTS5 全文瞬时检索。"
        }
      ],
      tip: "重要度 ≥ 0.7 的节点会自动启用硬保护，不会被潮汐衰减误归档。"
    },
    {
      icon: "≋",
      navTitle: "记忆流与筛选",
      title: "按层级、排序与关键词浏览与整理记忆",
      desc: "想逐条翻阅、编辑、调整重要度或批量归档旧情景记忆？切到「记忆流」最顺手。",
      spotlight: {
        clickBefore: '.seg-btn[data-view="stream"]',
        selector: "#layer-pills",
        buttonText: "定位层级筛选",
        hint: "点上方层级胶囊即可按 anchor / structural / knowledge / episodic / 已归档 快速过滤"
      },
      items: [
        {
          icon: "🔎",
          title: "全文搜索 + 多维排序",
          text: "支持按最近访问、重要度、潮汐强度或创建时间排序，精准定位需要修订的条目。"
        },
        {
          icon: "📦",
          title: "超宽富文本阅读器 & 安全归档",
          text: "点击条目打开加宽详情窗，默认「📖 阅读」模式富文本只读防误改（可框选复制），点「✏️ 编辑」即切源码；支持单条/批量归档与恢复。"
        }
      ],
      tip: "每次在对话里召回某条记忆，它的访问强化分都会自动提升，越常用的记忆越稳固。"
    },
    {
      icon: "◈",
      navTitle: "锚点与长期目标",
      title: "把长期约定与持续推进的目标固定下来",
      desc: "「锚点与目标」专门集中展示最高优先级的长期目标、待决疑点与硬保护规范。",
      spotlight: {
        clickBefore: '.seg-btn[data-view="anchors"]',
        selector: "#goals-list",
        buttonText: "定位长期目标",
        hint: "跨会话推进的长期项目目标与核心硬规则都在这里置顶呈现"
      },
      items: [
        {
          icon: "🎯",
          title: "跨会话目标追踪",
          text: "记录长期目标与进展状态，换新对话后也能立刻接上上次做到哪一步。"
        },
        {
          icon: "⚓",
          title: "硬保护核心规范",
          text: "核心偏好与架构铁律挂成锚点后，AI 在规划和改动前能第一时间召回遵循。"
        }
      ],
      tip: "对话里直接说「帮我用蓝汐记住这条规范」就会自动写入对应层级。"
    },
    {
      icon: "⚙",
      navTitle: "潮汐维护与 AI 整理",
      title: "定期潮汐衰减、后台自动体检与按项目定向整理",
      desc: "在「潮汐维护」可一键执行遗忘曲线维护、配置后台自动整理与自动知识体检（支持胶囊多选独立项目），也可零 API Key 一键复制离线预筛组交给 Antigravity 内部模型整理。",
      spotlight: {
        clickBefore: '.seg-btn[data-view="maintain"]',
        selector: "#view-maintain",
        buttonText: "定位潮汐维护",
        hint: "支持按项目定向体检、后台自动整理/体检项目胶囊筛选，以及外部模型或 Antigravity 内部模型协作"
      },
      items: [
        {
          icon: "🩺",
          title: "按项目定向体检 & 后台自动巡检",
          text: "体检弹窗支持限定项目并实时预览疑似重复组数；自动化策略支持用胶囊按钮自由勾选需要自动整理/体检的项目。"
        },
        {
          icon: "🤖",
          title: "零外部 Key 也能用 Antigravity 内部模型",
          text: "后台无人值守需外部 OpenAI 兼容模型；不想配外部 Key 时，点「复制给 Antigravity 内部模型执行」即可由当前对话免费代劳。"
        },
        {
          icon: "🌸",
          title: "可选私密原典分区（默认关闭）",
          text: "按需开启 intimate 独立分区并填写自定义规则（支持逗号/顿号一次输入多个关键词或 /(词A|词B)/i 正则）；命中内容完整落盘且永不外发外部模型，顶栏提供一键防窥护盾，关闭开关亦不丢本地数据。"
        },
        {
          icon: "📚",
          title: "兼容导入 Markdown Vault",
          text: "支持把现有 Markdown / Obsidian 文件夹快速导入认知图谱，所有数据 100% 留在本地。"
        }
      ],
      tip: "长期维护建议定期查看待晋升候选，把高价值经验沉淀为 knowledge / structural。"
    },
    {
      icon: "🛡️",
      navTitle: "治理工作台 2.0",
      title: "冲突裁决、事务时光机与 4 路 RRF 召回透视",
      desc: "导航栏右侧新增三大治理入口：双向冲突裁决、可原子回滚的批次时光机，以及只读（touch: false）的 4 路 RRF 召回透视镜。",
      spotlight: {
        clickBefore: '.seg-btn[data-view="starfield"]',
        selector: ".gov-nav-group",
        buttonText: "定位治理工作台",
        hint: "依次为「⚖ 冲突裁决」「🕒 事务时光机」「🔬 召回透视」，点击即在右侧滑出抽屉面板"
      },
      items: [
        {
          icon: "⚖",
          title: "双向冲突裁决 + 9 秒快捷撤销",
          text: "自动汇聚互相矛盾的记忆，双栏并排对比正文与时态区间，支持星海画布脉冲高亮与一键撤销。"
        },
        {
          icon: "🕒",
          title: "批次事务时光机",
          text: "归档、合并、取代、删除操作均记录写前快照，支持展开预览与无弹窗二次确认一键原子回滚。"
        },
        {
          icon: "🔬",
          title: "4 路 RRF 透视 & asOf 时态切片",
          text: "可视化拆解 BM25 / 图谱 / 潮汐 / 向量四路得分占比，支持回溯任意历史时间点与幽灵取代节点。"
        }
      ],
      tip: "随时可点顶栏「? 指南」重看本教程；支持键盘 ← / → 翻页与 Esc 关闭。"
    }
  ]
};
