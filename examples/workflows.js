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
  rolling() {
    // Fixed prediction origin and four rolling time slices. The origin never
    // moves across rolling updates, station handovers or re-partitioning.
    const rollModel = h.model([0.6, 0.4], [[0.15, 0.25], [0.4, 0.08]], [[2, 1], [1.5, 3]]);
    const rollOrigin = 0;
    const originEvents = [{ at: -0.8, type: 0 }, { at: -0.3, type: 1 }];
    const rollWindows = [
      { id: 'w0', start: 0, end: 1 },
      { id: 'w1', start: 1, end: 2 },
      { id: 'w2', start: 2, end: 3 },
      { id: 'w3', start: 3, end: 4 },
    ];
    const w0Records = [{ at: 0.2, type: 0 }, { at: 0.55, type: 1 }, { at: 0.9, type: 0 }];
    const w1V1 = [{ at: 1.15, type: 1 }, { at: 1.6, type: 0 }];
    const w1V2 = [{ at: 1.15, type: 1 }, { at: 1.4, type: 0 }, { at: 1.6, type: 0 }];
    const w2Records = [{ at: 2.3, type: 0 }, { at: 2.75, type: 0 }];
    const w3Records = [{ at: 3.2, type: 1 }];
    const r4 = values => values.map(v => Number(v.toFixed(4)));
    const sum = values => values.reduce((a, x) => a + x, 0);

    const session = h.createRollingSession(rollModel, {
      origin: rollOrigin, windows: rollWindows, originEvents, stationId: 'central',
    });

    // Baseline per-window two-source expectations with in-window cascades.
    const baseline = session.planAll();
    const directExposureW0 = h.compensator(rollModel, session.anchorState, 1);
    for (const forecast of baseline) {
      const { legacy, background, total } = forecast.expected;
      for (let i = 0; i < rollModel.size; i++) {
        assert(Math.abs(total[i] - legacy[i] - background[i]) < 1e-12);
        assert(legacy[i] >= 0 && background[i] >= 0);
      }
    }
    assert(baseline[0].expected.total.every((v, i) => v > directExposureW0[i] + 1e-6),
      'cascade-aware forecast must exceed direct conditional exposure');

    // Collection station confirms w0; settlement is conditioned on records.
    session.confirm('w0', { version: 1, events: w0Records, stationId: 'shift-a' });
    const w0Settlement = session.getSettlement('w0');
    assert.deepEqual(w0Settlement.actual, [2, 1]);
    assert(Math.abs(sum(w0Settlement.expected.legacy) + sum(w0Settlement.expected.background) - 3) < 1e-12);

    // Rolling continuation uses the confirmed history; later slices settle too.
    session.confirm('w1', { version: 1, events: w1V1 });
    session.confirm('w2', { version: 1, events: w2Records });
    session.reconcile();
    const w3ForecastBeforeCorrection = session.getForecast('w3');
    const w2SettlementBeforeCorrection = session.getSettlement('w2');

    // A corrected confirmation arrives for the already settled w1.
    const correction = session.confirm('w1', { version: 2, events: w1V2 });
    assert.equal(correction.delivery.status, 'accepted');
    const impact = session.review('w1');
    assert(impact.affectedSettlements.some(s => s.windowId === 'w1'));
    assert(impact.affectedSettlements.some(s => s.windowId === 'w2' && s.needsReconcile),
      'downstream settled w2 must be traceable');
    assert(impact.affectedForecasts.some(f => f.windowId === 'w3'),
      'still-in-use w3 forecast must be traceable');

    // A late old delivery cannot roll anything back.
    const stale = session.confirm('w1', { version: 1, events: w1V1 });
    assert.equal(stale.delivery.status, 'stale-version');
    assert.equal(session.store.get('w1').version, 2);
    session.reconcile();
    assert.equal(session.review('w1').affectedForecasts.length, 0);
    const w2SettlementAfter = session.getSettlement('w2');
    const w3ForecastAfter = session.getForecast('w3');
    assert.notEqual(w2SettlementAfter.id, w2SettlementBeforeCorrection.id);
    assert.equal(w3ForecastAfter.basedOn.versionVector.w1, 2);

    // w3 confirmation closes the chain in the central layout.
    session.confirm('w3', { version: 1, events: w3Records });
    session.reconcile();
    assert.deepEqual(session.actualsLedger().byChannel, [6, 3]);

    // Re-partition A: slice stations with local itemized logs and a handoff.
    const handoffStore = h.createConfirmationStore();
    const stationA = h.createStation({ id: 'shift-a', partition: 'slice', owns: ['w0', 'w1'] });
    stationA.append('w0', w0Records.map((e, i) => ({ ...e, probe: 'arrival', seq: i })));
    stationA.append('w1', w1V1);
    stationA.publish(handoffStore, 'w0', { version: 1 });
    stationA.publish(handoffStore, 'w1', { version: 1 });
    stationA.append('w1', w1V2);
    stationA.publish(handoffStore, 'w1', { version: 2, events: w1V2 });
    const handover = h.createHandover({
      model: rollModel, origin: rollOrigin, windows: rollWindows, store: handoffStore,
      anchor: session.anchorState, fromStationId: 'shift-a', toStationId: 'shift-b',
    });
    const handoffSession = h.sessionFromHandover(rollModel, handover, { stationId: 'shift-b' });
    const stationB = h.createStation({ id: 'shift-b', partition: 'slice', owns: ['w2', 'w3'] });
    stationB.append('w2', w2Records);
    stationB.publish(handoffSession.store, 'w2', { version: 1 });
    stationB.append('w3', w3Records);
    stationB.publish(handoffSession.store, 'w3', { version: 1 });
    assert.equal(stationA.publish(handoffSession.store, 'w1', { version: 1, events: w1V1 }).delivery.status,
      'stale-version');
    handoffSession.reconcile();

    // Re-partition B: stations split by channel; batches merged per slice.
    const channelStore = h.createConfirmationStore();
    const deliverByChannel = (sliceId, version, records) => {
      const batches = [0, 1].map(channel => ({
        channel, version,
        events: records.filter(e => e.type === channel).map(e => ({ at: e.at, type: channel })),
      }));
      const merged = h.mergeChannelBatches(batches, rollModel.size);
      channelStore.put(sliceId, { version, events: merged.events, stationId: 'channel-stations' });
    };
    deliverByChannel('w0', 1, w0Records);
    deliverByChannel('w1', 1, w1V1);
    deliverByChannel('w2', 1, w2Records);
    deliverByChannel('w1', 2, w1V2);
    deliverByChannel('w3', 1, w3Records);
    const channelSession = h.createRollingSession(rollModel, {
      origin: rollOrigin, windows: rollWindows, originEvents, store: channelStore,
    });
    channelSession.reconcile();

    // Both partition layouts must match centralized use of the same version.
    for (const [label, other] of [['handoff-slice', handoffSession], ['channel', channelSession]]) {
      assert.equal(other.store.digest(), session.store.digest(), `${label} digest`);
      assert.deepEqual(other.store.versionVector(), session.store.versionVector(), `${label} versions`);
      for (const w of rollWindows) {
        const centralSettlement = session.getSettlement(w.id);
        const otherSettlement = other.getSettlement(w.id);
        assert.equal(otherSettlement.id, centralSettlement.id, `${label} settlement id ${w.id}`);
        assert.deepEqual(otherSettlement.actual, centralSettlement.actual, `${label} actual ${w.id}`);
        assert.deepEqual(otherSettlement.expected, centralSettlement.expected, `${label} settlement split ${w.id}`);
      }
      assert.deepEqual(other.actualsLedger().byChannel, session.actualsLedger().byChannel, `${label} ledger`);
    }
    // The station keeps the itemized per-slice log; the central store only
    // holds normalized confirmed records.
    assert.equal(stationA.log('w0').length, 3);
    assert.equal(stationA.log('w1').length, 2 + 3);

    return {
      workflow: 'rolling-source-window-settlement',
      origin: rollOrigin,
      baseline: baseline.map(f => ({
        window: f.windowId,
        legacy: r4(f.expected.legacy),
        background: r4(f.expected.background),
        total: r4(f.expected.total),
      })),
      w0Settlement: { actual: w0Settlement.actual, legacy: r4(w0Settlement.expected.legacy), background: r4(w0Settlement.expected.background) },
      w3ForecastBeforeCorrectionTotal: r4(w3ForecastBeforeCorrection.expected.total),
      w3ForecastAfterCorrection: {
        legacy: r4(w3ForecastAfter.expected.legacy),
        background: r4(w3ForecastAfter.expected.background),
        total: r4(w3ForecastAfter.expected.total),
      },
      correctionImpact: {
        affectedSettlements: impact.affectedSettlements.map(s => ({ window: s.windowId, reason: s.reason, needsReconcile: s.needsReconcile })),
        affectedForecasts: impact.affectedForecasts.map(f => ({ window: f.windowId, action: f.action })),
      },
      staleOldDelivery: 'rejected-stale-version',
      partitionEquivalence: {
        centralDigest: session.store.digest(),
        handoffSliceDigest: handoffSession.store.digest(),
        channelDigest: channelStore.digest(),
        identical: true,
      },
      stationLocalLogs: { 'shift-a/w0': stationA.log('w0').length, 'shift-a/w1': stationA.log('w1').length },
      actualsByChannel: session.actualsLedger().byChannel,
    };
  },
};
const id = process.argv[2];
if (id && !Object.hasOwn(runs, id)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(id ? runs[id]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
