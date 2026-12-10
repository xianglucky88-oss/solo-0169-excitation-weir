# Excitation Weir · 多类型自激事件模型

从多类型事件流计算自激强度、可观测区间似然和未来事件采样。

模型的 `alpha[target][source]` 给对应激励跳高，`beta[target][source]` 给衰减率。背景与跳高非负，衰减率严格为正。状态保留每对通道的尾迹，时间绝对值至多 1e12。

## 运行

需要 Node.js 20 或更新版本。在仓库根目录执行以下命令。

```sh
npm run build
npm run example
node examples/workflows.js history
node examples/workflows.js review
npm test
```

`review` 为新增的分站稳态计数复核：以通过次临界检查的模型为参照，对同一通道的半开窗口对报告实际观测时长与整批平均有符号偏差，并处理跨站到达去重、回执候选覆盖、确认更新与站点分工一致性。完整输入约束、计算定义与模块职责见 [PROJECT_SPEC.md](PROJECT_SPEC.md)，公共入口为 `src/index.js`，`examples/workflows.js` 包含完整调用示例，`.project-runtime.json` 列出可独立运行的工作流。
