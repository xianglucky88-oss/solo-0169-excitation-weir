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

分窗续跑与整段模拟逐值一致（切窗只改变事件交付的窗口；`[cut_j, cut_{j+1})` 半开，窗首事件归当前窗、窗尾事件归下一窗）：

```sh
node examples/workflows.js windowed
node examples/windowed-cli.js chain --seed 91 --cuts 0,2.5,5.5,8,10
# 跨进程：init 写首窗记录，随后每个 run 是独立进程，读上一窗记录、
# 只跑一个窗、写下一窗记录与本窗事件。
node examples/windowed-cli.js init --seed 91 --cuts 0,3,7,10 --out /tmp/cp0.json
node examples/windowed-cli.js run  --record /tmp/cp0.json --next /tmp/cp1.json --events /tmp/ev0.json
```

库入口提供 `simulateWindows(model, state, cuts, seedOrRandom, options)`、`createWindowRecord`、`runWindow`、`continueWindows` 与 `saveWindowRecord`/`loadWindowRecord`；检查点为纯 JSON，可在换进程后继续，已交付窗口不重跑。回归测试见 `npm test`。

`src/index.js` 为公共 ES module 入口，`examples/workflows.js` 包含完整调用示例，`.project-runtime.json` 列出可独立运行的工作流。输入约束及模块职责见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。
