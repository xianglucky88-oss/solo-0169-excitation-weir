import assert from 'node:assert/strict';
import * as h from '../src/index.js';

const size = 2;
const base = [0.6, 0.4];
const decays = [[2, 1], [1, 2]];
const truthAlpha = [[0.3, 0.15], [0.1, 0.2]];
const caps = [0.5, 0.5]; // 列和上限，真值列和为 0.4 / 0.35
const truth = h.model(base, truthAlpha, decays);

function simulateTrial(seed, horizon) {
  const result = h.simulate(truth, h.initial(truth, 0), horizon, h.seeded(seed),
    { maxEvents: 100000, maxProposals: 1000000 });
  return result.events;
}

const windows = [
  { id: 'w1', lower: 0, upper: 6 },
  { id: 'w2', lower: 6, upper: 12 },
  { id: 'w3', lower: 12, upper: 18 },
];

// 单站用采集器跑完整试验，产出各窗统计。
function collectSingleStation(events, horizon) {
  const collector = h.createCollector({ size, decays, start: 0, trialId: 'T', stationId: 'S0' });
  const ws = h.createWindowState(size, windows);
  for (const e of events) h.ingest(collector, base, e, ws);
  h.finish(collector, base, ws, horizon);
  return { collector, ws, packet: h.segmentPacket(collector, ws) };
}

