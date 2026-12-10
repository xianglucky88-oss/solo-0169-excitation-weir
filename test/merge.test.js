import test from 'node:test';
import assert from 'node:assert/strict';
import * as h from '../src/index.js';

// 确定性随机源（与 src/random.js 同算法的独立副本，用于性质测试）。
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return (((value ^ (value >>> 14)) >>> 0) + 0.5) / 2 ** 32;
  };
}

function randomModel(rand, size) {
  const base = Array.from({ length: size }, () => 0.2 + rand() * 0.9); // 背景率严格为正
  const alpha = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => (rand() < 0.35 ? 0 : 0.02 + rand() * 0.4)));
  const beta = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => 0.5 + rand() * 3));
  return h.model(base, alpha, beta);
}

function randomGroups(rand, size) {
  // 随机划分：每个通道随机投入一个组，再保证每组非空并规范化。
  const k = 1 + Math.floor(rand() * Math.min(3, size));
  const assignment = Array.from({ length: size }, () => Math.floor(rand() * k));
  for (let g = 0; g < k; g += 1) {
    if (!assignment.includes(g)) assignment[Math.floor(rand() * size)] = g;
  }
  return assignment;
}

function maxVecDelta(a, b) {
  return Math.max(...a.map((x, i) => Math.abs(x - b[i])));
}

test('groups normalize partitions, assignments and object forms', () => {
  const g1 = h.normalizeGroups([[0, 1], [2, 3]], 4);
  assert.equal(g1.count, 2);
  assert.deepEqual(g1.members, [[0, 1], [2, 3]]);
  assert.deepEqual(g1.of, [0, 0, 1, 1]);

  const g2 = h.normalizeGroups([0, 0, 1, 1], 4);
  assert.deepEqual(g2.members, g1.members);
  assert.deepEqual(g2.of, g1.of);

  // 归属数组使用不连续组号时按首次出现规范化。
  const g2b = h.normalizeGroups([0, 3, 3, 2], 4);
  assert.equal(g2b.count, 3);
  assert.deepEqual(g2b.members, [[0], [1, 2], [3]]);
  assert.deepEqual(g2b.of, [0, 1, 1, 2]);
  const sparsePlan = h.planChannelMerge(h.model([0.5, 0.5, 0.5, 0.5],
    Array.from({ length: 4 }, () => [0.1, 0.1, 0.1, 0.1]),
    Array.from({ length: 4 }, () => [1, 1, 1, 1])), [0, 3, 3, 2]);
  assert.equal(sparsePlan.channels, 3);

  const g3 = h.normalizeGroups([{ channels: [2, 3] }, { channels: [0, 1] }], 4);
  assert.deepEqual(g3.members, [[2, 3], [0, 1]]);

  assert.throws(() => h.normalizeGroups([[0, 1], [2]], 4), RangeError); // 漏通道
  assert.throws(() => h.normalizeGroups([[0, 1], [1, 2, 3]], 4), RangeError); // 重复归属
  assert.throws(() => h.normalizeGroups([[0, 9]], 4), RangeError); // 越界
  assert.throws(() => h.normalizeGroups([[], [0, 1, 2, 3]], 4), RangeError); // 空组
  assert.throws(() => h.normalizeGroups([[0, 1, 2, 3]], 3), RangeError); // 编号越界
});

