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

### 多站共同激励拟合

`multistationFit` 的示例命令是 `node examples/workflows.js multistationFit`。多试验从空历史开始、可由不同站点接力采集，前段回执允许晚于后段；在次临界列和上限下求共同幅度的最大窗口总对数似然模型，给出容差内各边幅度范围，并复核候选幅度。

## 多站拟合的输入、边界与等价性

- 待估的只有幅度 `alpha[target][source]`；各通道背景率与每对衰减率已知为正。次临界约束按源通道给上限 `caps[source]`：默认 `constraint='mass'` 口径即该源一次到达平均直接触发的后代总数 `sum_target alpha[target][source]/beta[target][source] <= caps[source]`（核质量，与 `stability` 同口径）；`constraint='amplitude'` 退化为幅度列和 `sum_target alpha <= caps[source]`。两者都通过非负加权单纯形帽投影在优化全程内保持可行。
- 站点 `collector` 逐条消费仅本站可见的原始记录，维护与 `alpha` 解耦的归一化衰减尾迹（跳变只加 1）。段交接包只含边界时刻的尾迹、各评分窗聚合统计（逐事件前源尾迹向量、背景暴露、尾迹暴露线性系数），不含逐条原始记录；交接后接管站与复核方无法也无需重新取得原始记录。
- 评分窗 `[lower, upper)` 半开。窗内强度依赖全部前史，故窗口证据齐备当且仅当存在从试验起点连续无间隙覆盖到窗尾的确认段链；前段缺失时 `collectWindowStats` 返回 `null` 以区分“证据未齐”，区别于候选被否决的“合报不成立”。乱序段包按时间区间排序合并，重叠区间拒绝，同站点同区间幂等。
- 统计量与待估参数解耦，可跨段、跨试验直接求和合并。对数似然对 `alpha` 为凹函数，梯度经有限差分核验；`maximize` 用带 Nesterov 动量与回溯步长的投影梯度在凸可行域内求全局最优，同输入确定性地给出同一解。
- 近优范围对每条边做剖面似然（固定该边、其余边重新最优），再以二分求总对数似然不低于 `最优值 - toleranceLL` 的最小、最大取值；结构性零边报告整条可行轴。
- 幅度复核先查非负与列和硬约束（违规即拒，与证据是否齐备无关），证据未齐时对可行候选给 `pending`，证据齐备后按似然容差给 `accepted`/`rejected`。
- 模型版本由注册表管理：下一窗按 `activatedAt` 对应的实际交付版本评分，接续采集器仍从上一确认末端的模型无关尾迹继续，因此上次交付以来已确认到达的影响照常计入。同一批确认记录集中合并时，最优总对数似然、近优范围与复核结论与站点接续路径逐位一致（`compareContinuation` 容差内）。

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
- `src/geometry.js` 在非负单纯形帽上做逐源列投影（次临界约束）。
- `src/stats-math.js` 维护与幅度解耦的可合并统计量，计算对数似然、梯度与投影梯度最优解。
- `src/edge-profile.js` 对每条边做剖面似然并二分求容差内近优幅度范围。
- `src/collector.js` 站点逐条采集，维护模型无关尾迹并产出无逐条记录的段交接包。
- `src/trial-hub.js` 汇聚乱序段包、维护确认覆盖链并判定窗口证据齐备性。
- `src/fitting.js` 多试验联合拟合、近优报告、候选幅度复核与模型版本注册。
- `src/scoring.js` 接管站凭交接状态继续采集并按交付版本评分、与集中结果对照。
- `src/centralized.js` 集中式参考路径，用完整记录或合并统计复算评分。
- `src/index.js` 暴露对外入口。
