import { blockInverseExpectation } from './block-expectation.js';

// 以最终消退为条件的繁殖矩阵。由条件化子代 PGF
//   log G~_j(z) = sum_i M[i][j] q_i (z_i - 1)
// 得 M~[i][j] = M[i][j] * q_i，即按子代（目标）通道的消退概率做行缩放。
// q 下溢到 0 时按极小正数处理，保证超临界下条件矩阵仍次临界、条件期望有限。
export function conditionedMatrix(matrix, logProbability) {
  const size = matrix.length;
  const floor = 1e-300;
  const logQ = logProbability.map(value => Math.max(value, Math.log(floor)));
  const rows = Array.from({ length: size }, () => Array(size).fill(0));
  for (let i = 0; i < size; i++) {
    const qi = Math.exp(logQ[i]);
    for (let j = 0; j < size; j++) {
      if (matrix[i][j] === 0) continue;
      const scaled = matrix[i][j] * qi;
      rows[i][j] = Number.isFinite(scaled) ? scaled : 0;
    }
  }
  return rows;
}

// 以消退为条件的期望总后裔 (I - M~)^-1。条件化过程严格次临界，
// 因而对从触发可达的所有通道均有限；不可达通道为 0。
export function totalProgeny(conditioned) {
  return blockInverseExpectation(conditioned);
}
