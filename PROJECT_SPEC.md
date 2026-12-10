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

### 按来源分窗预测与实测结算

`rolling` 的示例命令是 `node examples/workflows.js rolling`。值班滚动预测以固定 `origin`（最初预测起点）划分两个来源队列，换站、滚动更新或重新分站都不改变该起点：

- `legacy`：由 `origin` 之前的事件引发的全部到达，含穿过后续时间片的任意代连锁；`origin` 锚点状态的尾迹全部标记为该来源。
- `background`：从 `origin` 起的背景（移民）到达及其全部后代。

`forecastWindow` / `createRollingSession().planAll()` 对每个半开窗 `[start,end)` 按通道给出 `expected.legacy`、`expected.background` 与 `expected.total`。期望由带标签尾迹的线性均值系统精确传播（矩阵指数增广积分），因此包含窗内新到达引起的连锁，不只是 `compensator` 的当前尾迹直接暴露。

采集站把各时间片的逐条日志留在本站（`createStation().append/log`），只向版本化确认库发布规范化的 `{at,type}` 批次（`createConfirmationStore().put`）。`session.confirm` 接受当窗确认后立即 `settle`：`settleWindow` / `replayTagged` 按已确认记录逐事件传播根队列责任概率，结算给出以确认记录为条件的两类期望到达数；两类之和严格等于该窗已确认通道计数。实测账 `actualsLedger` 只来自确认记录，预测期望绝不混入。

下一站用 `issueForecast` / `reconcile` 以已确认历史重放得到窗首带标签尾迹，续报下一扇窗。已结算窗口收到更正时以更高版本号写入（旧版本迟到交付返回 `stale-version` 且永不覆盖；同版本异内容返回 `version-conflict`），`session.review(sliceId)` 列出受影响的实测结算（本窗及依赖其谱系的下游窗）和仍在使用的后续预测，`reconcile` 从同一版确认记录确定性重建全部当前结算与预测，旧结算/预测保留审计修订。`createHandover` 清单钉住 `origin`、`modelKey`、网格、锚点状态与确认版本摘要，`sessionFromHandover` 续接；按时间片分站、按通道分站（`mergeChannelBatches` 合并）与集中使用同一版确认记录得到相同的结算 id、两类数值、逐事件责任与预测。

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
- `src/matrix.js` 小型稠密矩阵乘法与缩放平方 Taylor 矩阵指数。
- `src/cohort.js` 两来源带标签尾迹的精确期望传播、条件责任重放与结算聚合。
- `src/forecast.js` 单次按来源分窗预测入口。
- `src/settlement.js` 单次以确认记录为条件的实测结算入口。
- `src/confirmations.js` 版本化确认库、修订历史、摘要与迟到旧交付拒绝。
- `src/window-grid.js` 时间片网格校验、切片记录校验与按通道批次合并。
- `src/station.js` 采集站本地逐条日志、确认发布与换站交接清单。
- `src/impact.js` 更正影响分析：受影响结算与在用后续预测。
- `src/rolling.js` 滚动会话：分窗预测、确认结算、更正重建与交接续接。
- `src/index.js` 暴露对外入口。
