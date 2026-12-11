# 混合采集日志 · 联合对数评分与到达预测

本模块在 `src/` 既有多通道指数核自激（Hawkes）模型之上，支持三类粒度不同的
留出日志记录，并提供：

1. **联合对数评分** `jointLogScore`（别名 `scoreMixedLog` / `mixedLogLikelihood`）；
2. **按信息时点的到达记录概率预测** `forecastArrivalRecord` / `forecastMixedLog`
   （别名 `arrivalRecordProbability` / `queryArrivalProbability`），预测期内可能
   发生的限额限流会被显式积分；
3. **预测看板** `ForecastBoard`（别名 `createForecastBoard` / `createMixedSession`）：
   补报后新查询反映新增信息，已发布预测冻结可查；
4. **分段/节点续算** `processMixedSegment` + 可 JSON 序列化的游标 `handoff`，
   任意切分下得分与同一时点预测与集中处理逐位一致。

运行演示：

```sh
node examples/workflows.js mixed
npm test
```

## 日志模型

一次评分输入为 `(model, initialState, log, options)`，其中 `initialState` 由
`initial(model, start)` 给出，是已知的初始尾迹状态。`log` 支持以下三种记录数组
（也支持统一的 `records: [...]` 或直接传记录数组）：

```js
{
  start: 0, end: 5,                       // 评分跨度（end 必须晚于所有逐条事件）
  windows: [ { start: 0, end: 1 }, ... ], // 采集时窗（半开 [start,end)，有序不重叠）
  channels: [                             // 每通道采集配置（可缺省：全部 event）
    { channel: 0, mode: 'event', quota: 2, initialThrottle: false },
    { channel: 1, mode: 'count', quota: 2 },
  ],
  events: [ { at: 0.5, type: 0 } ],       // 逐条记录（到达时刻 + 目标通道）
  quotaReports: [                         // 限额回报：窗尾是否达到限额
    { at: 1, channel: 0, start: 0, end: 1, limit: 2, reached: false },
  ],
  countReports: [                         // 结案计数（可在窗尾之后补报）
    { at: 1.8, channel: 1, start: 0, end: 1, count: 2 },
  ],
}
```

字段名同时接受常见别名：`time/at`、`channel/type/target`、`start/windowStart/from`、
`end/windowEnd/to`、`limit/quota/threshold`、`reached/hit/flag`、`count/n/total`、
回执时间 `at/reportedAt/receivedAt`。

### 限流状态机（由采集安排决定，与到达实现无关）

- `mode: 'count'` 的通道永远只有时窗总数，不产生逐条记录；
- `mode: 'event'` 的通道在某窗内默认逐条上报；当**前一窗**该通道的限额回报
  `reached === true`（即窗内计数 `>= limit`）时，**当前窗**暂停其逐条上报；
- 第一个窗的暂停状态由 `initialThrottle` 决定；缺少前窗限额回报时不暂停；
- 限额回报与结案计数都是对同一窗内真实计数的观测：若同一窗同一通道同时给出
  计数与限额标志，二者必须相容（`reached === count >= limit`），且与仍在逐条
  上报的事件数一致，否则抛 `RangeError`（与既有库的严格校验风格一致）。

补报的 `at`（回执时点）只用于界定“某时刻运行人员已知的信息集”，**不进入过程
似然**：评分完整日志时使用全部记录；`asOf` 查询只采用 `at <= asOf` 的回报。

## 联合对数评分

规范的 Hawkes 逐条似然为

```
Σ_事件 log λ_type(t) − ∫ λ_total(s) ds
```

混合日志按采集时窗切成有序的**规范步（step）**：

- 不含聚合证据的区间/时窗：直接复用既有 `likelihood`，精确计算事件对数强度与
  补偿暴露，状态在步间交接；
- 含聚合证据的时窗：把窗内记录完整的通道事件作为**固定锚点**，把只有计数/
  限额观测的通道作为**潜事件通道**，对窗内路径积分：

```
F = Σ_{与证据相容的计数向量}
    ∫_{有序潜事件时刻} Π λ_event · exp(−∫ Λ)
```

  积分用确定性的嵌套 Gauss–Legendre “下一事件”递归计算（`src/window-factor.js`，
  `src/quadrature.js`）：零计数向量与纯固定事件链是解析精确的；同一递归还累积
  路径加权的窗末尾迹矩阵，给出确定性的**后验均值续算状态**。`count` 证据使用
  精确计数向量；`quota` 证据枚举相容计数（`reached:false` → `0..L−1`；
  `reached:true` → `L..min(cap, L+tailSpan)`，默认 `cap=6, tailSpan=2`，可用
  `options.maxLatentEvents / tailSpan / mcSamples` 调整；过深向量回退到按块
  种子的确定性 Monte Carlo `estimateBlockMC`）。

