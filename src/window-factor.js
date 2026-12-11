import { decayArea } from './area.js';
import { gaussLegendre } from './quadrature.js';
import { hashString } from './collection-plan.js';
import { seeded, draw } from './random.js';
import { selectChannel } from './categorical.js';

// Likelihood factors for aggregated collection observations.
//
// A window block contains exact event records for some channels (the fully
// observed path inside the window) and aggregate evidence for the remaining
// channels: either an exact window count (结案计数) or a threshold flag
// (限额回报).  The factor integrates the Hawkes path over the window:
//
//   F = Σ_{latent count vectors compatible with the evidence}
//       ∫ ordered latent event times  Π λ(event) · exp(-∫ Λ)
//
// The integral is evaluated by a deterministic nested Gauss-Legendre recursion
// over the "next event" decomposition; zero-count blocks and fixed-event
// chains are exact.  The same recursion accumulates the path-weighted final
// tail matrix, giving the deterministic posterior-mean continuation state.
// Very heavy count vectors fall back to a seeded Monte Carlo estimator.

const RULE_6 = gaussLegendre(6);
const RULE_8 = gaussLegendre(8);
const RULE_12 = gaussLegendre(12);
const RULE_16 = gaussLegendre(16);
const QUAD_MAX_DEPTH = 6;

function ratesOf(model, tails) {
  return tails.map((row, i) => row.reduce((sum, x) => sum + x, model.base[i]));
}

function decayTails(model, tails, dt) {
  if (dt === 0) return tails.map(row => row.slice());
  return tails.map((row, i) => row.map((x, j) => x * Math.exp(-model.beta[i][j] * dt)));
}

// ∫_t^u Λ(s) ds for a gap that starts with `tails` at t and has no jumps.
function gapExposure(model, tails, dt) {
  let total = 0;
  for (let i = 0; i < model.size; i++) {
    let row = model.base[i] * dt;
    for (let j = 0; j < model.size; j++) {
      row += tails[i][j] * decayArea(model.beta[i][j], dt);
    }
    total += row;
  }
  return total;
}

function jumpTails(model, tails, type) {
  return tails.map((row, i) => row.map((value, j) => (j === type ? value + model.alpha[i][j] : value)));
}

function zeroMatrix(size) {
  return Array.from({ length: size }, () => Array(size).fill(0));
}

function addScaled(dst, src, scale) {
  for (let i = 0; i < dst.length; i++) {
    const di = dst[i];
    const si = src[i];
    for (let j = 0; j < di.length; j++) di[j] += si[j] * scale;
  }
}

// Weight of the completion when no latent counts remain: process the remaining
// fixed events exactly and add the terminal silent survival.
function finishFixed(model, b, t, tails, fixed, k) {
  let weight = 1;
  let curT = t;
  let cur = tails;
  let idx = k;
  while (idx < fixed.length) {
    const ev = fixed[idx];
    const dt = ev.at - curT;
    weight *= Math.exp(-gapExposure(model, cur, dt));
    const before = decayTails(model, cur, dt);
    const rate = ratesOf(model, before)[ev.type];
    if (!(rate > 0)) return { weight: 0, moment: zeroMatrix(model.size) };
    weight *= rate;
    cur = jumpTails(model, before, ev.type);
    curT = ev.at;
    idx++;
  }
  const dt = b - curT;
  weight *= Math.exp(-gapExposure(model, cur, dt));
  const endTails = decayTails(model, cur, dt);
  const moment = endTails.map(row => row.map(x => x * weight));
  return { weight, moment };
}

