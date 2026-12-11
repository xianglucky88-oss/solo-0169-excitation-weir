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
  mixed() {
    // Mixed holdout log: channel 0 is per-event with a quota that pauses its
    // next window after a hit; channel 1 is count-only with late closed totals.
    const mixedModel = h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
    const mixedStart = h.initial(mixedModel, 0);
    const generated = h.simulateMixedLog(mixedModel, mixedStart, {
      end: 5, windowLength: 1, seed: 20261211,
      channels: [
        { channel: 0, mode: 'event', quota: 2 },
        { channel: 1, mode: 'count', quota: 2 },
      ],
      countReceipt: (wi, w) => w.end + 0.8,
    });
    const log = generated.log;
    const central = h.jointLogScore(mixedModel, mixedStart, log, { plan: generated.plan });
    const segmented = h.scoreMixedLogSegments(mixedModel, mixedStart, log, 4, { plan: generated.plan });
    assert(segmented.equal, `segmented score mismatch ${segmented.maxAbsDiff}`);
    assert(segmented.maxAbsDiff < 1e-12);

    // Raw records stay at their window-owning node; only the JSON handoff
    // crosses between segments, and the score matches centralized processing.
    const inRange = (r, a, b) => r.start >= a && r.end <= b;
    const windowOfEvent = at => generated.truth.windows.find(w => at >= w.start && at < w.end);
    const nodeChunk = (a, b) => ({
      windows: log.windows.filter(w => w.start >= a && w.end <= b),
      events: log.events.filter(e => {
        const w = windowOfEvent(e.at);
        return w && w.start >= a && w.end <= b;
      }),
      quotaReports: log.quotaReports.filter(r => inRange(r, a, b)),
      countReports: log.countReports.filter(r => inRange(r, a, b)),
    });
    let handoff = h.createMixedCursor(mixedModel, mixedStart, generated.plan);
    const first = h.processMixedSegment(mixedModel, handoff, { log: nodeChunk(0, 3), end: 3 });
    handoff = JSON.parse(JSON.stringify(first.handoff));
    const second = h.processMixedSegment(mixedModel, handoff, { log: nodeChunk(3, 5), end: 5 });
    assert(Math.abs(second.value - central.value) < 1e-10);

    // Operator board: publish a forecast from information at t=2, then query
    // again after the t=3.8 supplementary count arrives. The publication stays
    // frozen at its as-published result.
    const board = h.createForecastBoard(mixedModel, mixedStart, log, {
      plan: generated.plan, forecast: { samples: 6000 },
    });
    const published = board.publish({ id: 'mixed-pub-1', asOf: 2, start: 2, end: 3 });
    assert(published.result.probability === 0, 'w2 should be fully throttled/count-only');
    const afterSupplement = board.query({ asOf: 3.9, start: 3.9, end: 4.9 });
    const retrieved = board.getPublication('mixed-pub-1');
    assert.equal(retrieved.result.probability, published.result.probability);
    assert(Object.isFrozen(retrieved));
    assert(Number.isFinite(afterSupplement.probability) &&
      afterSupplement.probability >= 0 && afterSupplement.probability <= 1);

    // Same as-of forecast through a cursor built by the segmented continuation.
    const cursor = h.buildAsOfCursor(mixedModel, mixedStart, log, 3, { plan: generated.plan });
    const atThree = h.forecastArrivalRecord(mixedModel, cursor, { asOf: 3, start: 3, end: 4 }, { samples: 6000 });
    assert(Math.abs(atThree.probability - board.query({ asOf: 3, start: 3, end: 4 }).probability) < 1e-12);

    return {
      score: central.value,
      segmentMaxAbsDiff: segmented.maxAbsDiff,
      nodeSplitScore: second.value,
      blocks: central.components.length,
      publishedAt2: published.result.probability,
      forecastAt3: atThree.probability,
      forecastAfterSupplementAt3_9: afterSupplement.probability,
      publications: board.listPublications().length,
    };
  },
};
const id = process.argv[2];
if (id && !Object.hasOwn(runs, id)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(id ? runs[id]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
