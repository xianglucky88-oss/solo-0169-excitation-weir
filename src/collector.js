// 站点采集器：逐条消费仅本站可见的原始记录，维护与待估幅度解耦的衰减尾迹，
// 产出可交接、可序列化的统计包。包内只有聚合量与边界状态，不含逐条原始记录，
// 因而试验交接后接管站与复核方无需、也无法重新取得原始记录即可继续精确评分。
import { time } from './time.js';
import { event as normalizeEvent } from './observation.js';
import { decayArea } from './area.js';
import { emptyStats } from './stats-math.js';

// betaOnly 仅保留已知衰减率矩阵；尾迹 tails[i][j] 表示源 j 在目标 i 通道留下的归一化激励。
export function createCollector({ size, decays, start, trialId, stationId, startTails = null }) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError('invalid channel count');
  if (!Array.isArray(decays) || decays.length !== size) throw new RangeError('invalid decays');
  for (const row of decays) {
    if (!Array.isArray(row) || row.length !== size || !row.every(b => Number.isFinite(b) && b >= 1e-8)) {
      throw new RangeError('invalid decay rate');
    }
  }
  const tails = startTails
    ? startTails.map(row => row.slice())
    : Array.from({ length: size }, () => Array(size).fill(0));
  if (tails.length !== size || tails.some(row => row.length !== size || row.some(x => !Number.isFinite(x) || x < 0))) {
    throw new RangeError('invalid handover tails');
  }
  return {
    size,
    decays: decays.map(row => row.slice()),
    trialId,
    stationId,
    start: time(start),
    time: time(start),
    tails,
    lastEventAt: null,
    eventCount: 0,
  };
}

function advance(collector, to) {
  const duration = to - collector.time;
  if (duration < 0) throw new RangeError('decreasing event time');
  const next = collector.tails.map((row, i) => row.map((x, j) => x * Math.exp(-collector.decays[i][j] * duration)));
  collector.tails = next;
  collector.time = to;
}

// 采集一条原始记录。windowState 携带各评分窗的统计累加器。
export function ingest(collector, baseRate, raw, windowState = null) {
  const { at, type } = normalizeEvent(raw, collector.size);
  if (collector.lastEventAt !== null && at <= collector.lastEventAt) {
    throw new RangeError('events must arrive in strictly increasing time order');
  }
  if (at < collector.start) throw new RangeError('event before segment start');

  // 先结算等待区间暴露，再读取事件前尾迹。
  if (windowState) chargeWaiting(collector, baseRate, windowState, at);
  advance(collector, at);
  const beforeTails = collector.tails.map(row => row.slice());

  if (windowState) {
    for (const window of windowState.windows) {
      if (at >= window.lower && at < window.upper) {
        // 事件落在通道 type，其强度用 tails[type][j]，故只保留源维度向量。
        window.stats.covariates.push({ type, tails: beforeTails[type].slice() });
        window.stats.counts[type]++;
        window.stats.events++;
      }
    }
  }

  // 跳变：源通道 type 在每个目标 i 的尾迹上加 1（幅度 alpha 留待拟合时乘上）。
  for (let i = 0; i < collector.size; i++) collector.tails[i][type] += 1;
  collector.lastEventAt = at;
  collector.eventCount++;
  return { at, type, tailsBefore: beforeTails };
}

// 结算 [collector.time, to) 的背景与尾迹暴露到所有覆盖该时段的窗口。
function chargeWaiting(collector, baseRate, windowState, to) {
  if (!windowState || !windowState.windows.length) return;
  const from = collector.time;
  const duration = to - from;
  if (duration <= 0) return;
  for (const window of windowState.windows) {
    const left = Math.max(from, window.lower);
    const right = Math.min(to, window.upper);
    if (right <= left) continue;
    const span = right - left;
    for (let i = 0; i < collector.size; i++) {
      window.stats.baseExposure[i] += baseRate[i] * span;
      for (let j = 0; j < collector.size; j++) {
        // 尾迹在 from 的值推进到 left，再积分 span 长度。
        const decayedToLeft = collector.tails[i][j] * Math.exp(-collector.decays[i][j] * (left - from));
        window.stats.tailExposure[i][j] += decayedToLeft * decayArea(collector.decays[i][j], span);
      }
    }
  }
}

// 结算静默收尾到 end，并推进采集器时钟与尾迹。
export function finish(collector, baseRate, windowState = null, end) {
  time(end);
  if (end < collector.time) throw new RangeError('end before current time');
  chargeWaiting(collector, baseRate, windowState, end);
  advance(collector, end);
}

// 创建评分窗累加器集合。windows 为 [{id, lower, upper}]。
export function createWindowState(size, windows) {
  return {
    windows: windows.map(w => {
      if (!(w.upper > w.lower)) throw new RangeError('invalid scoring window');
      return { id: w.id, lower: time(w.lower), upper: time(w.upper), stats: emptyStats(size) };
    }),
  };
}

// 生成段交接包：只含边界状态与各窗聚合统计，无逐条记录。
export function segmentPacket(collector, windowState = null, meta = {}) {
  return {
    trialId: collector.trialId,
    stationId: collector.stationId,
    start: collector.start,
    end: collector.time,
    eventCount: collector.eventCount,
    size: collector.size,
    // 交接给下一站的模型无关尾迹（归一化，未乘 alpha）。
    handoverTails: collector.tails.map(row => row.slice()),
    windows: windowState ? windowState.windows.map(w => ({
      id: w.id, lower: w.lower, upper: w.upper, stats: cloneStats(w.stats),
    })) : [],
    meta,
  };
}

function cloneStats(stats) {
  return {
    size: stats.size,
    events: stats.events,
    counts: stats.counts.slice(),
    covariates: stats.covariates.map(c => ({ type: c.type, tails: c.tails.slice() })),
    baseExposure: stats.baseExposure.slice(),
    tailExposure: stats.tailExposure.map(row => row.slice()),
  };
}

export { cloneStats };
