// 跨站通道归并的等价模型与运行时。
//
// 归并后只剩 k = 组数 个通道（每组一个），这是“只允许同组合并”约束下
// 通道数最少的等价模型。同一对归并通道 (g, h) 之间的核是全部原有序对
// (i∈G_g, j∈G_h) 的指数作用之和，因此可以保留快慢不同的衰减分量：
//
//   K'[g][h](t) = Σ_{i∈G_g, j∈G_h} alpha[i][j] * exp(-beta[i][j] t)
//
// 归并状态 tails[g][h][c] 与该分量一一对齐；组强度为
//   lambda'_g(t) = base'[g] + Σ_h Σ_c tails[g][h][c]
// 它恒等于原模型按同样分组观察到的组强度 Σ_{i∈G_g} lambda_i(t)。
//
// 到达若只带新编号（粗分类），按归并核的全部分量跳变；若逐条日志仍保留
// 原通道来源（source/fineType/originalType），则只路由到对应原有序对
// 分量，与原模型逐事件严格同构。
import { time } from './time.js';
import { channel } from './channel.js';
import { windowEnd } from './window.js';
import { decayArea } from './area.js';
import { normalizeGroups } from './groups.js';

const MERGED_KIND = 'merged';

function finiteNumber(x) {
  return typeof x === 'number' && Number.isFinite(x);
}

// 由原模型与分组构造独立可运行的归并模型。
export function buildMergedModel(model, groups) {
  if (!model || !Array.isArray(model.base) || !Array.isArray(model.alpha) || !Array.isArray(model.beta)) {
    throw new RangeError('invalid source model');
  }
  const fineSize = model.size;
  const grouping = normalizeGroups(groups, fineSize);
  const k = grouping.count;

  const base = grouping.members.map(member =>
    member.reduce((sum, i) => sum + model.base[i], 0));
  if (!base.every(x => finiteNumber(x) && x > 0)) {
    throw new RangeError('merged background rate must be strictly positive');
  }

  const alpha = [];
  const beta = [];
  const components = [];
  for (let target = 0; target < k; target += 1) {
    alpha.push([]);
    beta.push([]);
    components.push([]);
    for (let source = 0; source < k; source += 1) {
      const rowAlpha = [];
      const rowBeta = [];
      const rowComponents = [];
      for (const i of grouping.members[target]) {
        for (const j of grouping.members[source]) {
          const a = model.alpha[i][j];
          const b = model.beta[i][j];
          if (!finiteNumber(a) || a < 0 || a > 1e8) throw new RangeError('invalid merged amplitude');
          if (!finiteNumber(b) || b <= 0 || b > 1e8) throw new RangeError('invalid merged decay rate');
          rowAlpha.push(a);
          rowBeta.push(b);
          rowComponents.push(Object.freeze({ target: i, source: j }));
        }
      }
      alpha[target].push(Object.freeze(rowAlpha));
      beta[target].push(Object.freeze(rowBeta));
      components[target].push(Object.freeze(rowComponents));
    }
    alpha[target] = Object.freeze(alpha[target]);
    beta[target] = Object.freeze(beta[target]);
    components[target] = Object.freeze(components[target]);
  }

  const kernels = alpha.map((row, g) => row.map((amplitudes, h) =>
    amplitudes.map((a, c) => Object.freeze({
      target: components[g][h][c].target,
      source: components[g][h][c].source,
      alpha: a,
      beta: beta[g][h][c],
    }))));

  const merged = {
    kind: MERGED_KIND,
    version: 1,
    size: k,
    fineSize,
    groups: grouping.members,
    of: grouping.of,
    mapping: grouping.of,
    base: Object.freeze(base),
    alpha: Object.freeze(alpha),
    beta: Object.freeze(beta),
    components: Object.freeze(components),
    kernels: Object.freeze(kernels.map(row => Object.freeze(row))),
  };
  merged.key = JSON.stringify({
    merge: true,
    fineSize,
    groups: merged.groups.map(row => Array.from(row)),
    base: merged.base.slice(),
    alpha: merged.alpha.map(row => row.map(comps => comps.slice())),
    beta: merged.beta.map(row => row.map(comps => comps.slice())),
  });
  return Object.freeze(merged);
}

export const mergeModel = buildMergedModel;
export const createMergedModel = buildMergedModel;
export const mergeChannels = buildMergedModel;
export const mergeChannelModel = buildMergedModel;
export const minimumEquivalentModel = buildMergedModel;

