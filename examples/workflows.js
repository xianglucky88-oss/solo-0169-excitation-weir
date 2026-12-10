import assert from 'node:assert/strict';
import * as h from '../src/index.js';
const m = h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
const poisson = h.model([0.8, 0.5], [[0, 0], [0, 0]], [[1, 1], [1, 1]]);
const events = [{ at: 0.5, type: 0 }, { at: 0.8, type: 1 }, { at: 1.2, type: 1 }, { at: 1.9, type: 0 }];
const start = h.initial(m, 0);
const runs = {
  history() {
    const state = h.history(m, start, events, 2);
    const rates = h.intensity(m, state);
    assert(rates[0] > 0.8 && rates[1] > 0.5);
    assert.throws(() => h.history(m, start, [events[0], events[0]], 2), RangeError);
    return { state, rates };
  },
  likelihood() {
    assert.throws(() => h.likelihood(m, start, events.slice().reverse(), 2), RangeError);
    assert.throws(() => h.likelihood(m, start, events, 1.9), RangeError);
    const whole = h.likelihood(m, start, events, 2);
    const left = h.likelihood(m, start, events.slice(0, 2), 1);
    const right = h.likelihood(m, left.state, events.slice(2), 2);
    assert(Math.abs(whole.value - left.value - right.value) < 1e-12);
    return { total: whole.value, split: left.value + right.value, counts: whole.counts };
  },
  attribution() {
    assert.throws(() => h.explain(m, start, [events[0], events[0]]), RangeError);
    const result = h.explain(m, start, events);
    assert.equal(result[0].attribution.background, 1);
    assert(result[1].attribution.triggeredByChannel[0] > 0);
    return result;
  },
  simulation() {
    const result = h.simulate(m, start, 10, h.seeded(91));
    assert.deepEqual(h.simulate(m, start, 10, h.seeded(91)), result);
    assert(result.events.length > 0 && result.state.time === 10);
    assert.equal(h.simulate(m, start, 10, h.seeded(91), { maxEvents: 1 }).status, 'event-budget');
    return { status: result.status, count: result.events.length, attempts: result.attempts };
  },
  survival() {
    assert.throws(() => h.quietProbability(m, start, -1), RangeError);
    const state = h.history(m, start, events, 2);
    const result = h.quietProbability(m, state, 3);
    assert(result < Math.exp(-1.3));
    return result;
  },
  quantile() {
    const result = h.arrivalQuantile(m, start, 0.5, 3);
    assert(Math.abs(result - Math.log(2) / 1.3) < 1e-12);
    assert.equal(h.arrivalQuantile(m, start, 0.5, 0.1), null);
    return result;
  },
  calibration() {
    assert.deepEqual(h.rescaledCDF([]), { sampleSize: 0, ksDistance: null });
    const result = h.rescaledCDF(h.likelihood(m, start, events, 2).residuals);
    assert.equal(result.sampleSize, 4);
    assert(result.ksDistance > 0 && result.ksDistance <= 1);
    return result;
  },
  holdout() {
    assert.throws(() => h.compareModels([{ id: 'exciting', model: m }], 0, 4, 3, events), RangeError);
    const result = h.compareModels([{ id: 'exciting', model: m }, { id: 'poisson', model: poisson }], 0, 1, 3, events);
    assert.equal(result.length, 2);
    assert(result.every(row => Number.isFinite(row.value) && row.sampleSize === 2));
    return result;
  },
  stability() {
    const state = h.history(m, start, events, 2);
    const result = h.stability(m);
    assert(result.certifiedSubcritical && result.maximum === 0.55);
    assert.throws(() => h.intensity(poisson, state), RangeError);
    return result;
  },
  exposure() {
    const posterior = h.observe(m, start, events[0]).state;
    assert.throws(() => h.compensator(m, posterior, 0.49), RangeError);
    const area = h.compensator(m, posterior, 2);
    assert(area[1] > 0.75);
    assert.deepEqual(h.compensator(m, posterior, 0.5), [0, 0]);
    return area;
  },
  review() {
    // 分站稳态计数复核：同一通道（通道 0）的两个半开窗口组成一对，整批两对。
    const reviewPairs = [
      { id: 'pair-1', first: { id: 'w1', start: 3, end: 6 }, second: { id: 'w2', start: 7, end: 10 } },
      { id: 'pair-2', first: { id: 'w3', start: 10, end: 13 }, second: { id: 'w4', start: 14, end: 17 } },
    ];
    const warmHistory = [
      { at: 0.5, type: 0 }, { at: 0.8, type: 1 }, { at: 1.2, type: 1 }, { at: 1.9, type: 0 },
    ];
    // A 站持有后段的确认回执；B 站的早期回执暂时支持两种总时长均为 6 的覆盖。
    const stationA = {
      id: 'A',
      receipts: [{ id: 'A-late', status: 'confirmed', segments: [[10, 17]] }],
      events: [
        { at: 4.1, type: 0, id: 'arr-41' },
        { at: 5.2, type: 0 }, { at: 5.8, type: 0 },
        { at: 7.8, type: 0 }, { at: 8.6, type: 0 },
        { at: 10.4, type: 0 }, { at: 11.2, type: 1 }, { at: 12.1, type: 0 },
        { at: 15.2, type: 0 }, { at: 16.1, type: 0 },
      ],
    };
    const stationB = {
      id: 'B',
      receipts: [{
        id: 'B-provisional', status: 'provisional',
        alternatives: [[[3, 6], [7, 10]], [[3, 5], [6, 10]]],
      }],
      events: [
        { at: 4.1, type: 0, id: 'arr-41' }, // 与 A 站同一次到达（显式 id 去重）
        { at: 5.1, type: 0 }, { at: 5.5, type: 0 },
        { at: 7.3, type: 0 }, { at: 8.3, type: 0 }, { at: 8.6, type: 0 }, { at: 9.1, type: 0 }, { at: 9.4, type: 0 },
        { at: 12.5, type: 0 }, { at: 14.4, type: 1 }, { at: 15.9, type: 0 },
      ],
    };
    const input = {
      model: m, channel: 0, start: 0, history: warmHistory, historyEnd: 3,
      pairs: reviewPairs, stations: [stationA, stationB],
    };
    assert(h.stability(m).certifiedSubcritical && h.stability(m).maximum === 0.55);
    const bad = h.model([1, 1], [[2, 0], [0, 0]], [[1, 1], [1, 1]]);
    assert.throws(() => h.reviewStationCounts({ model: bad, channel: 0, pairs: reviewPairs }), RangeError);

    const ambiguous = h.reviewStationCounts(input);
    assert.equal(ambiguous.status, 'ambiguous');
    assert.equal(ambiguous.hypothesisCount, 2);
    assert.equal(ambiguous.inputRecordCount, 21);
    assert.equal(ambiguous.uniqueArrivalCount, 19);
    assert.equal(ambiguous.duplicateCount, 2);
    assert.equal(ambiguous.ambiguity.directionDetermined, false);
    assert.deepEqual(ambiguous.ambiguity.signs, ['positive', 'negative']);
    for (const scenario of ambiguous.scenarios) {
      for (const pair of scenario.pairs) {
        assert(Math.abs(pair.bias - (pair.observedLinkage - pair.modelCovariance)) < 1e-12);
      }
      const mean = scenario.pairs.reduce((sum, pair) => sum + pair.bias, 0) / scenario.pairs.length;
      assert(Math.abs(scenario.meanBias - mean) < 1e-12);
    }

    // 收到确认回执：B 的临时回执被最终有效时段替换，偏差按最终覆盖与记录更新。
    const confirmation = { id: 'B-conf', status: 'confirmed', replaces: 'B-provisional', segments: [[3, 6], [7, 10]] };
    const confirmed = h.reviewStationCounts({ ...input, confirmations: [confirmation] });
    assert.equal(confirmed.status, 'resolved');
    assert.equal(confirmed.hypothesisCount, 1);
    assert(Math.abs(confirmed.meanBias - ambiguous.scenarios[0].meanBias) < 1e-12);
    assert(confirmed.meanBias > 2.7 && confirmed.meanBias < 2.8);
    assert.deepEqual(confirmed.windows.map(w => [w.id, w.observedDuration, w.count]),
      [['w1', 3, 5], ['w2', 3, 6], ['w3', 3, 3], ['w4', 3, 3]]);
    assert(confirmed.pairs[0].bias > 5.5);

    // 换一种站点分工（同样的回执与记录重新分组），结果必须与集中使用一致。
    const regrouped = h.reviewStationCounts({
      model: m, channel: 0, start: 0, history: warmHistory, historyEnd: 3, pairs: reviewPairs,
      stations: [
        { id: 'X', receipts: [stationB.receipts[0]], events: [stationA.events[0], stationB.events[0], stationB.events[1]] },
        { id: 'Y', receipts: [stationA.receipts[0]], events: [...stationA.events.slice(1, 5), ...stationB.events.slice(2, 6)] },
        { id: 'Z', receipts: [], events: [...stationA.events.slice(5), ...stationB.events.slice(6)] },
      ],
    });
    const fingerprint = report => JSON.stringify(report.scenarios.map(s => ({
      coverage: s.coverage, meanBias: s.meanBias, direction: s.direction,
      windows: s.windows.map(w => [w.id, w.observedDuration, w.count, w.expectedCount, w.centered]),
      pairs: s.pairs.map(p => [p.id, p.observedLinkage, p.modelCovariance, p.bias]),
    })));
    assert.equal(fingerprint(ambiguous), fingerprint(regrouped));
    const central = h.reviewStationCounts({
      model: m, channel: 0, start: 0, history: warmHistory, historyEnd: 3, pairs: reviewPairs,
      receipts: [...stationA.receipts, ...stationB.receipts],
      events: [...stationA.events, ...stationB.events],
    });
    assert.equal(fingerprint(ambiguous), fingerprint(central));

    return {
      workflow: 'review',
      reference: { maximumColumnSum: confirmed.stability.maximum, certifiedSubcritical: true, origin: confirmed.origin },
      dedup: { inputRecords: confirmed.inputRecordCount, uniqueArrivals: confirmed.uniqueArrivalCount, duplicateArrivals: confirmed.duplicateCount },
      ambiguous: {
        status: ambiguous.status,
        candidates: ambiguous.scenarios.map(s => ({
          coverage: s.coverage, observedWindowDurations: s.windows.map(w => w.observedDuration),
          meanBias: s.meanBias, direction: s.direction,
          pairBiases: s.pairs.map(p => p.bias),
        })),
        direction: ambiguous.ambiguity,
      },
      confirmed: {
        status: confirmed.status,
        coverage: confirmed.coverage,
        windows: confirmed.windows.map(w => ({
          id: w.id, start: w.start, end: w.end, observedDuration: w.observedDuration,
          count: w.count, expectedCount: w.expectedCount, centered: w.centered,
        })),
        pairs: confirmed.pairs.map(p => ({
          id: p.id, observedLinkage: p.observedLinkage, modelCovariance: p.modelCovariance, bias: p.bias,
        })),
        meanBias: confirmed.meanBias,
        direction: confirmed.direction,
      },
      partitionConsistent: true,
    };
  },
};
const workflowAliases = {
  'station-review': 'review',
  'station-count-review': 'review',
  'count-review': 'review',
  stationCountReview: 'review',
  countReview: 'review',
  reviewStationCounts: 'review',
};
const requestedId = process.argv[2];
const id = workflowAliases[requestedId] ?? requestedId;
if (id && !Object.hasOwn(runs, id)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(id ? runs[id]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
