import { strongComponents } from './components.js';
import { spectralRadius } from './spectral-radius.js';

// 对非负矩阵 A 解 (I - A) X = I 的逐块向后替换，得到逐源 s 的整列 X[*][s]。
// 强连通分量按汇点在前（逆拓扑）弹出。对每个源 s 依次处理各分量：
// 汇点块先解，上游块再通过跨块边引用已解出的下游列。
// 谱半径 >= 1 的临界/超临界块使相关列发散；有限块若依赖发散列也随之发散，
// 其余通道的有限结果照常给出。
export function blockInverseExpectation(matrix) {
  const size = matrix.length;
  const components = strongComponents(matrix);
  const memberOf = Array(size).fill(-1);
  components.forEach((members, id) => members.forEach(i => { memberOf[i] = id; }));

  const values = Array.from({ length: size }, () => Array(size).fill(0));
  const divergentColumns = Array.from({ length: size }, () => Array(size).fill(false));
  const blockCache = components.map(members => ({
    members,
    radius: spectralRadius(members.map(i => members.map(j => matrix[i][j]))),
  }));

  for (let source = 0; source < size; source++) {
    const divergent = divergentColumns[source];
    // 源点在前（拓扑序）：处理分量 c 时，其上游分量（id 更大）的本列已就绪。
    // Tarjan 弹出为汇点在前，故逆序遍历；不可达分量整列保持 0。
    for (let c = components.length - 1; c >= 0; c--) {
      const members = components[c];
      const n = members.length;
      const block = members.map(i => members.map(j => matrix[i][j]));
      const blockDivergent = blockCache[c].radius >= 1 - 1e-10;

      if (blockDivergent) {
        // 本列在该块有非零来源时才发散：块自身含源，或某成员经边从已解出的上游列获得正输入。
        let reached = members.includes(source);
        if (!reached) {
          for (const i of members) {
            for (let j = 0; j < size; j++) {
              if (matrix[i][j] > 0 && (values[j][source] > 0 || divergent[j])) { reached = true; break; }
            }
            if (reached) break;
          }
        }
        if (reached) for (const i of members) { divergent[i] = true; values[i][source] = Infinity; }
        continue;
      }

      const rhs = Array(n).fill(0);
      let poisoned = false;
      let nonzero = false;
      for (let a = 0; a < n; a++) {
        const i = members[a];
        let external = i === source ? 1 : 0;
        for (let j = 0; j < size; j++) {
          if (memberOf[j] === c || matrix[i][j] === 0) continue;
          if (!Number.isFinite(values[j][source])) { poisoned = true; continue; }
          external += matrix[i][j] * values[j][source];
        }
        if (external !== 0) nonzero = true;
        rhs[a] = external;
      }

      if (poisoned) {
        for (const i of members) { divergent[i] = true; values[i][source] = Infinity; }
        continue;
      }
      if (!nonzero) continue; // 本列在该块无来源，保持 0

      const local = solveBlock(block, rhs);
      members.forEach((i, a) => { values[i][source] = local[a]; });
    }
  }

  return { values, divergent: divergentColumns };
}

// 解 (I - A) x = b，A 为非负次临界块；带部分主元的高斯消元。
function solveBlock(a, b) {
  const n = a.length;
  const matrix = a.map((row, i) => row.map((value, j) => (i === j ? 1 - value : -value)));
  const rhs = b.slice();
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(matrix[row][col]) > Math.abs(matrix[pivot][col])) pivot = row;
    }
    if (Math.abs(matrix[pivot][col]) < 1e-14) throw new RangeError('singular expectation block');
    [matrix[col], matrix[pivot]] = [matrix[pivot], matrix[col]];
    [rhs[col], rhs[pivot]] = [rhs[pivot], rhs[col]];
    for (let row = col + 1; row < n; row++) {
      const factor = matrix[row][col] / matrix[col][col];
      for (let k = col; k < n; k++) matrix[row][k] -= factor * matrix[col][k];
      rhs[row] -= factor * rhs[col];
    }
  }
  const x = Array(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = rhs[row];
    for (let k = row + 1; k < n; k++) sum -= matrix[row][k] * x[k];
    x[row] = sum / matrix[row][row];
  }
  return x;
}
