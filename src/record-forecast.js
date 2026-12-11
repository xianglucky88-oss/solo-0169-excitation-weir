import { draw, seeded } from './random.js';
import { selectChannel } from './categorical.js';
import { quietProbability } from './survival.js';
import { extendSchedule, windowIndexAt, hashString } from './collection-plan.js';

function ratesOf(model, tails) {
  return tails.map((row, i) => row.reduce((sum, x) => sum + x, model.base[i]));
}
function decayTails(model, tails, dt) {
  if (dt === 0) return tails.map(row => row.slice());
  return tails.map((row, i) => row.map((x, j) => x * Math.exp(-model.beta[i][j] * dt)));
}
function jumpTails(model, tails, type) {
  return tails.map((row, i) => row.map((value, j) => (j === type ? value + model.alpha[i][j] : value)));
}

// Prediction of P(at least one *arrival record received* in [start, end)) from
// the information cursor at `asOf`.  The collector may pause per-event uploads
// for a channel in a window after a quota was reached in the previous window;
// those future quota outcomes are integrated by the deterministic policy
// simulator.  Exact analytic shortcuts cover pure-Poisson channels and the
// fully-observed all-channel case with a fixed mask.

function isPoisson(model) {
  return model.alpha.every(row => row.every(x => x === 0));
}

function resolveQuery(query = {}, cursor) {
  const asOf = query.asOf ?? query.at ?? query.when ?? cursor?.policy?.asOf ?? cursor?.time;
  const start = query.start ?? query.from ?? query.begin ?? asOf;
  const end = query.end ?? query.to ?? query.finish;
  if (!(Number.isFinite(asOf) && Number.isFinite(start) && Number.isFinite(end))) {
    throw new RangeError('forecast needs asOf/start/end timestamps');
  }
  if (end <= start) throw new RangeError('forecast interval must have positive length');
  if (start < asOf - 1e-12) throw new RangeError('forecast start precedes the information time');
  return { asOf, start, end };
}

// The record-emitting channel mask is constant and already known over the
// whole interval when the interval stays inside the window current at asOf
// and no future quota transition can change the mask.
function staticMaskContext(model, cursor, q, schedule) {
  const plan = cursor.plan;
  const wi0 = windowIndexAt({ windows: schedule }, q.asOf);
  if (wi0 < 0) return null;
  const current = schedule[wi0];
  if (q.start < current.start - 1e-12 || q.end > current.end + 1e-12) return null;
  if (q.start > cursor.time + 1e-12) return null; // state at start is not pinned
  const throttle = cursor.policy?.throttle;
  const active = [];
  for (let ch = 0; ch < model.size; ch++) {
    const paused = throttle ? throttle[ch] === true : plan?.modes?.[ch] === 'count';
    if (plan?.modes?.[ch] === 'event' && !paused) active.push(ch);
  }
  return { wi0, active, throttle };
}

function analyticProbability(model, cursor, q, mask) {
  const dt = q.end - q.start;
  if (isPoisson(model)) {
    // Independent Poisson channels with background rates; masking only removes
    // the record channel's own count process.
    const rate = mask.active.reduce((sum, ch) => sum + model.base[ch], 0);
    return 1 - Math.exp(-rate * dt);
  }
  if (mask.active.length === model.size && q.start === cursor.time) {
    // Every channel still emits records: this is the exact Hawkes survival.
    return 1 - quietProbability(model, cursor, q.end);
  }
  return null;
}

function runPolicyReplicate(model, cursor, q, schedule, initialThrottle, rng, budget = {}) {
  const maxEvents = budget.maxEventsPerReplicate ?? 20000;
  const { asOf, start: qStart, end: qEnd } = q;
  let t = asOf;
  let tails = cursor.tails.map(row => row.slice());
  let wi = windowIndexAt({ windows: schedule }, t);
  if (wi < 0) wi = 0;
  let throttle = initialThrottle.slice();
  let windowCounts = Array(model.size).fill(0);
  let recordHit = false;
  let arrivalHit = false;
  let eventCount = 0;

  const settleBoundary = (boundaryIndex) => {
    const w = schedule[boundaryIndex];
    if (!w) return;
    const next = boundaryIndex + 1;
    for (let ch = 0; ch < model.size; ch++) {
      const limit = cursor.plan?.quotas?.[ch] ?? null;
      if (limit != null && cursor.plan?.modes?.[ch] === 'event') {
        const reached = windowCounts[ch] >= limit;
        if (next < schedule.length) throttle[ch] = reached;
      }
    }
    if (next < schedule.length) windowCounts = Array(model.size).fill(0);
  };

  while (t < qEnd) {
    const window = schedule[wi];
    const boundary = window ? Math.min(window.end, qEnd) : qEnd;

    const ratesNow = ratesOf(model, tails);
    const upper = ratesNow.reduce((a, x) => a + x, 0);
    if (upper <= 0) {
      tails = decayTails(model, tails, boundary - t);
      t = boundary;
    } else {
      const dt = -Math.log(draw(rng)) / upper;
      const at = t + dt;
      if (at >= boundary) {
        tails = decayTails(model, tails, boundary - t);
        t = boundary;
      } else {
        const before = decayTails(model, tails, at - t);
        const rates = ratesOf(model, before);
        const rateTotal = rates.reduce((a, x) => a + x, 0);
        const threshold = upper * draw(rng);
        if (threshold < rateTotal) {
          const ch = selectChannel(rates, threshold);
          windowCounts[ch]++;
          if (qStart <= at && at < qEnd) {
            arrivalHit = true;
            if (cursor.plan?.modes?.[ch] === 'event' && !throttle[ch]) recordHit = true;
          }
          tails = jumpTails(model, before, ch);
          t = at;
          eventCount++;
          if (recordHit) return { recordHit: true, arrivalHit: true };
          if (eventCount >= maxEvents) return { recordHit, arrivalHit, budgetExhausted: true };
        } else {
          tails = before;
          t = at;
        }
      }
    }

    if (t >= (window ? window.end : qEnd) - 1e-12 && t < qEnd - 1e-12) {
      settleBoundary(wi);
      wi += 1;
      if (wi >= schedule.length) break;
      const nw = schedule[wi];
      if (nw && t < nw.start - 1e-12) t = nw.start;
    } else if (t >= qEnd - 1e-12) {
      break;
    }
  }
  return { recordHit, arrivalHit };
}

