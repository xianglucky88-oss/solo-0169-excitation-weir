import { stability } from './stability.js';
import { initial, requireState } from './state.js';
import { history } from './history.js';
import { time } from './time.js';
import { channel as checkChannel } from './channel.js';
import { clipIntervals, normalizeIntervals, intervalDuration } from './intervals.js';
import { countMoments } from './count-moments.js';
import { dedupeArrivals, countArrivals } from './arrivals.js';
import { coverageHypotheses } from './receipts.js';

function asWindow(raw, position) {
  if (!raw || typeof raw !== 'object') throw new RangeError(`invalid window at position ${position}`);
  const start = time(raw.start ?? raw.from);
  const end = time(raw.end ?? raw.to);
  if (end === undefined || start === undefined) throw new RangeError('window requires start and end');
  if (end < start) throw new RangeError('decreasing half-open window');
  return {
    id: raw.id ?? raw.name ?? null,
    start,
    end,
    coverage: raw.coverage ?? raw.intervals ?? raw.segments ?? null,
  };
}

function normalizePair(rawPair, index, flatWindows) {
  if (Array.isArray(rawPair)) {
    if (rawPair.length !== 2) throw new RangeError('window pair must contain two windows');
    const [left, right] = rawPair;
    if (typeof left === 'number' && typeof right === 'number' && flatWindows) {
      return { id: `pair-${index}`, first: flatWindows[left], second: flatWindows[right] };
    }
    return { id: `pair-${index}`, first: left, second: right };
  }
  if (rawPair && typeof rawPair === 'object') {
    const first = rawPair.first ?? rawPair.firstWindow ?? rawPair.a ?? rawPair.left;
    const second = rawPair.second ?? rawPair.secondWindow ?? rawPair.b ?? rawPair.right;
    if (first === undefined || second === undefined) throw new RangeError('window pair requires two windows');
    return { id: rawPair.id ?? rawPair.name ?? `pair-${index}`, first, second };
  }
  throw new RangeError('invalid window pair');
}

function buildReferenceState(input, model, earliestStart) {
  if (input.state !== undefined) {
    requireState(model, input.state);
    return input.state;
  }
  const origin = input.start !== undefined ? time(input.start) : earliestStart;
  const warmEnd = input.historyEnd !== undefined ? time(input.historyEnd) : earliestStart;
  if (warmEnd < origin) throw new RangeError('invalid warm-start boundary');
  const prior = input.history ?? input.prior ?? [];
  if (!Array.isArray(prior)) throw new RangeError('invalid history records');
  return history(model, initial(model, origin), prior, warmEnd);
}

function resolveCovered(window, globalCoverage) {
  const own = window.coverage ? normalizeIntervals(window.coverage) : null;
  if (own) return clipIntervals(own, window.start, window.end);
  if (globalCoverage) return clipIntervals(globalCoverage, window.start, window.end);
  return [[window.start, window.end]];
}

function biasDirection(value) {
  if (!Number.isFinite(value)) return 'unknown';
  if (value > 0) return 'positive';
  if (value < 0) return 'negative';
  return 'zero';
}

