import { keyString, compareKey } from './event-key.js';
import { rootCountDistribution } from './root-moments.js';
import { reducedCoalescence, pairProbability } from './root-coalescence.js';

// 核验控制器。
// 每项核验只回答“较早事件是否直接触发较晚事件”，对应约化结构中一条边的
// direct 分量（routed 分量永远不可能由直接核验确认为真）。
// 答复按贝叶斯规则条件化：
//   是 —— 较晚事件的父固定为较早事件，其余选择质量清零；
//   否 —— 仅删除该 direct 分量，其余选择重新归一化。
// 与已收到答复矛盾的新答复会被拒绝。

function cloneReduced(reduced) {
  return {
    nodes: reduced.nodes.map(node => ({
      key: { ...node.key },
      at: node.at,
      type: node.type,
      rate: node.rate,
      root: { ...node.root },
      parents: node.parents.map(link => ({ ...link })),
    })),
  };
}

function normalizeNode(node) {
  const total = node.parents.reduce((sum, link) => sum + link.probability, 0) +
    node.root.background + node.root.external;
  if (!(total > 0)) throw new RangeError('answer leaves no feasible parent choice');
  const scale = value => value / total;
  for (const link of node.parents) {
    link.direct = scale(link.direct);
    link.routed = scale(link.routed);
    link.probability = scale(link.probability);
  }
  node.root.background = scale(node.root.background);
  node.root.external = scale(node.root.external);
}

function findEdge(reduced, earlierKey, laterKey) {
  if (compareKey(earlierKey, laterKey) >= 0) {
    throw new RangeError('a verification pair must order the earlier event first');
  }
  const lookup = new Map(reduced.nodes.map((node, index) => [keyString(node.key), index]));
  const earlier = lookup.get(keyString(earlierKey));
  const later = lookup.get(keyString(laterKey));
  if (earlier === undefined || later === undefined) {
    throw new RangeError('candidate event absent from the reduced structure');
  }
  const node = reduced.nodes[later];
  const link = node.parents.find(candidate => candidate.index === earlier);
  return { earlier, later, node, link };
}

// 该候选对在当前信念下的“是”概率，以及是否还可核验。
export function candidateStatus(reduced, candidate) {
  const { link, node } = findEdge(reduced, candidate.earlier, candidate.later);
  if (!link || link.direct <= 0) {
    return { feasible: false, yesProbability: 0, cost: candidate.cost };
  }
  const total = node.parents.reduce((sum, x) => sum + x.probability, 0) +
    node.root.background + node.root.external;
  return {
    feasible: true,
    yesProbability: link.direct / total,
    cost: candidate.cost,
  };
}

function applyAnswer(reduced, candidate, answer) {
  const next = cloneReduced(reduced);
  const { link, node } = findEdge(next, candidate.earlier, candidate.later);
  if (!link || link.direct <= 0) {
    if (answer) throw new RangeError('positive answer contradicts earlier responses');
    return { reduced: next, changed: false };
  }
  if (answer) {
    const direct = link.direct;
    node.parents = [{ index: link.index, direct: 1, routed: 0, probability: 1 }];
    node.root.background = 0;
    node.root.external = 0;
    return { reduced: next, changed: direct < 1 - 1e-12, yesProbability: direct };
  }
  link.direct = 0;
  link.probability = link.routed;
  if (link.probability === 0) node.parents = node.parents.filter(x => x !== link);
  normalizeNode(node);
  return { reduced: next, changed: true, yesProbability: candidateStatus(next, candidate).yesProbability };
}

function moments(reduced, membership) {
  return rootCountDistribution(reduced, membership);
}

// 精确策略：在剩余候选上做 Bellman 动态规划。
// V(budget, answers) = min(停止: Var[N|answers], 核验: E[V(...)])。
// 状态数随候选数指数增长，仅适合少量候选（题目约定候选数固定且很少）。
function exactPlan(reduced, membership, candidates, answers, budget, memo) {
  const key = budget + '|' + candidates.map((candidate, i) =>
    `${i}:${answers[i] === undefined ? '?' : answers[i]}`).join(',');
  const cached = memo.get(key);
  if (cached) return cached;
  const current = moments(reduced, membership);
  const stop = { action: 'stop', expectedMSE: current.variance, mean: current.mean };
  let best = stop;
  candidates.forEach((candidate, i) => {
    if (answers[i] !== undefined || candidate.cost > budget) return;
    const status = candidateStatus(reduced, candidate);
    if (!status.feasible) return;
    const branchYes = applyAnswer(reduced, candidate, true);
    const branchNo = applyAnswer(reduced, candidate, false);
    const p = status.yesProbability;
    const planYes = exactPlan(branchYes.reduced, membership, candidates,
      answers.with(i, true), budget - candidate.cost, memo);
    const planNo = exactPlan(branchNo.reduced, membership, candidates,
      answers.with(i, false), budget - candidate.cost, memo);
    const expectedMSE = p * planYes.expectedMSE + (1 - p) * planNo.expectedMSE;
    if (expectedMSE < best.expectedMSE - 1e-15) {
      best = { action: 'verify', candidate, expectedMSE, yesProbability: p, planYes, planNo };
    }
  });
  memo.set(key, best);
  return best;
}