// 归并方案：记录最少数目证明与分量路由。
export function planChannelMerge(model, groups, options = {}) {
  const mergedModel = buildMergedModel(model, groups);
  const grouping = normalizeGroups(groups, model.size);
  const componentTotal = mergedModel.alpha.reduce((sum, row) =>
    sum + row.reduce((acc, comps) => acc + comps.length, 0), 0);
  return Object.freeze({
    kind: 'channel-merge-plan',
    model,
    mergedModel,
    targetModel: mergedModel,
    groups: mergedModel.groups,
    of: mergedModel.of,
    mapping: mergedModel.of,
    kernels: mergedModel.kernels,
    fineChannels: model.size,
    channels: mergedModel.size,
    mergedChannels: mergedModel.size,
    minimum: mergedModel.size === grouping.count,
    reduction: model.size - mergedModel.size,
    componentTotal,
    allowCrossGroup: false,
    options: Object.freeze({ ...options }),
  });
}

export const mergePlan = planChannelMerge;
export const channelMergePlan = planChannelMerge;

// 归并模型的空历史状态（新编号从 0 开始）。
export function mergedInitial(mergedModel, start) {
  return {
    time: time(start),
    modelKey: mergedModel.key,
    kind: MERGED_KIND,
    size: mergedModel.size,
    tails: mergedModel.alpha.map(row => row.map(comps => comps.map(() => 0))),
  };
}

export function requireMergedState(mergedModel, state) {
  if (!state || state.kind !== MERGED_KIND || state.modelKey !== mergedModel.key ||
      state.size !== mergedModel.size || !Array.isArray(state.tails) ||
      state.tails.length !== mergedModel.size) {
    throw new RangeError('incompatible merged state');
  }
  time(state.time);
  for (let g = 0; g < mergedModel.size; g += 1) {
    if (!Array.isArray(state.tails[g]) || state.tails[g].length !== mergedModel.size) {
      throw new RangeError('incompatible merged tail rows');
    }
    for (let h = 0; h < mergedModel.size; h += 1) {
      const values = state.tails[g][h];
      const expected = mergedModel.alpha[g][h].length;
      if (!Array.isArray(values) || values.length !== expected ||
          values.some(x => !finiteNumber(x) || x < 0)) {
        throw new RangeError('incompatible merged component tails');
      }
    }
  }
  return state;
}

// 把原模型在交接时刻的 n×n 尾迹矩阵原样重塑为归并分量库。
// 因为每个分量就是一个原有序对，重塑不损失任何历史信息。
export function reshapeFineState(mergedModel, fineState) {
  if (!fineState || !Array.isArray(fineState.tails) ||
      fineState.tails.length !== mergedModel.fineSize ||
      fineState.tails.some(row => !Array.isArray(row) || row.length !== mergedModel.fineSize ||
        row.some(x => !finiteNumber(x) || x < 0))) {
    throw new RangeError('incompatible fine state for migration');
  }
  time(fineState.time);
  const tails = mergedModel.groups.map(memberTarget =>
    mergedModel.groups.map(memberSource => {
      const values = [];
      for (const i of memberTarget) {
        for (const j of memberSource) values.push(fineState.tails[i][j]);
      }
      return values;
    }));
  return {
    time: fineState.time,
    modelKey: mergedModel.key,
    kind: MERGED_KIND,
    size: mergedModel.size,
    tails,
  };
}

export const migrateState = reshapeFineState;
export const toMergedState = reshapeFineState;

export function mergedIntensity(mergedModel, state) {
  requireMergedState(mergedModel, state);
  return state.tails.map((row, g) =>
    row.reduce((sum, components) => sum + components.reduce((acc, x) => acc + x, 0), mergedModel.base[g]));
}

export function mergedDecay(mergedModel, state, to) {
  requireMergedState(mergedModel, state);
  const duration = windowEnd(state.time, to);
  return {
    ...state,
    time: to,
    tails: state.tails.map((row, g) => row.map((components, h) =>
      components.map((x, c) => x * Math.exp(-mergedModel.beta[g][h][c] * duration)))),
  };
}

export function mergedCompensator(mergedModel, state, end) {
  requireMergedState(mergedModel, state);
  const duration = windowEnd(state.time, end);
  return mergedModel.base.map((background, g) =>
    background * duration + state.tails[g].reduce((sum, components, h) =>
      sum + components.reduce((acc, x, c) =>
        acc + x * decayArea(mergedModel.beta[g][h][c], duration), 0), 0));
}