// Evaluate one fixed actual-coverage hypothesis for the whole batch.
export function evaluateReviewScenario(options) {
  const { model, channel: channelId, state, pairs, arrivals, coverage = null, scenarioId = 'coverage' } = options;
  if (!Array.isArray(pairs)) throw new RangeError('invalid window pairs');
  const windows = [];
  const pairReports = [];

  pairs.forEach((rawPair, pairIndex) => {
    const pair = normalizePair(rawPair, pairIndex, null);
    const first = asWindow(pair.first, `pair ${pairIndex}.first`);
    const second = asWindow(pair.second, `pair ${pairIndex}.second`);
    if (first.start < state.time || second.start < state.time) {
      throw new RangeError('review windows must not precede the reference state time');
    }
    const coverageFirst = resolveCovered(first, coverage);
    const coverageSecond = resolveCovered(second, coverage);
    const moments = countMoments(model, state, channelId, coverageFirst, coverageSecond);

    const countFirst = countArrivals(arrivals, channelId, coverageFirst);
    const countSecond = countArrivals(arrivals, channelId, coverageSecond);
    const centeredFirst = countFirst - moments.expectedA;
    const centeredSecond = countSecond - moments.expectedB;
    const observedLinkage = centeredFirst * centeredSecond;
    const bias = observedLinkage - moments.covariance;

    const baseWindow = (window, side, covered, count, expected, centered) => ({
      id: window.id ?? `${pair.id}:${side}`,
      pairId: pair.id,
      pairIndex,
      side,
      start: window.start,
      end: window.end,
      duration: window.end - window.start,
      observedDuration: intervalDuration(covered),
      actualDuration: intervalDuration(covered),
      coverage: covered,
      count,
      expectedCount: expected,
      expected,
      centered,
    });
    const firstReport = baseWindow(first, 'first', coverageFirst, countFirst, moments.expectedA, centeredFirst);
    const secondReport = baseWindow(second, 'second', coverageSecond, countSecond, moments.expectedB, centeredSecond);
    windows.push(firstReport, secondReport);
    pairReports.push({
      id: pair.id,
      index: pairIndex,
      channel: channelId,
      first: firstReport,
      second: secondReport,
      observedLinkage,
      modelCovariance: moments.covariance,
      covariance: moments.covariance,
      expectedFirst: moments.expectedA,
      expectedSecond: moments.expectedB,
      varianceFirst: moments.varianceA,
      varianceSecond: moments.varianceB,
      bias,
      signedBias: bias,
      direction: biasDirection(bias),
    });
  });

  const biases = pairReports.map(report => report.bias);
  const meanBias = biases.length
    ? biases.reduce((sum, value) => sum + value, 0) / biases.length
    : null;
  return {
    id: scenarioId,
    coverage: coverage ? normalizeIntervals(coverage) : null,
    pairCount: pairReports.length,
    windows,
    pairs: pairReports,
    meanBias,
    meanSignedBias: meanBias,
    averageSignedBias: meanBias,
    direction: biasDirection(meanBias),
  };
}

function gatherBatches(input) {
  const stations = Array.isArray(input.stations) ? input.stations
    : Array.isArray(input.siteGroups) ? input.siteGroups : [];
  const records = [];
  const receipts = [];
  for (const station of stations) {
    if (!station || typeof station !== 'object') throw new RangeError('invalid collection station');
    const stationId = station.id ?? station.stationId ?? null;
    for (const record of station.events ?? station.records ?? []) {
      records.push({ ...record, stationId: record.stationId ?? stationId });
    }
    for (const receipt of station.receipts ?? station.receipt ?? []) {
      receipts.push({ ...receipt, stationId: receipt.stationId ?? stationId });
    }
  }
  for (const record of input.events ?? input.records ?? []) records.push(record);
  for (const receipt of input.receipts ?? []) receipts.push(receipt);
  for (const confirmation of input.confirmations ?? []) receipts.push(confirmation);
  return { stations, records, receipts };
}