每个步的对数因子累加进游标的 `value`；游标是普通 JSON 数据
（`{v, modelKey, time, tails, value, plan, components, ledger, policy?}`）。
因此分段折叠时每一步只消费前一段交出的游标：

```js
const central = h.jointLogScore(model, start, log, { plan });
const parts  = h.scoreMixedLogSegments(model, start, log, 4, { plan });
// parts.maxAbsDiff === 0（同一运算顺序，浮点逐位一致）

let handoff = h.createMixedCursor(model, start, plan);
const a = h.processMixedSegment(model, handoff, { steps: chunkA });
handoff = JSON.parse(JSON.stringify(a.handoff));      // 跨节点只传状态
const b = h.processMixedSegment(model, handoff, { steps: chunkB });
// b.value 与 central.value 相同
```

按原始记录切分（每条记录按其所属时窗归到节点）也支持：向
`processMixedSegment` 传 `{ log: 片段日志, end }`，处理器用交接游标中的 plan
归一化。测试 `test/mixed-log.test.js` 覆盖了规范切分、原始节点切分 + JSON
往返两种情形。

返回值关键字段：`value / logScore / logLikelihood`（联合对数得分）、`state`
（窗末 Hawkes 状态）、`cursor`（可交接游标）、`components`（每步因子与方法）、
`ledger`（逐通道对数项/暴露/计数）。

## 到达记录概率预测

`forecastArrivalRecord(model, cursor, query, options)` 计算

```
P( [start,end) 内至少收到一条“逐条到达记录” | asOf 信息集 )
```

注意目标是**采集系统实际发出的逐条记录**：被限流窗内的到达不产生记录，但其
Hawkes 激励仍在模拟中传播（限流不改变底层过程）。

- 当查询区间完全落在 `asOf` 所在、限流掩码已由已知限额回报确定的单个时窗内，
  走精确捷径：纯背景（`alpha=0`）多通道为独立 Poisson，
  `1 − exp(−Σ_active base·Δt)`；所有通道都在逐条上报时等价于既有
  `1 − quietProbability` 的精确 Hawkes 静默概率；
- 其余情形用 `src/record-forecast.js` 的确定性策略仿真：按采集日程推进，在每个
  窗尾用仿真计数生成限额标志并更新下一窗限流，逐条记录仅在通道未被暂停时发出；
  默认 `samples=5000`，种子由模型/时点/区间/策略签名哈希得到，重复调用逐位
  一致，并返回 `standardError`。可用 `{ samples, seed, engine:'monte-carlo' }`
  覆盖。

`forecastMixedLog(model, initial, log, { asOf, start, end }, options)` 是一站式
入口：先按回执时点过滤记录并构造 `asOf` 游标（`buildAsOfCursor`），再预测。
分段续算得到的游标可经 `finalizeAsOfCursor` 补上同一策略快照，再调用同一预测
函数——测试证明与集中构造的游标概率逐位相等。

## 看板与已发布预测

```js
const board = h.createForecastBoard(model, start, log, { plan, forecast: { samples: 4000 } });
const pub = board.publish({ id: 'f1', asOf: 2, start: 2, end: 3 }); // 冻结存档
board.query({ asOf: 3.9, start: 3.9, end: 4.9 });                  // 补报后的新查询
board.getPublication('f1');                                       // 仍为当时结果
board.listPublications();
```

发布对象与其结果被深度冻结；之后摄入补报（`board.ingest(chunk)` /
`board.receive(record)`）或改用更晚 `asOf` 的查询不会改动旧发布。`createMixedSession`
提供 `addRecord / forecast / predict / publishForecast / getForecast / jointScore`
短别名。

## 模块职责

- `src/collection-plan.js`：日程/通道模式/限额/初始限流的规范化与限流状态机；
- `src/quadrature.js`：确定性 Gauss–Legendre 规则；
- `src/window-factor.js`：时窗计数/限额因子的嵌套积分、后验均值状态与 MC 估计；
- `src/mixed-score.js`：记录解析、规范步构造、游标折叠、联合评分、分段交接、
  as-of 游标；
- `src/record-forecast.js`：含限流积分的到达记录概率；
- `src/forecast-board.js`：信息时序看板与不可变预测发布；
- `src/mixed-simulate.js`：生成与策略自洽的演示/测试混合日志；
- `src/mixed-log.js`：上述能力的稳定门面；
- `test/mixed-log.test.js`：14 项不变量与数值校验（`npm test`）；
- `scripts/validate-factor.mjs`：积分因子对大样本 MC 的交叉验证。
