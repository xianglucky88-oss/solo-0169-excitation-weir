import assert from 'node:assert/strict';
import * as h from '../src/index.js';

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`PASS ${name}`); }
  catch (err) { failures++; console.log(`FAIL ${name}: ${err.message}`); }
}

// 1. 单类型标量情形：Poisson(mean) 子代，消退概率 q=exp(mean(q-1))。
check('标量次临界：必然消退，期望=1/(1-m)', () => {
  const m = h.model([0], [[0]], [[1]]); // 无激励，仅初始触发
  const r = h.cascadeReport(m, 0);
  assert.equal(r.logExtinction, 0);
  assert.ok(Math.abs(r.expectedArrivals[0] - 1) < 1e-12);

  const m2 = h.model([0], [[0.6]], [[2]]); // m=0.3
  const r2 = h.cascadeReport(m2, 0);
  assert.equal(r2.extinctionProbability, 1);
  assert.ok(Math.abs(r2.expectedArrivals[0] - 1 / 0.7) < 1e-9);
});

check('临界 m=1：几乎必然消退但期望发散', () => {
  const m = h.model([0], [[1]], [[1]]);
  const r = h.cascadeReport(m, 0);
  assert.equal(r.critical, true);
  assert.equal(r.extinctionProbability, 1);
  assert.equal(r.expectedArrivals[0], Infinity);
  assert.equal(r.unconditionalExpectedArrivals[0], Infinity);
  assert.equal(r.divergent[0], true);
});

check('标量超临界：q 是不动点最小根，条件期望有限', () => {
  const mean = 2;
  const m = h.model([0], [[mean]], [[1]]);
  const r = h.cascadeReport(m, 0);
  const q = r.extinctionProbability;
  assert.ok(q > 0 && q < 1);
  assert.ok(Math.abs(q - Math.exp(mean * (q - 1))) < 1e-10);
  // 条件化均值 m*q < 1，总期望 1/(1-mq)
  const expected = 1 / (1 - mean * q);
  assert.ok(Math.abs(r.expectedArrivals[0] - expected) < 1e-8);
});

check('极小消退概率仍可读出对数', () => {
  const mean = 20;
  const m = h.model([0], [[mean]], [[1]]);
  const r = h.cascadeReport(m, 0);
  assert.ok(r.logExtinction < -15);
  assert.ok(Number.isFinite(r.logExtinction));
  assert.ok(Math.abs(Math.exp(r.logExtinction) - r.extinctionProbability) < 1e-12 || r.extinctionProbability === 0);
});

// 2. 多类型：两通道互相激励的可解析结构。
check('多类型次临界：q 全 1，期望为 (I-M)^-1 列', () => {
  const m = h.model([0, 0], [[0.2, 0.3], [0.1, 0.4]], [[1, 1], [1, 1]]);
  const r = h.cascadeReport(m, 0);
  assert.deepEqual(r.probabilityByChannel, [1, 1]);
  const M = [[0.2, 0.3], [0.1, 0.4]];
  // 手工解 (I-M)x=e0
  const det = (1 - 0.2) * (1 - 0.4) - 0.3 * 0.1;
  const x0 = (1 - 0.4) / det, x1 = 0.1 / det;
  assert.ok(Math.abs(r.expectedArrivals[0] - x0) < 1e-9);
  assert.ok(Math.abs(r.expectedArrivals[1] - x1) < 1e-9);
});

check('多类型超临界：向量不动点逐分量成立', () => {
  const M = [[1.5, 0.2], [0.4, 1.2]];
  const m = h.model([0, 0], M, [[1, 1], [1, 1]]);
  const r = h.cascadeReport(m, 0);
  for (let i = 0; i < 2; i++) {
    const lhs = r.probabilityByChannel[i];
    const rhs = Math.exp(M[i][0] * (r.probabilityByChannel[0] - 1)
      + M[i][1] * (r.probabilityByChannel[1] - 1));
    assert.ok(Math.abs(lhs - rhs) < 1e-9, `component ${i}`);
  }
});

// 3. 部分通道无条件期望发散、其余有限：超临界块 + 独立的有限通道。
check('部分发散：超临界通道无条件期望发散，条件期望仍有限且独立通道可用', () => {
  // 通道 0 超临界且不与通道 1 相连；通道 1 次临界。
  const m = h.model([0, 0], [[2, 0], [0, 0.3]], [[1, 1], [1, 1]]);
  const r0 = h.cascadeReport(m, 0);
  assert.equal(r0.divergent[0], true);
  assert.equal(r0.unconditionalExpectedArrivals[0], Infinity);
  // 以消退为条件时期望仍可读且有限
  assert.ok(Number.isFinite(r0.expectedArrivals[0]));
  assert.ok(Math.abs(r0.expectedArrivals[0] - 1 / (1 - 2 * r0.extinctionProbability)) < 1e-8);
  const r1 = h.cascadeReport(m, 1);
  assert.equal(r1.divergent[1], false);
  assert.ok(Math.abs(r1.expectedArrivals[1] - 1 / 0.7) < 1e-9);
  assert.equal(r1.expectedArrivals[0], 0);
});

