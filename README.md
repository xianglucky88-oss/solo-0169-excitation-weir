# Excitation Weir · 多类型自激事件模型

从多类型事件流计算自激强度、可观测区间似然和未来事件采样。

模型的 `alpha[target][source]` 给对应激励跳高，`beta[target][source]` 给衰减率。背景与跳高非负，衰减率严格为正。状态保留每对通道的尾迹，时间绝对值至多 1e12。

## 运行

需要 Node.js 20 或更新版本。在仓库根目录执行以下命令。

```sh
npm run build
npm run example
node examples/workflows.js history
node examples/workflows.js rolling
npm test
```

`rolling` 工作流演示按固定起点划分的两类来源（起点前事件的后代 / 起点后背景到达及其后代）分窗期望、采集站确认后的条件结算、更正影响追溯、迟到旧版本拒绝，以及时间片分站/通道分站/换站交接与集中计算的一致性。`test/rolling.test.js` 用独立 RK4 积分、带标签 Monte Carlo 和端到端分区等价断言核对该子系统。

`src/index.js` 为公共 ES module 入口，`examples/workflows.js` 包含完整调用示例，`.project-runtime.json` 列出可独立运行的工作流。输入约束及模块职责见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。
