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

### 跨站通道归并

`merge` 的示例命令是 `node examples/workflows.js merge`。监测端只保留粗分类时，原模型仍按原通道运行；归并在给定同组分组内进行，每组合并为一个新编号通道，得到通道数最少的等价模型。同一对归并通道之间保留全部原有序对的指数分量，允许衰减快慢不同。迁移把各站从空历史重放互不重叠记录后在同一交接时刻的尾迹逐对相加，再重塑为归并分量库；交接后用新编号处理到达（逐条日志中的原通道来源用于精确路由），各组后续到达的联合规律与原模型按同组观察一致。原模型和原始日志释放后，仅凭归并束仍可查询各组条件强度与后续窗口静默概率。换一种站点分工，归并模型与接管结果与集中使用同一批输入一致。

### 上线复核归因

`review` 的示例命令是 `node examples/workflows.js review`。原系统与接管端锁定并跑，监测方取得两侧到达回执与窗口读数。复核即使在交接起点强度相同时也按回执归因：`history` 为交接前历史的影响，`response` 为新到达的响应，`both` 为两处都有；回执字段不足以区分时结论为 `pending`（待确认）。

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
- `src/groups.js` 校验同组分组（分区数组或归属数组）并按组汇总通道向量。
- `src/merge.js` 构造最少通道的多指数归并模型、分量尾迹状态与归并运行时（强度/衰减/跳变/观测/历史/暴露/稳定性/束序列化）。
- `src/stations.js` 各站从空历史重放互不重叠记录、尾迹相加迁移到同一交接时刻，提供站点分工分区与一致性比对。
- `src/reconcile.js` 对齐到达回执与窗口读数，把偏差归因为历史、新响应、两者或待确认。
- `src/review.js` 原系统与接管端双系统并跑，生成回执/窗口读数并调用复核归因。
- `src/index.js` 暴露对外入口。
