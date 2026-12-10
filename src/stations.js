// 跨站通道归并的站点分工与交接迁移。
//
// 各站从空历史重放自己持有的互不重叠记录（原通道编号，逐条日志留在本站），
// 统一衰减到同一交接时刻 handover。霍克斯尾迹是各事件指数贡献的线性和，
// 因此把各站在交接时刻的 n×n 尾迹矩阵逐对相加，等价于集中重放整批输入；
// 再把合并后的原通道状态重塑为归并分量库，接管端即可用新编号在同一时刻
// 接着运行。换一种站点分工（按时间分段或按记录分片）结果一致。
import { history } from './history.js';
import { observe } from './step.js';
import { intensity } from './intensity.js';
import { initial } from './state.js';
import { planChannelMerge, reshapeFineState } from './merge.js';

function stationLog(model, start, records) {
  let state = initial(model, start);
  return records.map((raw, seq) => {
    const step = observe(model, state, raw);
    const rates = intensity(model, step.before);
    state = step.state;
    return {
      seq,
      at: raw.at,
      type: raw.type,
      intensityBefore: step.rate,
      totalBefore: rates.reduce((sum, x) => sum + x, 0),
    };
  });
}

// 单站：空历史重放本站记录到交接时刻，保留逐条日志。
export function runStation(station, input) {
  const { model, start, handover } = input;
  const records = Array.isArray(station.records) ? station.records : (station.events ?? []);
  if (!records.length) {
    return {
      id: station.id ?? 'station',
      records: [],
      log: [],
      state: history(model, initial(model, start), [], handover),
      handover,
    };
  }
  const state = history(model, initial(model, start), records, handover);
  const log = stationLog(model, start, records);
  return {
    id: station.id ?? 'station',
    records: records.map(event => ({ ...event })),
    log,
    state,
    handover,
  };
}

// 逐对相加各站在交接时刻的原通道尾迹（线性可加）。
export function combineStationStates(model, stationStates, handover) {
  const tails = model.alpha.map((row, i) => row.map((_, j) =>
    stationStates.reduce((sum, stationState) => sum + stationState.tails[i][j], 0)));
  return { time: handover, modelKey: model.key, tails };
}

function assertDisjointRecords(stations) {
  const ownedAt = new Map();
  for (const station of stations) {
    const records = station.records ?? station.events ?? [];
    for (const event of records) {
      const key = event.at;
      if (ownedAt.has(key)) {
        throw new RangeError(`records at ${key} overlap between stations ${ownedAt.get(key)} and ${station.id ?? 'station'}`);
      }
      ownedAt.set(key, station.id ?? 'station');
    }
  }
}

// 跨站归并接管：返回归并方案、交接时刻的归并状态与各站留存日志。
export function crossStationTakeover(input) {
  const { model, groups, start = 0, handover } = input;
  const stations = input.stations ?? [];
  if (!Array.isArray(stations) || stations.length === 0) {
    throw new RangeError('at least one station is required');
  }
  if (!(typeof handover === 'number' && Number.isFinite(handover))) {
    throw new RangeError('handover must be a finite timestamp');
  }
  assertDisjointRecords(stations);

  const plan = planChannelMerge(model, groups);
  const stationResults = stations.map(station => runStation(station, { model, start, handover }));
  const combinedFine = combineStationStates(model, stationResults.map(s => s.state), handover);
  const mergedState = reshapeFineState(plan.mergedModel, combinedFine);

  return Object.freeze({
    kind: 'cross-station-takeover',
    plan,
    model: plan.mergedModel,
    mergedModel: plan.mergedModel,
    groups: plan.groups,
    of: plan.of,
    start,
    handover,
    state: mergedState,
    mergedState,
    fineState: combinedFine,
    stations: Object.freeze(stationResults.map(s => Object.freeze({
      id: s.id, records: s.records, log: Object.freeze(s.log), state: s.state, handover: s.handover,
    }))),
  });
}

export const stationTakeover = crossStationTakeover;
export const mergeAcrossStations = crossStationTakeover;
export const deliverCrossStationMerge = crossStationTakeover;
export const deliverMerge = crossStationTakeover;

// 集中使用同一批输入的对照路径：单站持有全部记录。
export function centralizedTakeover(input) {
  const { model, groups, start = 0, handover, records } = input;
  return crossStationTakeover({
    model, groups, start, handover,
    stations: [{ id: 'central', records: records ?? input.events ?? [] }],
  });
}

export const centralTakeover = centralizedTakeover;

// 便捷路径：用原模型重放整段历史后直接迁移为交接时刻的归并状态。
export function mergeHistory(model, groups, start, events, end) {
  const plan = planChannelMerge(model, groups);
  const fineState = history(model, initial(model, start), events, end);
  return { plan, model: plan.mergedModel, state: reshapeFineState(plan.mergedModel, fineState) };
}

export const migrateHistory = mergeHistory;

// 把同一批记录按指定归属分配给各站，便于验证“换一种站点分工”。
export function partitionRecords(records, assignment) {
  const buckets = new Map();
  records.forEach((event, index) => {
    const stationId = typeof assignment === 'function' ? assignment(event, index) : assignment[index];
    if (stationId === undefined || stationId === null) {
      throw new RangeError('every record must be assigned to a station');
    }
    if (!buckets.has(stationId)) buckets.set(stationId, []);
    buckets.get(stationId).push(event);
  });
  return Array.from(buckets.entries()).map(([id, list]) => ({ id, records: list }));
}

// 比较两次接管结果的归并状态（浮点容差）。
export function sameTakeoverState(a, b, tolerance = 1e-10) {
  if (!a || !b || a.modelKey !== b.modelKey || a.size !== b.size) return false;
  for (let g = 0; g < a.size; g += 1) {
    for (let h = 0; h < a.size; h += 1) {
      const x = a.tails[g][h];
      const y = b.tails[g][h];
      if (x.length !== y.length) return false;
      for (let c = 0; c < x.length; c += 1) {
        if (Math.abs(x[c] - y[c]) > tolerance * Math.max(1, Math.abs(x[c]), Math.abs(y[c]))) return false;
      }
    }
  }
  return true;
}
