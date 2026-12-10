import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  model, initial, history, reviewStationCounts, evaluateReviewScenario,
  dedupeArrivals, resolveReceipts, coverageHypotheses, countMoments,
  intervalDuration,
} from '../src/index.js';

const rateOne = model([1], [[0]], [[1]]); // single-channel Poisson, rate 1, subcritical
const poisson2 = model([0.8, 0.5], [[0, 0], [0, 0]], [[1, 1], [1, 1]]);
const exciting = model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
const explosive = model([1, 1], [[2, 0], [0, 0]], [[1, 1], [1, 1]]);

const pair = (first, second, id = 'p') => ({ id, first, second });

function fingerprint(result) {
  return JSON.stringify(result.scenarios.map(s => ({
    status: s.id,
    coverage: s.coverage,
    meanBias: s.meanBias,
    windows: s.windows.map(w => [w.id, w.observedDuration, w.count, w.expectedCount, w.centered]),
    pairs: s.pairs.map(p => [p.id, p.observedLinkage, p.modelCovariance, p.bias]),
  })));
}

test('poisson review: exact centering, linkage, covariance and positive bias sign', () => {
  const input = {
    model: poisson2, channel: 0,
    pairs: [pair({ id: 'w1', start: 1, end: 2 }, { id: 'w2', start: 3, end: 4 })],
    coverage: [[1, 4]],
    events: [
      { at: 1.2, type: 0, stationId: 'A' },
      { at: 1.2, type: 0, stationId: 'B' }, // overlapping collection: same arrival
      { at: 1.8, type: 0 },
      { at: 1.5, type: 1 }, // other channel is not counted for channel 0
      { at: 3.5, type: 0 },
    ],
  };
  const result = reviewStationCounts(input);
  assert.equal(result.status, 'resolved');
  assert.equal(result.uniqueArrivalCount, 4);
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.windows[0].observedDuration, 1);
  assert.equal(result.windows[0].count, 2);
  assert.ok(Math.abs(result.windows[0].expectedCount - 0.8) < 1e-12);
  assert.ok(Math.abs(result.windows[0].centered - 1.2) < 1e-12);
  assert.equal(result.windows[1].count, 1);
  assert.ok(Math.abs(result.windows[1].centered - 0.2) < 1e-12);
  const p = result.pairs[0];
  assert.ok(Math.abs(p.modelCovariance) < 1e-12); // disjoint Poisson windows
  assert.ok(Math.abs(p.observedLinkage - 0.24) < 1e-12);
  assert.ok(Math.abs(p.bias - 0.24) < 1e-12); // observed higher -> positive
  assert.ok(Math.abs(result.meanBias - 0.24) < 1e-12);
  assert.equal(result.direction, 'positive');
});

test('ambiguous receipts with equal total duration can leave direction undetermined', () => {
  const provisional = {
    id: 'r1', status: 'provisional',
    alternatives: [
      [[0, 4], [8, 12]], // candidate C1: shifted coverage of w1
      [[2, 6], [8, 12]], // candidate C2: same total duration 8
    ],
  };
  const events = [
    { at: 0.5, type: 0 }, { at: 0.8, type: 0 }, { at: 1.2, type: 0 }, { at: 1.8, type: 0 },
    { at: 3, type: 0 },
    { at: 8.2, type: 0 }, { at: 8.8, type: 0 }, { at: 9.3, type: 0 },
    { at: 10.1, type: 0 }, { at: 10.9, type: 0 }, { at: 11.6, type: 0 },
  ];
  const input = {
    model: rateOne, channel: 0,
    pairs: [pair({ id: 'w1', start: 0, end: 6 }, { id: 'w2', start: 8, end: 12 })],
    receipts: [provisional], events,
  };
  const result = reviewStationCounts(input);
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.hypothesisCount, 2);
  assert.equal(result.ambiguity.directionDetermined, false);
  assert.deepEqual(result.ambiguity.signs, ['positive', 'negative']);
  assert.ok(Math.abs(result.ambiguity.meanBiasMin - (-6)) < 1e-12);
  assert.ok(Math.abs(result.ambiguity.meanBiasMax - 2) < 1e-12);

  const [c1, c2] = result.scenarios;
  assert.equal(c1.windows[0].observedDuration, 4);
  assert.equal(c1.windows[0].count, 5);
  assert.ok(Math.abs(c1.windows[0].expectedCount - 4) < 1e-12);
  assert.ok(Math.abs(c1.pairs[0].bias - 2) < 1e-12);
  assert.equal(c2.windows[0].observedDuration, 4);
  assert.equal(c2.windows[0].count, 1);
  assert.ok(Math.abs(c2.pairs[0].bias - (-6)) < 1e-12);
  // Equal total coverage duration across candidates.
  assert.equal(intervalDuration(c1.coverage), 8);
  assert.equal(intervalDuration(c2.coverage), 8);
});