test('merge plan delivers the minimum channel count with multi-rate pair kernels', () => {
  const m = h.model([0.9, 0.7, 0.6, 0.8],
    [[0.1, 0.2, 0.05, 0.02], [0.3, 0.1, 0.04, 0.03],
     [0.02, 0.05, 0.2, 0.1], [0.04, 0.06, 0.3, 0.15]],
    [[2, 1, 3, 4], [1, 2, 2, 3], [3, 2, 1, 2], [4, 3, 2, 1]]);
  const groups = [[0, 1], [2, 3]];
  const plan = h.planChannelMerge(m, groups);
  assert.equal(plan.channels, 2);
  assert.equal(plan.minimum, true);
  assert.equal(plan.reduction, 2);
  assert.equal(plan.model.kind, undefined); // 原模型保持原通道运行
  assert.equal(plan.mergedModel.kind, 'merged');
  assert.deepEqual(plan.mergedModel.base, [1.6, 1.4]); // 背景率为正且按组求和
  assert.deepEqual(plan.mergedModel.alpha.map(r => r.map(c => c.length)), [[4, 4], [4, 4]]);
  assert.equal(plan.mergedModel.beta[0][0].length, 4); // 同一归并对可有多种衰减快慢
  assert.equal(plan.mergedModel.kernels[0][0].length, 4);
  assert.deepEqual(
    plan.mergedModel.kernels[0][0].map(c => [c.target, c.source]),
    [[0, 0], [0, 1], [1, 0], [1, 1]]);
  assert.equal(plan.mapping, plan.of);
  // 归属数组形式得到同一个等价模型键。
  const alt = h.planChannelMerge(m, [0, 0, 1, 1]);
  assert.equal(alt.mergedModel.key, plan.mergedModel.key);
  // 漏分组或重复归属必须拒绝（任意合法划分本身都是允许的同组集合）。
  assert.throws(() => h.planChannelMerge(m, [[0, 1], [2]]), RangeError);
  assert.throws(() => h.planChannelMerge(m, [[0, 1], [1, 2, 3]]), RangeError);
  assert.throws(() => h.planChannelMerge(m, [[0, 1], [2, 3, 4]]), RangeError);
});

test('migrated merged state matches grouped original intensity and quiet for random histories', () => {
  const rand = rng(1234);
  for (let trial = 0; trial < 25; trial += 1) {
    const size = 2 + Math.floor(rand() * 4);
    const m = randomModel(rand, size);
    const assignment = randomGroups(rand, size);
    const groups = h.normalizeGroups(assignment, size);
    const k = groups.count;
    const eventCount = 1 + Math.floor(rand() * 12);
    const events = [];
    let t = 0.1;
    for (let i = 0; i < eventCount; i += 1) {
      t += 0.05 + rand() * 0.4;
      events.push({ at: Number(t.toFixed(9)), type: Math.floor(rand() * size) });
    }
    const handover = t + 0.5 + rand();
    const end = handover + 1 + rand() * 4;

    const fineState = h.history(m, h.initial(m, 0), events, handover);
    const takeover = h.centralizedTakeover({ model: m, groups: assignment, start: 0, handover, records: events });

    const originalGroups = h.groupedIntensity(m, fineState, groups);
    const mergedGroups = h.intensity(takeover.model, takeover.state);
    assert.ok(maxVecDelta(originalGroups, mergedGroups) < 1e-10,
      `trial ${trial} intensity mismatch ${maxVecDelta(originalGroups, mergedGroups)}`);

    const fineExposure = h.groupVector(h.compensator(m, fineState, end), groups);
    const mergedExposure = h.compensator(takeover.model, takeover.state, end);
    assert.ok(maxVecDelta(fineExposure, mergedExposure) < 1e-9, `trial ${trial} exposure mismatch`);

    const quietFine = h.quietProbability(m, fineState, end);
    const quietMerged = h.quietProbability(takeover.model, takeover.state, end);
    assert.ok(Math.abs(quietFine - quietMerged) < 1e-12, `trial ${trial} quiet mismatch`);

    assert.equal(takeover.state.time, handover); // 同一交接时刻接着运行
    assert.equal(takeover.model.size, k);
  }
});

