// Prefix replay for a cross-station chain and the completeness of station
// reports. Records stay at their collection stations; this module only reads
// normalized evidence and derives the term-level residual state at the cutoff.
//
// For every held term k (target i, source j, raw alpha/beta kept at the holder)
// the residual excitation at cutoff T is
//   x_k = alpha_k * exp(-beta_k (T - origin))                 (the seed trigger)
//       + sum_{observed events e of channel j} alpha_k * exp(-beta_k (T - e.at)).
//
// The unborn children still owed by these residual tails form an independent
// Poisson forest with pending-root means R_i = sum_{k: target=i} x_k / beta_k.
// Given the extinction vector q of the full kernel, the updated log probability
// that the remaining chain ends is
//   log P(end | prefix) = sum_k (x_k / beta_k) * (q_{target(k)} - 1)
//                        = sum_k (x_k / beta_k) * expm1(logQ[target(k)]).
// Conditional on that end, the post-cutoff expected arrivals are
//   E[post_k | end, prefix] = sum_i R_i q_i * ((I - Mq)^-1)[k][i].

import { time } from './time.js';
import { channel } from './channel.js';

export function assessCompleteness(stations, cutoff) {
  time(cutoff);
  const confirmed = [];
  const awaiting = [];
  for (const station of stations) {
    const report = station.report ?? null;
    if (!report) {
      awaiting.push({ stationId: station.id, reason: 'unreported', through: null });
      continue;
    }
    if (report.complete !== true) {
      awaiting.push({ stationId: station.id, reason: 'incomplete-report', through: report.through ?? null });
      continue;
    }
    const through = report.through === undefined ? cutoff : report.through;
    time(through);
    if (through < cutoff) {
      awaiting.push({ stationId: station.id, reason: 'coverage-before-cutoff', through });
      continue;
    }
    confirmed.push({ stationId: station.id, through });
  }
  const complete = awaiting.length === 0;
  return Object.freeze({
    cutoff,
    status: complete ? 'complete' : 'pending',
    complete,
    silenceCertified: complete,
    confirmed: Object.freeze(confirmed),
    awaiting: Object.freeze(awaiting),
  });
}

// Validate and strictly order the post-trigger prefix records. The designated
// trigger may itself appear as the first collection record exactly at origin
// with channel === seed; it is consumed as the anchor (the root jump is applied
// once by the caller). Ties, records before the trigger, or records at/after the
// cutoff are rejected, matching the model's event discipline.
export function normalizePrefixEvents(rawEvents, size, origin, cutoff, seed) {
  time(origin);
  time(cutoff);
  if (cutoff < origin) throw new RangeError('prefix cutoff precedes chain origin');
  if (!Array.isArray(rawEvents)) throw new RangeError('invalid prefix records');
  const events = [];
  let anchorCount = 0;
  for (const raw of rawEvents) {
    if (!raw || typeof raw !== 'object') throw new RangeError('invalid record');
    const at = time(raw.at);
    const type = channel(raw.type, size);
    const record = { at, type, stationId: raw.stationId ?? null };
    if (at === origin) {
      if (type !== seed || anchorCount === 1) throw new RangeError('trigger anchor must be the unique seed record at origin');
      anchorCount++;
      continue;
    }
    if (at < origin) throw new RangeError('prefix records must not precede the designated trigger');
    if (at >= cutoff) throw new RangeError('prefix record outside the confirmed prefix window');
    events.push(record);
  }
  events.sort((a, b) => a.at - b.at);
  for (let i = 1; i < events.length; i++) {
    if (events[i].at <= events[i - 1].at) throw new RangeError('chain records must be strictly ordered without ties');
  }
  return Object.freeze(events);
}

export function termTails(terms, seed, origin, cutoff, events) {
  const bySource = new Map();
  for (const event of events) {
    if (!bySource.has(event.type)) bySource.set(event.type, []);
    bySource.get(event.type).push(event.at);
  }
  return Object.freeze(terms.map(term => {
    let tail = 0;
    if (term.source === seed) tail += term.alpha * Math.exp(-term.beta * (cutoff - origin));
    for (const at of bySource.get(term.source) ?? []) {
      tail += term.alpha * Math.exp(-term.beta * (cutoff - at));
    }
    return tail;
  }));
}

export function residualRootMeans(terms, tails, size) {
  const means = Array(size).fill(0);
  terms.forEach((term, k) => { means[term.target] += tails[k] / term.beta; });
  return Object.freeze(means.map(x => (Number.isFinite(x) ? x : Infinity)));
}

export function updatedEndLogProbability(terms, tails, extinctionLog) {
  let value = 0;
  terms.forEach((term, k) => {
    value += (tails[k] / term.beta) * Math.expm1(extinctionLog[term.target]);
  });
  return value;
}
