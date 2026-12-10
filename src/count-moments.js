import { requireState } from './state.js';
import { normalizeIntervals, containsTime } from './intervals.js';
import { integrateAffine } from './matrix-exp.js';
import { time } from './time.js';

function jumpVector(model, channel, p, q, flags) {
  const n = model.size;
  const aIndex = n * n;
  const bIndex = aIndex + 1;
  const vector = new Array(n * n + 2).fill(0);
  const k = flags.k;
  for (let i = 0; i < n; i++) vector[i * n + k] = model.alpha[i][k];
  if (k === channel) {
    vector[aIndex] = p;
    vector[bIndex] = q;
  }
  return vector;
}

function weightVector(model, k) {
  const n = model.size;
  const vector = new Array(n * n + 2).fill(0);
  for (let j = 0; j < n; j++) vector[k * n + j] = 1;
  return vector;
}

function buildSystem(model, channel, p, q) {
  const n = model.size;
  const qSize = n * n + 2;
  const pSize = qSize + qSize * qSize;
  const a = Array.from({ length: pSize }, () => new Array(pSize).fill(0));
  const c = new Array(pSize).fill(0);
  const aIndex = n * n;
  const bIndex = aIndex + 1;
  const drift = new Array(qSize).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) drift[i * n + j] = -model.beta[i][j];
  }

  const weights = model.base.map((_, k) => weightVector(model, k));
  const jumps = model.base.map((_, k) => jumpVector(model, channel, p, q, { k }));

  for (let r = 0; r < qSize; r++) a[r][r] += drift[r];

  for (let k = 0; k < n; k++) {
    const d = jumps[k];
    const w = weights[k];
    const mu = model.base[k];
    for (let r = 0; r < qSize; r++) {
      for (let u = 0; u < qSize; u++) a[r][u] += d[r] * w[u];
      c[r] += d[r] * mu;
    }
  }

  for (let r = 0; r < qSize; r++) {
    for (let s = 0; s < qSize; s++) {
      const row = qSize + r * qSize + s;
      a[row][row] += drift[r] + drift[s];
      for (let k = 0; k < n; k++) {
        const d = jumps[k];
        const w = weights[k];
        const mu = model.base[k];
        for (let u = 0; u < qSize; u++) {
          a[row][qSize + s * qSize + u] += d[r] * w[u];
          a[row][qSize + r * qSize + u] += d[s] * w[u];
          a[row][u] += mu * d[r] * (s === u ? 1 : 0) + mu * d[s] * (r === u ? 1 : 0)
            + d[r] * d[s] * w[u];
        }
        c[row] += mu * d[r] * d[s];
      }
    }
  }
  return { a, c, qSize, aIndex, bIndex };
}

function partitionSegments(origin, setA, setB) {
  const points = new Set([origin]);
  let end = origin;
  for (const intervals of [setA, setB]) {
    for (const [start, stop] of normalizeIntervals(intervals)) {
      if (start < origin) throw new RangeError('coverage precedes reference state');
      points.add(start);
      points.add(stop);
      if (stop > end) end = stop;
    }
  }
  if (end < origin) return [];
  const sorted = [...points].filter(x => x >= origin).sort((x, y) => x - y);
  const segments = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i];
    const stop = sorted[i + 1];
    if (stop > start) segments.push([start, stop]);
  }
  return segments;
}

// Exact first/second moment propagation for the counts of one channel over two
// interval unions. Returns raw means and the covariance under the model.
export function countMoments(model, state, channel, intervalsA, intervalsB) {
  requireState(model, state);
  if (!Number.isSafeInteger(channel) || channel < 0 || channel >= model.size) {
    throw new RangeError('unknown event channel');
  }
  const setA = normalizeIntervals(intervalsA);
  const setB = normalizeIntervals(intervalsB);
  const origin = time(state.time);
  const segments = partitionSegments(origin, setA, setB);

  const n = model.size;
  const qSize = n * n + 2;
  const aIndex = n * n;
  const bIndex = aIndex + 1;
  const mean = new Array(qSize).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) mean[i * n + j] = state.tails[i][j];
  }
  let y = [...mean];
  for (let r = 0; r < qSize; r++) {
    for (let s = 0; s < qSize; s++) y.push(mean[r] * mean[s]);
  }

  for (const [start, stop] of segments) {
    const p = containsTime(setA, start) ? 1 : 0;
    const q = containsTime(setB, start) ? 1 : 0;
    const { a, c } = buildSystem(model, channel, p, q);
    y = integrateAffine(y, a, c, stop - start);
  }

  const meanA = y[aIndex];
  const meanB = y[bIndex];
  const qAb = y[qSize + aIndex * qSize + bIndex];
  const qAa = y[qSize + aIndex * qSize + aIndex];
  const qBb = y[qSize + bIndex * qSize + bIndex];
  return {
    expectedA: meanA,
    expectedB: meanB,
    covariance: qAb - meanA * meanB,
    varianceA: qAa - meanA * meanA,
    varianceB: qBb - meanB * meanB,
  };
}

export function expectedCount(model, state, channel, intervals) {
  const moments = countMoments(model, state, channel, intervals, []);
  return moments.expectedA;
}