test('post-handover arrivals with new numbering stay exactly equivalent with source routing', () => {
  const m = h.model([0.9, 0.7, 0.6, 0.8],
    [[0.1, 0.2, 0.05, 0.02], [0.3, 0.1, 0.04, 0.03],
     [0.02, 0.05, 0.2, 0.1], [0.04, 0.06, 0.3, 0.15]],
    [[2, 1, 3, 4], [1, 2, 2, 3], [3, 2, 1, 2], [4, 3, 2, 1]]);
  const groups = [[0, 1], [2, 3]];
  const handover = 3;
  const pre = [{ at: 0.4, type: 0 }, { at: 0.9, type: 2 }, { at: 1.3, type: 1 }, { at: 2.6, type: 0 }];
  const post = [{ at: 3.4, type: 1 }, { at: 4.1, type: 2 }, { at: 4.8, type: 0 }, { at: 5.6, type: 3 }];

  const review = h.runDualReview({ model: m, groups, handover, preEvents: pre, postEvents: post, end: 7 });
  assert.equal(review.review.verdict, 'consistent');
  assert.ok(review.review.checks.every(c => c.ok !== false));
  assert.equal(review.review.findings.length, 0);

  // 逐条锁定比较每个到达前的组强度。
  const fineState0 = h.history(m, h.initial(m, 0), pre, handover);
  let fineState = fineState0;
  let mergedState = h.reshapeFineState(review.model, fineState0);
  for (const event of post) {
    const beforeFine = h.decay(m, fineState, event.at);
    const beforeMerged = h.decay(review.model, mergedState, event.at);
    const gf = h.groupedIntensity(m, beforeFine, groups);
    const gm = h.intensity(review.model, beforeMerged);
    assert.ok(maxVecDelta(gf, gm) < 1e-12);
    fineState = h.observe(m, fineState, event).state;
    mergedState = h.observe(review.model, mergedState,
      { at: event.at, type: review.model.of[event.type], source: event.type }).state;
  }
  const atEndFine = h.decay(m, fineState, 7);
  const atEndMerged = h.decay(review.model, mergedState, 7);
  assert.ok(maxVecDelta(h.groupedIntensity(m, atEndFine, groups), h.intensity(review.model, atEndMerged)) < 1e-11);
  assert.ok(Math.abs(h.quietProbability(m, atEndFine, 9) - h.quietProbability(review.model, atEndMerged, 9)) < 1e-12);
});

test('coupled simulated future stream preserves grouped law pathwise', () => {
  const rand = rng(99);
  const m = randomModel(rand, 3);
  const groups = h.normalizeGroups([[0, 2], [1]], 3); // 含一个不合并的组
  const handover = 2;
  const pre = [{ at: 0.3, type: 0 }, { at: 1.1, type: 2 }, { at: 1.7, type: 0 }];
  const preState = h.history(m, h.initial(m, 0), pre, handover);
  const future = h.simulate(m, preState, 8, h.seeded(31337), { maxEvents: 200 });
  assert.ok(future.events.length > 0);

  const plan = h.planChannelMerge(m, groups);
  let fineState = preState;
  let mergedState = h.reshapeFineState(plan.mergedModel, preState);
  for (const event of future.events) {
    fineState = h.observe(m, fineState, event).state;
    mergedState = h.observe(plan.mergedModel, mergedState,
      { at: event.at, type: plan.mergedModel.of[event.type], source: event.type }).state;
  }
  const fineEnd = h.decay(m, fineState, 8);
  const mergedEnd = h.decay(plan.mergedModel, mergedState, 8);
  assert.ok(maxVecDelta(h.groupedIntensity(m, fineEnd, groups), h.intensity(plan.mergedModel, mergedEnd)) < 1e-9);
});

