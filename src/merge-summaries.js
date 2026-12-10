import { keyString, compareKey } from './event-key.js';
import { reducedCoalescence } from './root-coalescence.js';

// 合并两个相邻片段的交接摘要，等价于在完整日志上做一次 Schur 消元。
// 后段节点的“外部根”概率按通道强度拆为：
//   前段保留事件上的跨段边（routed，直接触发不可能跨切片保留）
//   + 起点之前仍未观测的外部根。
// 通道内两者比例直接由前段 exitWeights 与 exitExternal 给出，
// 拆出的分量本就来自节点的归一化父分布，合并后质量仍为 1。
export function mergeSummaries(model, left, right) {
  if (left.endTime !== right.startTime) {
    throw new RangeError('summaries must be adjacent segments with matching handoff time');
  }
  const size = model.size;
  const front = left.reduced.nodes;
  const back = right.reduced.nodes;
  for (const node of back) {
    if (front.length && compareKey(front[front.length - 1].key, node.key) >= 0) {
      throw new RangeError('handoff events must remain time ordered');
    }
  }
  const offset = front.length;

  const nodes = front.map(node => ({
    key: { ...node.key },
    at: node.at,
    type: node.type,
    parents: node.parents.map(link => ({ ...link })),
    root: { ...node.root },
  }));

  for (const node of back) {
    const parents = node.parents.map(link => ({
      index: link.index + offset,
      direct: link.direct,
      routed: link.routed,
      probability: link.probability,
    }));
    let externalKept = 0;

    for (let source = 0; source < size; source++) {
      const factor = Math.exp(-model.beta[node.type][source] * (node.at - left.endTime));
      const eventMass = left.exitWeights.reduce(
        (sum, matrix) => sum + matrix[node.type][source], 0) * factor;
      const startMass = left.exitExternal[node.type][source] * factor;
      const channelMass = eventMass + startMass;
      if (channelMass === 0) continue;
      // 外部根概率按通道外部强度占比分配，通道内再按前段末端尾迹归属拆分。
      const channelProbability = node.root.external * channelMass /
        externalIntensityAt(model, left, node.at, node.type);
      for (let u = 0; u < left.exitWeights.length; u++) {
        const weight = channelProbability *
          (left.exitWeights[u][node.type][source] * factor) / channelMass;
        if (weight > 0) {
          parents.push({ index: u, direct: 0, routed: weight, probability: weight });
          externalKept += weight;
        }
      }
    }

    const rootExternal = node.root.external - externalKept;
    const total = parents.reduce((sum, link) => sum + link.probability, 0) +
      node.root.background + rootExternal;
    if (Math.abs(total - 1) > 1e-9) throw new Error('merged structure lost probability mass');
    nodes.push({
      key: { ...node.key },
      at: node.at,
      type: node.type,
      rate: node.rate,
      parents,
      root: { background: node.root.background, external: rootExternal },
    });
  }

  return finalizeMerged(nodes, left, right, model);
}

function externalIntensityAt(model, summary, at, type) {
  let total = 0;
  for (let source = 0; source < model.size; source++) {
    const factor = Math.exp(-model.beta[type][source] * (at - summary.endTime));
    total += (summary.exitExternal[type][source] +
      summary.exitWeights.reduce((sum, matrix) => sum + matrix[type][source], 0)) * factor;
  }
  return total;
}

