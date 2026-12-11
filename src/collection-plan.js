import { time } from './time.js';
import { channel } from './channel.js';

// Collection schedule and throttling policy for mixed (event + aggregate) logs.
//
// A collection plan is pure, JSON-serializable data:
//   windows:  ordered, non-overlapping half-open windows [start, end)
//   modes:    'event'  -> every arrival is reported individually unless the
//                         quota policy pauses that channel for one window
//             'count'  -> the channel only ever reports window totals
//   quotas:   default quota limit per channel (quota reports may also carry
//             their own limit)
//   initialThrottle: channels paused inside the first scheduled window
//
// Report receipt times (`at`) are exogenous schedule metadata: they decide what
// an operator knew at an as-of time, never the process likelihood.

export function positiveInteger(value, name = 'value') {
  if (!(Number.isSafeInteger(value) && value > 0)) throw new RangeError(`invalid ${name}`);
  return value;
}

export function normalizeWindow(raw, index) {
  let start;
  let end;
  let id;
  if (Array.isArray(raw)) {
    [start, end] = raw;
    id = raw[2] ?? `w${index}`;
  } else if (raw && typeof raw === 'object') {
    start = raw.start ?? raw.from ?? raw.begin;
    end = raw.end ?? raw.to ?? raw.finish;
    if (raw.length != null && start != null && end == null) end = start + raw.length;
    if (raw.duration != null && start != null && end == null) end = start + raw.duration;
    id = raw.id ?? raw.key ?? `w${index}`;
  } else {
    throw new RangeError('invalid collection window');
  }
  time(start);
  time(end);
  if (!(end > start)) throw new RangeError('collection window must have positive length');
  return Object.freeze({ id: String(id), start, end, key: `${start}|${end}` });
}

export function normalizePlan(model, input = {}) {
  const size = model.size;
  if (input == null || typeof input !== 'object') throw new RangeError('invalid collection plan');
  // Already normalized and JSON-safe (e.g. a restored handoff cursor plan).
  if (input.normalized === true && Array.isArray(input.windows) && Array.isArray(input.modes)) {
    return input;
  }

  let windows;
  if (Array.isArray(input.windows) && input.windows.length) {
    windows = input.windows.map((w, i) => normalizeWindow(w, i));
  } else if (input.windowLength != null) {
    const start = time(input.start ?? input.from);
    const end = time(input.end ?? input.to);
    const length = input.windowLength;
    if (!(Number.isFinite(length) && length > 0)) throw new RangeError('invalid window length');
    if (!(end > start)) throw new RangeError('plan end must follow start');
    const count = input.windowCount ?? Math.ceil((end - start) / length - 1e-12);
    windows = Array.from({ length: count }, (_, i) =>
      normalizeWindow({ start: start + i * length, end: Math.min(end, start + (i + 1) * length), id: `w${i}` }, i));
    windows = windows.filter(w => w.end > w.start);
  } else {
    windows = [];
  }

  for (let i = 1; i < windows.length; i++) {
    if (windows[i].start < windows[i - 1].end) {
      throw new RangeError('collection windows must be ordered and non-overlapping');
    }
  }

  const modes = Array(size).fill('event');
  const quotas = Array(size).fill(null);
  const initialThrottle = Array(size).fill(false);

  const channelConfigs = [];
  if (Array.isArray(input.channels)) channelConfigs.push(...input.channels);
  if (input.channelModes && typeof input.channelModes === 'object') {
    for (const [ch, mode] of Object.entries(input.channelModes)) {
      channelConfigs.push({ channel: Number(ch), mode });
    }
  }
  if (input.modes && typeof input.modes === 'object' && !Array.isArray(input.modes)) {
    for (const [ch, mode] of Object.entries(input.modes)) channelConfigs.push({ channel: Number(ch), mode });
  }
  for (const cfg of channelConfigs) {
    if (cfg == null) continue;
    const ch = channel(cfg.channel ?? cfg.type ?? cfg.index, size);
    const mode = cfg.mode ?? cfg.reporting ?? cfg.kind;
    if (mode != null && mode !== 'event' && mode !== 'count') {
      throw new RangeError(`invalid reporting mode for channel ${ch}`);
    }
    if (mode) modes[ch] = mode;
    const quota = cfg.quota ?? cfg.limit ?? cfg.threshold;
    if (quota != null) quotas[ch] = positiveInteger(quota, `quota for channel ${ch}`);
    if (cfg.initialThrottle === true || cfg.pausedAtStart === true) initialThrottle[ch] = true;
  }

  const quotaInputs = [];
  if (input.quota != null) quotaInputs.push(input.quota);
  if (Array.isArray(input.quotas)) quotaInputs.push(...input.quotas);
  for (const q of quotaInputs) {
    if (q == null) continue;
    if (typeof q === 'number') {
      // A bare quota vector is interpreted as quotas[channel] only via channels
      // config; a bare number is invalid without a channel.
      throw new RangeError('quota report policy needs a channel');
    }
    const ch = channel(q.channel ?? q.type ?? q.target, size);
    quotas[ch] = positiveInteger(q.limit ?? q.quota ?? q.threshold, `quota for channel ${ch}`);
  }

  return Object.freeze({
    normalized: true,
    windows: Object.freeze(windows),
    modes: Object.freeze(modes),
    quotas: Object.freeze(quotas),
    initialThrottle: Object.freeze(initialThrottle),
    windowLength: input.windowLength ?? null,
    extendWindows: input.extendWindows !== false,
  });
}

export function windowIndexAt(plan, at) {
  const ws = plan.windows;
  for (let i = 0; i < ws.length; i++) {
    if (at >= ws[i].start && at < ws[i].end) return i;
  }
  // Allow timestamps exactly on a boundary to belong to the new window.
  for (let i = 0; i < ws.length; i++) {
    if (at === ws[i].start) return i;
  }
  return -1;
}

export function extendSchedule(plan, to) {
  const windows = plan.windows.map(w => ({ ...w }));
  if (!windows.length) {
    if (plan.windowLength == null) throw new RangeError('plan has no windows to extend');
    return Object.freeze([...windows]);
  }
  let last = windows[windows.length - 1];
  if (to <= last.end) return Object.freeze(windows.map(w => Object.freeze(w)));
  const length = plan.windowLength ?? (last.end - last.start);
  let i = windows.length;
  while (last.end < to) {
    const start = last.end;
    const end = Math.min(to, start + length);
    const w = { id: `w${i}`, start, end, key: `${start}|${end}` };
    windows.push(w);
    last = w;
    i++;
  }
  return Object.freeze(windows.map(w => Object.freeze(w)));
}

// quotaIndex: Map key `${windowKey}|${channel}` -> { reached, limit, at }
// Returns whether per-event reporting for `ch` is paused inside window `wi`.
export function throttleForWindow(plan, quotaIndex, wi, ch) {
  if (plan.modes[ch] === 'count') return true;
  if (wi <= 0) return plan.initialThrottle[ch] === true;
  const prev = plan.windows[wi - 1];
  if (!prev) return plan.initialThrottle[ch] === true;
  const q = quotaIndex.get(`${prev.key}|${ch}`);
  if (!q) return false;
  return q.reached === true;
}

export function buildQuotaIndex(quotas) {
  const map = new Map();
  for (const q of quotas) {
    if (q && q.windowKey != null) map.set(`${q.windowKey}|${q.channel}`, q);
  }
  return map;
}

export function hashString(value) {
  let h = 2166136261 >>> 0;
  const s = String(value);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
