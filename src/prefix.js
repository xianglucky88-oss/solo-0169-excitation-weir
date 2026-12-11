import { pendingOffspring, pendingLogExtinction } from './residual.js';
import { cascadeQuantities } from './cascade.js';

// 前缀记录确认完整后的消退更新，以及以最终消退为条件、前缀截止之后各通道的预计到达数。
// complete=false 表示仍有站点未回报完整：此时只给暂估，不给含观测计数的总量结论。
export function prefixReport(model, state, options = {}) {
  const complete = options.complete !== false;
  const observed = normalizeCounts(options.observedCounts, model.size);
  const pending = pendingOffspring(model, state);
  return reportFromPending(model, {
    cutoff: state.time, complete, observedCounts: observed, pending,
  }, options);
}

// 汇总端入口：直接消费各站合并后的充分统计量，与集中重放全部记录等价。
export function reportFromPending(model, summary, options = {}) {
  const complete = summary.complete !== false;
  const observed = normalizeCounts(summary.observedCounts, model.size);
  const pending = normalizePending(summary.pending, model.size);
  const quantities = cascadeQuantities(model, options);

  const logExtinction = pendingLogExtinction(pending, quantities.probability);
  const conditionedFuture = propagate(pending, quantities.probability, quantities.progeny);
  const unconditionalFuture = propagate(pending, Array(quantities.probability.length).fill(1), quantities.unconditional);

  const report = {
    cutoff: summary.cutoff,
    complete,
    observedCounts: observed.slice(),
    pending,
    logExtinction,
    extinctionProbability: Math.exp(logExtinction),
    // 以最终消退为条件，前缀截止之后各通道的预计到达数，始终有限。
    expectedFutureArrivals: conditionedFuture.values,
    // 无条件未来到达期望；超临界可达通道为 Infinity，其余有限可用。
    unconditionalFutureArrivals: unconditionalFuture.values,
    divergent: unconditionalFuture.divergent,
  };
  if (complete) {
    report.expectedTotalArrivals = observed.map((count, i) =>
      count + conditionedFuture.values[i]);
    report.unconditionalTotalArrivals = observed.map((count, i) =>
      unconditionalFuture.divergent[i] ? Infinity : count + unconditionalFuture.values[i]);
  }
  return Object.freeze(report);
}

// 未决 Poisson 子代经总后裔矩阵传播：
// 条件化时条件均值为 lambda_i q_i，无条件时为 lambda_i；再由对应 (I-A)^-1 求和。
function propagate(pending, seedScale, expectation) {
  const size = pending.length;
  const seed = pending.map((lambda, i) => lambda * seedScale[i]);
  const values = Array(size).fill(0);
  const divergent = Array(size).fill(false);
  for (let i = 0; i < size; i++) {
    let sum = 0;
    let infinite = false;
    for (let j = 0; j < size; j++) {
      if (seed[j] === 0) continue;
      if (!Number.isFinite(expectation.values[i][j])) { infinite = true; continue; }
      sum += expectation.values[i][j] * seed[j];
    }
    values[i] = infinite ? Infinity : sum;
    divergent[i] = infinite;
  }
  return { values, divergent };
}

function normalizeCounts(counts, size) {
  if (counts === undefined) return Array(size).fill(0);
  if (!Array.isArray(counts) || counts.length !== size ||
      !counts.every(x => Number.isSafeInteger(x) && x >= 0)) {
    throw new RangeError('invalid observed counts');
  }
  return counts.slice();
}

function normalizePending(pending, size) {
  if (!Array.isArray(pending) || pending.length !== size ||
      !pending.every(x => Number.isFinite(x) && x >= 0)) {
    throw new RangeError('invalid pending offspring');
  }
  return pending.slice();
}
