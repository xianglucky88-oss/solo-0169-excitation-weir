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
  sharedRoots() {
    // 两组互不重叠事件之间，共享同一背景根的配对数的条件期望。
    const groupA = [events[0], events[2]];
    const groupB = [events[1], events[3]];
    const graph = h.parentGraph(m, start, events);
    const result = h.sharedRootExpectation(graph, groupA, groupB);
    assert(result.value >= 0 && result.pairs.length === groupA.length * groupB.length);
    assert(result.pairs.every(pair => pair.probability >= 0 && pair.probability <= 1));
    // 与逐对合并概率查询一致。
    const full = h.summarizeSegment(m, graph, { exposed: events, groups: [groupA, groupB], endTime: 2 });
    assert(Math.abs(h.pairProbability(full.reduced, groupA[0], groupB[0]) - result.pairs[0].probability) < 1e-12);
    return { expectation: result.value, pairs: result.pairs };
  },
  handoff() {
    // 切片交接：两个相邻片段的摘要合并后，与集中分析给出相同的同根期望，
    // 且交接规模只依赖保留事件数，不随片段内事件数增长。
    const groupA = [events[0], events[2]];
    const groupB = [events[1], events[3]];
    const cut = 1;
    const leftEvents = events.filter(e => e.at < cut);
    const rightEvents = events.filter(e => e.at >= cut);
    const leftState = h.history(m, start, leftEvents, cut);
    const left = h.summarizeSegment(m, h.parentGraph(m, start, leftEvents), {
      exposed: leftEvents,
      groups: [groupA.filter(e => e.at < cut), groupB.filter(e => e.at < cut)],
      endTime: cut,
    });
    const right = h.summarizeSegment(m, h.parentGraph(m, leftState, rightEvents), {
      exposed: rightEvents,
      groups: [groupA.filter(e => e.at >= cut), groupB.filter(e => e.at >= cut)],
      endTime: 2,
    });
    const merged = h.mergeSummaries(m, left, right);
    const central = h.sharedRootExpectation(h.parentGraph(m, start, events), groupA, groupB);
    assert(Math.abs(merged.localSum - central.value) < 1e-12);
    return { merged: merged.localSum, central: central.value, retainedNodes: merged.reduced.nodes.length };
  },
  verification() {
    // 自适应核验：在预算内最小化结束时的预期平方误差。
    const groupA = [events[0], events[2]];
    const groupB = [events[1], events[3]];
    const graph = h.parentGraph(m, start, events);
    const summary = h.summarizeSegment(m, graph, { exposed: events, groups: [groupA, groupB], endTime: 2 });
    const membership = new Map([
      ...groupA.map(e => [`${e.at}#${e.type}`, 'A']),
      ...groupB.map(e => [`${e.at}#${e.type}`, 'B']),
    ]);
    const candidates = [
      { earlier: events[0], later: events[1], cost: 1 },
      { earlier: events[2], later: events[3], cost: 1 },
    ];
    let session = h.verifier(summary.reduced, membership, candidates, 2);
    const initial = session.estimate.estimate;
    assert(['verify', 'stop'].includes(session.advice.action));
    if (session.advice.action === 'verify') {
      session = session.report(session.advice.candidateIndex, true);
    }
    assert(session.estimate.variance >= 0);
    assert.equal(h.verifier(summary.reduced, membership, candidates, 0).advice.action, 'stop');
    return { initial, advice: session.advice, remainingBudget: session.remainingBudget };
  },
};
const id = process.argv[2];
if (id && !Object.hasOwn(runs, id)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(id ? runs[id]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
