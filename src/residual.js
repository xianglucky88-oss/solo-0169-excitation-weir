import { requireState } from './state.js';

// 截止时刻各目标通道尚未发生的子代期望数。
// 尾迹 tails[i][j] 是源通道 j 对目标通道 i 的剩余激励高度，
// 除以衰减率即该激励尚未释放的积分质量（Poisson 子代均值）。
export function pendingOffspring(model, state) {
  requireState(model, state);
  return state.tails.map((row, i) =>
    row.reduce((sum, height, j) => sum + height / model.beta[i][j], 0));
}

// 一批参数为 lambda_i 的独立 Poisson 未决子代最终全部消退的对数概率：
// log prod_i exp(lambda_i (q_i - 1)) = sum_i lambda_i (q_i - 1)。
export function pendingLogExtinction(pending, probability) {
  return pending.reduce((sum, lambda, i) => sum + lambda * (probability[i] - 1), 0);
}
