import { initial } from './state.js';
import { observe } from './step.js';
import { decay } from './decay.js';
import { pendingOffspring } from './residual.js';
import { reportFromPending } from './prefix.js';

// 采集端站点：逐条记录留在本地，只导出汇总充分统计量。
// 每个站点持有自己负责的目标通道行的激励项（alpha/beta 原始幅度与衰减率）。
export function station({ id, model: stationModel, start = 0 }) {
  let state = initial(stationModel, start);
  let observedCounts = Array(stationModel.size).fill(0);
  let last = null;

  return Object.freeze({
    id,
    get time() { return state.time; },
    model: stationModel,

    // 记录留在采集端；仅推进本地状态与计数，不外流原始事件。
    record(event) {
      if (last !== null && event.at <= last) throw new RangeError('events must be strictly ordered');
      state = observe(stationModel, state, event).state;
      observedCounts[event.type]++;
      last = event.at;
      return event;
    },

    // 静默推进：站点确认 [last, cutoff] 内确实没有任何到达。
    confirmQuiet(cutoff) {
      state = decay(stationModel, state, cutoff);
      return state.time;
    },

    // 导出可与其他站点合并的充分统计量（残量与已观测计数）。
    snapshot(cutoff) {
      const end = cutoff === undefined ? state : decay(stationModel, state, cutoff);
      return Object.freeze({
        id,
        cutoff: end.time,
        modelKey: stationModel.key,
        pending: pendingOffspring(stationModel, end),
        observedCounts: observedCounts.slice(),
      });
    },
  });
}

// 汇总端：合并各站充分统计量。分站结果与集中持有全部证据的分析一致，
// 因为未决子代只依赖各源事件尾迹的积分质量，而该质量在站点间可加。
export function mergeSnapshots(stationModel, snapshots) {
  const size = stationModel.size;
  if (snapshots.length === 0) throw new RangeError('no station snapshots');
  const cutoff = snapshots[0].cutoff;
  const pending = Array(size).fill(0);
  const observedCounts = Array(size).fill(0);
  for (const snapshot of snapshots) {
    if (snapshot.modelKey !== stationModel.key) throw new RangeError('snapshot model mismatch');
    if (snapshot.cutoff !== cutoff) throw new RangeError('snapshot cutoffs differ');
    if (snapshot.pending.length !== size || snapshot.observedCounts.length !== size) {
      throw new RangeError('invalid snapshot shape');
    }
    for (let i = 0; i < size; i++) {
      pending[i] += snapshot.pending[i];
      observedCounts[i] += snapshot.observedCounts[i];
    }
  }
  return Object.freeze({ cutoff, pending, observedCounts });
}

// 汇总端直接基于分站快照给出报告，证据与集中分析完全相同。
export function federatedReport(stationModel, snapshots, options = {}) {
  const merged = mergeSnapshots(stationModel, snapshots);
  return reportFromPending(stationModel, { ...merged, complete: options.complete !== false }, options);
}
