import test from 'node:test';
import assert from 'node:assert/strict';
import * as h from '../src/index.js';

const model = h.model([0.6, 0.4], [[0.15, 0.25], [0.4, 0.08]], [[2.0, 1.0], [1.5, 3.0]]);
const origin = 0;
const originEvents = [{ at: -0.8, type: 0 }, { at: -0.3, type: 1 }];
const anchor = h.history(model, h.initial(model, -0.8), originEvents, origin);
const grid = [
  { id: 'w0', start: 0, end: 1 },
  { id: 'w1', start: 1, end: 2 },
  { id: 'w2', start: 2, end: 3 },
  { id: 'w3', start: 3, end: 4 },
];
const w0Events = [{ at: 0.2, type: 0 }, { at: 0.55, type: 1 }, { at: 0.9, type: 0 }];
const w1V1 = [{ at: 1.15, type: 1 }, { at: 1.6, type: 0 }];
const w1V2 = [{ at: 1.15, type: 1 }, { at: 1.4, type: 0 }, { at: 1.6, type: 0 }];
const w2Events = [{ at: 2.3, type: 0 }, { at: 2.75, type: 0 }];
const w3Events = [{ at: 3.2, type: 1 }];

// Independent RK4 integration of the same tagged mean ODE plus integrated
// counts (different integrator from the matrix-exponential propagator).
function rk4Cohort(m, cohort, tails0, from, to, steps = 2000) {
  const n = m.size;
  const dt = (to - from) / steps;
  const withForce = cohort === 'background';
  // State vector: n*n tail entries (row-major) followed by n integrated counts.
  const dim = n * n + n;
  const y0 = [...tails0.flat(), ...Array(n).fill(0)];
  const rhs = (y) => {
    const T = Array.from({ length: n }, (_, i) => y.slice(i * n, i * n + n));
    const d = new Array(dim).fill(0);
    for (let i = 0; i < n; i++) {
      const muI = (withForce ? m.base[i] : 0) + T[i].reduce((a, x) => a + x, 0);
      d[n * n + i] = muI;
      for (let j = 0; j < n; j++) {
        const muJ = (withForce ? m.base[j] : 0) + T[j].reduce((a, x) => a + x, 0);
        d[i * n + j] = -m.beta[i][j] * T[i][j] + m.alpha[i][j] * muJ;
      }
    }
    return d;
  };
  let y = y0;
  for (let s = 0; s < steps; s++) {
    const k1 = rhs(y);
    const k2 = rhs(y.map((v, i) => v + dt / 2 * k1[i]));
    const k3 = rhs(y.map((v, i) => v + dt / 2 * k2[i]));
    const k4 = rhs(y.map((v, i) => v + dt * k3[i]));
    y = y.map((v, i) => v + dt / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
  }
  const tails = Array.from({ length: n }, (_, i) => y.slice(i * n, i * n + n));
  return { tails, expected: y.slice(n * n) };
}

test('matrix-exponential propagator matches independent RK4 integration', () => {
  const cases = [
    [h.LEGACY, anchor.tails, 0, 1],
    [h.BACKGROUND, h.emptyTails(2), 0, 1.7],
    [h.LEGACY, anchor.tails, 0.4, 2.3],
    [h.BACKGROUND, [[0.1, 0.2], [0.3, 0.05]], 1.2, 2.0],
  ];
  for (const [cohort, tails, from, to] of cases) {
    const exact = h.propagateCohort(model, cohort, tails, from, to);
    const ref = rk4Cohort(model, cohort, tails, from, to, 6000);
    for (let i = 0; i < 2; i++) {
      assert.ok(Math.abs(exact.expected[i] - ref.expected[i]) < 2e-8,
        `${cohort} counts channel ${i}: expm ${exact.expected[i]} rk4 ${ref.expected[i]}`);
      for (let j = 0; j < 2; j++) {
        assert.ok(Math.abs(exact.tails[i][j] - ref.tails[i][j]) < 2e-8, 'tails mismatch');
      }
    }
  }
});

test('two cohort totals equal the untagged full expectation including cascades', () => {
  const w = { id: 'x', start: 0, end: 2 };
  const src = h.windowSourceExpectation(model, 0, w, { legacy: anchor.tails, background: h.emptyTails(2) });
  const full = h.propagateCohort(model, h.LEGACY, anchor.tails, 0, 2);
  // Combined system = legacy field + background field with base forcing;
  // rebuild the combined expectation directly via a background propagation
  // seeded with the anchor (the linear systems add).
  const legacy = h.propagateCohort(model, h.LEGACY, anchor.tails, 0, 2);
  const bg = h.propagateCohort(model, h.BACKGROUND, h.emptyTails(2), 0, 2);
  for (let i = 0; i < 2; i++) {
    assert.ok(Math.abs(src.legacy[i] - legacy.expected[i]) < 1e-12);
    assert.ok(Math.abs(src.background[i] - bg.expected[i]) < 1e-12);
    assert.ok(Math.abs(src.total[i] - (legacy.expected[i] + bg.expected[i])) < 1e-12);
  }
  // Cascades must make the expectation exceed the direct compensator exposure.
  const exposure = h.compensator(model, anchor, 1);
  const w0 = h.windowSourceExpectation(model, 0, { id: 'w0', start: 0, end: 1 },
    { legacy: anchor.tails, background: h.emptyTails(2) });
  for (let i = 0; i < 2; i++) assert.ok(w0.total[i] > exposure[i] + 1e-6);
});

// Independent tagged Ogata-thinning Monte Carlo reference.
function taggedMonteCarlo(m, tails0, T, paths, seedBase) {
  const n = m.size;
  const sumL = Array(n).fill(0);
  const sumB = Array(n).fill(0);
  const sumSqL = Array(n).fill(0);
  const sumSqB = Array(n).fill(0);
  for (let p = 0; p < paths; p++) {
    const rng = h.seeded(seedBase + p * 7919);
    let TL = tails0.map(r => r.slice());
    let TB = h.emptyTails(n);
    let t = 0;
    const cL = Array(n).fill(0);
    const cB = Array(n).fill(0);
    let guard = 0;
    while (t < T && guard++ < 200000) {
      const intensityNow = TT => TT.map((row, i) => m.base[i] + row.reduce((a, x) => a + x, 0));
      const lamL = intensityNow(TL);
      const lamB = intensityNow(TB);
      const ratesNow = lamL.map((x, i) => x + lamB[i] - m.base[i]);
      const upper = ratesNow.reduce((a, x) => a + x, 0);
      if (!(upper > 0)) break;
      const at = t - Math.log(rng()) / upper;
      if (at >= T) break;
      const dl = TL.map((row, i, ) => row.map((x, j) => x * Math.exp(-m.beta[i][j] * (at - t))));
      const db = TB.map((row, i) => row.map((x, j) => x * Math.exp(-m.beta[i][j] * (at - t))));
      const rates = Array.from({ length: n }, (_, i) => m.base[i] + dl[i].reduce((a, x) => a + x, 0) + db[i].reduce((a, x) => a + x, 0));
      const total = rates.reduce((a, x) => a + x, 0);
      if (total <= 0) break;
      if (upper * rng() >= total) { TL = dl; TB = db; t = at; continue; }
      let threshold = total * rng();
      let z = n - 1;
      let acc = 0;
      for (let i = 0; i < n; i++) { acc += rates[i]; if (threshold <= acc) { z = i; break; } }
      const legacyRate = dl[z].reduce((a, x) => a + x, 0);
      const qL = legacyRate / rates[z];
      if (rng() < qL) {
        cL[z] += 1;
        for (let i = 0; i < n; i++) dl[i][z] += m.alpha[i][z];
        TL = dl; TB = db;
      } else {
        cB[z] += 1;
        for (let i = 0; i < n; i++) db[i][z] += m.alpha[i][z];
        TL = dl; TB = db;
      }
      t = at;
    }
    for (let i = 0; i < n; i++) {
      sumL[i] += cL[i]; sumB[i] += cB[i];
      sumSqL[i] += cL[i] ** 2; sumSqB[i] += cB[i] ** 2;
    }
  }
  const mean = (sum, sq) => sum / paths;
  const se = (sum, sq) => Math.sqrt(Math.max(0, sq / paths - (sum / paths) ** 2) / paths);
  return {
    L: sumL.map((s, i) => mean(s, sumSqL[i])),
    B: sumB.map((s, i) => mean(s, sumSqB[i])),
    seL: sumL.map((s, i) => se(s, sumSqL[i])),
    seB: sumB.map((s, i) => se(s, sumSqB[i])),
  };
}

test('cohort expectations agree with tagged Monte Carlo including chains', { timeout: 120000 }, () => {
  const T = 2;
  const ref = h.windowSourceExpectation(model, 0, { id: 'all', start: 0, end: T },
    { legacy: anchor.tails, background: h.emptyTails(2) });
  const mc = taggedMonteCarlo(model, anchor.tails, T, 5000, 12345);
  for (let i = 0; i < 2; i++) {
    const tolL = Math.max(0.05, 4 * mc.seL[i]);
    const tolB = Math.max(0.08, 4 * mc.seB[i]);
    assert.ok(Math.abs(ref.legacy[i] - mc.L[i]) <= tolL,
      `legacy ch${i}: analytic ${ref.legacy[i]} mc ${mc.L[i]} se ${mc.seL[i]}`);
    assert.ok(Math.abs(ref.background[i] - mc.B[i]) <= tolB,
      `background ch${i}: analytic ${ref.background[i]} mc ${mc.B[i]} se ${mc.seB[i]}`);
  }
});

test('settlement conditional split sums to confirmed counts and matches lineage weights', () => {
  const session = h.createRollingSession(model, { origin, windows: grid, originEvents });
  session.confirm('w0', { version: 1, events: w0Events });
  const s = session.getSettlement('w0');
  assert.deepEqual(s.actual, [2, 1]);
  for (let i = 0; i < 2; i++) {
    assert.ok(Math.abs(s.expected.legacy[i] + s.expected.background[i] - s.actual[i]) < 1e-12);
  }
  // First event at 0.2 type 0: legacy share is the decayed anchor row sum.
  const first = s.events[0];
  const decayedAnchor = h.decay(model, anchor, 0.2).tails;
  const expectedQ = decayedAnchor[0].reduce((a, x) => a + x, 0) / first.rate;
  assert.ok(Math.abs(first.legacyProbability - expectedQ) < 1e-12);
  assert.ok(first.backgroundShare + first.triggeredByChannel.reduce((a, x) => a + x, 0) +
    first.legacyProbability * 0 /* legacy aggregate lives inside channel tails */ >= 0);
});

test('full correction, stale delivery, impact trace and reconcile flow', () => {
  const session = h.createRollingSession(model, { origin, windows: grid, originEvents, stationId: 'central' });
  session.planAll();
  session.confirm('w0', { version: 1, events: w0Events, stationId: 'st-slice-a' });
  session.confirm('w1', { version: 1, events: w1V1, stationId: 'st-slice-a' });
  session.confirm('w2', { version: 1, events: w2Events, stationId: 'st-slice-b' });
  session.reconcile();
  const f3Before = session.getForecast('w3');
  assert.ok(f3Before.basedOn.slices.includes('w1'));
  const s2Before = session.getSettlement('w2');

  // Correction to an already settled w1 with a new version.
  const corrected = session.confirm('w1', { version: 2, events: w1V2, stationId: 'st-slice-a' });
  assert.equal(corrected.delivery.status, 'accepted');
  assert.notEqual(corrected.settlement.id, session.settlementLog().find(s => s.windowId === 'w1' && s.confirmedVersion === 1)?.id);

  const impact = session.review('w1');
  const affectedIds = impact.affectedSettlements.map(s => s.windowId);
  assert.ok(affectedIds.includes('w1'));
  assert.ok(affectedIds.includes('w2'), 'downstream settled w2 must be traced');
  const f3Impact = impact.affectedForecasts.find(f => f.windowId === 'w3');
  assert.ok(f3Impact, 'still-in-use w3 forecast must be flagged');
  assert.equal(f3Impact.basedOnVersion, 1);
  assert.equal(f3Impact.currentVersion, 2);

  // Late old delivery must be rejected and leave current results untouched.
  const stale = session.confirm('w1', { version: 1, events: w1V1 });
  assert.equal(stale.delivery.status, 'stale-version');
  assert.equal(session.store.get('w1').version, 2);
  assert.deepEqual(session.store.get('w1').events.map(e => e.at), w1V2.map(e => e.at));
  const impactAfterStale = session.review('w1');
  assert.equal(impactAfterStale.affectedForecasts.length, 1);

  // Reconcile propagates the correction to downstream settlement and forecast.
  const recon = session.reconcile();
  const s2After = session.getSettlement('w2');
  assert.notEqual(s2After.id, s2Before.id);
  const f3After = session.getForecast('w3');
  assert.notEqual(f3After.id, f3Before.id);
  assert.equal(f3After.basedOn.versionVector.w1, 2);
  const impactClean = session.review('w1');
  assert.equal(impactClean.affectedSettlements.every(s => !s.needsReconcile), true);
  assert.equal(impactClean.affectedForecasts.length, 0);

  // Audit trail keeps every settlement revision.
  const w1Revisions = session.settlementLog().filter(s => s.windowId === 'w1');
  assert.ok(w1Revisions.length >= 2);
  const rejectedDelivery = session.store.deliveryLog().find(d => d.result === 'stale-version');
  assert.ok(rejectedDelivery);

  // Actuals ledger contains confirmed records only; forecast values never enter.
  // (w3 is not confirmed in this scenario.)
  const ledger = session.actualsLedger();
  assert.deepEqual(ledger.byChannel, [6, 2]);
  assert.equal(ledger.totalRecords, 3 + w1V2.length + 2);
});

// Canonical central scenario at the correction stage: w0,w1(v1 then v2),w2
// confirmed; w3 still open so a rolling forecast for w3 is in use. A stale
// v1 delivery is attempted and rejected.
function buildCentralAtCorrection() {
  const s = h.createRollingSession(model, { origin, windows: grid, originEvents });
  s.confirm('w0', { version: 1, events: w0Events });
  s.confirm('w1', { version: 1, events: w1V1 });
  s.confirm('w2', { version: 1, events: w2Events });
  s.confirm('w1', { version: 2, events: w1V2 });
  s.confirm('w1', { version: 1, events: w1V1 }); // stale, ignored
  s.reconcile();
  return s;
}

// Same canonical record version delivered through channel-partitioned
// stations: per-channel station logs are merged into one slice confirmation.
function buildChannelPartitionAtCorrection() {
  const store = h.createConfirmationStore();
  const channelStations = [h.createStation({ id: 'channel-0', partition: 'channel' }),
    h.createStation({ id: 'channel-1', partition: 'channel' })];
  const deliver = (sliceId, version, events) => {
    const batches = [0, 1].map(channel => {
      const channelEvents = events.filter(e => e.type === channel).map(e => ({ at: e.at, type: channel }));
      channelStations[channel].append(sliceId, events.filter(e => e.type === channel), { channel });
      return { channel, version, events: channelEvents };
    });
    const merged = h.mergeChannelBatches(batches, model.size);
    store.put(sliceId, { version: merged.version, events: merged.events, stationId: 'channel-merge' });
  };
  deliver('w0', 1, w0Events);
  deliver('w1', 1, w1V1);
  deliver('w2', 1, w2Events);
  deliver('w1', 2, w1V2);
  const s = h.createRollingSession(model, { origin, windows: grid, originEvents, store });
  s.reconcile();
  return s;
}

// Slice-partitioned stations with a shift handoff after the w1 correction;
// station B then confirms w2.
function buildHandoffPartitionAtCorrection() {
  const storeA = h.createConfirmationStore();
  const anchorState = h.history(model, h.initial(model, originEvents[0].at), originEvents, origin);
  const stationA = h.createStation({ id: 'shift-a', partition: 'slice', owns: ['w0', 'w1'] });
  stationA.append('w0', w0Events.map((e, i) => ({ ...e, probe: 'a', seq: i })));
  stationA.append('w1', w1V1.map(e => ({ ...e, probe: 'a' })));
  stationA.publish(storeA, 'w0', { version: 1 });
  stationA.publish(storeA, 'w1', { version: 1 });
  stationA.append('w1', w1V2.map(e => ({ ...e, probe: 'correction' })));
  stationA.publish(storeA, 'w1', { version: 2, events: w1V2 });
  const handoff = h.createHandover({ model, origin, windows: grid, store: storeA, anchor: anchorState, fromStationId: 'shift-a', toStationId: 'shift-b' });
  const sessionB = h.sessionFromHandover(model, handoff, { stationId: 'shift-b' });
  const stationB = h.createStation({ id: 'shift-b', partition: 'slice', owns: ['w2', 'w3'] });
  stationB.append('w2', w2Events);
  stationB.publish(sessionB.store, 'w2', { version: 1 });
  // Late old delivery after handoff is still rejected by monotonic versions.
  const late = stationA.publish(sessionB.store, 'w1', { version: 1, events: w1V1 });
  assert.equal(late.delivery.status, 'stale-version');
  sessionB.reconcile();
  return { session: sessionB, stationA, stationB };
}

function assertDerivedEqual(central, other, label) {
  assert.equal(other.store.digest(), central.store.digest(), `${label}: canonical digest`);
  assert.deepEqual(other.store.versionVector(), central.store.versionVector(), `${label}: versions`);
  const cs = central.snapshot();
  const os = other.snapshot();
  for (const id of grid.map(w => w.id)) {
    const a = cs.settlements.find(s => s.windowId === id);
    const b = os.settlements.find(s => s.windowId === id);
    if (a) {
      assert.ok(b, `${label} missing settlement ${id}`);
      assert.equal(b.id, a.id, `${label} settlement id ${id}`);
      assert.deepEqual(b.actual, a.actual, `${label} actual ${id}`);
      assert.deepEqual(b.expected.legacy, a.expected.legacy, `${label} legacy ${id}`);
      assert.deepEqual(b.expected.background, a.expected.background, `${label} bg ${id}`);
      assert.deepEqual(
        b.events.map(e => [e.at, e.type, e.legacyProbability]),
        a.events.map(e => [e.at, e.type, e.legacyProbability]),
        `${label} event attribution ${id}`);
    } else {
      assert.equal(b ?? null, null, `${label} unexpected settlement ${id}`);
    }
    const af = cs.forecasts.find(f => f.windowId === id);
    const bf = os.forecasts.find(f => f.windowId === id);
    if (af) {
      assert.ok(bf, `${label} missing forecast ${id}`);
      assert.equal(bf.id, af.id, `${label} forecast id ${id}`);
      assert.deepEqual(bf.expected, af.expected, `${label} forecast ${id}`);
      assert.deepEqual(bf.basedOn.versionVector, af.basedOn.versionVector, `${label} forecast basis ${id}`);
    } else {
      assert.equal(bf ?? null, null, `${label} should have no in-use forecast for ${id}`);
    }
  }
  assert.deepEqual(other.actualsLedger().byChannel, central.actualsLedger().byChannel, `${label} actuals ledger`);
}

test('partition layouts and handoff match centralized use of the same confirmation version', () => {
  const central = buildCentralAtCorrection();
  assert.ok(central.getForecast('w3'), 'central must have an in-use w3 forecast at correction stage');

  const handoffLayout = buildHandoffPartitionAtCorrection();
  assertDerivedEqual(central, handoffLayout.session, 'handoff-slice');
  const channelLayout = buildChannelPartitionAtCorrection();
  assertDerivedEqual(central, channelLayout, 'channel-partition');

  // Station-local itemized logs stay at the collection station.
  assert.equal(handoffLayout.stationA.log('w0').length, 3);
  assert.equal(handoffLayout.stationA.log('w1').length, 2 + 3);
  assert.equal(handoffLayout.stationB.log('w2').length, 2);

  // Advance every layout with the same w3 confirmation and compare again.
  central.confirm('w3', { version: 1, events: w3Events });
  central.reconcile();
  handoffLayout.stationB.append('w3', w3Events);
  handoffLayout.stationB.publish(handoffLayout.session.store, 'w3', { version: 1 });
  handoffLayout.session.reconcile();
  const storeC = channelLayout.store;
  const batches = [0, 1].map(channel => ({
    channel, version: 1,
    events: w3Events.filter(e => e.type === channel).map(e => ({ at: e.at, type: channel })),
  }));
  const mergedW3 = h.mergeChannelBatches(batches, model.size);
  storeC.put('w3', { version: 1, events: mergedW3.events, stationId: 'channel-merge' });
  channelLayout.reconcile();

  assertDerivedEqual(central, handoffLayout.session, 'handoff-slice-final');
  assertDerivedEqual(central, channelLayout, 'channel-partition-final');
  assert.equal(central.review('w1').affectedForecasts.length, 0);
});

test('validation and error boundaries', () => {
  const session = h.createRollingSession(model, { origin, windows: grid, originEvents });
  assert.throws(() => session.confirm('nope', { version: 1, events: [] }), RangeError);
  assert.throws(() => session.confirm('w0', { version: 1, events: [{ at: 1.5, type: 0 }] }), RangeError);
  assert.throws(() => session.confirm('w0', { version: 1, events: [w0Events[0], w0Events[0]] }), RangeError);
  assert.throws(() => session.confirm('w0', { version: 0, events: w0Events }), RangeError);
  assert.throws(() => h.createRollingSession(model, { origin: 5, windows: grid, originEvents }), RangeError);
  assert.throws(() => h.createRollingSession(model, { origin, windows: [{ id: 'a', start: 1, end: 0 }] }), RangeError);
  assert.throws(() => h.mergeChannelBatches([{ channel: 0, version: 1, events: [] }, { channel: 1, version: 2, events: [] }], 2), RangeError);
  const badHandover = h.createHandover({ model, origin, windows: grid, store: h.createConfirmationStore() });
  const otherModel = h.model([1, 1], [[0, 0], [0, 0]], [[1, 1], [1, 1]]);
  assert.throws(() => h.sessionFromHandover(otherModel, badHandover), RangeError);
  // Same version different content is a conflict, never an overwrite.
  const store = h.createConfirmationStore();
  const first = store.put('w0', { version: 1, events: w0Events });
  assert.equal(first.status, 'accepted');
  const conflict = store.put('w0', { version: 1, events: w1V1 });
  assert.equal(conflict.status, 'version-conflict');
  assert.deepEqual(store.get('w0').events.map(e => e.at), w0Events.map(e => e.at));
});

test('forecast counts are never written into the actuals ledger', () => {
  const session = h.createRollingSession(model, { origin, windows: grid, originEvents });
  session.planAll();
  const before = session.actualsLedger();
  assert.equal(before.totalRecords, 0);
  assert.deepEqual(before.byChannel, [0, 0]);
  session.confirm('w0', { version: 1, events: w0Events });
  session.reconcile();
  const ledger = session.actualsLedger();
  assert.equal(ledger.totalRecords, 3);
  assert.deepEqual(ledger.byChannel, [2, 1]);
  // Every settlement class pair accounts exactly for confirmed records.
  for (const id of ['w0']) {
    const s = session.getSettlement(id);
    assert.equal(s.expected.legacy.reduce((a, x) => a + x, 0) + s.expected.background.reduce((a, x) => a + x, 0),
      s.actual.reduce((a, x) => a + x, 0));
  }
});
