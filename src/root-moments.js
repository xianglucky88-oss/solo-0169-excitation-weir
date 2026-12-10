import { keyString } from './event-key.js';
import { reducedCoalescence } from './root-coalescence.js';

// 同根配对计数 N 的后验分布与矩。
//
// 均值恒为精确值：N = Σ_{a∈A,b∈B} 1{同根}，由期望线性性，
// E[N] 就是各对精确同根概率（reduced 节点的 coalesce 字段，含经被消去
// 节点汇合的路径）之和，与切片/消元方式无关。
//
// 方差需要根归属的联合分布：
//   - 完整（未消元）结构上，集合划分 DP 沿互斥的父选择精确枚举根划分；
//   - 消元后的约化结构只保留边际 coalesce，此时给出泊松二项独立界
//     （Poisson-binomial 方差上界），并以 exact=false 标明；核验策略在
//     完整保留结构上运行时始终使用精确方差。

function partitionKey(blocks) {
  return blocks.map(block => block.slice().sort((a, b) => a - b).join(',')).sort().join('|');
}

function exactPartitionMoments(reduced, membership, maxStates) {
  const groupOf = index => membership.get(keyString(reduced.nodes[index].key));
  let states = new Map([['', { blocks: [], probability: 1, first: 0, second: 0 }]]);
  let truncated = false;

  for (let j = 0; j < reduced.nodes.length; j++) {
    const node = reduced.nodes[j];
    const group = groupOf(j);
    const next = new Map();
    const rootWeight = (node.root?.background ?? 0) + (node.root?.external ?? 0);
    const choices = [...(node.parents ?? []).map(link => [link.index, link.probability])];
    if (rootWeight > 0) choices.push([-1, rootWeight]);

    for (const state of states.values()) {
      for (const [target, choiceProbability] of choices) {
        const weight = state.probability * choiceProbability;
        const blocks = state.blocks.map(block => block.slice());
        let addedPairs = 0;
        if (target === -1) {
          blocks.push([j]);
        } else {
          const blockIndex = blocks.findIndex(block => block.includes(target));
          if (blockIndex === -1) throw new Error('inconsistent parent structure');
          if (group) {
            for (const member of blocks[blockIndex]) {
              if (groupOf(member) === (group === 'A' ? 'B' : 'A')) addedPairs++;
            }
          }
          blocks[blockIndex].push(j);
        }
        const first = state.first * choiceProbability + addedPairs * weight;
        const second = state.second * choiceProbability +
          (2 * state.first * addedPairs + addedPairs * addedPairs) * weight;
        const key = partitionKey(blocks);
        const prior = next.get(key);
        if (prior) {
          prior.probability += weight;
          prior.first += first;
          prior.second += second;
        } else {
          next.set(key, { blocks, probability: weight, first, second });
        }
      }
    }

    if (next.size > maxStates) {
      truncated = true;
      const kept = [...next.entries()].sort((a, b) => b[1].probability - a[1].probability).slice(0, maxStates);
      const mass = kept.reduce((sum, [, s]) => sum + s.probability, 0);
      states = new Map(kept.map(([key, s]) => [key, {
        ...s, probability: s.probability / mass, first: s.first / mass, second: s.second / mass,
      }]));
    } else {
      states = next;
    }
  }

  let mean = 0;
  let secondMoment = 0;
  let total = 0;
  const distribution = new Map();
  for (const state of states.values()) {
    mean += state.first;
    secondMoment += state.second;
    total += state.probability;
    const count = state.blocks.reduce((sum, block) => {
      let a = 0;
      let b = 0;
      for (const member of block) {
        const g = groupOf(member);
        if (g === 'A') a++;
        else if (g === 'B') b++;
      }
      return sum + a * b;
    }, 0);
    distribution.set(count, (distribution.get(count) ?? 0) + state.probability);
  }
  if (total > 0 && Math.abs(total - 1) > 1e-9) {
    mean /= total;
    secondMoment /= total;
  }
  return {
    mean,
    variance: Math.max(0, secondMoment - mean * mean),
    distribution: [...distribution.entries()].map(([count, probability]) => ({ count, probability }))
      .sort((a, b) => a.count - b.count),
    truncated,
  };
}

export function rootCountDistribution(reduced, membership, { maxStates = 20000, exact = true } = {}) {
  // 精确均值：各 A-B 对的 coalesce 边际概率之和。
  const meet = reducedCoalescence(reduced);
  const lookup = new Map(reduced.nodes.map((node, index) => [keyString(node.key), index]));
  const pairProbabilities = [];
  let mean = 0;
  for (const [idA, labelA] of membership) {
    if (labelA !== 'A') continue;
    for (const [idB, labelB] of membership) {
      if (labelB !== 'B') continue;
      const i = lookup.get(idA);
      const j = lookup.get(idB);
      const probability = i < j ? meet[i][j] : meet[j][i];
      pairProbabilities.push(probability);
      mean += probability;
    }
  }

  // 完整结构的节点不带 coalesce 映射，父选择是原始互斥类别分布，可精确划分 DP；
  // 约化结构携带 coalesce（含经被消去节点汇合的边际），只能给泊松二项方差界。
  const isFullStructure = reduced.nodes.every(node => !(node.coalesce instanceof Map));
  if (exact && isFullStructure) {
    const result = exactPartitionMoments(reduced, membership, maxStates);
    return Object.freeze({
      mean,
      variance: result.variance,
      distribution: Object.freeze(result.distribution.map(d => Object.freeze({ ...d }))),
      exact: true,
      truncated: result.truncated,
    });
  }

  // 约化结构：独立伯努利（泊松二项）方差，作为联合未知时的可用上界。
  const variance = pairProbabilities.reduce((sum, p) => sum + p * (1 - p), 0);
  return Object.freeze({
    mean,
    variance,
    distribution: null,
    exact: false,
    truncated: false,
  });
}
