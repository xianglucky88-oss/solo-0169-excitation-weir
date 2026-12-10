// 接续评分：接管站无法重新取得逐条原始记录，但可凭交接包内的模型无关尾迹继续采集，
// 再用“实际交付的模型版本”对窗口评分。集中复核使用同一批确认记录与同一模型，结果必须一致。
import { model } from './model.js';
import { logLikelihood } from './stats-math.js';
import { createCollector, createWindowState, ingest, finish, segmentPacket } from './collector.js';

// 用交接包在接管站启动一个新采集器。
export function takeoverCollector(packet, { baseRate, decays, stationId, windows }) {
  const collector = createCollector({
    size: packet.handoverTails.length,
    decays,
    start: packet.end,
    trialId: packet.trialId,
    stationId,
    startTails: packet.handoverTails,
  });
  const windowState = createWindowState(collector.size, windows);
  return { collector, windowState, baseRate };
}

// 接管站逐条消费本段记录（每条仅一次），收尾后得到本段窗口统计包。
export function runTakeoverSegment(session, events, end) {
  const { collector, windowState, baseRate } = session;
  for (const raw of events) ingest(collector, baseRate, raw, windowState);
  finish(collector, baseRate, windowState, end);
  return segmentPacket(collector, windowState, { takeover: true });
}

// 用实际交付模型对一组已合并窗口统计评分。
export function scoreWithModel(deliveredModel, stats) {
  return logLikelihood(deliveredModel.base, deliveredModel.alpha, stats);
}

// 构造交付模型（已知背景与衰减 + 拟合幅度）。
export function deliveredModel(base, alpha, decays) {
  return model(base, alpha, decays);
}

// 对照接续评分与集中结果，返回是否一致（含数值容差）。
export function compareContinuation(localValue, centralizedValue, tolerance = 1e-9) {
  return {
    local: localValue,
    centralized: centralizedValue,
    absoluteDifference: Math.abs(localValue - centralizedValue),
    matches: Math.abs(localValue - centralizedValue) <= tolerance * Math.max(1, Math.abs(centralizedValue)),
  };
}