// 4. 前缀更新：超临界连锁下，静默确认使 log 消退概率上升（趋近 0）。
check('前缀静默更新：确认越久越可能已结束', () => {
  const m = h.model([0, 0], [[1.4, 0.2], [0.3, 0.8]], [[1, 2], [2, 1]]);
  let state = h.initial(m, 0);
  state = h.observe(m, state, { at: 0, type: 0 }).state;
  const early = h.prefixReport(m, state, { observedCounts: [1, 0] });
  assert.ok(early.extinctionProbability > 0 && early.extinctionProbability < 1);
  const later = h.history(m, state, [], 5);
  const late = h.prefixReport(m, later, { observedCounts: [1, 0] });
  assert.ok(late.logExtinction > early.logExtinction);
  assert.ok(late.logExtinction <= 1e-12);
  // 次临界连锁必然消退，log 恒为 0
  const sub = h.model([0], [[0.5]], [[1]]);
  let s2 = h.initial(sub, 0);
  s2 = h.observe(sub, s2, { at: 0, type: 0 }).state;
  assert.equal(h.prefixReport(sub, s2).logExtinction, 0);
});

check('未回报完整：暂估不含总量结论', () => {
  const m = h.model([0], [[0.5]], [[1]]);
  let state = h.initial(m, 0);
  state = h.observe(m, state, { at: 0, type: 0 }).state;
  const partial = h.prefixReport(m, state, { complete: false, observedCounts: [1] });
  assert.equal(partial.complete, false);
  assert.equal(partial.expectedTotalArrivals, undefined);
  const full = h.prefixReport(m, state, { complete: true, observedCounts: [1] });
  assert.ok(Number.isFinite(full.expectedTotalArrivals[0]));
});

// 5. 分站与集中一致。
check('分站汇总与集中分析数值一致', () => {
  const m = h.model([0, 0], [[0.8, 0.2], [0.3, 0.6]], [[1, 2], [2, 1]]);
  const events = [
    { at: 0.1, type: 0 }, { at: 0.4, type: 1 }, { at: 0.9, type: 0 }, { at: 1.6, type: 1 },
  ];
  // 集中：重放到 cutoff=3
  const centralizedState = h.history(m, h.initial(m, 0), events, 3);
  const counts = [2, 2];
  const central = h.prefixReport(m, centralizedState, { observedCounts: counts });

  // 分站：两个站点各持同一模型的本地副本，事件按来源通道分流。
  const s0 = h.station({ id: 'A', model: m });
  const s1 = h.station({ id: 'B', model: m });
  for (const e of events) (e.type === 0 ? s0 : s1).record(e);
  s0.confirmQuiet(3); s1.confirmQuiet(3);
  const merged = h.mergeSnapshots(m, [s0.snapshot(), s1.snapshot()]);
  const federated = h.reportFromPending(m, { ...merged, complete: true });

  assert.deepEqual(federated.observedCounts, counts);
  for (let i = 0; i < 2; i++) {
    assert.ok(Math.abs(federated.pending[i] - central.pending[i]) < 1e-12, `pending ${i}`);
    assert.ok(Math.abs(federated.logExtinction - central.logExtinction) < 1e-12);
    assert.ok(Math.abs(federated.expectedFutureArrivals[i] - central.expectedFutureArrivals[i]) < 1e-10);
    assert.ok(Math.abs(federated.expectedTotalArrivals[i] - central.expectedTotalArrivals[i]) < 1e-10);
  }
});

// 6. 次临界蒙特卡洛：必然消退，逐通道条件总后裔与解析期望吻合。
// （超临界的消退频率无法用有限种群阈值无偏估计——爆炸后仍可能消退，
//   其正确性由上面的不动点残差与标量根保证。）
check('蒙特卡洛：次临界逐通道累计到达期望吻合', () => {
  const mean = 0.6;
  const m = h.model([0], [[mean]], [[1]]);
  const r = h.cascadeReport(m, 0);
  assert.equal(r.extinctionProbability, 1);
  let seed = 123456789;
  const rand = () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const poisson = (lambda) => {
    const l = Math.exp(-lambda);
    let k = 0, p = 1;
    do { k++; p *= rand(); } while (p > l);
    return k - 1;
  };
  const trials = 30000;
  let total = 0;
  for (let t = 0; t < trials; t++) {
    let frontier = 1;
    let count = 1;
    while (frontier > 0) {
      let next = 0;
      for (let k = 0; k < frontier; k++) next += poisson(mean);
      count += next;
      frontier = next;
    }
    total += count;
  }
  const mcMean = total / trials;
  assert.ok(Math.abs(mcMean - r.expectedArrivals[0]) / r.expectedArrivals[0] < 0.03);
});

