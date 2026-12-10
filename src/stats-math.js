// 多通道指数核 Hawkes 的拟合数学。
// 统计量与待估幅度 alpha 解耦，因此可在不保留逐条原始记录的情况下合并与重算。
// 约定矩阵下标 alpha[target][source]，尾迹 tails[target][source]。
import { weightedCappedSimplex } from './geometry.js';

export function emptyStats(size) {
  return {
    size,
    events: 0,
    counts: Array(size).fill(0),
    // 每个事件：目标通道 type 与事件前来自各源 j 的尾迹贡献 tails[j]。
    covariates: [],
    // 背景暴露（alpha 无关）与尾迹暴露对 alpha 的线性系数。
    baseExposure: Array(size).fill(0),
    tailExposure: Array.from({ length: size }, () => Array(size).fill(0)),
  };
}

export function mergeStats(target, other) {
  if (target.size !== other.size) throw new RangeError('stats channel mismatch');
  target.events += other.events;
  for (let i = 0; i < target.size; i++) target.counts[i] += other.counts[i];
  for (let i = 0; i < target.size; i++) {
    target.baseExposure[i] += other.baseExposure[i];
    for (let j = 0; j < target.size; j++) target.tailExposure[i][j] += other.tailExposure[i][j];
  }
  for (const cov of other.covariates) target.covariates.push(cov);
  return target;
}

export function poolStats(size, statsList) {
  return statsList.reduce((acc, s) => mergeStats(acc, s), emptyStats(size));
}

// 统计量上的总对数似然。base 为已知正背景率向量。
export function logLikelihood(base, alpha, stats) {
  const size = base.length;
  let value = 0;
  for (const { type, tails } of stats.covariates) {
    let rate = base[type];
    for (let j = 0; j < size; j++) rate += alpha[type][j] * tails[j];
    value += Math.log(rate);
  }
  for (let i = 0; i < size; i++) {
    let exposure = stats.baseExposure[i];
    for (let j = 0; j < size; j++) exposure += alpha[i][j] * stats.tailExposure[i][j];
    value -= exposure;
  }
  return value;
}

// 目标对每个 alpha[i][j] 的偏导。
export function gradient(base, alpha, stats) {
  const size = base.length;
  const grad = Array.from({ length: size }, () => Array(size).fill(0));
  for (const { type, tails } of stats.covariates) {
    let rate = base[type];
    for (let j = 0; j < size; j++) rate += alpha[type][j] * tails[j];
    const inverse = 1 / rate;
    for (let j = 0; j < size; j++) grad[type][j] += tails[j] * inverse;
  }
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) grad[i][j] -= stats.tailExposure[i][j];
  }
  return grad;
}

// 逐源列投影；fixed 给需要锁定的坐标 {target, source, value}，锁定列只投影其余坐标。
// constraintWeights[target][source] 为约束权重（默认全 1，即幅度列和；核质量口径取 1/beta）。
export function projectFeasible(matrix, caps, fixed = null, constraintWeights = null) {
  const size = matrix.length;
  const out = Array.from({ length: size }, () => Array(size).fill(0));
  for (let j = 0; j < size; j++) {
    const columnWeights = constraintWeights
      ? Array.from({ length: size }, (_, i) => constraintWeights[i][j])
      : null;
    if (fixed && j === fixed.source) {
      const w = columnWeights ?? Array(size).fill(1);
      const fixedWeight = w[fixed.target];
      const restCap = Math.max(0, caps[j] - fixedWeight * fixed.value);
      const restWeights = Array.from({ length: size }, (_, i) => i === fixed.target ? 1 : w[i]);
      const rest = Array.from({ length: size }, (_, i) => i === fixed.target ? 0 : matrix[i][j]);
      const projected = weightedCappedSimplex(rest, restCap, restWeights);
      for (let i = 0; i < size; i++) out[i][j] = i === fixed.target ? fixed.value : projected[i];
    } else {
      const column = weightedCappedSimplex(
        Array.from({ length: size }, (_, i) => matrix[i][j]), caps[j], columnWeights);
      for (let i = 0; i < size; i++) out[i][j] = column[i];
    }
  }
  return out;
}