// Per-station steady-state count review over batches of same-channel half-open
// window pairs. The reference model must be certified subcritical.
export function reviewStationCounts(input = {}) {
  if (!input || typeof input !== 'object') throw new RangeError('invalid review input');
  const { model } = input;
  if (!model || typeof model.size !== 'number' || !Array.isArray(model.alpha)) {
    throw new RangeError('a multi-channel model is required as reference');
  }
  const check = stability(model);
  if (!check.certifiedSubcritical) {
    throw new RangeError('reference model must pass the subcriticality check');
  }
  const channelId = checkChannel(input.channel ?? input.channelId ?? input.type, model.size);

  const flatWindows = input.windows ?? input.windowList ?? null;
  const rawPairs = input.pairs ?? input.windowPairs ?? null;
  if (!Array.isArray(rawPairs) || rawPairs.length === 0) {
    throw new RangeError('review requires at least one window pair');
  }
  const pairs = rawPairs.map((pair, index) => normalizePair(pair, index, flatWindows));

  const { stations, records, receipts } = gatherBatches(input);
  const dedup = dedupeArrivals(records);

  const boundaryValues = [];
  for (const pair of pairs) {
    for (const raw of [pair.first, pair.second]) {
      const window = asWindow(raw, 'boundary');
      boundaryValues.push(window.start, window.end);
    }
  }
  const earliestStart = Math.min(...boundaryValues);
  const referenceState = buildReferenceState(input, model, earliestStart);

  let hypotheses;
  let resolvedReceipts = null;
  if (Array.isArray(input.coverages) && input.coverages.length > 0) {
    hypotheses = input.coverages.map((coverage, index) => ({
      id: `coverage-${index + 1}`, coverage,
    }));
  } else if (input.coverage !== undefined && input.coverage !== null) {
    hypotheses = [{ id: 'coverage-1', coverage: input.coverage }];
  } else if (receipts.length === 0) {
    // No collection evidence supplied: assume each half-open window was fully
    // observed (the centralized, complete-records baseline).
    hypotheses = [{ id: 'coverage-full-windows', coverage: null }];
  } else {
    const enumerated = coverageHypotheses(receipts);
    resolvedReceipts = enumerated.receipts;
    hypotheses = enumerated.hypotheses;
  }

  const scenarios = hypotheses.map((hypothesis, index) => evaluateReviewScenario({
    model,
    channel: channelId,
    state: referenceState,
    pairs,
    arrivals: dedup.arrivals,
    coverage: hypothesis.coverage,
    scenarioId: hypothesis.id ?? `coverage-${index + 1}`,
  }));

  const meanValues = scenarios.map(scenario => scenario.meanBias);
  const signs = meanValues.map(biasDirection);
  const ambiguous = scenarios.length > 1;
  const directionDetermined = ambiguous
    ? signs.every(sign => sign === 'positive' || sign === 'negative') &&
      new Set(signs).size === 1
    : true;
  const meanBiasMin = meanValues.length ? Math.min(...meanValues) : null;
  const meanBiasMax = meanValues.length ? Math.max(...meanValues) : null;
  const ambiguity = ambiguous ? {
    hypothesisCount: scenarios.length,
    directionDetermined,
    directionFixed: directionDetermined,
    direction: directionDetermined ? signs[0] : null,
    signs,
    biasSigns: signs,
    meanBiasValues: meanValues,
    meanSignedBiasValues: meanValues,
    meanBiasMin,
    meanBiasMax,
  } : null;

  const primary = scenarios[0];
  return {
    api: 'reviewStationCounts',
    channel: channelId,
    modelKey: model.key,
    stability: check,
    origin: referenceState.time,
    status: ambiguous ? 'ambiguous' : 'resolved',
    stationCount: stations.length,
    receiptCount: resolvedReceipts ? resolvedReceipts.length : receipts.length,
    duplicateCount: dedup.duplicateCount,
    inputRecordCount: dedup.inputCount,
    uniqueArrivalCount: dedup.uniqueCount,
    hypothesisCount: scenarios.length,
    ambiguity,
    scenarios,
    coverage: primary.coverage,
    windows: primary.windows,
    pairs: primary.pairs,
    meanBias: primary.meanBias,
    meanSignedBias: primary.meanBias,
    averageSignedBias: primary.meanBias,
    direction: primary.direction,
  };
}

export const stationCountReview = reviewStationCounts;
export const reviewStationCount = reviewStationCounts;
export const stationCountReviewBatch = reviewStationCounts;
export const stationReview = reviewStationCounts;
export const reviewStation = reviewStationCounts;
export const countReview = reviewStationCounts;
export const reviewCountPairs = reviewStationCounts;
export const steadyStateCountReview = reviewStationCounts;
export const steadyStateReview = reviewStationCounts;
