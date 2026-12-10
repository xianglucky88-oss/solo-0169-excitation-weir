import { decay } from './decay.js';
import { jump } from './jump.js';
import { requireState } from './state.js';
import { eventKey } from './event-key.js';

// 分支表示下，每个事件的父变量在给定完整日志时为独立的类别变量。
// 本模块重放整段日志，输出每个事件在
//   背景到达 / 起点前史（模型状态中的尾迹）/ 更早的观测事件
// 三者之间的非负后验权重，权重和等于该事件的条件强度。
export function parentGraph(model, state, events) {
  requireState(model, state);
  const start = state;
  let current = state;
  let previous = null;
  const nodes = [];
  for (const raw of events) {
    if (previous !== null && raw.at <= previous) throw new RangeError('tied or decreasing events');
    previous = raw.at;
    const key = eventKey(raw, model.size);
    const before = decay(model, current, key.at);
    const type = key.type;
    const parents = [];
    let triggered = 0;
    for (let i = 0; i < nodes.length; i++) {
      const source = nodes[i].key.type;
      const weight = model.alpha[type][source] *
        Math.exp(-model.beta[type][source] * (key.at - nodes[i].at));
      if (weight > 0) {
        parents.push({ index: i, weight });
        triggered += weight;
      }
    }
    // 起点状态携带的尾迹衰减到当前时刻，代表起点之前的未观测来源。
    let external = 0;
    for (let source = 0; source < model.size; source++) {
      external += start.tails[type][source] *
        Math.exp(-model.beta[type][source] * (key.at - start.time));
    }
    const background = model.base[type];
    const rate = background + external + triggered;
    if (!(rate > 0)) throw new RangeError('event with zero conditional intensity is incompatible with the model');
    nodes.push({ key, at: key.at, type, parents, background, external, rate });
    current = jump(model, before, type);
  }
  return Object.freeze({
    nodes: Object.freeze(nodes),
    state: Object.freeze(current),
    start: Object.freeze({ time: start.time, tails: start.tails.map(row => row.slice()) }),
  });
}

// 直接父概率：节点 j 的父恰好是节点 i 的后验概率。
export function directParentProbability(graph, childIndex, parentIndex) {
  const node = graph.nodes[childIndex];
  if (parentIndex >= childIndex) return 0;
  const link = node.parents.find(link => link.index === parentIndex);
  return link ? link.weight / node.rate : 0;
}
