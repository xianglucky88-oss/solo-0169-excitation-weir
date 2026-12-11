import { spectralRadius } from './spectral-radius.js';

// 多类型 Galton-Watson 最小不动点：q_i = exp(sum_j M[i][j] (q_j - 1))。
// 全程在对数空间迭代，使 q 下溢到 0 时仍能读出 log(q)。
// 次临界返回全 1（必然消退）；临界与超临界求非平凡根。
export function extinctionSolution(matrix, options = {}) {
  const size = matrix.length;
  const tolerance = options.tolerance ?? 1e-12;
  const maxIterations = options.maxIterations ?? 100000;
  const radius = spectralRadius(matrix);
  // 临界过程几乎必然消退（最小不动点 q=1），但期望后裔发散。
  const critical = Math.abs(radius - 1) < 1e-9;

  if (radius <= 1) {
    return { logProbability: Array(size).fill(0), probability: Array(size).fill(1), radius, critical };
  }

  let logQ = Array(size).fill(-1);
  let settled = false;
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const next = Array(size).fill(0);
    for (let i = 0; i < size; i++) {
      let exponent = 0;
      for (let j = 0; j < size; j++) {
        const mass = matrix[i][j];
        if (mass === 0) continue;
        exponent += mass * (Math.exp(logQ[j]) - 1);
      }
      next[i] = exponent;
    }
    const delta = next.reduce((worst, value, i) => Math.max(worst, Math.abs(value - logQ[i])), 0);
    logQ = next;
    if (delta <= tolerance) { settled = true; break; }
  }

  // 接近临界时不动点收敛极慢，用牛顿法在原变量上加速收尾。
  if (!settled || critical) logQ = newtonPolish(matrix, logQ, tolerance, maxIterations);

  const probability = logQ.map(value => (value < -745 ? 0 : Math.exp(value)));
  return { logProbability: logQ, probability, radius, critical };
}

// 牛顿法解 f_i(q) = log q_i - sum_j M[i][j](q_j - 1) = 0。
// 对角项 1/q_i，非对角 -M[i][j]；用逐点 Gauss-Seidel 更新并夹在 [0, 1]。
function newtonPolish(matrix, seed, tolerance, maxIterations) {
  const size = matrix.length;
  const floor = 1e-300;
  const q = seed.map(value => Math.max(floor, Math.min(1, Math.exp(value))));
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    let delta = 0;
    for (let i = 0; i < size; i++) {
      let residual = Math.log(q[i]);
      for (let j = 0; j < size; j++) residual -= matrix[i][j] * (q[j] - 1);
      const step = residual * q[i]; // 除以对角项 1/q_i
      const updated = Math.max(floor, Math.min(1, q[i] - step));
      delta = Math.max(delta, Math.abs(updated - q[i]) / Math.max(1, q[i]));
      q[i] = updated;
    }
    if (delta <= tolerance) break;
  }
  return q.map(value => Math.log(value));
}
