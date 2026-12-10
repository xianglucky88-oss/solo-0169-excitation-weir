// 上线复核的双系统并跑驱动：
// 原系统用原通道重放交接前历史；接管端用归并模型与新编号，迁移同一状态。
// 交接后同一批到达同时送入两侧（逐条日志中的原通道来源用于接管端精确路由），
// 产出两侧的到达回执与窗口读数，并直接调用 reconcileReview 给出归因结论。
import { history } from './history.js';
import { observe } from './step.js';
import { decay } from './decay.js';
import { intensity } from './intensity.js';
import { compensator } from './compensator.js';
import { initial } from './state.js';
import { planChannelMerge, reshapeFineState, mergedDecay, mergedCompensator, mergedObserve } from './merge.js';
import { groupVector } from './groups.js';
import { reconcileReview } from './reconcile.js';

function fineGroupIntensity(model, state, groups) {
  return groupVector(intensity(model, state), { members: groups });
}

function windowReading(from, to, intensityVector, exposureVector) {
  const total = exposureVector.reduce((sum, x) => sum + x, 0);
  return { from, to, intensity: intensityVector, compensator: exposureVector, total, quiet: Math.exp(-total) };
}

// options: { model, groups, start=0, handover, preEvents=[], postEvents=[], end?, tolerance? }
export function runDualReview(options = {}) {
  const {
    model,
    groups,
    start = 0,
    handover,
    preEvents = [],
    postEvents = [],
    end = null,
    tolerance = 1e-9,
  } = options;
  if (typeof handover !== 'number' || !Number.isFinite(handover)) throw new RangeError('handover required');

  const plan = planChannelMerge(model, groups);
  const merged = plan.mergedModel;

  // 交接前：原系统空历史重放 -> 精确状态；接管端重塑为分量库。
  const originalAtHandover = history(model, initial(model, start), preEvents, handover);
  const takeoverAtHandover = reshapeFineState(merged, originalAtHandover);

  const handoverOriginalGroups = fineGroupIntensity(model, originalAtHandover, merged.groups);
  const handoverTakeoverGroups = intensity(merged, takeoverAtHandover);

  const originalReceipts = [];
  const takeoverReceipts = [];
  const originalWindows = [{
    from: handover, to: handover,
    intensity: handoverOriginalGroups.slice(),
    compensator: merged.base.map(() => 0),
    total: 0, quiet: 1, kind: 'handover',
  }];
  const takeoverWindows = [{
    from: handover, to: handover,
    intensity: handoverTakeoverGroups.slice(),
    compensator: merged.base.map(() => 0),
    total: 0, quiet: 1, kind: 'handover',
  }];

  let originalState = originalAtHandover;
  let takeoverState = takeoverAtHandover;
  let intervalStart = handover;
  let seq = 0;

  for (const event of postEvents) {
    const at = event.at;
    if (!(at > intervalStart)) throw new RangeError('post-handover arrivals must be strictly after the previous reading');
    const fineType = event.type;
    if (!Number.isSafeInteger(fineType) || fineType < 0 || fineType >= model.size) {
      throw new RangeError('post arrival must carry a valid original channel for dual review');
    }
    const mergedGroup = merged.of[fineType];

    // 窗口 [intervalStart, at) 的暴露与窗端（事件前）分组强度。
    const originalBeforeAt = decay(model, originalState, at);
    const takeoverBeforeAt = mergedDecay(merged, takeoverState, at);
    const originalGroupsAt = fineGroupIntensity(model, originalBeforeAt, merged.groups);
    const takeoverGroupsAt = intensity(merged, takeoverBeforeAt);
    originalWindows.push(windowReading(
      intervalStart, at, originalGroupsAt.slice(),
      groupVector(compensator(model, originalState, at), { members: merged.groups })));
    takeoverWindows.push(windowReading(
      intervalStart, at, takeoverGroupsAt.slice(),
      mergedCompensator(merged, takeoverState, at)));

    // 同一到达分别处理；接管端以新编号为通道、以原通道为精确路由来源。
    const originalStep = observe(model, originalState, { at, type: fineType });
    const takeoverStep = mergedObserve(merged, takeoverState, {
      at, type: mergedGroup, source: event.source ?? fineType,
    });

    // 该到达在各组造成的即时响应（跳变幅度按组汇总）。
    const originalResponse = merged.groups.map(member =>
      member.reduce((sum, i) => sum + model.alpha[i][fineType], 0));
    const takeoverResponse = merged.groups.map((member, g) => {
      const sourcePosition = merged.groups[mergedGroup].indexOf(fineType);
      const width = merged.groups[mergedGroup].length;
      return member.reduce((sum, _i, targetPosition) => {
        const c = targetPosition * width + sourcePosition;
        return sum + merged.alpha[g][mergedGroup][c];
      }, 0);
    });

    originalReceipts.push({
      seq, at,
      channel: fineType,
      group: mergedGroup,
      intensity: originalGroupsAt.slice(),
      rate: originalStep.rate,
      response: originalResponse,
    });
    takeoverReceipts.push({
      seq, at,
      channel: mergedGroup,
      originalChannel: fineType,
      intensity: takeoverGroupsAt.slice(),
      rate: takeoverStep.rate,
      response: takeoverResponse,
    });

    originalState = originalStep.state;
    takeoverState = takeoverStep.state;
    intervalStart = at;
    seq += 1;
  }

  if (end !== null && end > intervalStart) {
    originalWindows.push(windowReading(
      intervalStart, end, fineGroupIntensity(model, decay(model, originalState, end), merged.groups),
      groupVector(compensator(model, originalState, end), { members: merged.groups })));
    takeoverWindows.push(windowReading(
      intervalStart, end, intensity(merged, mergedDecay(merged, takeoverState, end)),
      mergedCompensator(merged, takeoverState, end)));
  }

  const review = reconcileReview({
    handover,
    tolerance,
    original: { receipts: originalReceipts, windows: originalWindows },
    takeover: { receipts: takeoverReceipts, windows: takeoverWindows },
  });

  return Object.freeze({
    plan,
    model: merged,
    handover,
    original: Object.freeze({
      receipts: Object.freeze(originalReceipts.map(r => Object.freeze(r))),
      windows: Object.freeze(originalWindows.map(w => Object.freeze(w))),
      state: originalState,
    }),
    takeover: Object.freeze({
      receipts: Object.freeze(takeoverReceipts.map(r => Object.freeze(r))),
      windows: Object.freeze(takeoverWindows.map(w => Object.freeze(w))),
      state: takeoverState,
    }),
    review,
  });
}

export const dualRunReview = runDualReview;