// 统一的投影梯度求解（FISTA + 回溯）。mask 为 0 的坐标不参与更新（用于锁定边）。
export function maximize(base, statsList, caps, options = {}) {
  const { tolerance = 1e-10, maxIterations = 5000 } = options;
  const size = base.length;
  const pooled = poolStats(size, statsList);
  const fixed = options.fixed ?? null;
  const constraintWeights = options.constraintWeights ?? null;
  const mask = Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => (fixed && i === fixed.target && j === fixed.source) ? 0 : 1));
  const objective = alpha => logLikelihood(base, alpha, pooled);

  let current = options.start ? options.start.map(row => row.slice()) : Array.from({ length: size }, () => Array(size).fill(0));
  if (fixed) current[fixed.target][fixed.source] = fixed.value;
  current = projectFeasible(current, caps, fixed, constraintWeights);
  let y = current.map(row => row.slice());
  let previous = current.map(row => row.slice());
  let step = 1;
  let momentum = 1;
  let best = current;
  let bestValue = objective(current);
  let lastValue = bestValue;

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const gradY = gradient(base, y, pooled);
    let accepted = false;
    for (let backtrack = 0; backtrack < 60; backtrack++) {
      let candidate = y.map((row, i) => row.map((x, j) => x + step * gradY[i][j] * mask[i][j]));
      if (fixed) candidate[fixed.target][fixed.source] = fixed.value;
      candidate = projectFeasible(candidate, caps, fixed, constraintWeights);
      const move = candidate.map((row, i) => row.map((x, j) => x - y[i][j]));
      const moveSquared = move.reduce((sum, row) => sum + row.reduce((a, x) => a + x * x, 0), 0);
      let linear = 0;
      for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) linear += gradY[i][j] * move[i][j];
      const yValue = objective(y);
      const candidateValue = objective(candidate);
      if (candidateValue >= yValue + linear - moveSquared / (2 * step) + 1e-12) {
        const nextMomentum = (1 + Math.sqrt(1 + 4 * momentum * momentum)) / 2;
        const blend = (momentum - 1) / nextMomentum;
        const nextY = candidate.map((row, i) => row.map((x, j) => x + blend * (x - previous[i][j])));
        previous = current;
        current = candidate;
        y = nextY;
        if (fixed) y[fixed.target][fixed.source] = fixed.value;
        momentum = nextMomentum;
        step = Math.min(step * 1.6, 1e8);
        if (candidateValue > bestValue) { bestValue = candidateValue; best = candidate.map(row => row.slice()); }
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted) { y = current.map(row => row.slice()); previous = current.map(row => row.slice()); momentum = 1; }
    const currentValue = objective(current);
    if (Math.abs(currentValue - lastValue) <= tolerance * Math.max(1, Math.abs(currentValue))) break;
    lastValue = currentValue;
  }
  return { alpha: best, value: bestValue, pooled, feasible: true };
}

// 固定一条边 alpha[target][source]=value 时的条件最优。
export function maximizeFixedEdge(base, statsList, caps, target, source, value, options = {}) {
  const size = base.length;
  const constraintWeights = options.constraintWeights ?? null;
  if (!(Number.isFinite(value) && value >= 0)) return { feasible: false, value: -Infinity, alpha: null };
  const weight = constraintWeights ? constraintWeights[target][source] : 1;
  if (weight * value > caps[source] + 1e-10) return { feasible: false, value: -Infinity, alpha: null };
  const result = maximize(base, statsList, caps, {
    ...options, fixed: { target, source, value }, constraintWeights,
  });
  return { feasible: true, value: result.value, alpha: result.alpha };
}