// Recursive path integral for one exact latent-count vector `rem`.  Quadrature
// nodes are read inline to keep the deep recursion allocation-light.
function integrateVector(model, block, x0, rem) {
  const b = block.end;
  const fixed = block.exactEvents;
  const latent = block.latentChannels;
  const size = model.size;

  function recurse(t, tails, fixedIndex, remaining) {
    let remainingDepth = 0;
    for (const r of remaining) remainingDepth += r;
    if (remainingDepth === 0) {
      return finishFixed(model, b, t, tails, fixed, fixedIndex);
    }
    const rule = remainingDepth >= 4 ? RULE_6 : remainingDepth === 3 ? RULE_8 : remainingDepth === 2 ? RULE_12 : RULE_16;
    const nextFixedAt = fixedIndex < fixed.length ? fixed[fixedIndex].at : Infinity;
    const anchor = Math.min(nextFixedAt, b);
    const span = anchor - t;
    const half = span / 2;
    const mid = (anchor + t) / 2;
    let weight = 0;
    const moment = zeroMatrix(size);

    // Branch 1: the next event is a known exact record at its fixed time.
    if (fixedIndex < fixed.length && nextFixedAt <= b) {
      const ev = fixed[fixedIndex];
      const dt = ev.at - t;
      const survival = Math.exp(-gapExposure(model, tails, dt));
      const before = decayTails(model, tails, dt);
      const rate = ratesOf(model, before)[ev.type];
      const prefix = survival * rate;
      if (prefix > 0) {
        const after = jumpTails(model, before, ev.type);
        const child = recurse(ev.at, after, fixedIndex + 1, remaining);
        weight += prefix * child.weight;
        addScaled(moment, child.moment, prefix);
      }
    }

    // Branch 2: the next event is a latent arrival of one of the aggregate
    // channels, integrated over its possible time.
    for (let ci = 0; ci < latent.length; ci++) {
      if (remaining[ci] === 0) continue;
      const channel = latent[ci];
      const nextRemaining = remaining.slice();
      nextRemaining[ci] -= 1;
      for (let qn = 0; qn < rule.points; qn++) {
        const u = mid + half * rule.nodes[qn];
        const wq = half * rule.weights[qn];
        if (!(u > t && u <= anchor)) continue;
        const survival = Math.exp(-gapExposure(model, tails, u - t));
        const before = decayTails(model, tails, u - t);
        const rate = ratesOf(model, before)[channel];
        const prefix = survival * rate;
        if (!(prefix > 0) || !Number.isFinite(prefix)) continue;
        const after = jumpTails(model, before, channel);
        const child = recurse(u, after, fixedIndex, nextRemaining);
        const term = wq * prefix;
        weight += term * child.weight;
        addScaled(moment, child.moment, term);
      }
    }

    return { weight, moment };
  }

  return recurse(block.start, x0, 0, rem.slice());
}

function evidenceCountChoices(evidence, cap, tailSpan) {
  if (evidence.kind === 'count') {
    if (evidence.count > cap) return null; // caller switches to MC
    return [evidence.count];
  }
  if (evidence.kind === 'quota') {
    const L = evidence.limit;
    if (!Number.isSafeInteger(L) || L < 1) throw new RangeError('invalid quota limit');
    if (evidence.reached) {
      if (L > cap) return null;
      // The upper tail beyond L + tailSpan carries negligible mass for the
      // short collection windows used here; bounding it keeps the nested
      // integral tractable.  Options can widen the span or raise the cap.
      const top = Math.min(cap, L + tailSpan);
      return Array.from({ length: top - L + 1 }, (_, i) => L + i);
    }
    return Array.from({ length: L }, (_, i) => i);
  }
  throw new RangeError('unknown aggregate evidence');
}

function cartesianChoices(lists) {
  let vectors = [[]];
  for (const list of lists) {
    const next = [];
    for (const prefix of vectors) for (const value of list) next.push([...prefix, value]);
    vectors = next;
  }
  return vectors;
}

// Deterministic seeded Monte Carlo for a block, conditioning on the exact
// records of the fully observed channels and integrating only latent channels.
export function estimateBlockMC(model, state, block, options = {}) {
  const samples = options.samples ?? 20000;
  const seed = options.seed ?? hashString(`block|${model.key}|${block.start}|${block.end}|${block.latentChannels.join(',')}|${block.aggregate.map(e => `${e.channel}:${e.kind}:${e.count ?? e.limit}${e.reached ? 1 : 0}`).join(';')}`);
  const rng = seeded(seed);
  const b = block.end;
  const fixed = block.exactEvents;
  const latent = block.latentChannels;
  let hits = 0;
  const tailSum = zeroMatrix(model.size);
  const countSum = Array(latent.length).fill(0);

  for (let rep = 0; rep < samples; rep++) {
    let t = block.start;
    let tails = state.tails.map(row => row.slice());
    let fixedIndex = 0;
    const counts = Array(latent.length).fill(0);

    while (t < b) {
      const nextFixedAt = fixedIndex < fixed.length ? fixed[fixedIndex].at : Infinity;
      const anchor = Math.min(nextFixedAt, b);
      const envelope = latent.reduce((sum, ch) => sum + ratesOf(model, tails)[ch], 0);

      if (envelope <= 0) {
        // No latent hazard until a known fixed event injects excitation.
        if (fixedIndex < fixed.length && nextFixedAt <= b) {
          const ev = fixed[fixedIndex];
          tails = decayTails(model, tails, ev.at - t);
          tails = jumpTails(model, tails, ev.type);
          t = ev.at;
          fixedIndex++;
          continue;
        }
        tails = decayTails(model, tails, b - t);
        t = b;
        break;
      }

      const dt = -Math.log(draw(rng)) / envelope;
      const u = t + dt;
      if (u >= anchor) {
        tails = decayTails(model, tails, anchor - t);
        t = anchor;
        if (fixedIndex < fixed.length && nextFixedAt === anchor && anchor <= b) {
          const ev = fixed[fixedIndex];
          tails = jumpTails(model, tails, ev.type);
          fixedIndex++;
        }
        continue;
      }

      const before = decayTails(model, tails, u - t);
      const latentRates = latent.map(ch => ratesOf(model, before)[ch]);
      const latentTotal = latentRates.reduce((a, x) => a + x, 0);
      const threshold = envelope * draw(rng);
      if (threshold < latentTotal) {
        const local = selectChannel(latentRates, threshold);
        const ch = latent[local];
        counts[latent.indexOf(ch)]++;
        tails = jumpTails(model, before, ch);
      } else {
        tails = before;
      }
      t = u;
    }

    const endTails = decayTails(model, tails, b - t);
    addScaled(tailSum, endTails, 1);
    counts.forEach((n, i) => { countSum[i] += n; });

    let compatible = true;
    for (const ev of block.aggregate) {
      const li = latent.indexOf(ev.channel);
      const n = counts[li];
      if (ev.kind === 'count' && n !== ev.count) compatible = false;
      if (ev.kind === 'quota') {
        const reached = n >= ev.limit;
        if (reached !== ev.reached) compatible = false;
      }
    }
    if (compatible) hits++;
  }

  const probability = hits / samples;
  const stateAtEnd = {
    ...state,
    time: b,
    tails: tailSum.map(row => row.map(x => x / samples)),
  };
  return {
    method: 'monte-carlo',
    samples,
    probability,
    logFactor: probability > 0 ? Math.log(probability) : -Infinity,
    stateAtEnd,
    meanLatentCounts: countSum.map(x => x / samples),
  };
}

