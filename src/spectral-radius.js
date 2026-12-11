import { strongComponents } from './components.js';

// 非负不可约块的 Perron 根，用幂迭代求谱半径。
function blockRadius(matrix, members) {
  const n = members.length;
  let vector = Array(n).fill(1 / n);
  let radius = 0;
  for (let step = 0; step < 20000; step++) {
    const next = Array(n).fill(0);
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) next[a] += matrix[members[a]][members[b]] * vector[b];
    }
    const nextRadius = next.reduce((sum, x) => sum + x, 0);
    if (nextRadius === 0) return 0;
    vector = next.map(x => x / nextRadius);
    if (Math.abs(nextRadius - radius) <= 1e-14 * Math.max(1, nextRadius)) return nextRadius;
    radius = nextRadius;
  }
  return radius;
}

// 非负矩阵的谱半径等于各对角强连通块 Perron 根的最大值。
export function spectralRadius(matrix) {
  const components = strongComponents(matrix);
  let radius = 0;
  for (const members of components) radius = Math.max(radius, blockRadius(matrix, members));
  return radius;
}

export { strongComponents };
