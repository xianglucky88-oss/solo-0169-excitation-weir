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
  extinction() {
    // 超临界两通道连锁：由通道 0 的一次触发开始，无历史、无新背景到达。
    const explosive = h.model([0, 0], [[1.4, 0.2], [0.3, 0.9]], [[1, 1], [1, 1]]);
    const report = h.cascadeReport(explosive, 0);
    assert(Number.isFinite(report.logExtinction) && report.logExtinction < 0);
    assert(report.expectedArrivals.every(Number.isFinite));
    assert(report.unconditionalExpectedArrivals.some(x => !Number.isFinite(x)));

    // 前缀：超临界模型下观察到一个触发后，区分“确认静默”与“尚未回报完整”。
    let state = h.initial(explosive, 0);
    state = h.observe(explosive, state, { at: 0, type: 0 }).state;
    const provisional = h.prefixReport(explosive, state, { complete: false, observedCounts: [1, 0] });
    assert.equal(provisional.complete, false);
    assert.equal(provisional.expectedTotalArrivals, undefined);
    const settled = h.history(explosive, state, [], 4);
    const confirmed = h.prefixReport(explosive, settled, { complete: true, observedCounts: [1, 0] });
    assert(confirmed.logExtinction > provisional.logExtinction);
    assert(confirmed.expectedFutureArrivals.every(Number.isFinite));

    // 分站采集：记录留本地，仅汇总充分统计量，结果与集中分析一致。
    const a = h.station({ id: 'A', model: explosive });
    const b = h.station({ id: 'B', model: explosive });
    a.record({ at: 0, type: 0 });
    a.confirmQuiet(4); b.confirmQuiet(4);
    const federated = h.federatedReport(explosive, [a.snapshot(), b.snapshot()]);
    assert.equal(federated.complete, true);
    assert(Math.abs(federated.logExtinction - confirmed.logExtinction) < 1e-12);
    return { report, provisional, confirmed, federated };
  },
};
const id = process.argv[2];
if (id && !Object.hasOwn(runs, id)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(id ? runs[id]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
