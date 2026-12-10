import { time } from './time.js';

function endpoint(value) {
  time(value);
  return value;
}

function asInterval(raw) {
  if (Array.isArray(raw)) {
    if (raw.length !== 2) throw new RangeError('invalid interval');
    return [endpoint(raw[0]), endpoint(raw[1])];
  }
  if (raw && typeof raw === 'object' && Number.isFinite(raw.start) && Number.isFinite(raw.end)) {
    return [endpoint(raw.start), endpoint(raw.end)];
  }
  throw new RangeError('invalid interval');
}

export function normalizeIntervals(intervals) {
  if (!Array.isArray(intervals)) throw new RangeError('invalid interval list');
  const parsed = intervals.map(asInterval).map(([start, end]) => {
    if (end < start) throw new RangeError('decreasing interval');
    return [start, end];
  });
  parsed.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const merged = [];
  for (const interval of parsed) {
    const last = merged[merged.length - 1];
    if (last && interval[0] <= last[1]) {
      if (interval[1] > last[1]) last[1] = interval[1];
    } else {
      merged.push([interval[0], interval[1]]);
    }
  }
  return merged.map(([start, end]) => Object.freeze([start, end]));
}

export function intervalDuration(intervals) {
  return normalizeIntervals(intervals).reduce((sum, [start, end]) => sum + (end - start), 0);
}

export function clipIntervals(intervals, from, to) {
  time(from);
  time(to);
  if (to < from) throw new RangeError('decreasing clip window');
  const clipped = [];
  for (const [start, end] of normalizeIntervals(intervals)) {
    const left = Math.max(start, from);
    const right = Math.min(end, to);
    if (right > left) clipped.push([left, right]);
  }
  return normalizeIntervals(clipped);
}

export function intersectIntervals(a, b) {
  const left = normalizeIntervals(a);
  const right = normalizeIntervals(b);
  const result = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const [a0, a1] = left[i];
    const [b0, b1] = right[j];
    const start = Math.max(a0, b0);
    const end = Math.min(a1, b1);
    if (end > start) result.push([start, end]);
    if (a1 < b1) i++;
    else j++;
  }
  return normalizeIntervals(result);
}

export function containsTime(intervals, at) {
  time(at);
  return normalizeIntervals(intervals).some(([start, end]) => start <= at && at < end);
}

export function intervalBreakpoints(intervalSets) {
  const points = new Set();
  for (const intervals of intervalSets) {
    for (const [start, end] of normalizeIntervals(intervals)) {
      points.add(start);
      points.add(end);
    }
  }
  return [...points].sort((a, b) => a - b);
}
