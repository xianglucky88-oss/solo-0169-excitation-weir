// 试验枢纽：汇聚同一试验各站点的段交接包。段包可能乱序到达（前段回执晚于后段），
// 枢纽按确认时间与时间区间维护覆盖链，判定每个评分窗证据是否齐备，并合并统计量。
import { emptyStats, mergeStats } from './stats-math.js';

export function createTrialHub({ trialId, size, start, baseRate, decays, windows }) {
  return {
    trialId, size, start, baseRate: baseRate.slice(),
    decays: decays.map(row => row.slice()),
    windows: windows.map(w => ({ ...w })),
    segments: [], // 已确认段，按 start 排序
  };
}

// 登记一个段交接包。重复段（同站点同区间）幂等忽略；冲突区间拒绝。
export function receiveSegment(hub, packet) {
  if (packet.trialId !== hub.trialId) throw new RangeError('trial id mismatch');
  if (packet.size !== undefined && packet.size !== hub.size) throw new RangeError('channel count mismatch');
  const segment = {
    stationId: packet.stationId,
    start: packet.start,
    end: packet.end,
    eventCount: packet.eventCount,
    handoverTails: packet.handoverTails.map(row => row.slice()),
    windows: packet.windows.map(w => ({
      id: w.id, lower: w.lower, upper: w.upper,
      stats: {
        size: w.stats.size,
        events: w.stats.events,
        counts: w.stats.counts.slice(),
        covariates: w.stats.covariates.map(c => ({ type: c.type, tails: c.tails.slice() })),
        baseExposure: w.stats.baseExposure.slice(),
        tailExposure: w.stats.tailExposure.map(row => row.slice()),
      },
    })),
    receivedAt: packet.receivedAt ?? packet.end,
  };
  for (const existing of hub.segments) {
    if (existing.stationId === segment.stationId && existing.start === segment.start && existing.end === segment.end) {
      return hub; // 幂等
    }
    const overlap = segment.start < existing.end && existing.start < segment.end;
    if (overlap) throw new RangeError('overlapping confirmed segments');
  }
  hub.segments.push(segment);
  hub.segments.sort((a, b) => a.start - b.start || a.end - b.end);
  return hub;
}

// 从试验起点连续无间隙覆盖到某时刻的确认链末端（找不到则返回 start 之前）。
export function confirmedContinuum(hub) {
  let cursor = hub.start;
  for (const segment of hub.segments) {
    if (segment.start <= cursor && segment.end >= cursor) cursor = Math.max(cursor, segment.end);
    else if (segment.start > cursor) break;
  }
  return cursor;
}

// 评分窗证据齐备当且仅当从试验起点到窗尾存在连续确认链
// （窗内强度依赖全部前史，故必须包含窗之前的所有记录）。
export function windowStatus(hub, windowId) {
  const window = hub.windows.find(w => w.id === windowId);
  if (!window) throw new RangeError('unknown window');
  const coveredUntil = confirmedContinuum(hub);
  return {
    id: windowId,
    lower: window.lower,
    upper: window.upper,
    complete: coveredUntil >= window.upper,
    coveredUntil,
  };
}

// 合并某个已齐备窗口的所有段统计。未齐备时返回 null 以区分“证据未齐”。
export function collectWindowStats(hub, windowId) {
  const status = windowStatus(hub, windowId);
  if (!status.complete) return null;
  const stats = emptyStats(hub.size);
  for (const segment of hub.segments) {
    if (segment.end <= status.lower || segment.start >= status.upper) continue;
    const part = segment.windows.find(w => w.id === windowId);
    if (!part) throw new RangeError('segment missing window stats');
    mergeStats(stats, part.stats);
  }
  return stats;
}

// 试验整体是否已确认到指定时刻。
export function isCompleteThrough(hub, time) {
  return confirmedContinuum(hub) >= time;
}