// Normalize calling conventions:
//   forecastArrivalRecord(model, cursor, { asOf, start, end }, options)
//   forecastArrivalRecord(model, state, end, options)          // [state.time, end)
//   forecastArrivalRecord(model, state, start, end, options)
export function forecastArrivalRecord(model, cursor, query = {}, options = {}) {
  if (!cursor || !Array.isArray(cursor.tails)) throw new RangeError('forecast requires a continuation cursor');
  let qInput = query;
  let opts = options;
  if (typeof query === 'number') {
    const fourth = arguments[3];
    if (typeof fourth === 'number') {
      qInput = { asOf: cursor.time, start: query, end: fourth };
      opts = arguments[4] || {};
    } else {
      qInput = { asOf: cursor.time, start: cursor.time, end: query };
      opts = fourth && typeof fourth === 'object' ? fourth : {};
    }
  }
  const q = resolveQuery(qInput, cursor);

  const defaultModes = Array(model.size).fill('event');
  const defaultQuotas = Array(model.size).fill(null);
  const plan = opts.plan ?? cursor.plan ?? { windows: [], modes: defaultModes, quotas: defaultQuotas };
  const suppliedSchedule = cursor.policy?.schedule?.length
    ? cursor.policy.schedule
    : (opts.schedule?.length ? opts.schedule : (plan.windows ?? []));
  const rawSchedule = suppliedSchedule.length
    ? suppliedSchedule
    : [{ id: 'w0', start: q.asOf, end: Math.max(q.end, q.asOf + 1), key: `${q.asOf}|${q.end}` }];
  const schedule = extendSchedule({ ...plan, windows: rawSchedule }, Math.max(q.end, q.asOf));
  const initialThrottle = cursor.policy?.throttle
    ? cursor.policy.throttle.slice()
    : (opts.throttle ?? Array.from({ length: model.size }, (_, ch) => plan.modes?.[ch] === 'count'));

  // Resolved context carries the plan/policy even for a plain Hawkes state.
  const ctx = { ...cursor, time: cursor.time, tails: cursor.tails, plan, policy: { throttle: initialThrottle, schedule } };

  const mask = staticMaskContext(model, ctx, q, schedule);
  if (mask && opts.engine !== 'monte-carlo') {
    const p = analyticProbability(model, ctx, q, mask);
    if (p != null) {
      return {
        probability: p,
        p,
        value: p,
        recordProbability: p,
        arrivalProbability: p,
        method: 'analytic',
        samples: 0,
        standardError: 0,
        query: q,
        activeChannels: mask.active,
        maskDynamic: false,
        seed: null,
      };
    }
  }

  const samples = opts.samples ?? 5000;
  if (!Number.isSafeInteger(samples) || samples <= 0) throw new RangeError('invalid forecast sample count');
  const seed = opts.seed ?? hashString([
    model.key, cursor.time, q.asOf, q.start, q.end,
    initialThrottle.join(','), schedule.map(w => `${w.start}:${w.end}`).join(';'),
  ].join('|'));
  const rng = seeded(seed);
  let recordHits = 0;
  let arrivalHits = 0;
  let budgetExhausted = 0;
  for (let i = 0; i < samples; i++) {
    const outcome = runPolicyReplicate(model, ctx, q, schedule, initialThrottle, rng, {
      maxEventsPerReplicate: opts.maxEventsPerReplicate ?? 20000,
    });
    if (outcome.recordHit) recordHits++;
    if (outcome.arrivalHit) arrivalHits++;
    if (outcome.budgetExhausted) budgetExhausted++;
  }
  const probability = recordHits / samples;
  const arrivalProbability = arrivalHits / samples;
  const standardError = Math.sqrt(Math.max(0, probability * (1 - probability)) / samples);
  return {
    probability,
    p: probability,
    value: probability,
    recordProbability: probability,
    arrivalProbability,
    method: 'monte-carlo',
    samples,
    recordHits,
    arrivalHits,
    budgetExhausted,
    standardError,
    query: q,
    activeChannels: Array.from({ length: model.size }, (_, ch) => ch)
      .filter(ch => plan.modes?.[ch] === 'event'),
    maskDynamic: !mask,
    seed,
  };
}

export const arrivalRecordProbability = forecastArrivalRecord;
export const forecastArrival = forecastArrivalRecord;