// 7. 发散经依赖边传播：次临界上游块驱动超临界下游块时，下游列发散、上游列有限。
check('发散传播：上游有限块驱动下游超临界块，条件期望全部保留', () => {
  // 边 0 -> 1（M[1][0]>0）；通道 1 自激超临界，通道 0 不自激。
  const m = h.model([0, 0], [[0, 0], [0.6, 1.5]], [[1, 1], [1, 1]]);
  const r0 = h.cascadeReport(m, 0);
  // 从通道 0 触发：通道 0 只出现一次（有限），通道 1 经超临界自激发散。
  assert.equal(r0.divergent[0], false);
  assert.equal(r0.divergent[1], true);
  assert.equal(r0.unconditionalExpectedArrivals[0], 1);
  assert.equal(r0.unconditionalExpectedArrivals[1], Infinity);
  // 以消退为条件时两者都有限，且通道 0 恰为最初那一次
  assert.ok(r0.expectedArrivals.every(Number.isFinite));
  assert.ok(Math.abs(r0.expectedArrivals[0] - 1) < 1e-9);
  // 从超临界通道触发，其自身无条件期望发散
  const r1 = h.cascadeReport(m, 1);
  assert.equal(r1.divergent[1], true);
  assert.equal(r1.divergent[0], false); // 通道 1 不产生通道 0
});

// 7b. 上游超临界经边毒化：有限块的列因依赖发散下游而发散。
check('发散毒化：有限块经跨块边依赖发散列时该列发散', () => {
  // 边 1 -> 0；通道 1 超临界，通道 0 次临界但由通道 1 喂养。
  const m = h.model([0, 0], [[0.5, 0.7], [0, 1.4]], [[1, 1], [1, 1]]);
  const r1 = h.cascadeReport(m, 1);
  assert.equal(r1.divergent[1], true);
  assert.equal(r1.divergent[0], true); // 通道 0 被超临界的通道 1 持续喂养
  assert.ok(r1.expectedArrivals.every(Number.isFinite)); // 条件期望仍有限
  // 从通道 0 触发（它不连通通道 1），两通道都有限
  const r0 = h.cascadeReport(m, 0);
  assert.equal(r0.divergent[0], false);
  assert.equal(r0.divergent[1], false);
});

// 8. 两类型次临界蒙特卡洛：逐通道累计到达与解析期望吻合（必然消退，无截断偏差）。
check('蒙特卡洛：两类型次临界逐通道累计到达吻合', () => {
  const M = [[0.35, 0.15], [0.2, 0.3]]; // 谱半径 < 1
  const m = h.model([0, 0], M, [[1, 1], [1, 1]]);
  const r = h.cascadeReport(m, 0);
  assert.equal(r.extinctionProbability, 1);
  let seed = 987654321;
  const rand = () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const poisson = (lambda) => {
    const l = Math.exp(-lambda);
    let k = 0, p = 1;
    do { k++; p *= rand(); } while (p > l);
    return k - 1;
  };
  const trials = 40000;
  const totals = [0, 0];
  for (let t = 0; t < trials; t++) {
    let frontier = [1, 0];
    const count = [1, 0];
    while (frontier[0] + frontier[1] > 0) {
      const next = [0, 0];
      for (let j = 0; j < 2; j++) {
        for (let k = 0; k < frontier[j]; k++) {
          for (let i = 0; i < 2; i++) { const c = poisson(M[i][j]); next[i] += c; count[i] += c; }
        }
      }
      frontier = next;
    }
    totals[0] += count[0]; totals[1] += count[1];
  }
  for (let i = 0; i < 2; i++) {
    const mc = totals[i] / trials;
    assert.ok(Math.abs(mc - r.expectedArrivals[i]) / r.expectedArrivals[i] < 0.05, `channel ${i}: ${mc} vs ${r.expectedArrivals[i]}`);
  }
});

// 9. 超临界不动点精度：逐分量残差极小，且严格小于平凡根 1。
check('超临界消退概率：不动点残差精度', () => {
  const cases = [
    [[1.2, 0.3], [0.4, 1.1]],
    [[1.4, 0.2], [0.3, 0.9]],
    [[2, 0], [0, 0.3]],
  ];
  for (const M of cases) {
    const m = h.model([0, 0], M, [[1, 1], [1, 1]]);
    const q = h.cascadeReport(m, 0).probabilityByChannel;
    // 从通道 0 出发沿边 j->i（M[i][j]>0）的可达性。
    const reachable = [true];
    reachable[1] = M[1][0] > 0 || (M[0][0] > 0 && M[1][0] > 0);
    for (let i = 0; i < 2; i++) {
      const rhs = Math.exp(M[i][0] * (q[0] - 1) + M[i][1] * (q[1] - 1));
      assert.ok(Math.abs(q[i] - rhs) < 1e-9);
      assert.ok(q[i] > 0 && q[i] <= 1);
      if (reachable[i]) assert.ok(q[i] < 1, `reachable channel ${i} should be nontrivial`);
    }
  }
});

console.log(failures ? `\n${failures} 项失败` : '\n全部通过');
process.exit(failures ? 1 : 0);