// 在非负、加权总和不超过 cap 的单纯形帽上做欧氏投影。
// 约束：x_i >= 0 且 sum_i weight_i * x_i <= cap。
// weight 全为 1 时即普通列和上限；weight 取 1/beta 时即平均后代总数（核质量）口径。
export function weightedCappedSimplex(values, cap, weights = null) {
  if (!(Number.isFinite(cap) && cap >= 0)) throw new RangeError('invalid simplex cap');
  const n = values.length;
  const w = weights ?? Array(n).fill(1);
  if (w.length !== n || !w.every(x => Number.isFinite(x) && x > 0)) throw new RangeError('invalid simplex weights');
  if (cap === 0) return Array(n).fill(0);
  const clipped = values.map(x => (x > 0 ? x : 0));
  const weightedTotal = clipped.reduce((sum, x, i) => sum + w[i] * x, 0);
  if (weightedTotal <= cap) return clipped;
  // 求 theta 使 sum_i w_i * max(0, x_i - theta*w_i) = cap，
  // 即 KKT 条件 x_i = max(0, x_i^0 - theta w_i)。
  let low = 0;
  let high = Math.max(...clipped.map((x, i) => x / w[i]));
  for (let k = 0; k < 100; k++) {
    const theta = (low + high) / 2;
    const sum = clipped.reduce((acc, x, i) => acc + w[i] * Math.max(0, x - theta * w[i]), 0);
    if (sum > cap) low = theta; else high = theta;
  }
  const theta = (low + high) / 2;
  const projected = clipped.map((x, i) => Math.max(0, x - theta * w[i]));
  // 数值收尾，保证加权总和恰不越界，并清除浮点噪声。
  const overflow = projected.reduce((sum, x, i) => sum + w[i] * x, 0) - cap;
  if (overflow > 0) {
    for (let i = 0; i < n && overflow > 0; i++) {
      const take = Math.min(projected[i], overflow / w[i]);
      projected[i] -= take;
    }
  }
  return projected.map(x => (x < 1e-14 ? 0 : x));
}

// 向后兼容的无权接口。
export function cappedSimplex(values, cap) {
  return weightedCappedSimplex(values, cap, null);
}

// 对整幅幅度矩阵逐源列（固定 source j，跨目标 i）施加非负与加权列和上限。
// weights[i][j] 给边 (i,j) 的约束权重。
export function projectColumns(matrix, caps, weights = null) {
  const size = matrix.length;
  const out = Array.from({ length: size }, () => Array(size).fill(0));
  for (let j = 0; j < size; j++) {
    const columnWeights = weights ? Array.from({ length: size }, (_, i) => weights[i][j]) : null;
    const column = weightedCappedSimplex(
      Array.from({ length: size }, (_, i) => matrix[i][j]), caps[j], columnWeights);
    for (let i = 0; i < size; i++) out[i][j] = column[i];
  }
  return out;
}