test('confirmation receipt replaces the provisional coverage and updates the bias', () => {
  const base = {
    model: rateOne, channel: 0,
    pairs: [pair({ id: 'w1', start: 0, end: 6 }, { id: 'w2', start: 8, end: 12 })],
    receipts: [{
      id: 'r1', status: 'provisional',
      alternatives: [[[0, 4], [8, 12]], [[2, 6], [8, 12]]],
    }],
    events: [
      { at: 0.5, type: 0 }, { at: 0.8, type: 0 }, { at: 1.2, type: 0 }, { at: 1.8, type: 0 },
      { at: 3, type: 0 },
      { at: 8.2, type: 0 }, { at: 8.8, type: 0 }, { at: 9.3, type: 0 },
      { at: 10.1, type: 0 }, { at: 10.9, type: 0 }, { at: 11.6, type: 0 },
    ],
  };
  const confirmed = reviewStationCounts({
    ...base,
    confirmations: [{ id: 'r1c', status: 'confirmed', replaces: 'r1', segments: [[2, 6], [8, 12]] }],
  });
  assert.equal(confirmed.status, 'resolved');
  assert.equal(confirmed.hypothesisCount, 1);
  assert.deepEqual(confirmed.coverage, [[2, 6], [8, 12]]);
  assert.equal(confirmed.windows[0].count, 1); // only records inside the final valid interval
  assert.ok(Math.abs(confirmed.meanBias - (-6)) < 1e-12);

  const resolved = resolveReceipts([
    base.receipts[0],
    { id: 'r1c', status: 'confirmed', replaces: 'r1', segments: [[2, 6]] },
  ]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].id, 'r1c');
});

test('overlapping station collection deduplicates arrivals and division of labor is invariant', () => {
  const stations = [
    {
      id: 'S1',
      receipts: [{ id: 'cov-a', status: 'confirmed', segments: [[0, 12]] }],
      events: [
        { at: 1, type: 0, id: 'shared' },
        { at: 5, type: 0 },
        { at: 9, type: 0 },
      ],
    },
    {
      id: 'S2',
      receipts: [{ id: 'cov-b', status: 'confirmed', segments: [[0, 12]] }],
      events: [
        { at: 1, type: 0, id: 'shared' },
        { at: 2, type: 0 },
        { at: 5, type: 0 }, // same arrival as S1's 5 via (at,type) key
        { at: 10, type: 0 },
      ],
    },
  ];
  const input = {
    model: rateOne, channel: 0,
    pairs: [pair({ id: 'w1', start: 0, end: 6 }, { id: 'w2', start: 6, end: 12 })],
    stations,
  };
  const central = reviewStationCounts(input);
  assert.equal(central.inputRecordCount, 7);
  assert.equal(central.uniqueArrivalCount, 5);
  assert.equal(central.duplicateCount, 2);
  // Two identical confirmed receipt unions collapse to one coverage hypothesis.
  assert.equal(central.hypothesisCount, 1);
  assert.equal(central.windows[0].count, 3); // 1(shared), 2, 5-once
  assert.equal(central.windows[1].count, 2); // 9, 10
  assert.ok(Math.abs(central.pairs[0].bias - 12) < 1e-12);

  const regrouped = reviewStationCounts({
    model: rateOne, channel: 0,
    pairs: input.pairs,
    stations: [
      { id: 'G1', receipts: [stations[0].receipts[0]], events: [stations[0].events[0], stations[1].events[0], stations[1].events[1]] },
      { id: 'G2', receipts: [stations[1].receipts[0]], events: [stations[0].events[1], stations[1].events[2], stations[0].events[2]] },
      { id: 'G3', receipts: [], events: [stations[1].events[3]] },
    ],
  });
  assert.equal(fingerprint(central), fingerprint(regrouped));

  const flat = reviewStationCounts({
    model: rateOne, channel: 0, pairs: input.pairs,
    receipts: [...stations[0].receipts, ...stations[1].receipts],
    events: [...stations[0].events, ...stations[1].events],
  });
  assert.equal(fingerprint(central), fingerprint(flat));
});

test('review is a pure read over station originals', () => {
  const input = {
    model: rateOne, channel: 0,
    pairs: [pair({ id: 'w1', start: 0, end: 2 }, { id: 'w2', start: 3, end: 5 })],
    stations: [{ id: 'S1', receipts: [{ status: 'confirmed', segments: [[0, 5]] }], events: [{ at: 1, type: 0 }] }],
  };
  const snapshot = JSON.stringify(input);
  reviewStationCounts(input);
  assert.equal(JSON.stringify(input), snapshot);
});

