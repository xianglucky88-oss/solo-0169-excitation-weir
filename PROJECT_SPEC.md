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

`extinction` 的示例命令是 `node examples/workflows.js extinction`。每条连锁由指定通道的一次触发开始，此前无历史、此后无新背景到达；各站持有各自的激励项，同一条作用可来自多个站点，原始幅度与衰减率留在持有端。`cascadeReport` 给最终消退的对数概率（全程对数空间求解，极小概率仍可读），以及以连锁最终结束为条件、各通道累计到达期望（含最初触发）；同时给无条件期望，超临界可达通道标 `Infinity` 并用 `divergent` 标记，其余通道有限结果仍可用。`prefixReport` 区分前缀已确认完整（`complete:true`）与仍有站点未回报（`complete:false`）：前者给按实测历史更新的结束对数概率、截止后条件到达数与含观测的总量，后者只给暂估、不给总量。`station`/`mergeSnapshots`/`federatedReport` 让逐条记录留在采集端，仅汇总残量与计数等充分统计量，分站结果与集中使用相同证据的分析逐值一致。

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
- `src/components.js` 用 Tarjan 算法求繁殖图的强连通分量（汇点在前）。
- `src/spectral-radius.js` 按强连通块的 Perron 根求非负矩阵谱半径。
- `src/extinction.js` 在对数空间求多类型 Galton-Watson 消退概率最小不动点。
- `src/block-expectation.js` 逐强连通块解 `(I-A)X=I`，按列标记发散并保留有限结果。
- `src/conditioned.js` 构造以消退为条件的繁殖矩阵并求条件总后裔。
- `src/unconditional.js` 求无条件期望总后裔，临界/超临界列标发散。
- `src/residual.js` 计算截止时刻未决子代均值及其全消退对数概率。
- `src/cascade.js` 给出单条连锁的消退概率与条件/无条件累计到达报告。
- `src/prefix.js` 基于前缀充分统计量给更新后的消退概率与截止后到达数。
- `src/federation.js` 采集端留逐条记录、汇总端合并充分统计量并出报告。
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
- `src/index.js` 暴露对外入口。
