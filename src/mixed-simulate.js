import { initial } from './state.js';
import { simulate } from './simulate.js';
import { seeded } from './random.js';
import { normalizePlan, buildQuotaIndex, throttleForWindow } from './collection-plan.js';

// Deterministic generator for a coherent mixed collection log.  It simulates
// the true multivariate Hawkes path first (so throttled arrivals still excite
// later events), then applies the exogenous collection policy:
//   * event-mode channels emit every arrival unless the previous window's
//     quota was reached, which pauses their per-event stream for one window;
//   * count-mode channels never emit events;
//   * every quota channel gets a window-tail threshold report;
//   * aggregate windows get closed counts whose receipt time follows a fixed
//     schedule (a delay independent of the realized arrivals).
export function simulateMixedLog(model, initialState = initial(model, 0), options = {}) {
  const start = options.start ?? initialState.time;
  const end = options.end ?? start + (options.horizon ?? 6);
  const windowLength = options.windowLength ?? 1;
  const channelConfigs = options.channels ?? model.base.map((_, ch) => ({ channel: ch, mode: 'event' }));
  const seed = options.seed ?? 20261211;

  const planInput = {
    start, end, windowLength,
    windows: options.windows,
    channels: channelConfigs,
    quota: options.quota,
    quotas: options.quotas,
    initialThrottle: options.initialThrottle,
    extendWindows: true,
  };
  const plan = normalizePlan(model, planInput);
  const windows = plan.windows.length ? plan.windows : normalizePlan(model, { start, end, windowLength }).windows;

  const rng = seeded(seed);
  const path = simulate(model, initialState, end, rng, {
    maxEvents: options.maxEvents ?? 100000,
    maxProposals: options.maxProposals ?? 1000000,
  });
  const truthEvents = path.events;

  const wiOf = t => {
    for (let i = 0; i < windows.length; i++) if (t >= windows[i].start && t < windows[i].end) return i;
    for (let i = 0; i < windows.length; i++) if (t === windows[i].start) return i;
    return -1;
  };

  const counts = windows.map(() => Array(model.size).fill(0));
  for (const ev of truthEvents) {
    const wi = wiOf(ev.at);
    if (wi >= 0) counts[wi][ev.type]++;
  }

  // Window-tail quota reports (the early low-bandwidth signal).
  const quotaReports = [];
  for (let wi = 0; wi < windows.length; wi++) {
    const w = windows[wi];
    for (let ch = 0; ch < model.size; ch++) {
      const limit = plan.quotas[ch];
      if (limit == null) continue;
      quotaReports.push({
        kind: 'quota', at: w.end, channel: ch,
        start: w.start, end: w.end, limit,
        reached: counts[wi][ch] >= limit,
      });
    }
  }
  const quotaIndex = buildQuotaIndex(quotaReports.map(q => ({
    windowKey: `${q.start}|${q.end}`, channel: q.channel, reached: q.reached, limit: q.limit, at: q.at,
  })));
  const throttleMatrix = windows.map((w, wi) =>
    Array.from({ length: model.size }, (_, ch) => throttleForWindow(plan, quotaIndex, wi, ch)));

  // Per-arrival records only where the collector is not paused.
  const events = [];
  for (const ev of truthEvents) {
    const wi = wiOf(ev.at);
    if (wi < 0) continue;
    const ch = ev.type;
    if (plan.modes[ch] === 'event' && !throttleMatrix[wi][ch]) {
      events.push({ at: ev.at, type: ch, receivedAt: ev.at });
    }
  }

  // Closed counts with schedule-determined (possibly late) receipt times.
  const countReports = [];
  const delayOf = options.countDelay ?? windowLength * 0.75;
  const receiptFor = (wi, w, ch) => {
    if (typeof options.countReceipt === 'function') return options.countReceipt(wi, w, ch);
    if (Array.isArray(options.countReceipt)) return options.countReceipt[wi] ?? w.end + delayOf;
    if (typeof delayOf === 'function') return w.end + delayOf(wi, w);
    return w.end + delayOf;
  };
  const countScope = options.countScope ?? 'aggregate';
  for (let wi = 0; wi < windows.length; wi++) {
    const w = windows[wi];
    for (let ch = 0; ch < model.size; ch++) {
      const aggregateHere = plan.modes[ch] === 'count' || throttleMatrix[wi][ch];
      if (countScope === 'aggregate' && !aggregateHere) continue;
      if (countScope === 'none') continue;
      countReports.push({
        kind: 'count',
        at: receiptFor(wi, w, ch),
        channel: ch, start: w.start, end: w.end,
        count: counts[wi][ch],
      });
    }
  }

  const log = {
    start, end,
    windows: windows.map(w => ({ id: w.id, start: w.start, end: w.end })),
    channels: channelConfigs.map(cfg => ({
      channel: cfg.channel,
      mode: cfg.mode ?? 'event',
      ...(cfg.quota != null ? { quota: cfg.quota } : {}),
      ...(cfg.initialThrottle === true ? { initialThrottle: true } : {}),
    })),
    events,
    quotaReports,
    countReports,
  };

  return {
    log,
    plan,
    truth: { events: truthEvents, windowCounts: counts, throttleMatrix, windows },
    seed,
  };
}