function finalizeMerged(nodes, left, right, model) {
  const baseNodes = nodes.map(node => ({
    key: Object.freeze({ ...node.key }),
    at: node.at,
    type: node.type,
    rate: node.rate,
    parents: Object.freeze(node.parents
      .filter(link => link.probability > 0)
      .sort((a, b) => a.index - b.index)),
    root: Object.freeze({ ...node.root }),
  }));
  // 先在不含 coalesce 的结构上做标准父边递推，得到合并视图的完整合并概率，
  // 再回填为每个节点的 coalesce 映射（含跨段经被消去节点汇合的路径）。
  const meet = reducedCoalescence({ nodes: baseNodes });
  const reduced = {
    nodes: baseNodes.map((node, j) => {
      const coalesce = new Map();
      for (let i = 0; i < j; i++) {
        if (meet[i][j] > 0) coalesce.set(i, meet[i][j]);
      }
      return Object.freeze({ ...node, coalesce: Object.freeze(coalesce) });
    }),
  };

  const membership = new Map([...left.membership, ...right.membership]);
  const lookup = new Map(reduced.nodes.map((node, index) => [keyString(node.key), index]));

  // 配对计数：只计此前未在任一子摘要中消费过的 A-B 配对，
  // 因而无论合并树形状（切片方式、交接顺序）如何，每个配对恰好计数一次。
  const countedPairs = new Set([...(left.countedPairs ?? []), ...(right.countedPairs ?? [])]);
  let crossSum = 0;
  const crossPairs = [];
  const countPair = (idA, idB) => {
    const token = [idA, idB].sort().join('~');
    if (countedPairs.has(token)) return;
    countedPairs.add(token);
    accumulate(crossPairs, reduced, meet, lookup, idA, idB, value => { crossSum += value; });
  };
  for (const idA of left.groupKeys.A) {
    for (const idB of left.groupKeys.B) countPair(idA, idB);
  }
  for (const idA of right.groupKeys.A) {
    for (const idB of right.groupKeys.B) countPair(idA, idB);
  }
  for (const idA of left.groupKeys.A) {
    for (const idB of right.groupKeys.B) countPair(idA, idB);
  }
  for (const idA of right.groupKeys.A) {
    for (const idB of left.groupKeys.B) countPair(idA, idB);
  }

  // 合并末端尾迹分解（守恒构造）：
  // 以右段摘要的分解为基准（其权重和已等于 right.endTails），
  // 再把右段外部桶中“继承自左段整体”的部分，按左段末端桶的占比重新归属
  // 到左段保留节点；归属不出去的（左段外部桶）保留在外部。
  // 全程只做按比例重分配，不做减法，因而总和恒等于末端真实尾迹。
  const size = model.size;
  const leftIndex = new Map(left.reduced.nodes.map((node, u) => [keyString(node.key), u]));
  const exitWeights = reduced.nodes.map(() =>
    Array.from({ length: size }, () => new Array(size).fill(0)));
  const exitExternal = Array.from({ length: size }, () => new Array(size).fill(0));

  for (let type = 0; type < size; type++) {
    for (let source = 0; source < size; source++) {
      // 右段自身事件桶先落到合并保留节点。
      for (let u = 0; u < right.exitWeights.length; u++) {
        const mergedIndex = lookup.get(keyString(right.reduced.nodes[u].key));
        exitWeights[mergedIndex][type][source] += right.exitWeights[u][type][source];
      }
      // 右段外部桶总量。
      const rightExternal = right.exitExternal[type][source];
      // 其中来自右段起点前史（= 左段整体衰减）的部分。
      const inheritedDecayed = right.startTails[type][source] *
        Math.exp(-model.beta[type][source] * (right.endTime - right.startTime));
      const inheritedShare = rightExternal > 0 ? inheritedDecayed / rightExternal : 0;
      // 右段内部链吸收产生的纯外部部分。
      exitExternal[type][source] += rightExternal * (1 - inheritedShare);

      // 继承部分按左段末端（事件桶 / 外部桶）的占比归属。
      const inheritedPool = rightExternal * inheritedShare;
      const leftEndTotal = left.exitExternal[type][source] +
        left.exitWeights.reduce((sum, matrix) => sum + matrix[type][source], 0);
      if (leftEndTotal > 0) {
        const decayAcross = value =>
          value * Math.exp(-model.beta[type][source] * (right.endTime - left.endTime));
        for (const [id, u] of leftIndex) {
          const fraction = decayAcross(left.exitWeights[u][type][source]) /
            (leftEndTotal * Math.exp(-model.beta[type][source] * (right.endTime - left.endTime)));
          const mergedIndex = lookup.get(id);
          exitWeights[mergedIndex][type][source] += inheritedPool * fraction;
        }
        const externalFraction = decayAcross(left.exitExternal[type][source]) /
          (leftEndTotal * Math.exp(-model.beta[type][source] * (right.endTime - left.endTime)));
        exitExternal[type][source] += inheritedPool * externalFraction;
      } else {
        exitExternal[type][source] += inheritedPool;
      }

      const reconstructed = exitExternal[type][source] +
        exitWeights.reduce((sum, matrix) => sum + matrix[type][source], 0);
      const reference = right.endTails[type][source];
      if (Math.abs(reconstructed - reference) > 1e-9 * Math.max(1, reference)) {
        throw new Error('merged exit tail decomposition does not match handoff state');
      }
    }
  }

  return Object.freeze({
    startTime: left.startTime,
    startTails: left.startTails.map(row => row.slice()),
    endTime: right.endTime,
    endTails: right.endTails.map(row => row.slice()),
    reduced,
    membership,
    groupKeys: Object.freeze({
      A: Object.freeze([...left.groupKeys.A, ...right.groupKeys.A]),
      B: Object.freeze([...left.groupKeys.B, ...right.groupKeys.B]),
    }),
    exitWeights: Object.freeze(exitWeights.map(matrix =>
      Object.freeze(matrix.map(row => Object.freeze(row))))),
    exitExternal: Object.freeze(exitExternal.map(row => Object.freeze(row))),
    localSum: left.localSum + right.localSum + crossSum,
    localPairs: Object.freeze([...left.localPairs, ...right.localPairs, ...crossPairs]),
    countedPairs: Object.freeze(countedPairs),
  });
}

function accumulate(store, reduced, meet, lookup, idA, idB, add) {
  if (!lookup.has(idA) || !lookup.has(idB)) return;
  const i = lookup.get(idA);
  const j = lookup.get(idB);
  const probability = i < j ? meet[i][j] : meet[j][i];
  add(probability);
  store.push(Object.freeze({
    a: { ...reduced.nodes[i].key },
    b: { ...reduced.nodes[j].key },
    probability,
  }));
}
