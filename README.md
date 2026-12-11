# Excitation Weir · 多类型自激事件模型

从多类型事件流计算自激强度、可观测区间似然和未来事件采样。

模型的 `alpha[target][source]` 给对应激励跳高，`beta[target][source]` 给衰减率。背景与跳高非负，衰减率严格为正。状态保留每对通道的尾迹，时间绝对值至多 1e12。

## 运行

需要 Node.js 20 或更新版本。在仓库根目录执行以下命令。

```sh
npm run build
npm run example
node examples/workflows.js history
```

`src/index.js` 为公共 ES module 入口，`examples/workflows.js` 包含完整调用示例，`.project-runtime.json` 列出可独立运行的工作流。输入约束及模块职责见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。

## 跨站连锁消退分析

`cascadeReport(model, trigger)` 分析一条由指定通道单次触发开始、此前无历史、此后无新背景到达的连锁：给最终消退的对数概率（对数空间求解，极小概率仍可读），以及以最终消退为条件、各通道累计到达期望（含最初触发）；另附无条件期望，超临界可达通道标 `Infinity` 并由 `divergent` 标记，其余通道有限结果仍可用。

`prefixReport(model, state, { complete, observedCounts })` 在前缀截止时刻更新：`complete:true` 表示各站已确认该前缀内确无遗漏，给按实测历史更新的结束对数概率、截止后条件到达数与含观测的总量；`complete:false` 表示仍有站点未回报完整，只给暂估而不给总量结论。

`station(...)` 让逐条记录留在采集端，仅经 `snapshot()` 导出未决子代残量与观测计数等充分统计量；`mergeSnapshots` 合并后由 `federatedReport` 出报告，结果与集中持有相同证据的分析逐值一致。示例见 `node examples/workflows.js extinction`，独立校验见 `verification/check.mjs`。
