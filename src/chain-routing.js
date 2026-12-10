// 约化父结构上的边际路由：从每个保留节点出发，父链最终命中
// 各保留祖先（被其触发）或被背景/外部根吸收的概率。
export function marginalRouting(reduced) {
  const n = reduced.nodes.length;
  const hit = Array.from({ length: n }, () => new Array(n).fill(0));
  const rootBackground = new Array(n).fill(0);
  const rootExternal = new Array(n).fill(0);
  for (let j = 0; j < n; j++) {
    const node = reduced.nodes[j];
    rootBackground[j] += node.root.background;
    rootExternal[j] += node.root.external;
    for (const link of node.parents) {
      const p = link.probability;
      for (let u = 0; u <= link.index; u++) hit[j][u] += p * hit[link.index][u];
      rootBackground[j] += p * rootBackground[link.index];
      rootExternal[j] += p * rootExternal[link.index];
    }
    hit[j][j] += 1;
  }
  return Object.freeze({ hit, rootBackground, rootExternal });
}
