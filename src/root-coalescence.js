// 把每个事件的父变量看成一次独立的马尔可夫转移：
// 沿父指针向更早的事件移动，直到落入背景根（或片段起点之前的外部根）。
// 两条独立采样的父链在被吸收前到达同一事件，即说明两个事件出自同一根。
import { keyString, sameKey } from './event-key.js';

function parentProbabilities(graph, node) {
  return node.parents.map(link => [link.index, link.weight / node.rate]);
}

// 根边际：每个事件回溯到背景根 / 起点外部根的概率。
export function rootMarginals(graph) {
  const background = [];
  const external = [];
  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i];
    let bg = node.background / node.rate;
    let ex = node.external / node.rate;
    for (const [parent, probability] of parentProbabilities(graph, node)) {
      bg += probability * background[parent];
      ex += probability * external[parent];
    }
    background.push(bg);
    external.push(ex);
  }
  return Object.freeze({ background, external });
}

// s[i][j]（i < j）：事件 i 与事件 j 共享同一个背景根的概率。
// 对 j 的父变量取条件：父为 i 则必同根；父为更早的 k 则化为 s[k][i]；
// 落入背景或外部根则不同根（外部根与本片段内的背景根不可重合）。
export function coalescenceMatrix(graph) {
  const n = graph.nodes.length;
  const meet = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let j = 1; j < n; j++) {
    const node = graph.nodes[j];
    for (const [parent, probability] of parentProbabilities(graph, node)) {
      for (let i = 0; i < j; i++) {
        if (parent === i) meet[i][j] += probability;
        else meet[i][j] += probability * (parent < i ? meet[parent][i] : meet[i][parent]);
      }
    }
  }
  return meet;
}

function indexByKey(graph) {
  const map = new Map();
  graph.nodes.forEach((node, index) => map.set(keyString(node.key), index));
  return map;
}

// 条件期望 E[N | 完整日志]：两组互不重叠事件之间同根配对的期望数。
// groupA、groupB 为事件标识数组（{at,type}），允许只引用日志的子集。
export function sharedRootExpectation(graph, groupA, groupB) {
  const lookup = indexByKey(graph);
  const indexOf = key => {
    const index = lookup.get(keyString(key));
    if (index === undefined) throw new RangeError('group event absent from the log');
    return index;
  };
  const indicesA = groupA.map(indexOf);
  const indicesB = groupB.map(indexOf);
  for (const a of indicesA) {
    if (indicesB.includes(a)) throw new RangeError('the two event groups must be disjoint');
  }
  const meet = coalescenceMatrix(graph);
  let value = 0;
  const pairs = [];
  for (const i of indicesA) {
    for (const j of indicesB) {
      const probability = i === j ? 0 : (i < j ? meet[i][j] : meet[j][i]);
      value += probability;
      pairs.push(Object.freeze({
        a: { ...graph.nodes[i].key },
        b: { ...graph.nodes[j].key },
        probability,
      }));
    }
  }
  return Object.freeze({ value, pairs, marginals: rootMarginals(graph) });
}

// 给定已消解的（约化）父结构时，单对事件共享同一背景根的概率。
// reduced.nodes 按时刻递增；若节点携带 coalesce 映射，则其中已包含经被消去
// 节点汇合的全部路径，直接读取即可；否则退回按父边的标准递推。
export function reducedCoalescence(reduced) {
  const n = reduced.nodes.length;
  const hasCoalesce = reduced.nodes.every(node => node.coalesce instanceof Map);
  const meet = Array.from({ length: n }, () => new Array(n).fill(0));
  if (hasCoalesce) {
    for (let j = 0; j < n; j++) {
      for (const [i, probability] of reduced.nodes[j].coalesce) {
        if (i < j) meet[i][j] = probability;
      }
    }
    return meet;
  }
  for (let j = 1; j < n; j++) {
    const node = reduced.nodes[j];
    for (const link of node.parents) {
      for (let i = 0; i < j; i++) {
        if (link.index === i) meet[i][j] += link.probability;
        else if (link.index < i) meet[i][j] += link.probability * meet[link.index][i];
        else meet[i][j] += link.probability * meet[i][link.index];
      }
    }
  }
  return meet;
}

export function pairProbability(reduced, keyA, keyB) {
  const lookup = new Map(reduced.nodes.map((node, index) => [keyString(node.key), index]));
  const i = lookup.get(keyString(keyA));
  const j = lookup.get(keyString(keyB));
  if (i === undefined || j === undefined) throw new RangeError('candidate event absent from the reduced structure');
  if (i === j) return 0;
  const meet = reducedCoalescence(reduced);
  return i < j ? meet[i][j] : meet[j][i];
}

export { sameKey };
