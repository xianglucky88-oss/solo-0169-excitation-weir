// 近优幅度范围：对每条边做剖面似然，求使总对数似然不低于 最优值 - 容差 的取值区间。
import { maximizeFixedEdge } from './stats-math.js';

// 单点剖面值；不可行返回 -Infinity。
function profileValue(base, statsList, caps, target, source, value, solver, constraintWeights) {
  const result = maximizeFixedEdge(base, statsList, caps, target, source, value, { ...solver, constraintWeights });
  return result.feasible ? result.value : -Infinity;
}

// 求满足 f(x) >= threshold 的最大 x（f 为凹剖面）。low 跟踪达标，high 跟踪不达标。
function upperEndpoint(base, statsList, caps, edge, threshold, upperBound, settings, solver, constraintWeights) {
  const { target, source } = edge;
  if (profileValue(base, statsList, caps, target, source, upperBound, solver, constraintWeights) >= threshold - settings.numericGap) {
    return { endpoint: upperBound, capped: true };
  }
  let low = 0;
  let high = upperBound;
  for (let k = 0; k < settings.bisectionIterations; k++) {
    const mid = (low + high) / 2;
    const value = profileValue(base, statsList, caps, target, source, mid, solver, constraintWeights);
    if (value >= threshold - settings.numericGap) low = mid; else high = mid;
  }
  return { endpoint: (low + high) / 2, capped: false };
}

// 求满足 f(x) >= threshold 的最小 x。low 跟踪不达标，high 跟踪达标。
function lowerEndpoint(base, statsList, caps, edge, threshold, settings, solver, constraintWeights) {
  const { target, source } = edge;
  if (profileValue(base, statsList, caps, target, source, 0, solver, constraintWeights) >= threshold - settings.numericGap) {
    return 0;
  }
  let low = 0;
  let high = settings.startAlpha[edge.target][edge.source];
  for (let k = 0; k < settings.bisectionIterations; k++) {
    const mid = (low + high) / 2;
    const value = profileValue(base, statsList, caps, target, source, mid, solver, constraintWeights);
    if (value >= threshold - settings.numericGap) high = mid; else low = mid;
  }
  return (low + high) / 2;
}

// 主入口：返回每条边的近优区间与最优点。
// constraintWeights 为可选约束权重矩阵（核质量口径取 1/beta，默认全 1）。
export function nearOptimalRanges(base, statsList, caps, optimum, options = {}) {
  const size = base.length;
  const constraintWeights = options.constraintWeights ?? null;
  const settings = {
    tolerance: options.tolerance ?? 1e-10,
    maxIterations: options.maxIterations ?? 3000,
    bisectionIterations: options.bisectionIterations ?? 36,
    numericGap: options.numericGap ?? 1e-8,
    toleranceLL: options.toleranceLL ?? 1e-6,
    startAlpha: optimum.alpha,
  };
  const solver = { tolerance: settings.tolerance, maxIterations: settings.maxIterations };
  const threshold = optimum.value - settings.toleranceLL;
  const ranges = [];
  for (let target = 0; target < size; target++) {
    for (let source = 0; source < size; source++) {
      const edge = { target, source };
      // 该边单独占满源列预算时的最大幅度。
      const weight = constraintWeights ? constraintWeights[target][source] : 1;
      const upperBound = caps[source] / weight;
      const pooled = optimum.pooled;
      // 结构性零边：似然与该边无关，范围即整个可行轴。
      const structuralZero = pooled.tailExposure[target][source] === 0 &&
        pooled.covariates.every(c => !(c.type === target && c.tails[source] > 0));
      let range;
      if (structuralZero) {
        range = { target, source, lower: 0, upper: upperBound, flat: true, upperCapped: true, optimum: 0 };
      } else {
        const lower = lowerEndpoint(base, statsList, caps, edge, threshold, settings, solver, constraintWeights);
        const upperResult = upperEndpoint(base, statsList, caps, edge, threshold, upperBound, settings, solver, constraintWeights);
        range = {
          target, source, lower, upper: upperResult.endpoint,
          upperCapped: upperResult.capped, flat: false,
          optimum: optimum.alpha[target][source],
        };
      }
      ranges.push(range);
    }
  }
  return { threshold, ranges };
}

export { profileValue };