// Score one normalized window block.  `state` is the deterministic continuation
// state at block.start (its time must equal block.start).
export function scoreBlock(model, state, block, options = {}) {
  const cap = options.maxLatentEvents ?? 6;
  const tailSpan = options.tailSpan ?? 2;
  if (!block.aggregate.length) {
    throw new RangeError('scoreBlock requires aggregate evidence');
  }
  if (Math.abs(state.time - block.start) > 1e-9) {
    throw new RangeError('block start state time mismatch');
  }
  let lastAt = -Infinity;
  for (const ev of block.exactEvents ?? []) {
    if (!(ev.at >= block.start && ev.at < block.end) || ev.at <= lastAt) {
      throw new RangeError('block exact events must be ordered inside the window');
    }
    lastAt = ev.at;
  }

  const lists = block.latentChannels.map(ch =>
    evidenceCountChoices(block.aggregate.find(e => e.channel === ch), cap, tailSpan));
  if (lists.some(list => list === null)) {
    return estimateBlockMC(model, state, block, { samples: options.mcSamples ?? 20000, seed: options.seed });
  }
  const vectors = cartesianChoices(lists);
  const maxDepth = Math.max(...vectors.map(v => v.reduce((a, x) => a + x, 0)));
  if (maxDepth > QUAD_MAX_DEPTH) {
    return estimateBlockMC(model, state, block, { samples: options.mcSamples ?? 20000, seed: options.seed });
  }

  let probability = 0;
  const moment = zeroMatrix(model.size);
  const vectorWeights = [];
  for (const vector of vectors) {
    const result = integrateVector(model, block, state.tails.map(r => r.slice()), vector);
    probability += result.weight;
    addScaled(moment, result.moment, 1);
    vectorWeights.push({ counts: vector.slice(), weight: result.weight });
  }

  if (!(probability > 0)) {
    return {
      method: 'quadrature',
      probability: 0,
      logFactor: -Infinity,
      stateAtEnd: { ...state, time: block.end, tails: decayTails(model, state.tails, block.end - block.start) },
      vectors: vectorWeights,
    };
  }

  const tails = moment.map((row, i) => row.map((x, j) => x / probability));
  return {
    method: 'quadrature',
    probability,
    logFactor: Math.log(probability),
    stateAtEnd: { ...state, time: block.end, tails },
    vectors: vectorWeights,
  };
}

// Unconditional seeded Monte Carlo estimate of the per-channel count vector in
// [start, end) from a known state.  Used by tests and diagnostics.
export function estimateWindowCountsMC(model, state, end, samples = 40000, seed = 1234567) {
  const rng = seeded(seed);
  const counts = Array(model.size).fill(0);
  let hitZero = 0;
  for (let rep = 0; rep < samples; rep++) {
    let t = state.time;
    let tails = state.tails.map(row => row.slice());
    let any = false;
    while (t < end) {
      const upper = ratesOf(model, tails).reduce((a, x) => a + x, 0);
      if (upper <= 0) { tails = decayTails(model, tails, end - t); break; }
      const dt = -Math.log(draw(rng)) / upper;
      const at = t + dt;
      if (at >= end) { tails = decayTails(model, tails, end - t); break; }
      const before = decayTails(model, tails, at - t);
      const rates = ratesOf(model, before);
      const threshold = upper * draw(rng);
      if (threshold < rates.reduce((a, x) => a + x, 0)) {
        const type = selectChannel(rates, threshold);
        counts[type]++;
        any = true;
        tails = jumpTails(model, before, type);
      } else {
        tails = before;
      }
      t = at;
    }
    if (!any) hitZero++;
  }
  return { samples, counts: counts.map(c => c / samples), zeroProbability: hitZero / samples };
}
