# Excitation Weir · 多类型自激事件模型

从多类型事件流计算自激强度、可观测区间似然和未来事件采样。

模型的 `alpha[target][source]` 给对应激励跳高，`beta[target][source]` 给衰减率。背景与跳高非负，衰减率严格为正。状态保留每对通道的尾迹，时间绝对值至多 1e12。

## 运行

需要 Node.js 20 或更新版本。在仓库根目录执行以下命令。

```sh
npm run build
npm run example
node examples/workflows.js history
node examples/workflows.js cascade
npm test
```

`cascade` 是跨站连锁消退分析：给定指定通道的一次触发，报告连锁最终结束的对数概率、以结束为条件且包含触发的各通道累计到达期望、分站回报完整性判定，以及完整前缀确认后的更新结束概率与截止后条件到达期望；极小结束概率以对数读出，部分通道期望发散时其余通道仍给出有限结果。输入约束及模块职责见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。`src/index.js` 为公共 ES module 入口，`examples/workflows.js` 包含完整调用示例，`.project-runtime.json` 列出可独立运行的工作流。
