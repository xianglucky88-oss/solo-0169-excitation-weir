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
  merge() {
    // 四通道原模型；粗分类允许的同组归并为 {0,1} 与 {2,3}，最少只剩 2 个通道。
    const fine = h.model(
      [0.9, 0.7, 0.6, 0.8],
      [[0.10, 0.20, 0.05, 0.02], [0.30, 0.10, 0.04, 0.03],
       [0.02, 0.05, 0.20, 0.10], [0.04, 0.06, 0.30, 0.15]],
      [[2, 1, 3, 4], [1, 2, 2, 3], [3, 2, 1, 2], [4, 3, 2, 1]]);
    const grouping = [[0, 1], [2, 3]];
    const handover = 3;
    const pre = [
      { at: 0.4, type: 0 }, { at: 0.9, type: 2 }, { at: 1.3, type: 1 },
      { at: 2.0, type: 3 }, { at: 2.6, type: 0 },
    ];
    const post = [{ at: 3.4, type: 1 }, { at: 4.1, type: 2 }, { at: 4.8, type: 0 }];

    const plan = h.planChannelMerge(fine, grouping);
    assert.equal(plan.channels, 2);
    assert.equal(plan.minimum, true);
    assert.equal(plan.reduction, 2);
    assert.deepEqual(plan.mergedModel.base, [1.6, 1.4]);
    // 同一对归并通道含 2×2=4 个快慢不同的指数分量。
    assert.deepEqual(plan.mergedModel.alpha[0][0].length, 4);
    assert(plan.mergedModel.beta[0][0].some((b, i) => b !== plan.mergedModel.beta[0][0][(i + 1) % 4]));

    // 集中路径：重放全部记录并迁移到交接时刻。
    const central = h.centralizedTakeover({ model: fine, groups: grouping, start: 0, handover, records: pre });
    const fineStateAtHandover = h.history(fine, h.initial(fine, 0), pre, handover);
    const originalGroups = h.groupedIntensity(fine, fineStateAtHandover, grouping);
    const mergedGroups = h.intensity(central.model, central.state);
    assert(Math.max(...originalGroups.map((x, i) => Math.abs(x - mergedGroups[i]))) < 1e-12);

    const quietOriginal = h.quietProbability(fine, fineStateAtHandover, 6);
    const quietMerged = h.quietProbability(central.model, central.state, 6);
    assert(Math.abs(quietOriginal - quietMerged) < 1e-12);

    // 两种不同站点分工：按记录分片与交错分片，结果都与集中一致。
    const byIndex = h.partitionRecords(pre, (event, i) => ['A', 'B', 'C'][i % 3]);
    const byRange = h.partitionRecords(pre, (event, i) => (i < 2 ? 'north' : 'south'));
    const stationA = h.crossStationTakeover({ model: fine, groups: grouping, start: 0, handover, stations: byIndex });
    const stationB = h.crossStationTakeover({ model: fine, groups: grouping, start: 0, handover, stations: byRange });
    assert(h.sameTakeoverState(central.state, stationA.state, 1e-12));
    assert(h.sameTakeoverState(central.state, stationB.state, 1e-12));
    assert.equal(stationA.stations.reduce((n, s) => n + s.log.length, 0), pre.length);
    // 跨站时间重叠记录必须拒绝。
    assert.throws(() => h.crossStationTakeover({
      model: fine, groups: grouping, handover,
      stations: [{ id: 'a', records: [{ at: 1, type: 0 }] }, { id: 'b', records: [{ at: 1, type: 1 }] }],
    }), RangeError);
    // 跨组合并或漏分组必须拒绝。
    assert.throws(() => h.planChannelMerge(fine, [[0, 1], [2]]), RangeError);
    assert.throws(() => h.planChannelMerge(fine, [[0, 1], [1, 2, 3]]), RangeError);

    // 交接后用新编号处理到达（逐条日志的原通道来源用于精确路由），联合规律一致。
    const review = h.runDualReview({
      model: fine, groups: grouping, handover, preEvents: pre, postEvents: post, end: 6,
    });
    assert.equal(review.review.verdict, 'consistent');
    assert(review.review.checks.every(c => c.ok !== false));
    const finalMergedAtEnd = h.decay(review.model, review.takeover.state, 6);
    const finalMergedGroups = h.intensity(review.model, finalMergedAtEnd);
    const finalFineState = h.history(fine, fineStateAtHandover, post, 6);
    const finalOriginalGroups = h.groupedIntensity(fine, finalFineState, grouping);
    assert(Math.max(...finalOriginalGroups.map((x, i) => Math.abs(x - finalMergedGroups[i]))) < 1e-10);

    // 原模型与原始日志释放后：仅凭归并束仍可查询各组强度与窗口静默概率。
    const bundleText = h.serializeMergedBundle(central.model, central.state);
    const restored = h.parseMergedBundle(bundleText);
    const releasedGroups = h.intensity(restored.model, restored.state);
    const releasedQuiet = h.quietProbability(restored.model, restored.state, 6);
    assert(Math.max(...releasedGroups.map((x, i) => Math.abs(x - mergedGroups[i]))) < 1e-15);
    assert(Math.abs(releasedQuiet - quietMerged) < 1e-15);

    // 归并模型也可独立做有界采样（只出现新编号 0/1）。
    const mergedSim = h.simulate(central.model, central.state, handover + 4, h.seeded(2026));
    assert(mergedSim.events.every(e => e.type === 0 || e.type === 1));

    return {
      channels: plan.channels,
      componentShape: plan.mergedModel.alpha.map(row => row.map(comps => comps.length)),
      handoverGroups: mergedGroups.map(x => Number(x.toFixed(10))),
      quietTo6: Number(quietMerged.toExponential(6)),
      stationPartitions: [byIndex.map(s => [s.id, s.records.length]), byRange.map(s => [s.id, s.records.length])],
      postReview: review.review.verdict,
      releasedQuery: { groups: releasedGroups.map(x => Number(x.toFixed(10))), quiet: Number(releasedQuiet.toExponential(6)) },
      mergedSimulation: { status: mergedSim.status, count: mergedSim.events.length },
    };
  },
  review() {
    const fine = h.model(
      [0.9, 0.7, 0.6, 0.8],
      [[0.10, 0.20, 0.05, 0.02], [0.30, 0.10, 0.04, 0.03],
       [0.02, 0.05, 0.20, 0.10], [0.04, 0.06, 0.30, 0.15]],
      [[2, 1, 3, 4], [1, 2, 2, 3], [3, 2, 1, 2], [4, 3, 2, 1]]);
    const grouping = [[0, 1], [2, 3]];
    const handover = 3;
    const pre = [{ at: 0.4, type: 0 }, { at: 0.9, type: 2 }, { at: 1.3, type: 1 }, { at: 2.6, type: 0 }];
    const post = [{ at: 3.4, type: 1 }, { at: 4.1, type: 2 }, { at: 4.8, type: 0 }];
    const baseline = h.runDualReview({
      model: fine, groups: grouping, handover, preEvents: pre, postEvents: post, end: 6,
    });
    assert.equal(baseline.review.verdict, 'consistent');
    const clone = value => JSON.parse(JSON.stringify(value));

    // 交接前历史偏差：只改交接起点与首条到达前读数，响应回执保持一致。
    const historyTakeover = clone(baseline.takeover);
    historyTakeover.windows[0].intensity[0] += 0.3;
    historyTakeover.receipts[0].intensity[0] += 0.3;
    const historyVerdict = h.reconcileReview({ handover, original: baseline.original, takeover: historyTakeover });
    assert.equal(historyVerdict.verdict, 'history');

    // 新到达响应偏差：基线一致，只改第二条到达的响应跳变。
    const responseTakeover = clone(baseline.takeover);
    responseTakeover.receipts[1].response[0] += 0.25;
    const responseVerdict = h.reconcileReview({ handover, original: baseline.original, takeover: responseTakeover });
    assert.equal(responseVerdict.verdict, 'response');

    // 两处都有。
    const bothTakeover = clone(baseline.takeover);
    bothTakeover.windows[0].intensity[1] += 0.2;
    bothTakeover.receipts[0].intensity[1] += 0.2;
    bothTakeover.receipts[2].response[1] += 0.2;
    const bothVerdict = h.reconcileReview({ handover, original: baseline.original, takeover: bothTakeover });
    assert.equal(bothVerdict.verdict, 'both');

    // 回执不足以区分：只剩窗口总读数偏差，逐条响应与分组强度字段缺失 -> 待确认。
    const sparseOriginal = clone(baseline.original);
    const sparseTakeover = clone(baseline.takeover);
    sparseTakeover.windows[2].compensator[0] += 0.5;
    for (const receipt of [...sparseOriginal.receipts, ...sparseTakeover.receipts]) {
      delete receipt.response;
      delete receipt.intensity;
    }
    const pendingVerdict = h.reconcileReview({ handover, original: sparseOriginal, takeover: sparseTakeover });
    assert.equal(pendingVerdict.verdict, 'pending');
    assert.equal(pendingVerdict.verdictLabel, '待确认');

    // 物理故障复现：接管端丢失原通道来源、按粗分类整分量跳变，
    // 与原系统锁定并跑后，回执响应必然不一致 -> 判定为新到达响应问题。
    const plan = h.planChannelMerge(fine, grouping);
    const central = h.centralizedTakeover({ model: fine, groups: grouping, start: 0, handover, records: pre });
    let coarseState = central.state;
    const coarseReceipts = baseline.original.receipts.map((originalReceipt, i) => {
      const event = post[i];
      const before = h.decay(plan.mergedModel, coarseState, event.at);
      const groupsAt = h.intensity(plan.mergedModel, before);
      const step = h.observe(plan.mergedModel, coarseState, { at: event.at, type: plan.of[event.type] });
      coarseState = step.state;
      return {
        seq: i, at: event.at, channel: plan.of[event.type],
        intensity: groupsAt, rate: step.rate,
        response: plan.mergedModel.alpha.map(row => row[plan.of[event.type]].reduce((s, x) => s + x, 0)),
      };
    });
    const coarseVerdict = h.reconcileReview({
      handover,
      original: baseline.original,
      takeover: { receipts: coarseReceipts, windows: baseline.takeover.windows },
    });
    assert.ok(['response', 'both', 'pending'].includes(coarseVerdict.verdict));

    return {
      baseline: baseline.review.verdict,
      history: historyVerdict.verdict,
      response: responseVerdict.verdict,
      both: bothVerdict.verdict,
      pending: pendingVerdict.verdict,
      coarseJumpFault: coarseVerdict.verdict,
      labels: h.REVIEW_VERDICTS,
    };
  },
};
const id = process.argv[2];
if (id && !Object.hasOwn(runs, id)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(id ? runs[id]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
