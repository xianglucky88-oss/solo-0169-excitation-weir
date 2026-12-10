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

## 同根配对、片段交接与核验

在多通道自激（Hawkes）分支表示下，每个事件的父变量是给定完整日志后的独立类别变量。新增能力：

- `parentGraph` 重放日志给出每个事件在背景、起点前史与历史事件之间的后验父权重；`sharedRootExpectation` 计算两组互不重叠事件之间共享同一背景根的配对数条件期望，并逐对给出同根概率。
- `summarizeSegment` 对片段做 Schur 消元，只保留边界事件的约化父结构与有界末端尾迹归属，`mergeSummaries` 拼接相邻片段。候选数与通道数固定时，单份交接不随片段内事件数增长，且切片或交接顺序改变时结果与集中分析一致；原始日志与分组留在采集端。
- `verifier` 接收候选事件对与核验费用，按“是否直接触发”的布尔答复做贝叶斯条件化，随时返回与答复相符的估计，并在剩余预算内给出使结束时期望平方误差最小的下一项核验或停止建议（精确 Bellman 动态规划，可退化为贪心）。

示例：

```sh
node examples/workflows.js sharedRoots
node examples/workflows.js handoff
node examples/workflows.js verification
```