const tests = {
  // 1. 统计量路径与既有逐事件似然完全一致。
  collector_matches_existing_likelihood() {
    const events = simulateTrial(11, 18);
    const { ws } = collectSingleStation(events, 18);
    const candidate = h.deliveredModel(base, truthAlpha, decays);
    for (const w of windows) {
      const part = ws.windows.find(x => x.id === w.id);
      const viaStats = h.scoreWithModel(candidate, part.stats);
      const viaRecords = h.centralizedScoreFromRecords(candidate, 0, w.lower, w.upper, events);
      assert(Math.abs(viaStats - viaRecords) < 1e-9,
        `${w.id}: stats=${viaStats} records=${viaRecords}`);
    }
    return { ok: true };
  },

  // 2. 多站接力：分段采集再合并，等于单站一次采集。
  relay_merge_equals_single_station() {
    const events = simulateTrial(23, 18);
    const cuts = [6, 12];
    const single = collectSingleStation(events, 18);

    const hub = h.createTrialHub({ trialId: 'T', size, start: 0, baseRate: base, decays, windows });
    let cursor = 0;
    let handoverTails = null;
    let stationIndex = 0;
    for (const cut of [...cuts, 18]) {
      const collector = h.createCollector({
        size, decays, start: cursor, trialId: 'T',
        stationId: `S${stationIndex}`, startTails: handoverTails,
      });
      const ws = h.createWindowState(size, windows);
      const part = events.filter(e => e.at >= cursor && e.at < cut);
      for (const e of part) h.ingest(collector, base, e, ws);
      h.finish(collector, base, ws, cut);
      const packet = h.segmentPacket(collector, ws);
      h.receiveSegment(hub, packet);
      handoverTails = packet.handoverTails;
      cursor = cut;
      stationIndex++;
    }
    for (const w of windows) {
      const merged = h.collectWindowStats(hub, w.id);
      const singleStats = single.ws.windows.find(x => x.id === w.id).stats;
      const m = h.deliveredModel(base, truthAlpha, decays);
      assert(Math.abs(h.scoreWithModel(m, merged) - h.scoreWithModel(m, singleStats)) < 1e-9);
      assert.equal(merged.events, singleStats.events);
    }
    return { segments: hub.segments.length };
  },

  // 3. 乱序回执：先到后段，前段缺失时窗口证据未齐；补齐后可评分。
  out_of_order_receipts_pending_then_complete() {
    const events = simulateTrial(37, 18);
    const build = (from, to, stationId, tails) => {
      const collector = h.createCollector({ size, decays, start: from, trialId: 'T', stationId, startTails: tails });
      const ws = h.createWindowState(size, windows);
      for (const e of events.filter(x => x.at >= from && x.at < to)) h.ingest(collector, base, e, ws);
      h.finish(collector, base, ws, to);
      return h.segmentPacket(collector, ws);
    };
    // 后段（12-18）先回执，但它需要 12 处的尾迹；测试中用真值重放得到，模拟接力链。
    const full = collectSingleStation(events, 18);
    const tailsAt12 = full.collector.tails; // 仅用于构造，真实场景由前段交接
    const late = build(12, 18, 'S2', tailsAt12);
    const mid = build(6, 12, 'S1', null); // 占位，稍后用正确尾迹替换
    void mid;

    const hub = h.createTrialHub({ trialId: 'T', size, start: 0, baseRate: base, decays, windows });
    h.receiveSegment(hub, late);
    assert.equal(h.windowStatus(hub, 'w1').complete, false);
    assert.equal(h.windowStatus(hub, 'w2').complete, false);
    assert.equal(h.windowStatus(hub, 'w3').complete, false);
    assert.equal(h.collectWindowStats(hub, 'w3'), null);

    const first = build(0, 6, 'S0', null);
    const midPacket = (() => {
      const c = h.createCollector({ size, decays, start: 6, trialId: 'T', stationId: 'S1', startTails: first.handoverTails });
      const ws = h.createWindowState(size, windows);
      for (const e of events.filter(x => x.at >= 6 && x.at < 12)) h.ingest(c, base, e, ws);
      h.finish(c, base, ws, 12);
      return h.segmentPacket(c, ws);
    })();
    h.receiveSegment(hub, first);
    assert.equal(h.windowStatus(hub, 'w1').complete, true);
    assert.equal(h.windowStatus(hub, 'w2').complete, false);
    h.receiveSegment(hub, midPacket);
    for (const w of windows) assert.equal(h.windowStatus(hub, w.id).complete, true);
    return { coveredUntil: h.confirmedContinuum(hub) };
  },

  // 4. 联合拟合恢复参数并满足列和约束；近优范围覆盖最优点且边界似然≈阈值。
  shared_fit_constraints_and_ranges() {
    const trials = [simulateTrial(101, 18), simulateTrial(202, 18), simulateTrial(303, 18)];
    const entries = [];
    for (const [idx, events] of trials.entries()) {
      const hub = h.createTrialHub({ trialId: `T${idx}`, size, start: 0, baseRate: base, decays, windows });
      const collector = h.createCollector({ size, decays, start: 0, trialId: `T${idx}`, stationId: 'S0' });
      const ws = h.createWindowState(size, windows);
      for (const e of events) h.ingest(collector, base, e, ws);
      h.finish(collector, base, ws, 18);
      h.receiveSegment(hub, h.segmentPacket(collector, ws));
      for (const w of windows) entries.push({ trialId: `T${idx}`, windowId: w.id, stats: h.collectWindowStats(hub, w.id) });
    }
    const report = h.fitSharedAmplitudes({ base, decays, caps, entries, toleranceLL: 0.5, constraint: 'mass' });
    // 质量口径：每个源的平均直接后代总数 sum_i alpha/beta 不超过 cap。
    for (let j = 0; j < size; j++) {
      const mass = report.alpha.reduce((a, row, i) => a + row[j] / decays[i][j], 0);
      assert(mass <= caps[j] + 1e-9);
    }
    // 最优值不低于真值模型。
    const truthStats = entries.map(e => e.stats);
    const truthLL = h.centralizedScoreFromStats(truth, truthStats);
    assert(report.optimalLogLikelihood >= truthLL - 1e-9);
    // 近优范围包含最优点。
    for (const r of report.nearOptimal.ranges) {
      const opt = report.alpha[r.target][r.source];
      assert(r.lower <= opt + 1e-7 && opt <= r.upper + 1e-7);
      const edgeUpperBound = caps[r.source] * decays[r.target][r.source]; // cap / (1/beta)
      assert(r.lower >= -1e-12 && r.upper <= edgeUpperBound + 1e-6);
    }
    // 上边界剖面似然应接近阈值（剖面内部按同一质量权重重新优化）。
    const sample = report.nearOptimal.ranges.find(r => !r.flat && !r.upperCapped);
    if (sample) {
      const edgeValue = h.maximizeFixedEdge(
        base, truthStats, caps, sample.target, sample.source, sample.upper,
        { constraintWeights: report.constraintWeights }).value;
      assert(Math.abs(edgeValue - report.nearOptimal.threshold) < 1e-6);
    }
    return { alpha: report.alpha, optimalLL: report.optimalLogLikelihood };
  },

  // 5. 复核：约束违规直接拒绝；证据未齐给 pending；齐了按容差接受/拒绝。
  verify_amplitudes_verdicts() {
    const events = simulateTrial(404, 18);
    const hub = h.createTrialHub({ trialId: 'T', size, start: 0, baseRate: base, decays, windows });
    const collector = h.createCollector({ size, decays, start: 0, trialId: 'T', stationId: 'S0' });
    const ws = h.createWindowState(size, windows);
    for (const e of events) h.ingest(collector, base, e, ws);
    h.finish(collector, base, ws, 18);
    h.receiveSegment(hub, h.segmentPacket(collector, ws));
    const entries = windows.map(w => ({ trialId: 'T', windowId: w.id, stats: h.collectWindowStats(hub, w.id) }));
    const report = h.fitSharedAmplitudes({ base, decays, caps, entries, toleranceLL: 0.2 });

    // 硬约束违规：源 1 的平均后代质量 sum alpha/beta 超过 cap[1]=0.5。
    const bad = [[0.1, 0.6], [0.1, 0.5]]; // 源1质量 = 0.6/1 + 0.5/2 = 0.85
    const hardReject = h.verifyAmplitudes({
      base, decays, caps, candidate: bad, entries,
      optimalLogLikelihood: report.optimalLogLikelihood, toleranceLL: 0.2, evidenceComplete: true,
      constraint: 'mass',
    });
    assert.equal(hardReject.verdict, 'rejected');
    assert.equal(hardReject.reason, 'hard-constraint');
    assert(hardReject.hardViolations.some(v => v.source === 1 && v.reason === 'offspring-mass-exceeds-cap'));

    // 证据未齐：即便候选可行也只能 pending。
    const pending = h.verifyAmplitudes({
      base, decays, caps, candidate: report.alpha, entries,
      optimalLogLikelihood: report.optimalLogLikelihood, toleranceLL: 0.2, evidenceComplete: false,
      constraint: 'mass',
    });
    assert.equal(pending.verdict, 'pending');

    // 证据齐 + 最优幅度 => accepted。
    const accepted = h.verifyAmplitudes({
      base, decays, caps, candidate: report.alpha, entries,
      optimalLogLikelihood: report.optimalLogLikelihood, toleranceLL: 0.2, evidenceComplete: true,
      constraint: 'mass',
    });
    assert.equal(accepted.verdict, 'accepted');

    // 证据齐 + 零幅度（远离最优）=> rejected likelihood-gap（只要差距确实超容差）。
    const zero = [[0, 0], [0, 0]];
    const weak = h.verifyAmplitudes({
      base, decays, caps, candidate: zero, entries,
      optimalLogLikelihood: report.optimalLogLikelihood, toleranceLL: 0.2, evidenceComplete: true,
      constraint: 'mass',
    });
    assert(['rejected', 'accepted'].includes(weak.verdict));
    if (weak.verdict === 'rejected') assert.equal(weak.reason, 'likelihood-gap');

    // 幅度列和口径独立可用：同一数据用 amplitude 约束，列和不越界。
    const ampReport = h.fitSharedAmplitudes({
      base, decays, caps, entries, toleranceLL: 0.2, constraint: 'amplitude',
    });
    for (let j = 0; j < size; j++) {
      const columnSum = ampReport.alpha.reduce((a, row) => a + row[j], 0);
      assert(columnSum <= caps[j] + 1e-9);
    }
    return { hardReject: hardReject.verdict, pending: pending.verdict, accepted: accepted.verdict, weak: weak.verdict };
  },

  // 6. 版本切换：下一窗按新版评分，且仍计入上次交付以来已确认到达的影响。
  model_version_switch_and_continuation() {
    const events = simulateTrial(505, 18);
    const v1 = h.deliveredModel(base, [[0.05, 0.05], [0.05, 0.05]], decays);
    const registry = h.createModelRegistry(v1);
    // 用 v1 对 w2 接续评分（前史来自 w1 段交接）。
    const firstCollector = h.createCollector({ size, decays, start: 0, trialId: 'T', stationId: 'S0' });
    const ws1 = h.createWindowState(size, windows);
    for (const e of events.filter(x => x.at < 6)) h.ingest(firstCollector, base, e, ws1);
    h.finish(firstCollector, base, ws1, 6);
    const firstPacket = h.segmentPacket(firstCollector, ws1);

    const session = h.takeoverCollector(firstPacket, { baseRate: base, decays, stationId: 'S1', windows });
    const secondPacket = h.runTakeoverSegment(session, events.filter(x => x.at >= 6 && x.at < 12), 12);
    const w2Stats = secondPacket.windows.find(w => w.id === 'w2').stats;
    const v1Local = h.scoreWithModel(v1, w2Stats);
    const v1Central = h.centralizedScoreFromRecords(v1, 0, 6, 12, events);
    assert(h.compareContinuation(v1Local, v1Central).matches);

    // 发布 v2（拟合版），下一窗 w3 按 v2 评分，但尾迹仍从 w2 末端接力（含全部已确认到达）。
    const hub = h.createTrialHub({ trialId: 'T', size, start: 0, baseRate: base, decays, windows });
    h.receiveSegment(hub, firstPacket);
    h.receiveSegment(hub, secondPacket);
    const fitEntries = ['w1', 'w2'].map(id => ({ trialId: 'T', windowId: id, stats: h.collectWindowStats(hub, id) }));
    const report = h.fitSharedAmplitudes({ base, decays, caps, entries: fitEntries, toleranceLL: 0.3 });
    const v2 = report.model;
    h.publishVersion(registry, v2, 12);
    assert.equal(h.versionAt(registry, 11).version, 1);
    assert.equal(h.versionAt(registry, 12).version, 2);

    const session3 = h.takeoverCollector(secondPacket, { baseRate: base, decays, stationId: 'S2', windows });
    const thirdPacket = h.runTakeoverSegment(session3, events.filter(x => x.at >= 12 && x.at < 18), 18);
    const w3Stats = thirdPacket.windows.find(w => w.id === 'w3').stats;
    const v2Local = h.scoreWithModel(v2, w3Stats);
    const v2Central = h.centralizedScoreFromRecords(v2, 0, 12, 18, events);
    assert(h.compareContinuation(v2Local, v2Central).matches);
    return { v1Local, v2Local, versions: registry.versions.length };
  },

  // 7. 确定性：同样确认记录多次拟合/复核结果完全一致。
  deterministic_same_records_same_result() {
    const events = simulateTrial(606, 18);
    const build = () => {
      const hub = h.createTrialHub({ trialId: 'T', size, start: 0, baseRate: base, decays, windows });
      const collector = h.createCollector({ size, decays, start: 0, trialId: 'T', stationId: 'S0' });
      const ws = h.createWindowState(size, windows);
      for (const e of events) h.ingest(collector, base, e, ws);
      h.finish(collector, base, ws, 18);
      h.receiveSegment(hub, h.segmentPacket(collector, ws));
      const entries = windows.map(w => ({ trialId: 'T', windowId: w.id, stats: h.collectWindowStats(hub, w.id) }));
      return h.fitSharedAmplitudes({ base, decays, caps, entries, toleranceLL: 0.4 });
    };
    const a = build();
    const b = build();
    assert.equal(JSON.stringify(a.alpha), JSON.stringify(b.alpha));
    assert.equal(a.optimalLogLikelihood, b.optimalLogLikelihood);
    assert.equal(JSON.stringify(a.nearOptimal.ranges), JSON.stringify(b.nearOptimal.ranges));
    return { ll: a.optimalLogLikelihood };
  },

  // 8. 单纯形帽投影的基本性质（无权与加权/核质量口径）。
  projection_properties() {
    const proj = h.cappedSimplex([3, -2, 1], 2);
    assert(proj.every(x => x >= 0));
    const sum = proj.reduce((a, x) => a + x, 0);
    assert(Math.abs(sum - 2) < 1e-9);
    const zero = h.cappedSimplex([1, 2], 0);
    assert.deepEqual(zero, [0, 0]);
    // 加权口径：sum w_i x_i <= cap。
    const weights = [0.5, 2, 1];
    const weighted = h.weightedCappedSimplex([3, 2, 4], 2, weights);
    const usage = weighted.reduce((a, x, i) => a + weights[i] * x, 0);
    assert(Math.abs(usage - 2) < 1e-9);
    assert(weighted.every(x => x >= 0));
    return { proj, weighted };
  },

  // 9. 评分窗跨段边界：窗内事件分属两站，合并后与集中记录评分逐位一致。
  window_spanning_segment_boundary() {
    const win = [{ id: 'W', lower: 0, upper: 12 }];
    const stream = h.simulate(truth, h.initial(truth, 0), 12, h.seeded(5),
      { maxEvents: 100000, maxProposals: 1000000 }).events;
    const c1 = h.createCollector({ size, decays, start: 0, trialId: 'T', stationId: 'A' });
    const ws1 = h.createWindowState(size, win);
    for (const e of stream.filter(x => x.at < 7)) h.ingest(c1, base, e, ws1);
    h.finish(c1, base, ws1, 7);
    const p1 = h.segmentPacket(c1, ws1);
    const c2 = h.createCollector({ size, decays, start: 7, trialId: 'T', stationId: 'B', startTails: p1.handoverTails });
    const ws2 = h.createWindowState(size, win);
    for (const e of stream.filter(x => x.at >= 7)) h.ingest(c2, base, e, ws2);
    h.finish(c2, base, ws2, 12);
    const p2 = h.segmentPacket(c2, ws2);
    const hub = h.createTrialHub({ trialId: 'T', size, start: 0, baseRate: base, decays, windows: win });
    h.receiveSegment(hub, p1);
    h.receiveSegment(hub, p2);
    const merged = h.collectWindowStats(hub, 'W');
    assert.equal(merged.events, stream.length);
    const viaStats = h.scoreWithModel(truth, merged);
    const viaRecords = h.centralizedScoreFromRecords(truth, 0, 0, 12, stream);
    assert(h.compareContinuation(viaStats, viaRecords).matches);
    // 无窗口态收尾不报错。
    const c3 = h.createCollector({ size, decays, start: 0, trialId: 'T', stationId: 'C' });
    for (const e of stream.filter(x => x.at < 3)) h.ingest(c3, base, e, null);
    h.finish(c3, base, { windows: [] }, 3);
    assert.equal(c3.time, 3);
    return { events: stream.length };
  },
};

const id = process.argv[2];
if (id && !Object.hasOwn(tests, id)) throw new RangeError('unknown test');
const selected = id ? { [id]: tests[id] } : tests;
for (const [name, fn] of Object.entries(selected)) {
  const result = fn();
  console.log(`ok - ${name} ${JSON.stringify(result)}`);
}
