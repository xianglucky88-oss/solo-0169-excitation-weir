import { time } from './time.js';
import { channel } from './channel.js';
import { decay } from './decay.js';
import { observe } from './step.js';
import { requireState } from './state.js';
import { expApply } from './matrix.js';

// Source cohorts share one fixed prediction origin.
//
//   legacy     : arrivals whose causal root is an event strictly before the
//                origin (the warm-start history). Every descendant chain of
//                those events, including chains that pass through later
//                windows, belongs to this cohort.
//   background : background (immigrant) arrivals at or after the origin and
//                all of their descendants.
//
// The two tagged tail matrices T^c[i][j] hold the expected excitation of
// target channel i from source channel j that is attributable to cohort c.
// Their mean evolution is the linear system
//
//   d T^c[i][j] / dt = -beta[i][j] T^c[i][j]
//                     + alpha[i][j] (force_c[j] + sum_k T^c[j][k])
//
// with force_background[j] = base[j] (new immigrants during the segment) and
// force_legacy[j] = 0. The cohort arrival rate of channel i is
// mu^c[i] = force_c[i] + sum_j T^c[i][j]; integrating mu over a segment gives
// the exact expected two-class arrival counts, cascades of every generation
// included. The augmented linear system also integrates the counts, so a
// single matrix-exponential application yields tails at `to` and counts on
// [from, to) together.

export const LEGACY = 'legacy';
export const BACKGROUND = 'background';
export const COHORTS = [LEGACY, BACKGROUND];

export function emptyTails(size) {
  return Array.from({ length: size }, () => Array(size).fill(0));
}

export function validateTails(model, tails) {
  const size = model.size;
  if (!Array.isArray(tails) || tails.length !== size ||
      tails.some(row => !Array.isArray(row) || row.length !== size ||
        row.some(x => !Number.isFinite(x) || x < 0))) {
    throw new RangeError('invalid cohort tails');
  }
  return tails.map(row => row.slice());
}

function validateCohort(cohort) {
  if (cohort !== LEGACY && cohort !== BACKGROUND) throw new RangeError('unknown source cohort');
  return cohort;
}

// Propagate one cohort's expected tagged tails over [from, to) and return the
// expected cohort arrivals per channel in that interval.
export function propagateCohort(model, cohort, tails, from, to) {
  validateCohort(cohort);
  time(from);
  time(to);
  if (to < from) throw new RangeError('decreasing interval');
  const initial = validateTails(model, tails);
  const n = model.size;
  const width = n * n;
  const countOffset = width;
  const constantIndex = width + n;
  const dimension = width + n + 1;
  const withBackground = cohort === BACKGROUND;

  const system = Array.from({ length: dimension }, () => Array(dimension).fill(0));
  const x = (i, j) => i * n + j;

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const row = system[x(i, j)];
      row[x(i, j)] = -model.beta[i][j];
      // Events of source/type channel j occur at mu[j] = row-sum of T[j][*].
      for (let k = 0; k < n; k++) row[x(j, k)] += model.alpha[i][j];
      if (withBackground) row[constantIndex] += model.alpha[i][j] * model.base[j];
    }
    // Integrated arrival counts c[i] = integral mu[i].
    const countRow = system[countOffset + i];
    for (let k = 0; k < n; k++) countRow[x(i, k)] += 1;
    if (withBackground) countRow[constantIndex] += model.base[i];
  }

  const initialVector = new Array(dimension).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) initialVector[x(i, j)] = initial[i][j];
    initialVector[countOffset + i] = 0;
  }
  initialVector[constantIndex] = 1;

  const delta = to - from;
  const terminal = expApply(system, delta, initialVector);
  const nextTails = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => terminal[x(i, j)]));
  const expected = Array.from({ length: n }, (_, i) => terminal[countOffset + i]);
  if (!expected.every(Number.isFinite) || nextTails.some(row => row.some(x => !Number.isFinite(x)))) {
    throw new RangeError('cohort projection produced non-finite values');
  }
  return { time: to, tails: nextTails, expected };
}