test('review rejects models that fail the subcriticality gate and bad inputs', () => {
  assert.throws(() => reviewStationCounts({
    model: explosive, channel: 0,
    pairs: [pair({ start: 0, end: 1 }, { start: 2, end: 3 })],
  }), RangeError);
  assert.throws(() => reviewStationCounts({
    model: rateOne, channel: 7,
    pairs: [pair({ start: 0, end: 1 }, { start: 2, end: 3 })],
  }), RangeError);
  assert.throws(() => reviewStationCounts({ model: rateOne, channel: 0, pairs: [] }), RangeError);
  assert.throws(() => reviewStationCounts({
    model: rateOne, channel: 0,
    pairs: [pair({ start: 3, end: 1 }, { start: 2, end: 3 })],
  }), RangeError);
  assert.throws(() => reviewStationCounts({
    model: rateOne, channel: 0,
    pairs: [pair({ start: 0, end: 1 }, { start: 2, end: 3 })],
    start: 2e12 + 1,
  }), RangeError);
  const other = initial(poisson2, 0);
  assert.throws(() => reviewStationCounts({
    model: rateOne, channel: 0, state: other,
    pairs: [pair({ start: 0, end: 1 }, { start: 2, end: 3 })],
  }), RangeError);
});

test('direct scenario evaluator honors per-window coverage and supplied arrivals', () => {
  const state = initial(rateOne, 0);
  const arrivals = dedupeArrivals([{ at: 0.5, type: 0 }, { at: 5.5, type: 0 }]).arrivals;
  const scenario = evaluateReviewScenario({
    model: rateOne, channel: 0, state, arrivals,
    pairs: [pair(
      { id: 'a', start: 0, end: 5, coverage: [[0, 1]] },
      { id: 'b', start: 5, end: 10, coverage: [[4, 7]] },
      'p',
    )],
    coverage: [[0, 10]],
  });
  // Own per-window coverage overrides the global hypothesis: the global [0,10]
  // would cover the whole windows, while the own sets clip to the actual parts.
  assert.equal(scenario.windows[0].observedDuration, 1);
  assert.equal(scenario.windows[0].count, 1); // 0.5 inside [0,1)
  assert.deepEqual(scenario.windows[1].coverage, [[5, 7]]); // [4,7) clipped to [5,10)
  assert.equal(scenario.windows[1].observedDuration, 2);
  assert.equal(scenario.windows[1].count, 1); // 5.5 inside [5,7)
});

test('receipt hypothesis enumeration expands alternatives and unions stations', () => {
  const { hypotheses } = coverageHypotheses([
    { id: 'a', status: 'provisional', alternatives: [[[0, 1]], [[0, 2]]] },
    { id: 'b', status: 'confirmed', segments: [[5, 6]] },
  ]);
  assert.equal(hypotheses.length, 2);
  assert.deepEqual(hypotheses[0].coverage, [[0, 1], [5, 6]]);
  assert.deepEqual(hypotheses[1].coverage, [[0, 2], [5, 6]]);

  // Overlapping/touching unions canonicalize to the same global coverage.
  const collapsed = coverageHypotheses([
    { id: 'a', status: 'provisional', alternatives: [[[0, 1]], [[0, 2]]] },
    { id: 'b', status: 'confirmed', segments: [[1, 3]] },
  ]);
  assert.equal(collapsed.hypotheses.length, 1);
  assert.deepEqual(collapsed.hypotheses[0].coverage, [[0, 3]]);
});

test('hawkes end-to-end review keeps the arithmetic contract and warm-start state', () => {
  const warmEvents = [
    { at: 0.5, type: 0 }, { at: 0.8, type: 1 }, { at: 1.2, type: 1 }, { at: 1.9, type: 0 },
  ];
  const result = reviewStationCounts({
    model: exciting, channel: 0, start: 0,
    history: warmEvents, historyEnd: 3,
    pairs: [pair({ id: 'w1', start: 3, end: 6 }, { id: 'w2', start: 7, end: 10 }, 'p1')],
    coverage: [[3, 10]],
    events: [
      { at: 4.1, type: 0 }, { at: 5.2, type: 0 }, { at: 5.8, type: 0 },
      { at: 7.8, type: 0 }, { at: 8.6, type: 0 }, { at: 9.1, type: 0 },
    ],
  });
  const p = result.pairs[0];
  assert.ok(Math.abs(p.bias - (p.observedLinkage - p.modelCovariance)) < 1e-10);
  assert.ok(Number.isFinite(p.modelCovariance) && p.modelCovariance > 0);
  assert.equal(result.origin, 3);

  // The reference state is exactly the library warm-started state at t=3, and
  // the scenario covariance agrees with a direct moment propagation.
  const warmState = history(exciting, initial(exciting, 0), warmEvents, 3);
  const moments = countMoments(exciting, warmState, 0, [[3, 6]], [[7, 10]]);
  assert.ok(Math.abs(moments.covariance - p.modelCovariance) < 1e-12);
  assert.equal(result.windows[0].expectedCount, moments.expectedA);
  assert.equal(result.windows[1].expectedCount, moments.expectedB);
});
