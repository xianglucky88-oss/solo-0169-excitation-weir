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

## 多站共同激励拟合

在已知背景率与衰减率下，从多试验、多站点接力采集的确认记录拟合共同的激励幅度 `alpha`，满足每个源通道一次到达平均直接后代数的次临界列和上限。站点只交接模型无关的尾迹与聚合统计（不交接逐条原始记录），前段回执可晚于后段；系统据确认覆盖链区分“证据未齐”与“合报不成立”，给出最大窗口总对数似然模型、容差内各边幅度范围、候选幅度复核结论，并支持按交付版本接续评分。

```sh
node examples/workflows.js multistationFit
node tests/multistation.test.js
```