// Cohort expectation for a window [start, end) measured from a fixed origin.
// When start > origin the cohort field is first propagated through
// [origin, start) (counts discarded) so chains crossing the left boundary are
// carried by the tagged tails at the window start.
export function windowCohortExpectation(model, cohort, originTails, origin, start, end) {
  time(origin);
  time(start);
  time(end);
  if (start < origin || end < start) throw new RangeError('window outside fixed origin');
  let tailsAtStart = validateTails(model, originTails);
  if (start > origin) {
    tailsAtStart = propagateCohort(model, cohort, tailsAtStart, origin, start).tails;
  }
  const segment = propagateCohort(model, cohort, tailsAtStart, start, end);
  return {
    cohort,
    expected: segment.expected,
    tailsAtStart,
    tailsAtEnd: segment.tails,
  };
}

// Cohort expectation for a segment whose tagged tails are already positioned
// at the segment start (the rolling, confirmation-conditioned case).
export function windowExpectationFromTags(model, window, tagsAtStart) {
  const legacyTails = validateTails(model, tagsAtStart?.legacy ?? emptyTails(model.size));
  const backgroundTails = validateTails(model, tagsAtStart?.background ?? emptyTails(model.size));
  const legacy = propagateCohort(model, LEGACY, legacyTails, window.start, window.end);
  const background = propagateCohort(model, BACKGROUND, backgroundTails, window.start, window.end);
  const legacyExpected = legacy.expected.map(x => Math.max(0, x));
  const backgroundExpected = background.expected.map(x => Math.max(0, x));
  return {
    origin: null,
    start: window.start,
    end: window.end,
    legacy: legacyExpected,
    background: backgroundExpected,
    total: legacyExpected.map((x, i) => x + backgroundExpected[i]),
    tailsAtEnd: { legacy: legacy.tails, background: background.tails },
  };
}

// Sum the two cohort projections into the ordinary total expected counts.
// `tagsAtOrigin` are the tagged fields at the fixed origin (baseline plan:
// all legacy anchor tails, zero background).
export function windowSourceExpectation(model, origin, window, tagsAtOrigin) {
  const { start, end } = window;
  const legacyOrigin = tagsAtOrigin?.legacy ?? emptyTails(model.size);
  const backgroundOrigin = tagsAtOrigin?.background ?? emptyTails(model.size);
  const legacy = windowCohortExpectation(model, LEGACY, legacyOrigin, origin, start, end);
  const background = windowCohortExpectation(model, BACKGROUND, backgroundOrigin, origin, start, end);
  const legacyExpected = legacy.expected.map(x => Math.max(0, x));
  const backgroundExpected = background.expected.map(x => Math.max(0, x));
  return {
    origin,
    start,
    end,
    legacy: legacyExpected,
    background: backgroundExpected,
    total: legacyExpected.map((x, i) => x + backgroundExpected[i]),
    tailsAtStart: { legacy: legacy.tailsAtStart, background: background.tailsAtStart },
    tailsAtEnd: { legacy: legacy.tailsAtEnd, background: background.tailsAtEnd },
  };
}

function clamp01(x) {
  if (!Number.isFinite(x)) return 0;
  return Math.min(1, Math.max(0, x));
}

function decayTagged(model, tails, from, to) {
  return decay(model, { time: from, modelKey: model.key, tails }, to).tails;
}