test('different station divisions agree with centralized processing', () => {
  const rand = rng(777);
  const m = randomModel(rand, 4);
  const groups = [[0, 1], [2, 3]];
  const handover = 5;
  const records = [];
  let t = 0.2;
  for (let i = 0; i < 14; i += 1) {
    t += 0.12 + rand() * 0.25;
    records.push({ at: Number(t.toFixed(9)), type: Math.floor(rand() * 4) });
  }
  assert.ok(t < handover);

  const central = h.centralizedTakeover({ model: m, groups, start: 0, handover, records });
  const contiguous = h.partitionRecords(records, (e, i) => (i < 5 ? 'north' : i < 10 ? 'middle' : 'south'));
  const interleaved = h.partitionRecords(records, (e, i) => ['a', 'b', 'c'][i % 3]);
  const timeChunks = [
    { id: 'early', records: records.filter(e => e.at < 2) },
    { id: 'mid', records: records.filter(e => e.at >= 2 && e.at < 3.5) },
    { id: 'late', records: records.filter(e => e.at >= 3.5) },
  ].filter(s => s.records.length);
  const s1 = h.crossStationTakeover({ model: m, groups, start: 0, handover, stations: contiguous });
  const s2 = h.crossStationTakeover({ model: m, groups, start: 0, handover, stations: interleaved });
  const s3 = h.crossStationTakeover({ model: m, groups, start: 0, handover, stations: timeChunks });

  for (const other of [s1, s2, s3]) {
    assert.equal(other.model.key, central.model.key);
    assert.ok(h.sameTakeoverState(central.state, other.state, 1e-10));
    assert.ok(Math.abs(h.quietProbability(central.model, central.state, 9) -
      h.quietProbability(other.model, other.state, 9)) < 1e-12);
  }
  // 逐条日志留在各站，条数总和等于输入。
  const logCount = s2.stations.reduce((n, s) => n + s.log.length, 0);
  assert.equal(logCount, records.length);
  assert.deepEqual(s2.stations.map(s => s.id).sort(), ['a', 'b', 'c']);
  // 同一时刻记录跨站重叠 -> 拒绝。
  assert.throws(() => h.crossStationTakeover({
    model: m, groups, handover,
    stations: [{ id: 'x', records: [records[0]] }, { id: 'y', records: [records[0]] }],
  }), RangeError);
});

test('merged model runs standalone through the existing runtime API', () => {
  const m = h.model([0.8, 0.5, 0.6],
    [[0.1, 0.2, 0.05], [0.3, 0.1, 0.04], [0.02, 0.2, 0.1]],
    [[2, 1, 3], [1, 2, 2], [3, 2, 1]]);
  const groups = [[0, 2], [1]];
  const plan = h.planChannelMerge(m, groups);
  const merged = plan.mergedModel;
  const state = h.initial(merged, 0);
  assert.equal(state.kind, 'merged');
  assert.deepEqual(h.intensity(merged, state), [1.4, 0.5]); // 背景和
  const events = [{ at: 0.5, type: 0 }, { at: 0.9, type: 1 }, { at: 1.4, type: 0 }];
  const scored = h.likelihood(merged, state, events, 2);
  assert.ok(Number.isFinite(scored.value));
  assert.deepEqual(scored.counts, [2, 1]);
  const warmed = h.history(merged, state, events, 2);
  const q = h.quietProbability(merged, warmed, 5);
  assert.ok(q > 0 && q < 1);
  const quantile = h.arrivalQuantile(merged, warmed, 0.5, 10);
  assert.ok(quantile !== null && quantile > 2);
  const sim = h.simulate(merged, h.initial(merged, 0), 6, h.seeded(5));
  assert.ok(sim.events.every(e => e.type === 0 || e.type === 1));
  // 粗分类到达只给组号时走整分量跳变，形状始终自洽。
  const after = h.observe(merged, warmed, { at: 2.2, type: 0 });
  assert.equal(after.group, 0);
  assert.ok(h.intensity(merged, after.state).every(x => x > 0));
});

test('merged bundle survives release of the original model and logs', () => {
  const m = h.model([0.9, 0.7], [[0.2, 0.1], [0.4, 0.2]], [[2, 1], [1, 2]]);
  const groups = [[0], [1]]; // 不实际合并时仍是合法等价模型
  const events = [{ at: 0.4, type: 0 }, { at: 1.2, type: 1 }];
  const delivered = h.mergeHistory(m, groups, 0, events, 2);
  const text = h.serializeMergedBundle(delivered.model, delivered.state);
  const restored = h.parseMergedBundle(text);
  assert.deepEqual(h.intensity(restored.model, restored.state), h.intensity(delivered.model, delivered.state));
  assert.equal(h.quietProbability(restored.model, restored.state, 6),
    h.quietProbability(delivered.model, delivered.state, 6));
  assert.throws(() => h.parseMergedBundle('{"format":"nope"}'), RangeError);
});

