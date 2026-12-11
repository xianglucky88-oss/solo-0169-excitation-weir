# Excitation Weir · 多类型自激事件模型

从多类型事件流计算自激强度、可观测区间似然和未来事件采样。

模型的 `alpha[target][source]` 给对应激励跳高，`beta[target][source]` 给衰减率。背景与跳高非负，衰减率严格为正。状态保留每对通道的尾迹，时间绝对值至多 1e12。

## 运行

需要 Node.js 20 或更新版本。在仓库根目录执行以下命令。

```sh
npm run build
npm run example
node examples/workflows.js history
node examples/workflows.js mixed   # 混合日志：联合评分、限流预测、预测存档与分段续算
npm test                           # 混合日志不变量与数值校验
```

`src/index.js` 为公共 ES module 入口，`examples/workflows.js` 包含完整调用示例，`.project-runtime.json` 列出可独立运行的工作流。输入约束及模块职责见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。

## 混合采集日志（逐条记录 + 限额回报 + 结案计数）

针对部分通道逐条上报、部分通道只报时窗总数、且限额命中后下一窗暂停逐条上报、
总数可在窗尾后按采集安排补报的日志，新增：

- `jointLogScore(model, initialState, log, options)`：三类记录的联合对数评分，
  聚合时窗用确定性嵌套求积计算计数/限额因子，并把潜到达的激励以后验均值状态
  续传；
- `forecastArrivalRecord(model, cursor, { asOf, start, end })` 与
  `forecastMixedLog(...)`：按当时已知信息预测未来时段“至少收到一条逐条到达
  记录”的概率，预测期内的限流触发由确定性策略仿真积分；
- `createForecastBoard(...)`：补报后的查询反映新信息，`publish` 的预测深度
  冻结、可按 id 查阅当时结果；
- `processMixedSegment` + 可 JSON 序列化的 `handoff`：原始记录留在所属节点，
  下一段只凭交出的状态续算；`scoreMixedLogSegments` 证明任意切分下得分与同一
  时点预测和集中处理逐位一致。

完整数据结构、数学分解与 API 说明见 [MIXED_LOG.md](MIXED_LOG.md)，可运行示例为
`node examples/workflows.js mixed`。
