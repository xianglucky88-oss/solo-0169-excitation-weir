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

### 跨站连锁消退分析

`cascade` 的示例命令是 `node examples/workflows.js cascade`。每条连锁由指定通道的一次触发在 `origin` 开始，此前无历史、此后无背景到达。各站持有自己的原始激励项 `{station, target, source, alpha, beta}`；同一目标/源作用可由多个站点以不同幅度和衰减并行持有，聚合繁殖矩阵取各项 `alpha/beta` 之和，原始参数与持有端保持不变。

- `cascadeReport` 返回种子通道最终结束的**对数概率** `end.logProbability`（对数空间求解灭绝向量不动点 `l_j = Σ_i M[i][j]·expm1(l_i)`；即使 `q ~ exp(-1e16)` 也给出有限对数，绝不返回 `-Infinity`），以及以结束为条件、包含最初触发的各通道累计到达期望 `expected.conditionalCounts = ((I - Mq)⁻¹)[·, seed]`，其中 `Mq[i][j] = M[i][j]·q_i` 为灭绝条件倾斜矩阵。
- 给定 `cutoff` 前缀时，先按**项级尾迹**重放触发与前缀记录得到各持有项残量 `x_k` 和待生根均值 `R_i = Σ_{k→i} x_k/beta_k`；分站回报经 `assessCompleteness` 区分为 `complete`（所有站确认覆盖到截止时刻，静默属实）与 `pending`（存在 `unreported`/`incomplete-report`/`coverage-before-cutoff` 的站点，静默仍有缺失可能）。仅在 `complete` 时前缀更新为权威结果；`pending` 时同一计算标为 `provisional`。
- 完整前缀后给出按实测历史更新的 `prefix.logEndProbability = Σ_k (x_k/beta_k)·expm1(l_{target(k)})`，以及以结束为条件的截止后各通道期望到达 `prefix.postCutoffExpected.counts = Σ_i R_i q_i·((I-Mq)⁻¹)[·,i]`；`expectedCumulativeAfterPrefix` 再加上已观测计数（含触发）。
- 临界或可约结构中某些通道期望发散时，对应分量为 `Infinity` 且 `diverged=true`，不与发散块连通或位于稳定分支的通道仍返回有限值；`expected.unconditionalCounts` 另给未条件化的总后代诊断。
- `crossStationCascade` 合并分站证据跑同一纯函数，并逐站核对 `stationCascade` 与集中入口喂相同证据的数值差（`sameEvidenceMaxRelDiff` 应为 0）。逐条记录留在采集端，合并只是确定性拼接。
- 非法参数、未知通道、同刻/无序记录、记录越出前缀窗、`cutoff < origin`、未知回报站点均拒绝。`test/cascade.test.js` 以 `npm test` 运行 15 项核对。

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
- `src/chain-terms.js` 校验各站原始激励项并构造聚合繁殖矩阵与谱半径提示。
- `src/station-evidence.js` 规范化并确定性合并分站证据，保留持有端原始参数与归属。
- `src/extinction.js` 对数空间牛顿求解多类型连锁最小灭绝向量。
- `src/chain-expectations.js` 计算灭绝倾斜后的条件到达期望并逐通道处理发散。
- `src/chain-prefix.js` 项级尾迹重放、分站完整性判定与前缀更新公式。
- `src/cascade.js` 编排跨站连锁消退报告及分站-集中同证据一致性核对。
- `src/index.js` 暴露对外入口。
