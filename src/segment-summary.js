import { keyString, compareKey } from './event-key.js';
import { coalescenceMatrix } from './root-coalescence.js';

// 片段约化（Schur 消元），在保留节点上精确维持三组量：
//   parents[].direct  —— 两个保留事件间的直接触发概率（核验答案针对它）；
//   parents[].routed  —— 经至少一个被消去事件连接的父选择概率；
//   coalesce[target]  —— 本节点的父链与保留节点 target 同根的有效概率，
//                        包含两条链在被消去节点处汇合的路径，单纯改接父边会丢失它；
//   root.{background,external} —— 父链被各类背景根吸收的概率。
// 消元顺序（切片方式）不改变这些量在保留节点上的取值。
//
// exitWeights[newIndex][type][source] 与 exitExternal[type][source] 给出窗口末端
// 尾迹的事件触发归属与不可观测来源归属，规模只依赖通道数与保留节点数。
export function summarizeSegment(model, graph, { exposed = [], groups = [], endTime = graph.state.time } = {}) {
  const n = graph.nodes.length;
  const size = model.size;
  if (!(Number.isFinite(endTime) && endTime >= graph.state.time)) {
    throw new RangeError('segment end must not precede the last event');
  }
  const startTime = graph.start.time;
  const exposedSet = new Set(exposed.map(key => keyString(key)));
  const membership = new Map();
  for (const [side, group] of groups.entries()) {
    const label = side === 0 ? 'A' : 'B';
    for (const key of group) {
      const id = keyString(key);
      if (membership.has(id) && membership.get(id) !== label) {
        throw new RangeError('the two event groups must be disjoint');
      }
      membership.set(id, label);
      exposedSet.add(id);
    }
  }
  const known = new Set(graph.nodes.map(node => keyString(node.key)));
  for (const id of exposedSet) {
    if (!known.has(id)) throw new RangeError('exposed event absent from the log');
  }

  const work = graph.nodes.map((node, index) => ({
    index,
    key: node.key,
    at: node.at,
    type: node.type,
    links: node.parents.map(link => ({
      index: link.index,
      direct: link.weight / node.rate,
      routed: 0,
    })),
    root: {
      background: node.background / node.rate,
      external: node.external / node.rate,
    },
    keep: exposedSet.has(keyString(node.key)),
  }));

  // 完整图上的同根合并概率是消元的不变量真值：消元后保留节点 j 与 t 的
  // 有效同根概率就是 meet[min][max]，与消去了哪些内部节点无关。
  const fullMeet = coalescenceMatrix(graph);

  // 末端尾迹归属桶。
  const buckets = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => []));
  let clock = startTime;
  const decayAll = to => {
    for (let type = 0; type < size; type++) {
      for (let source = 0; source < size; source++) {
        const factor = Math.exp(-model.beta[type][source] * (to - clock));
        for (const bucket of buckets[type][source]) bucket.value *= factor;
      }
    }
    clock = to;
  };

  for (let k = 0; k < n; k++) {
    const node = work[k];
    decayAll(node.at);
    for (let type = 0; type < size; type++) {
      if (model.alpha[type][node.type] > 0) {
        buckets[type][node.type].push({ owner: k, value: model.alpha[type][node.type] });
      }
    }

    if (node.keep) continue;
    const sinkLinks = node.links.map(link => ({ ...link }));
    const sinkRoot = { ...node.root };
    for (let j = k + 1; j < n; j++) {
      const incoming = work[j].links.find(link => link.index === k);
      if (!incoming) continue;
      const mass = incoming.direct + incoming.routed;
      work[j].links = work[j].links.filter(link => link.index !== k);
      for (const onward of sinkLinks) {
        const addRouted = mass * (onward.direct + onward.routed);
        const existing = work[j].links.find(link => link.index === onward.index);
        if (existing) existing.routed += addRouted;
        else work[j].links.push({ index: onward.index, direct: 0, routed: addRouted });
      }
      work[j].root.background += mass * sinkRoot.background;
      work[j].root.external += mass * sinkRoot.external;
    }
    for (let type = 0; type < size; type++) {
      for (let source = 0; source < size; source++) {
        const list = buckets[type][source];
        const remaining = [];
        for (const bucket of list) {
          if (bucket.owner !== k) {
            remaining.push(bucket);
            continue;
          }
          for (const link of sinkLinks) {
            remaining.push({ owner: link.index, value: bucket.value * (link.direct + link.routed) });
          }
          const absorb = sinkRoot.background + sinkRoot.external;
          if (absorb > 0) remaining.push({ owner: -1, value: bucket.value * absorb });
        }
        buckets[type][source] = remaining;
      }
    }
    work[k] = null;
  }
  decayAll(endTime);

  const survivors = work.filter(Boolean);
  survivors.sort((a, b) => compareKey(a.key, b.key));
  const oldToNew = new Map();
  survivors.forEach((node, newIndex) => oldToNew.set(node.index, newIndex));
  // 只有真正消去了内部事件时才需要 coalesce 边际；全保留时父边本身就是
  // 互斥的原始类别分布，可直接支撑精确的集合划分 DP。
  const eliminatedAny = survivors.length < n;
  const reduced = {
    nodes: survivors.map(node => {
      const parents = node.links
        .map(link => ({
          index: oldToNew.get(link.index),
          direct: link.direct,
          routed: link.routed,
          probability: link.direct + link.routed,
        }))
        .filter(link => link.probability > 0)
        .sort((a, b) => a.index - b.index);
      const total = parents.reduce((sum, link) => sum + link.probability, 0) +
        node.root.background + node.root.external;
      if (Math.abs(total - 1) > 1e-9) throw new Error('reduced structure lost probability mass');
      const frozen = {
        key: Object.freeze({ ...node.key }),
        at: node.at,
        type: node.type,
        rate: graph.nodes[node.index].rate,
        parents: Object.freeze(parents),
        root: Object.freeze({ ...node.root }),
      };
      if (eliminatedAny) {
        // 从完整图合并矩阵投影：保留节点与任一更早保留节点的有效同根概率。
        const coalesce = new Map();
        const newIndex = oldToNew.get(node.index);
        survivors.forEach((other, otherNew) => {
          if (otherNew >= newIndex) return;
          const a = other.index;
          const b = node.index;
          const probability = a < b ? fullMeet[a][b] : fullMeet[b][a];
          if (probability > 0) coalesce.set(otherNew, probability);
        });
        frozen.coalesce = Object.freeze(coalesce);
      }
      return Object.freeze(frozen);
    }),
  };

  const exitWeights = survivors.map(() =>
    Array.from({ length: size }, () => new Array(size).fill(0)));
  const exitExternal = Array.from({ length: size }, () => new Array(size).fill(0));
  for (let type = 0; type < size; type++) {
    for (let source = 0; source < size; source++) {
      exitExternal[type][source] = graph.start.tails[type][source] *
        Math.exp(-model.beta[type][source] * (endTime - startTime));
      for (const bucket of buckets[type][source]) {
        if (bucket.owner === -1) {
          exitExternal[type][source] += bucket.value;
        } else {
          exitWeights[oldToNew.get(bucket.owner)][type][source] += bucket.value;
        }
      }
      const reference = graph.state.tails[type][source] *
        Math.exp(-model.beta[type][source] * (endTime - graph.state.time));
      const reconstructed = exitExternal[type][source] +
        exitWeights.reduce((sum, matrix) => sum + matrix[type][source], 0);
      if (Math.abs(reconstructed - reference) >
        1e-9 * Math.max(1, reference)) {
        throw new Error('exit tail decomposition does not match replayed state');
      }
    }
  }

  // 局部同根期望：至少一端为内部事件的配对在本节点完整计算并消费掉。
  const retainedIndex = new Set(survivors.map(node => node.index));
  const meet = coalescenceMatrix(graph);
  let localSum = 0;
  const localPairs = [];
  const indexOf = key => graph.nodes.findIndex(node => keyString(node.key) === keyString(key));
  const listA = (groups[0] ?? []).map(indexOf);
  const listB = (groups[1] ?? []).map(indexOf);
  for (const i of listA) {
    for (const j of listB) {
      const bothRetained = retainedIndex.has(i) && retainedIndex.has(j);
      if (bothRetained) continue;
      const probability = i < j ? meet[i][j] : meet[j][i];
      localSum += probability;
      localPairs.push(Object.freeze({
        a: { ...graph.nodes[i].key },
        b: { ...graph.nodes[j].key },
        probability,
      }));
    }
  }

  const endTails = graph.state.tails.map((row, type) =>
    row.map((value, source) => value * Math.exp(-model.beta[type][source] * (endTime - graph.state.time))));

  return Object.freeze({
    startTime,
    startTails: graph.start.tails.map(row => row.slice()),
    endTime,
    endTails,
    reduced,
    membership: Object.freeze(new Map(membership)),
    groupKeys: Object.freeze({
      A: Object.freeze((groups[0] ?? []).map(key => keyString(key))),
      B: Object.freeze((groups[1] ?? []).map(key => keyString(key))),
    }),
    exitWeights: Object.freeze(exitWeights.map(matrix =>
      Object.freeze(matrix.map(row => Object.freeze(row.slice()))))),
    exitExternal: Object.freeze(exitExternal.map(row => Object.freeze(row.slice()))),
    localSum,
    localPairs: Object.freeze(localPairs),
    countedPairs: Object.freeze(new Set(localPairs.map(pair =>
      [keyString(pair.a), keyString(pair.b)].sort().join('~')))),
  });
}