function resolvedSource(raw, mergedModel, group) {
  const detail = raw.detail;
  const detailSource = Number.isSafeInteger(detail) ? detail
    : (detail && Number.isSafeInteger(detail.type) ? detail.type : undefined);
  const candidate = raw.source ?? raw.fineType ?? raw.originalType ?? raw.subtype ??
    raw.oldType ?? raw.fineChannel ?? raw.originChannel ?? detailSource;
  if (candidate === undefined || candidate === null) return null;
  if (!Number.isSafeInteger(candidate) || candidate < 0 || candidate >= mergedModel.fineSize) {
    throw new RangeError('invalid resolved source channel in merged arrival');
  }
  if (mergedModel.of[candidate] !== group) {
    throw new RangeError('resolved source channel is not in the merged group');
  }
  return candidate;
}

// 应用一次归并到达的跳变。source 存在时按原通道精确路由。
export function mergedJump(mergedModel, state, type, source = null) {
  channel(type, mergedModel.size);
  const tails = state.tails.map(row => row.map(components => components.slice()));
  if (source === null || source === undefined) {
    for (let target = 0; target < mergedModel.size; target += 1) {
      const amplitudes = mergedModel.alpha[target][type];
      for (let c = 0; c < amplitudes.length; c += 1) {
        tails[target][type][c] += amplitudes[c];
      }
    }
    return { ...state, tails };
  }
  const fineSource = source;
  const sourceGroup = type;
  const sourceMembers = mergedModel.groups[sourceGroup];
  const sourcePosition = sourceMembers.indexOf(fineSource);
  const sourceWidth = sourceMembers.length;
  for (let target = 0; target < mergedModel.size; target += 1) {
    mergedModel.groups[target].forEach((fineTarget, targetPosition) => {
      const c = targetPosition * sourceWidth + sourcePosition;
      tails[target][sourceGroup][c] += mergedModel.alpha[target][sourceGroup][c];
    });
  }
  return { ...state, tails };
}

export function mergedObserve(mergedModel, state, raw) {
  const at = time(raw.at);
  const group = channel(raw.type, mergedModel.size);
  const source = resolvedSource(raw, mergedModel, group);
  const area = mergedCompensator(mergedModel, state, at);
  const before = mergedDecay(mergedModel, state, at);
  const rate = mergedIntensity(mergedModel, before)[group];
  const next = mergedJump(mergedModel, before, group, source);
  return { area, rate, before, state: next, group, source };
}

export function mergedHistory(mergedModel, state, events, end) {
  requireMergedState(mergedModel, state);
  windowEnd(state.time, end);
  let previous = null;
  for (const raw of events) {
    if (raw.at >= end || (previous !== null && raw.at <= previous)) {
      throw new RangeError('events must be strictly ordered in a half-open window');
    }
    state = mergedObserve(mergedModel, state, raw).state;
    previous = raw.at;
  }
  return mergedDecay(mergedModel, state, end);
}

// 自包含快照：原模型与原始日志释放后，仅凭该束仍可查询强度/静默概率。
export function serializeMergedBundle(mergedModel, state) {
  requireMergedState(mergedModel, state);
  return JSON.stringify({ format: 'excitation-weir-merged-bundle@1', model: mergedModel, state });
}

export function parseMergedBundle(text) {
  const bundle = typeof text === 'string' ? JSON.parse(text) : text;
  if (!bundle || bundle.format !== 'excitation-weir-merged-bundle@1' ||
      !bundle.model || bundle.model.kind !== MERGED_KIND || !bundle.state) {
    throw new RangeError('invalid merged bundle');
  }
  requireMergedState(bundle.model, bundle.state);
  return { model: bundle.model, state: bundle.state };
}

export const mergedBundle = { serialize: serializeMergedBundle, parse: parseMergedBundle };

// 归并模型的繁殖矩阵列和（每个归并源组 h）：
// columnTotals[h] = Σ_g Σ_c alpha[g][h][c] / beta[g][h][c]。
export function mergedStability(mergedModel) {
  if (!mergedModel || mergedModel.kind !== MERGED_KIND) throw new RangeError('invalid merged model');
  const columnTotals = mergedModel.base.map((_, source) =>
    mergedModel.alpha.reduce((sum, row, target) =>
      sum + row[source].reduce((acc, amplitude, c) =>
        acc + amplitude / mergedModel.beta[target][source][c], 0), 0));
  const maximum = Math.max(...columnTotals);
  return { columnTotals, maximum, certifiedSubcritical: maximum < 1 };
}
