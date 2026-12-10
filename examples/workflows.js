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
  multistationFit() {
    // 两个试验、各由两个站点接力，前段回执故意晚于后段。
    const fitBase = [0.6, 0.4];
    const fitDecays = [[2, 1], [1, 2]];
    const generating = h.model(fitBase, [[0.3, 0.15], [0.1, 0.2]], fitDecays);
    const caps = [0.5, 0.5];
    const fitWindows = [{ id: 'w1', lower: 0, upper: 8 }, { id: 'w2', lower: 8, upper: 16 }];
    const entries = [];
    const hubs = [];
    for (const seed of [31, 59]) {
      const stream = h.simulate(generating, h.initial(generating, 0), 16, h.seeded(seed),
        { maxEvents: 100000, maxProposals: 1000000 }).events;
      const hub = h.createTrialHub({ trialId: `trial-${seed}`, size: 2, start: 0, baseRate: fitBase, decays: fitDecays, windows: fitWindows });
      // 前段（0-8）与后段（8-16）分别由两个站点采集。
      const first = (() => {
        const c = h.createCollector({ size: 2, decays: fitDecays, start: 0, trialId: `trial-${seed}`, stationId: 'A' });
        const ws = h.createWindowState(2, fitWindows);
        for (const e of stream.filter(x => x.at < 8)) h.ingest(c, fitBase, e, ws);
        h.finish(c, fitBase, ws, 8);
        return h.segmentPacket(c, ws);
      })();
      const second = (() => {
        const c = h.createCollector({ size: 2, decays: fitDecays, start: 8, trialId: `trial-${seed}`, stationId: 'B', startTails: first.handoverTails });
        const ws = h.createWindowState(2, fitWindows);
        for (const e of stream.filter(x => x.at >= 8)) h.ingest(c, fitBase, e, ws);
        h.finish(c, fitBase, ws, 16);
        return h.segmentPacket(c, ws);
      })();
      h.receiveSegment(hub, second); // 后段先到
      assert.equal(h.windowStatus(hub, 'w1').complete, false);
      assert.equal(h.collectWindowStats(hub, 'w2'), null); // 证据未齐
      h.receiveSegment(hub, first); // 前段晚到，链路补齐
      for (const w of fitWindows) assert.equal(h.windowStatus(hub, w.id).complete, true);
      hubs.push(hub);
      for (const w of fitWindows) entries.push({ trialId: `trial-${seed}`, windowId: w.id, stats: h.collectWindowStats(hub, w.id) });
    }
    const report = h.fitSharedAmplitudes({ base: fitBase, decays: fitDecays, caps, entries, toleranceLL: 0.5, constraint: 'mass' });
    for (let j = 0; j < 2; j++) {
      const offspringMass = report.alpha.reduce((sum, row, i) => sum + row[j] / fitDecays[i][j], 0);
      assert(offspringMass <= caps[j] + 1e-9);
    }
    // 复核：证据齐备后，最优幅度应被同一近优模型接受。
    const verdict = h.verifyAmplitudes({
      base: fitBase, decays: fitDecays, caps, candidate: report.alpha, entries,
      optimalLogLikelihood: report.optimalLogLikelihood, toleranceLL: 0.5, evidenceComplete: true,
      constraint: 'mass',
    });
    assert.equal(verdict.verdict, 'accepted');
    // 接续评分与集中式记录评分一致。
    const delivered = report.model;
    const statsPath = h.centralizedScoreFromStats(delivered, entries.map(e => e.stats));
    assert(Number.isFinite(statsPath) && Math.abs(statsPath - report.optimalLogLikelihood) < 1e-9);
    return {
      optimalLogLikelihood: report.optimalLogLikelihood,
      amplitudes: report.alpha,
      nearOptimalEdges: report.nearOptimal.ranges.map(r => ({ edge: [r.target, r.source], lower: r.lower, upper: r.upper })),
      verification: verdict.verdict,
    };
  },
};
const id = process.argv[2];
if (id && !Object.hasOwn(runs, id)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(id ? runs[id]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