test('reconcile classifies history, response, both and pending', () => {
  const m = h.model([0.9, 0.7, 0.6, 0.8],
    [[0.1, 0.2, 0.05, 0.02], [0.3, 0.1, 0.04, 0.03],
     [0.02, 0.05, 0.2, 0.1], [0.04, 0.06, 0.3, 0.15]],
    [[2, 1, 3, 4], [1, 2, 2, 3], [3, 2, 1, 2], [4, 3, 2, 1]]);
  const groups = [[0, 1], [2, 3]];
  const review = h.runDualReview({
    model: m, groups, handover: 3,
    preEvents: [{ at: 0.4, type: 0 }, { at: 1.3, type: 1 }, { at: 2.6, type: 0 }],
    postEvents: [{ at: 3.4, type: 1 }, { at: 4.1, type: 2 }, { at: 4.8, type: 0 }],
    end: 6,
  });
  assert.equal(review.review.verdict, 'consistent');
  const clone = x => JSON.parse(JSON.stringify(x));
  const reconcile = (takeover) => h.reconcileReview({ handover: 3, original: review.original, takeover });

  const history = clone(review.takeover);
  history.windows[0].intensity[0] += 0.3;
  history.receipts[0].intensity[0] += 0.3;
  assert.equal(reconcile(history).verdict, 'history');

  const response = clone(review.takeover);
  response.receipts[1].response[0] += 0.25;
  assert.equal(reconcile(response).verdict, 'response');

  const both = clone(review.takeover);
  both.windows[0].intensity[1] += 0.2;
  both.receipts[0].intensity[1] += 0.2;
  both.receipts[2].response[1] += 0.2;
  assert.equal(reconcile(both).verdict, 'both');

  // 有偏差但回执不足以区分 -> 待确认。
  const sparseO = clone(review.original);
  const sparseT = clone(review.takeover);
  sparseT.windows[2].compensator[0] += 0.5;
  for (const r of [...sparseO.receipts, ...sparseT.receipts]) {
    delete r.response;
    delete r.intensity;
  }
  const pending = h.reconcileReview({ handover: 3, original: sparseO, takeover: sparseT });
  assert.equal(pending.verdict, 'pending');
  assert.equal(pending.verdictLabel, '待确认');
  assert.ok(pending.pendingReasons.length > 0);

  // 回执时间不对齐也不能贸然归因。
  const missing = clone(review.takeover);
  missing.receipts.pop();
  const gap = reconcile(missing);
  assert.equal(gap.verdict, 'pending');
  assert.ok(gap.unmatchedReceipts >= 1);

  // alignReceipts 基本行为。
  const pairs = h.alignReceipts([{ at: 1 }, { at: 2 }], [{ at: 1.0000000001 }, { at: 3 }]);
  assert.equal(pairs.filter(p => !p.unmatched).length, 1);
  assert.equal(pairs.filter(p => p.unmatched).length, 2);
});

test('core workflows remain numerically stable after dispatch refactor', () => {
  const m = h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
  const events = [{ at: 0.5, type: 0 }, { at: 0.8, type: 1 }, { at: 1.2, type: 1 }, { at: 1.9, type: 0 }];
  const state = h.history(m, h.initial(m, 0), events, 2);
  const rates = h.intensity(m, state);
  assert.ok(rates[0] > 0.8 && rates[1] > 0.5);
  const stability = h.stability(m);
  assert.equal(stability.maximum, 0.55);
  assert.equal(stability.certifiedSubcritical, true);
  assert.equal(h.arrivalQuantile(m, h.initial(m, 0), 0.5, 3), Math.log(2) / 1.3);
});
