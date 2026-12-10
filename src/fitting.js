// 多试验联合拟合：在次临界约束下求共同激励幅度的最大对数似然模型，
// 给出近优幅度范围，并能复核一组候选边幅度是否可由同一近优模型解释。
import { model } from './model.js';
import { maximize, logLikelihood, poolStats, projectFeasible, emptyStats } from './stats-math.js';
import { nearOptimalRanges } from './edge-profile.js';
import { windowStatus, collectWindowStats } from './trial-hub.js';

const windowStatusPublic = windowStatus;
const collectWindowStatsPublic = collectWindowStats;

// caps[j]：源通道 j 的次临界上限。
// constraint='mass'（默认，平均直接后代总数口径）：sum_i alpha[i][j]/beta[i][j] <= caps[j]。
// constraint='amplitude'（幅度列和口径）：sum_i alpha[i][j] <= caps[j]。
export function validateCaps(size, caps) {
  if (!Array.isArray(caps) || caps.length !== size ||
      !caps.every(c => Number.isFinite(c) && c >= 0)) {
    throw new RangeError('invalid subcritical caps');
  }
  return caps.slice();
}

// 构造约束权重矩阵；质量口径取 1/beta，幅度口径全 1。
export function constraintWeights(size, decays, constraint) {
  if (constraint === 'amplitude') return null;
  if (constraint !== 'mass') throw new RangeError('constraint must be mass or amplitude');
  return Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => 1 / decays[i][j]));
}

// 从多个试验枢纽收集一组窗口的统计。
// 返回 entries（已齐备窗口）与 incomplete（证据未齐的 {trialId, windowId, coveredUntil}）。
export function gatherEntries(hubs, windowIds) {
  const entries = [];
  const incomplete = [];
  for (const hub of hubs) {
    for (const windowId of windowIds) {
      const status = windowStatusPublic(hub, windowId);
      if (!status.complete) {
        incomplete.push({ trialId: hub.trialId, windowId, coveredUntil: status.coveredUntil });
        continue;
      }
      const stats = collectWindowStatsPublic(hub, windowId);
      entries.push({ trialId: hub.trialId, windowId, stats });
    }
  }
  return { entries, incomplete };
}

// 主拟合入口。entries 为已确认窗口统计（可来自不同试验/站点），需保证都已齐备。
export function fitSharedAmplitudes({
  base, decays, caps, entries, toleranceLL = 1e-6, constraint = 'mass', solverOptions = {},
}) {
  const size = base.length;
  const cap = validateCaps(size, caps);
  if (!entries.length) throw new RangeError('no confirmed windows to fit');
  const weights = constraintWeights(size, decays, constraint);
  const statsList = entries.map(e => e.stats);
  const optimum = maximize(base, statsList, cap, { ...solverOptions, constraintWeights: weights });
  const fitted = model(base, optimum.alpha, decays);
  const profile = nearOptimalRanges(base, statsList, cap, optimum, {
    ...solverOptions, toleranceLL, constraintWeights: weights,
  });
  return {
    model: fitted,
    alpha: optimum.alpha,
    constraint,
    constraintWeights: weights,
    optimalLogLikelihood: optimum.value,
    pooled: optimum.pooled,
    entries: entries.map(e => ({ trialId: e.trialId, windowId: e.windowId })),
    toleranceLL,
    nearOptimal: profile,
  };
}

// 计算源 j 在给定幅度矩阵与权重下的约束占用量。
function columnUsage(matrix, j, weights) {
  let sum = 0;
  for (let i = 0; i < matrix.length; i++) {
    const w = weights ? weights[i][j] : 1;
    sum += w * matrix[i][j];
  }
  return sum;
}

// 复核候选幅度矩阵：先查非负与次临界硬约束，再按证据状态给似然结论。
export function verifyAmplitudes({
  base, decays, caps, candidate, entries, optimalLogLikelihood, toleranceLL,
  evidenceComplete, constraint = 'mass',
}) {
  const size = base.length;
  const cap = validateCaps(size, caps);
  const weights = constraintWeights(size, decays, constraint);
  const matrix = candidate.map(row => row.slice());
  const hardViolations = [];
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      if (!(Number.isFinite(matrix[i][j]) && matrix[i][j] >= 0)) {
        hardViolations.push({ target: i, source: j, reason: 'negative-or-invalid' });
      }
    }
  }
  for (let j = 0; j < size; j++) {
    const usage = columnUsage(matrix, j, weights);
    if (usage > cap[j] + 1e-10) {
      hardViolations.push({
        target: null, source: j,
        reason: constraint === 'mass' ? 'offspring-mass-exceeds-cap' : 'column-sum-exceeds-cap',
        usage, cap: cap[j],
      });
    }
  }
  if (hardViolations.length) {
    return { verdict: 'rejected', reason: 'hard-constraint', hardViolations, evidenceComplete, constraint };
  }
  if (!evidenceComplete) {
    return { verdict: 'pending', reason: 'evidence-incomplete', hardViolations: [], evidenceComplete: false, constraint };
  }
  const statsList = entries.map(e => e.stats);
  const pooled = poolStats(size, statsList);
  const value = logLikelihood(base, matrix, pooled);
  const gap = optimalLogLikelihood - value;
  const accepted = gap <= toleranceLL + 1e-8;
  return {
    verdict: accepted ? 'accepted' : 'rejected',
    reason: accepted ? 'within-tolerance' : 'likelihood-gap',
    logLikelihood: value,
    optimalLogLikelihood,
    gap,
    toleranceLL,
    evidenceComplete: true,
    constraint,
  };
}

// 模型版本注册：每个版本冻结参数并记录启用时间，供下一窗按新版评分。
export function createModelRegistry(initialModel) {
  return {
    versions: [{ version: 1, model: initialModel, activatedAt: null }],
    active: initialModel,
  };
}

export function publishVersion(registry, model, activatedAt) {
  const version = registry.versions.length + 1;
  const entry = { version, model, activatedAt };
  registry.versions.push(entry);
  registry.active = model;
  return entry;
}

// 取某评分时刻应使用的已交付版本（activatedAt <= at 的最新版本）。
export function versionAt(registry, at) {
  let chosen = registry.versions[0];
  for (const entry of registry.versions) {
    if (entry.activatedAt !== null && entry.activatedAt <= at) chosen = entry;
  }
  return chosen;
}

export { projectFeasible, emptyStats };
