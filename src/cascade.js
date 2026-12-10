// Cross-station cascade decay analysis.
//
// One chain is anchored by a single trigger on channel `seed` at `origin`: there
// is no history before it and no background arrival afterwards. Stations hold
// their own raw excitation terms; the same directed action may be contributed
// by several stations as parallel kernels. This module reports:
//   1. log P(the chain eventually ends) for the seed;
//   2. E[cumulative arrivals per channel | end], including the trigger;
//   3. station reporting completeness at a prefix cutoff (certified silence vs
//      pending stations), and — once the prefix is complete — the
//      history-updated end log-probability and the conditional expected
//      arrivals after the cutoff.
// The analyzer is a pure function of the evidence package, so a station-side
// call and the centralized call over the same evidence produce identical
// results.

import { channel } from './channel.js';
import { time } from './time.js';
import {
  normalizeTerms, termsFromModel, reproductionMatrix, columnTotals, spectralRadius,
} from './chain-terms.js';
import { mergeStationEvidence, normalizeStationBundle } from './station-evidence.js';
import { solveExtinctionLog } from './extinction.js';
import {
  conditionalExpectedCounts, conditionalCountColumns, expectedProgeny,
} from './chain-expectations.js';
import {
  assessCompleteness, normalizePrefixEvents, termTails, residualRootMeans,
  updatedEndLogProbability,
} from './chain-prefix.js';

// Build the normalized evidence package from any accepted input shape.
function prepareEvidence(input) {
  if (!input || typeof input !== 'object') throw new RangeError('cascade evidence required');
  if (input.chainEvidence === true) return input;

  if (input.model) {
    const model = input.model;
    const size = model.size;
    const stationId = input.stationId ?? 'model';
    const terms = normalizeTerms(termsFromModel(model, stationId), size);
    const events = Array.isArray(input.events) ? input.events : [];
    const stations = input.cutoff !== undefined && input.cutoff !== null
      ? [Object.freeze({
          id: stationId,
          termCount: terms.length,
          eventCount: events.length,
          report: Object.freeze({ stationId, complete: input.complete !== false, through: input.cutoff }),
        })]
      : [];
    return Object.freeze({ chainEvidence: true, size, terms, events, stations, reports: stations.map(s => s.report) });
  }

  return mergeStationEvidence(input);
}

// Combine the tilted conditional column matrix with the Poisson residual-root
// means of a prefix state. Weight for root type i is R_i * q_i (the pending
// root count tilted by extinction of each root lineage).
function combinePostCutoff(columns, columnDiverged, rootMeans, q) {
  const n = rootMeans.length;
  const counts = Array(n).fill(0);
  const diverged = Array(n).fill(false);
  for (let root = 0; root < n; root++) {
    const weight = rootMeans[root] * q[root];
    const column = columns[root];
    const flags = columnDiverged[root];
    for (let channel = 0; channel < n; channel++) {
      if (flags[channel] || !Number.isFinite(column[channel])) {
        if (weight > 0) { counts[channel] = Infinity; diverged[channel] = true; }
        continue;
      }
      if (Number.isFinite(weight)) counts[channel] += weight * column[channel];
    }
  }
  return { counts: Object.freeze(counts), diverged: Object.freeze(diverged) };
}

