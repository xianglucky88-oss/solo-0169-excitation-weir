# Excitation Weir · 多类型自激事件模型

从多类型事件流计算自激强度、可观测区间似然和未来事件采样。

## 输入、计算和边界

- 模型的 `alpha[target][source]` 给对应激励跳高，`beta[target][source]` 给衰减率。背景与跳高非负，衰减率严格为正。状态保留每对通道的尾迹，时间绝对值至多 1e12。
- 打分窗口为 `[state.time, end)`。事件严格按时间递增，禁止并列。`observe` 先计算等待区间的暴露和事件前强度，再跳变。`likelihood` 汇总逐通道对数强度并扣除完整暴露，包含窗尾静默。
- `simulate` 使用状态下的衰减包络做 thinning，区分到达时限、吸收、事件配额和提案配额。`arrivalQuantile` 反演累计危险率，截止前达不到时返回 `null`。稳定性检查用繁殖矩阵列和给充分条件。

## 可运行工作流

### 历史暖启动

`history` 的示例命令是 `node examples/workflows.js history`。重放有序历史得到区间端状态。同刻事件拒绝。

### 标记事件似然

`likelihood` 的示例命令是 `node examples/workflows.js likelihood`。合计各通道对数强度和暴露积分。无序事件或超出窗尾拒绝。

### 成因归属

`explain` 的示例命令是 `node examples/workflows.js attribution`。给每事件背景与源通道责任质量。同刻或无序事件拒绝。

### 有界稀疏采样

`simulate` 的示例命令是 `node examples/workflows.js simulation`。确定性随机源生成有序事件。预算耗尽返回过程状态。

### 未来静默概率

`quietProbability` 的示例命令是 `node examples/workflows.js survival`。返回直到截止仍无任一事件的条件概率。过去的截止时间拒绝。

### 等待时间分位数

`arrivalQuantile` 的示例命令是 `node examples/workflows.js quantile`。在截止前返回可达分位数。截止不够时返回 null。

### 时间重标定

`rescaledCDF` 的示例命令是 `node examples/workflows.js calibration`。给样本时间一致性的 KS 距离。无事件报告空样本。

### 候选模型窗外对比

`compareModels` 的示例命令是 `node examples/workflows.js holdout`。只对后段评分且包含前史尾迹。窗外切点拒绝。

### 激励稳定性检验

`stability` 的示例命令是 `node examples/workflows.js stability`。按繁殖矩阵列和给出保守证据。异模型状态无效。

### 条件暴露积分

`compensator` 的示例命令是 `node examples/workflows.js exposure`。输出逐通道的条件积分。负时段拒绝。

### 同根配对期望

`sharedRoots` 的示例命令是 `node examples/workflows.js sharedRoots`。对从空历史开始、与模型相容的完整日志，给两组互不重叠事件之间共享同一背景根的配对数 `N` 的条件期望 `E[N | 日志]`，并逐对列出同根概率。分支表示下每个事件的父变量为独立类别变量；两条父链在被背景根吸收前到达同一事件即同根，由按时间递推的合并矩阵精确计算。

### 片段交接与有界消息

`handoff` 的示例命令是 `node examples/workflows.js handoff`。`summarizeSegment` 对片段做 Schur 消元：内部事件按时刻逐个精确边缘化，只保留边界（暴露）事件的归一化父结构、末端尾迹归属（`exitWeights`/`exitExternal`）与局部配对贡献。边权区分 `direct`（直接触发，核验对象）与 `routed`（经被消去事件连接）；`coalesce` 保存保留节点间含合流路径的有效同根概率。`mergeSummaries` 拼接相邻片段，等价于在完整日志上消元。候选数与通道数固定时，单份交接的数据量不随片段内事件数增长；改变切片或交接到达顺序，配对估计与核验建议仍与集中分析一致。原始日志和分组留在采集端。

### 预算内自适应核验

`verification` 的示例命令是 `node examples/workflows.js verification`。核验方预先给出候选事件对（时刻+通道）与各自费用；每项答复只说明较早事件是否**直接**触发较晚事件（对应 `direct` 分量，`routed` 不可能被确认为真）。`verifier` 维护与全部已收答复相符的信念，`estimate` 返回当前同根计数的后验估计与平方误差，`advice` 在“核验下一对 / 停止”间给出使剩余预算内结束时期望平方误差最小的建议（少量候选用精确 Bellman 动态规划，`exact:false` 退化为单步贪心）。答复陆续回报后建议可随之改变；矛盾答复与超预算核验被拒绝。

## 源码职责

- `src/parameter.js` 验证背景及核参数。
- `src/model.js` 建立多通道指数尾迹模型。
- `src/time.js` 校验有界时间戳。
- `src/channel.js` 校验通道编号。
- `src/observation.js` 规范事件观测。
- `src/state.js` 管理与模型参数绑定的初始和续接状态。
- `src/window.js` 计算合法的时间间隔。
- `src/decay.js` 按各对的衰减系数推进尾迹。
- `src/intensity.js` 求事件条件强度。
- `src/jump.js` 应用新事件的激励跳变。
- `src/area.js` 求指数尾迹面积。
- `src/compensator.js` 按通道计算精确暴露。
- `src/step.js` 从前迹消费一次观测。
- `src/history.js` 按时间重放历史事件。
- `src/ledger.js` 逐通道累加似然量。
- `src/likelihood.js` 计算窗口内对数似然和残差。
- `src/kernel-mass.js` 构造平均繁殖矩阵。
- `src/stability.js` 计算保守次临界证据。
- `src/attribution.js` 将事件强度分配给背景与历史来源。
- `src/random.js` 提供可复现随机源。
- `src/total.js` 汇总各通道总质量。
- `src/categorical.js` 依据强度抽取通道。
- `src/proposal.js` 从动态上包络提议候选事件。
- `src/simulate.js` 控制采样时限和预算。
- `src/survival.js` 计算未来静默概率。
- `src/quantile.js` 反演等待时间分位数。
- `src/calibration.js` 计算时间重标定的经验分布。
- `src/mark.js` 输出逐事件来源解释。
- `src/benchmark.js` 比较模型的留出窗口表现。
- `src/event-key.js` 以时刻+通道稳定标识事件。
- `src/parent-graph.js` 重放完整日志，构造后验父结构图。
- `src/root-coalescence.js` 递推同根合并矩阵、根边际与单对同根概率。
- `src/root-moments.js` 计算同根配对计数的后验矩与分布（完整结构精确，约化结构给泊松二项方差界）。
- `src/chain-routing.js` 求约化父链的边际命中与吸收概率。
- `src/segment-summary.js` 对片段做 Schur 消元并维护有界末端尾迹归属。
- `src/merge-summaries.js` 拼接相邻片段摘要，保持与集中分析一致。
- `src/verifier.js` 管理核验答复的贝叶斯条件化与预算内最优核验策略。
- `src/index.js` 暴露对外入口。