// 贪心后备：单步前瞻，选期望后验方差最小的候选。
function greedyPlan(reduced, membership, candidates, answers, budget) {
  const current = moments(reduced, membership);
  let best = { action: 'stop', expectedMSE: current.variance, mean: current.mean };
  candidates.forEach((candidate, i) => {
    if (answers[i] !== undefined || candidate.cost > budget) return;
    const status = candidateStatus(reduced, candidate);
    if (!status.feasible) return;
    const p = status.yesProbability;
    const varianceYes = moments(applyAnswer(reduced, candidate, true).reduced, membership).variance;
    const varianceNo = moments(applyAnswer(reduced, candidate, false).reduced, membership).variance;
    const expectedMSE = p * varianceYes + (1 - p) * varianceNo;
    if (expectedMSE < best.expectedMSE - 1e-15) {
      best = { action: 'verify', candidate, expectedMSE, yesProbability: p };
    }
  });
  return best;
}

export function verifier(reduced, membership, candidates, budget, { exact = true, maxStates = 20000 } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new RangeError('at least one candidate pair is required');
  }
  const normalizedCandidates = candidates.map(candidate => {
    if (!(Number.isFinite(candidate.cost) && candidate.cost >= 0)) {
      throw new RangeError('invalid verification cost');
    }
    findEdge(reduced, candidate.earlier, candidate.later);
    return Object.freeze({
      earlier: Object.freeze({ ...candidate.earlier }),
      later: Object.freeze({ ...candidate.later }),
      cost: candidate.cost,
    });
  });
  let belief = cloneReduced(reduced);
  const answers = new Array(normalizedCandidates.length).fill(undefined);
  let remaining = budget;
  const memo = new Map();

  const estimate = () => {
    const result = moments(belief, new Map(membership));
    return Object.freeze({
      estimate: result.mean,
      variance: result.variance,
      distribution: result.distribution,
      truncated: result.truncated,
    });
  };

  const advise = () => {
    const plan = exact
      ? exactPlan(belief, new Map(membership), normalizedCandidates, answers, remaining, memo)
      : greedyPlan(belief, new Map(membership), normalizedCandidates, answers, remaining);
    if (plan.action === 'stop') {
      return Object.freeze({ action: 'stop', expectedMSE: plan.expectedMSE, remainingBudget: remaining });
    }
    const index = normalizedCandidates.findIndex(candidate =>
      keyString(candidate.earlier) === keyString(plan.candidate.earlier) &&
      keyString(candidate.later) === keyString(plan.candidate.later));
    return Object.freeze({
      action: 'verify',
      candidate: normalizedCandidates[index],
      candidateIndex: index,
      yesProbability: plan.yesProbability,
      expectedMSE: plan.expectedMSE,
      remainingBudget: remaining,
    });
  };

  // 回报核验结果（answer 为布尔值），返回更新后的查询与建议入口。
  const report = (candidateIndex, answer) => {
    if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= normalizedCandidates.length) {
      throw new RangeError('unknown candidate index');
    }
    const candidate = normalizedCandidates[candidateIndex];
    if (answers[candidateIndex] !== undefined) {
      if (answers[candidateIndex] !== Boolean(answer)) throw new RangeError('contradictory answer');
      return api();
    }
    const before = candidateStatus(belief, candidate);
    const result = applyAnswer(belief, candidate, Boolean(answer));
    if (candidate.cost > remaining) throw new RangeError('verification exceeds remaining budget');
    belief = result.reduced;
    answers[candidateIndex] = Boolean(answer);
    remaining -= candidate.cost;
    memo.clear();
    return api(before.yesProbability);
  };

  const api = (lastYesProbability) => Object.freeze({
    estimate: estimate(),
    advice: advise(),
    answers: Object.freeze(answers.slice()),
    remainingBudget: remaining,
    lastYesProbability,
    report,
    // 返回当前信念的深拷贝，调用方可检查 direct/routed 分量而不污染内部状态。
    belief: () => cloneReduced(belief),
    pairProbability: (keyA, keyB) => pairProbability(belief, keyA, keyB),
  });

  return api();
}

export { reducedCoalescence as beliefCoalescence };
