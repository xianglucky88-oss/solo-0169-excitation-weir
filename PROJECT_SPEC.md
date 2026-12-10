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

### 分站稳态计数复核

`review` 的示例命令是 `node examples/workflows.js review`，公共入口为 `reviewStationCounts`（别名 `stationCountReview`、`countReview`、`steadyStateCountReview`），低层单覆盖评估为 `evaluateReviewScenario`。它回应留出评分无法判断多通道自激模型是否低估计数联动的问题，对**同一通道**的整批半开窗口对做复核。

- 参照模型必须通过 `stability` 的次临界充分检查（`certifiedSubcritical` 为真），否则拒绝。可用 `start` 与 `history`/`historyEnd` 按既有暖启动约定构造参照状态（默认回放到最早窗口起点），也可直接传入绑定模型的 `state`。
- 每个窗口报告 `start/end/duration` 与 `observedDuration`：后者是窗口与**实际覆盖**（回执时段并集或显式 `coverage`）半开交集的长度。
- 每窗计数取去重后的实际记录中落在该覆盖内且通道匹配的条数；期望计数由 `countMoments` 在相同覆盖上传播模型一阶矩得到，中心值为 `count - expectedCount`。
- 每对窗口的实测联动为两个中心化计数之积；模型协方差为 `countMoments` 传播的该两窗计数二阶协方差；有符号偏差 `bias = observedLinkage - modelCovariance`，实测联动更高时为正。`meanBias` 是整批窗口对偏差的算术平均。
- 矩传播把 `n²` 个尾迹与两个计数累加器的均值、二阶矩组成线性矩系统，按覆盖端点分段用矩阵指数精确积分；指数核的衰减、背景与跳变噪声、跨通道激励均在其中。采集空档内不计归集，但过程不暂停：空档中潜在到达的随机激励仍传播到后续窗口的均值与协方差。
- 回执 `{ id, stationId, status, segments, alternatives, replaces }`：`segments` 为有效时段，`alternatives` 给出临时支持的数种实际覆盖；`resolveReceipts` 应用 `replaces` 确认替换，`coverageHypotheses` 做笛卡尔展开并把所有站段取并集、按规范键去重。每个假设独立输出完整复核；`ambiguity` 给出 `directionDetermined`、各假设 `signs` 与 `meanBiasMin/Max`，即使候选覆盖总时长相同也能判断偏差方向是否已定。
- 收到 `status:'confirmed'` 且 `replaces` 指向临时回执的确认后，再次调用即按最终有效时段与其中记录更新偏差。原始事件留在各站 `events` 中，复核不修改输入；把同一批回执与记录按不同站点分工分组，或改为集中传入 `receipts`/`events`，场景数值指纹一致。
- 边界：至少一个窗口对；窗口 `[start,end)` 合法且不早于参照状态时间；通道编号合法；时间绝对值不超过 1e12；非次临界参照、异模型状态均拒绝。测试见 `test/`（`npm test`）。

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
- `src/intervals.js` 规范化、合并、裁剪半开区间并计算实际观测时长。
- `src/arrivals.js` 按稳定 id 或 `(at, type)` 对跨站同一次到达去重并计数。
- `src/receipts.js` 规范化回执、应用确认替换、枚举候选覆盖并取站点并集。
- `src/matrix-exp.js` 提供小规模矩阵指数与仿射矩方程积分。
- `src/count-moments.js` 分段传播计数均值、方差与跨窗协方差（含空档效应）。
- `src/review.js` 编排分站稳态计数复核、歧义方向判定与确认更新。
- `src/index.js` 暴露对外入口。
