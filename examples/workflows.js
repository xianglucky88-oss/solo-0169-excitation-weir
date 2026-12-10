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
  windowed() {
    // Same seed/start as the one-shot simulation; arbitrary cuts must not change
    // the event stream, only the window that delivers each event.
    const seed = 91;
    const whole = h.simulate(m, start, 10, h.seeded(seed));
    const cuts = [0, 2.5, 5.5, 8, 10];
    const split = h.simulateWindows(m, h.initial(m, 0), cuts, h.seeded(seed));
    assert.deepEqual(split.events, whole.events);
    assert.equal(split.status, whole.status);
    assert.equal(split.windows.length, cuts.length - 1);
    // Seed-number path and JSON checkpoint chain (process-switch record format).
    const bySeed = h.simulateWindows(m, h.initial(m, 0), cuts, seed);
    assert.deepEqual(bySeed.events, whole.events);
    const recordChain = h.continueWindows(
      m, JSON.parse(JSON.stringify(h.createWindowRecord(m, h.initial(m, 0), cuts, seed))));
    assert.deepEqual(recordChain.events, whole.events);
    // Every window tail exposes the conditional intensity at the cut.
    for (const window of split.windows) {
      const rates = h.intensity(m, window.state);
      assert(rates.every(Number.isFinite));
      const expected = h.intensity(m, h.history(m, h.initial(m, 0),
        whole.events.filter(event => event.at < window.end), window.end));
      assert.deepEqual(rates.map(x => Number(x.toFixed(12))), expected.map(x => Number(x.toFixed(12))));
    }
    // Boundary ownership: an event exactly on a cut is delivered by the window
    // starting at that cut (the previous window's tail excludes it).
    const boundaryEvent = whole.events[5];
    const boundaryCuts = [0, boundaryEvent.at, 10];
    const boundary = h.simulateWindows(m, h.initial(m, 0), boundaryCuts, seed);
    assert.deepEqual(boundary.events, whole.events);
    assert(boundary.windows[0].events.every(event => event.at < boundaryEvent.at));
    assert(boundary.windows[1].events.some(event =>
      event.at === boundaryEvent.at && event.type === boundaryEvent.type));
    return {
      status: split.status,
      wholeCount: whole.events.length,
      windowCounts: split.windows.map(window => window.events.length),
      boundaryAt: boundaryEvent.at,
      match: true,
    };
  },
};
const ALIASES = {
  windows: 'windowed',
  chunked: 'windowed',
  checkpoint: 'windowed',
  'window-split': 'windowed',
  'window-sim': 'windowed',
  'window-simulation': 'windowed',
  'windowed-simulation': 'windowed',
  'simulate-windows': 'windowed',
  'window-continuation': 'windowed',
  resume: 'windowed',
};
const id = ALIASES[process.argv[2]] ?? process.argv[2];
if (id && !Object.hasOwn(runs, id)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(id ? runs[id]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
