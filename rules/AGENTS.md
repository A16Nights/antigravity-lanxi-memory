# 蓝汐 · 潮汐认知图谱使用纪律

- 回忆跨会话偏好、项目架构决策、长期目标或历史结论时，优先调用 `cg_recall`（可传 `project` 优先匹配当前项目）并用 `cg_read` 核对关键原文。
- 只查一个项目时同时传 `project` 和 `strictProject: true`。先用 `maxChars: 1600` 取片段，必要时用 `cg_read` 的 `neighborWindow: 1` 补前后文（核对用户拍板或改口时可加 `userTrail: "after"|"before"` 只看该方向用户原话）。对比时用 `includeEvidence: true`，按缺失主题补查，明确区分推测和原文。
- 追查选择和改口时，另调 `cg_read` 传 `trace: "decision"`。跨会话可传原话里的 `topics`。用 `trace: "sources"` 核对来源及有效期，历史时点用 `asOf`（Unix 秒）。先看警告和原话，最后一条线索、临时选择、助手建议及弱关联都不能代替用户授权或当前结论。
- 查命令或报错原文时用 `literal: true`。已知别称可单独用 `alternatives`，不要猜测或持久化；按英文拼音姓名查中文记录且常规检索为空时可显式传 `phoneticNames: true`（同音弱线索，须核对原文）。按命中项的 `previewRange` 和 `contentHash` 传给 `cg_read` 的 `range` 和 `ifHash`，遇到变更先核实原文。
- 撤销未来排期先用 `cg_maintain` 的 `upcoming`、`cancel_scheduled` 预览。确认影响后再传 `dryRun: false` 和这次的 `planHash`。
- 形成明确可复用的新约定、决策或排错结论时，用 `cg_write` 存入 `knowledge` 或 `structural`（重要约定设 `importance >= 0.7` 触发硬保护）；随手记录或未声明层级默认落 `episodic`。
- 涉及长期追踪事项时使用 `cg_goal`；遇到值得沉淀的规律或待解决疑点时使用 `cg_reflect`；批量调整/确认重要度可用 `cg_maintain(op: "set_importance")`；维护本机自有项目、插件与常用资源索引时使用 `cg_atlas`。
- 绝不假装记忆落盘成功：只有 `cg_write` 返回 `committed: true` 才算写入成功；归档或降级受硬保护节点必须明确征求用户确认并传 `override: true`。