export function cascadeReport(input = {}) {
  const evidence = prepareEvidence(input);
  const size = evidence.size;
  const seed = channel(input.seed ?? 0, size);
  const origin = input.origin === undefined ? 0 : time(input.origin);

  const terms = evidence.terms;
  const matrix = reproductionMatrix(terms, size);
  const columnTotalsVector = columnTotals(matrix);
  const radius = spectralRadius(matrix);

  const solved = solveExtinctionLog(matrix, input.solver ?? {});
  const logQ = solved.log;
  const q = Object.freeze(logQ.map(l => (l === 0 ? 1 : Math.exp(l))));
  const extinctionProbability = Object.freeze(logQ.map(l => {
    const p = Math.exp(l);
    return Number.isFinite(p) ? p : 0; // underflow is expected for tiny q
  }));

  const seedExpectation = conditionalExpectedCounts(matrix, logQ, seed, input.expectation ?? {});
  const allColumns = conditionalCountColumns(matrix, logQ, input.expectation ?? {});
  const unconditional = expectedProgeny(matrix, seed, input.expectation ?? {});

  const report = {
    kind: 'cross-station-cascade',
    size,
    seed,
    origin,
    kernel: Object.freeze({
      terms,
      reproduction: Object.freeze(matrix.map(row => Object.freeze(row.slice()))),
      columnTotals: Object.freeze(columnTotalsVector.map(x => Number(x.toPrecision(15)))),
      spectralRadius: radius,
    }),
    end: {
      // Authoritative readable figure: always a finite log, even when q ~ exp(-1e16).
      logProbability: logQ[seed],
      probability: extinctionProbability[seed],
      logProbabilityByChannel: logQ,
      probabilityByChannel: extinctionProbability,
      solver: Object.freeze({
        iterations: solved.iterations,
        fallbackSteps: solved.fallbackSteps,
        converged: solved.converged,
        maxResidual: solved.maxResidual,
      }),
    },
    expected: {
      // Conditional on the chain ending; includes the designated trigger.
      conditionalCounts: seedExpectation.values,
      diverged: seedExpectation.diverged,
      method: seedExpectation.method,
      // Unconditional total progeny for the same seed; per-channel Infinity
      // flags show which channels diverge while finite channels stay usable.
      unconditionalCounts: unconditional.values,
      unconditionalDiverged: unconditional.diverged,
      unconditionalMethod: unconditional.method,
    },
    prefix: null,
    stations: evidence.stations,
  };

  if (input.cutoff !== undefined && input.cutoff !== null) {
    const cutoff = time(input.cutoff);
    const events = normalizePrefixEvents(evidence.events, size, origin, cutoff, seed);
    const completeness = assessCompleteness(evidence.stations, cutoff);
    const tails = termTails(terms, seed, origin, cutoff, events);
    const rootMeans = residualRootMeans(terms, tails, size);
    const logEndPrefix = updatedEndLogProbability(terms, tails, logQ);
    const post = combinePostCutoff(allColumns.columns, allColumns.diverged, rootMeans, q);

    const observedCounts = Array(size).fill(0);
    observedCounts[seed] += 1; // the designated trigger is the first chain arrival
    for (const event of events) observedCounts[event.type] += 1;

    const updatedTotalCounts = post.counts.map((value, i) =>
      post.diverged[i] ? Infinity : observedCounts[i] + value);

    report.prefix = Object.freeze({
      cutoff,
      completeness,
      // The history-based update is authoritative only when every station has
      // certified complete coverage through the cutoff; otherwise the same
      // figures are provisional over the records received so far.
      authoritative: completeness.complete,
      provisional: !completeness.complete,
      eventCount: events.length,
      observedCountsIncludingRoot: Object.freeze(observedCounts),
      tails,
      residualRootMeans: rootMeans,
      logEndProbability: logEndPrefix,
      endProbability: Number.isFinite(Math.exp(logEndPrefix)) ? Math.exp(logEndPrefix) : 0,
      postCutoffExpected: Object.freeze({
        counts: post.counts,
        diverged: post.diverged,
        condition: 'chain-ends',
      }),
      expectedCumulativeAfterPrefix: Object.freeze({
        counts: Object.freeze(updatedTotalCounts),
        diverged: post.diverged.slice(),
        condition: 'chain-ends',
      }),
    });
  }

  return Object.freeze(report);
}

// Run the same pure analysis on one station's own evidence package.
export function stationCascade(bundle, request = {}) {
  const normalized = normalizeStationBundle(bundle, request.size);
  const evidence = mergeStationEvidence({ stations: [normalized], size: request.size });
  return cascadeReport({ ...request, chainEvidence: true, ...evidence });
}

// Cross-station workflow: central report over the merged evidence plus each
// station's local report and an exact same-evidence consistency check.
export function crossStationCascade(request = {}) {
  const bundles = request.stations ?? [];
  if (!Array.isArray(bundles) || bundles.length === 0) throw new RangeError('cross-station analysis requires stations');
  const base = {
    seed: request.seed,
    origin: request.origin,
    cutoff: request.cutoff,
    size: request.size,
    solver: request.solver,
    expectation: request.expectation,
  };

  const central = cascadeReport({ ...request });

  const stationReports = bundles.map(bundle => {
    const local = stationCascade(bundle, base);
    // The central entry point fed the identical single-station evidence and the
    // same chain parameters must reproduce the station-side result numerically.
    const sameEvidencePackage = mergeStationEvidence({ stations: [bundle], size: request.size });
    const sameEvidence = cascadeReport({
      seed: request.seed,
      origin: request.origin,
      cutoff: request.cutoff,
      solver: request.solver,
      expectation: request.expectation,
      ...sameEvidencePackage,
    });
    const diff = maxNumericDifference(local, sameEvidence);
    return Object.freeze({
      stationId: bundle.id,
      report: local,
      consistency: Object.freeze({ sameEvidenceMaxRelDiff: diff, matches: diff <= 1e-10 }),
    });
  });

  return Object.freeze({
    kind: 'cross-station-cascade',
    central,
    stations: Object.freeze(stationReports),
  });
}

function collectNumbers(value, path = '', out = new Map()) {
  if (typeof value === 'number') {
    if (Number.isFinite(value)) out.set(path, value);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectNumbers(item, `${path}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'kernel' || key === 'stations' || key === 'solver') continue;
      collectNumbers(item, path ? `${path}.${key}` : key, out);
    }
  }
  return out;
}

function maxNumericDifference(a, b) {
  const na = collectNumbers(a);
  const nb = collectNumbers(b);
  let max = 0;
  for (const [path, x] of na) {
    const y = nb.get(path);
    if (y === undefined) continue;
    const scale = Math.max(1, Math.abs(x), Math.abs(y));
    max = Math.max(max, Math.abs(x - y) / scale);
  }
  return max;
}

// Convenience wrappers matching the feature name.
export const cascade = cascadeReport;
export const chainReport = cascadeReport;
export const analyzeCascade = cascadeReport;
export const chainCascadeAnalysis = cascadeReport;
export const crossStationAnalysis = crossStationCascade;