// Replay confirmed records from the fixed origin while maintaining soft
// cohort-tagged tail matrices. Each confirmed event's root-cohort
// probability is its legacy share of the pre-jump intensity: the background
// rate component is a fresh origin-or-later immigrant (background cohort),
// while the legacy tagged tails carry every chain rooted before the origin
// and fractional tags propagate through the observed lineage.
//
// `anchor` is the model state at `origin` built from events strictly before
// the origin; all of its tails are legacy roots. `events` must be strictly
// ordered and lie in [origin, end). The returned rows carry the conditional
// two-class responsibility of every confirmed arrival; the returned tagged
// tails sit at `end` and seed the next rolling forecast.
export function replayTagged(model, anchor, events, end) {
  requireState(model, anchor);
  time(end);
  if (end < anchor.time) throw new RangeError('replay end before origin');
  const size = model.size;
  let totalState = anchor;
  let legacyTails = anchor.tails.map(row => row.slice());
  let backgroundTails = emptyTails(size);
  let current = anchor.time;
  let previous = null;
  const rows = [];

  for (const raw of events) {
    const event = { at: time(raw.at), type: channel(raw.type, size) };
    if (event.at < anchor.time) throw new RangeError('event before fixed origin');
    if (event.at >= end) throw new RangeError('event outside replay horizon');
    if (previous !== null && event.at <= previous) throw new RangeError('tied or decreasing events');
    previous = event.at;

    const step = observe(model, totalState, event);
    legacyTails = decayTagged(model, legacyTails, current, event.at);
    backgroundTails = decayTagged(model, backgroundTails, current, event.at);

    const type = event.type;
    const legacyRate = legacyTails[type].reduce((sum, x) => sum + x, 0);
    const totalRate = step.rate;
    const legacyProbability = totalRate > 0 ? clamp01(legacyRate / totalRate) : 0;
    const backgroundProbability = clamp01(1 - legacyProbability);

    rows.push({
      at: event.at,
      type,
      rate: totalRate,
      legacyRate,
      backgroundRate: Math.max(0, totalRate - legacyRate),
      legacyProbability,
      backgroundProbability,
      // Channel-level immediate-parent responsibility (matches explain()).
      triggeredByChannel: step.before.tails[type].map(x => totalRate > 0 ? x / totalRate : 0),
      backgroundShare: totalRate > 0 ? model.base[type] / totalRate : 0,
    });

    // The realized jump is split between cohorts by the posterior root
    // responsibility; the two tagged matrices sum to the realized state.
    for (let i = 0; i < size; i++) {
      legacyTails[i][type] += legacyProbability * model.alpha[i][type];
      backgroundTails[i][type] += backgroundProbability * model.alpha[i][type];
    }
    totalState = step.state;
    current = event.at;
  }

  legacyTails = decayTagged(model, legacyTails, current, end);
  backgroundTails = decayTagged(model, backgroundTails, current, end);
  totalState = decay(model, totalState, end);

  return {
    time: end,
    rows,
    legacyTails,
    backgroundTails,
    state: totalState,
  };
}

// Aggregate per-event conditional cohort responsibilities over the records of
// one window. The two class totals sum to the confirmed channel counts.
export function settleRecords(model, origin, anchor, records, window) {
  const { start, end } = window;
  if (start < origin || end < start) throw new RangeError('settlement window outside origin');
  const inWindow = records.filter(e => e.at >= start && e.at < end);
  const replay = replayTagged(model, anchor, records, end);
  const size = model.size;
  const actual = Array(size).fill(0);
  const legacy = Array(size).fill(0);
  const background = Array(size).fill(0);
  const events = [];
  for (const row of replay.rows) {
    if (row.at < start || row.at >= end) continue;
    actual[row.type] += 1;
    legacy[row.type] += row.legacyProbability;
    background[row.type] += row.backgroundProbability;
    events.push(row);
  }
  return {
    windowId: window.id,
    start,
    end,
    actual,
    legacy: legacy.map(x => roundAccount(x)),
    background: background.map(x => roundAccount(x)),
    events,
    taggedAtEnd: { legacy: replay.legacyTails, background: replay.backgroundTails },
  };
}

// Rounding only removes floating dust around the accounting identity; the
// values remain full-precision numbers for consumers that need it.
export function roundAccount(x) {
  return Math.abs(x) < 1e-12 ? 0 : x;
}
