// 强连通分量（Tarjan）。繁殖矩阵 M[i][j] 表示 j 型父代产生 i 型子代，
// 因此有向边 j -> i（源通道 -> 目标通道）。
// 弹出顺序为汇点在前，即逆拓扑序：处理块时其下游块已经就绪。
export function strongComponents(matrix) {
  const size = matrix.length;
  const index = Array(size).fill(-1);
  const low = Array(size).fill(0);
  const stack = [];
  const onStack = Array(size).fill(false);
  const components = [];
  let counter = 0;

  const visit = (v) => {
    index[v] = low[v] = counter++;
    stack.push(v);
    onStack[v] = true;
    for (let u = 0; u < size; u++) {
      if (matrix[u][v] <= 0) continue;
      if (index[u] === -1) {
        visit(u);
        low[v] = Math.min(low[v], low[u]);
      } else if (onStack[u]) {
        low[v] = Math.min(low[v], index[u]);
      }
    }
    if (low[v] === index[v]) {
      const members = [];
      let u;
      do {
        u = stack.pop();
        onStack[u] = false;
        members.push(u);
      } while (u !== v);
      components.push(Object.freeze(members));
    }
  };

  for (let v = 0; v < size; v++) if (index[v] === -1) visit(v);
  return Object.freeze(components);
}
