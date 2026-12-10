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
  cascade() {
    // Cross-station chain: seed trigger on channel 0 at t=0, no history and no
    // background afterwards. Three stations hold raw terms; north and south
    // both hold the same 0<-0 action with different raw amplitudes/decays.
    const stations = [
      {
        id: 'north',
        terms: [
          { target: 0, source: 0, alpha: 0.3, beta: 1 },
          { target: 1, source: 0, alpha: 0.4, beta: 1 },
        ],
        events: [{ at: 1.2, type: 1 }],
        report: { complete: true, through: 3 },
      },
      {
        id: 'south',
        terms: [
          { target: 0, source: 0, alpha: 0.2, beta: 2 },
          { target: 0, source: 1, alpha: 0.25, beta: 1 },
        ],
        events: [],
        report: { complete: true, through: 3 },
      },
      {
        id: 'east',
        terms: [{ target: 1, source: 1, alpha: 0.1, beta: 2 }],
        events: [],
        report: { complete: true, through: 3 },
      },
    ];
    const pendingStations = stations.map(s => s.id === 'east'
      ? { ...s, report: { complete: false, through: 2.5 } }
      : s);
    const jsonSafe = values => values.map(v => (Number.isFinite(v) ? v : null));

    // Root forecast on the merged evidence. Aggregate M = [[0.4,0.25],[0.4,0.05]]
    // is subcritical, so extinction is certain and the tilted counts equal the
    // plain inverse column for seed 0.
    const complete = h.cascadeReport({ seed: 0, origin: 0, cutoff: 3, stations });
    assert.deepEqual(complete.kernel.reproduction, [[0.4, 0.25], [0.4, 0.05]]);
    assert.equal(complete.end.logProbability, 0);
    assert(Math.abs(complete.expected.conditionalCounts[0] - 2.021276595744681) < 1e-12);
    assert(Math.abs(complete.expected.conditionalCounts[1] - 0.8510638297872343) < 1e-12);
    assert.equal(complete.prefix.completeness.status, 'complete');
    assert.equal(complete.prefix.authoritative, true);
    assert(Math.abs(complete.prefix.postCutoffExpected.counts[0] - 0.1255394367) < 1e-9);
    assert(Math.abs(complete.prefix.postCutoffExpected.counts[1] - 0.075259777) < 1e-9);

    // Same silence, but east has not reported complete coverage: the operator
    // must see 'pending' and the updated figures stay provisional.
    const pending = h.cascadeReport({ seed: 0, origin: 0, cutoff: 3, stations: pendingStations });
    assert.equal(pending.prefix.completeness.status, 'pending');
    assert.equal(pending.prefix.authoritative, false);
    assert.equal(pending.prefix.provisional, true);
    assert.equal(pending.prefix.completeness.awaiting[0].stationId, 'east');

    // Station-side results and the centralized run over the same evidence agree.
    const cross = h.crossStationCascade({ seed: 0, origin: 0, cutoff: 3, stations });
    assert.equal(cross.stations.length, 3);
    assert(cross.stations.every(row => row.consistency.matches));

    // Very small extinction probability: m = alpha/beta = 1e16. A q-space log
    // would read -Infinity; the log-space report keeps the finite value -1e16.
    const tiny = h.cascadeReport({ seed: 0, terms: [{ target: 0, source: 0, alpha: 1e8, beta: 1e-8 }] });
    assert(Number.isFinite(tiny.end.logProbability) && tiny.end.logProbability < -1e15);
    assert.deepEqual(tiny.expected.conditionalCounts, [1]);

    // A clearly supercritical single channel gives a readable negative log and
    // the extinction-tilted conditional mean 1/(1-m q*) = 1.68456727.
    const super2 = h.cascadeReport({ seed: 0, terms: [{ target: 0, source: 0, alpha: 2, beta: 1 }] });
    assert(Math.abs(super2.end.logProbability - (-1.5936242600400399)) < 1e-9);
    assert(Math.abs(super2.expected.conditionalCounts[0] - 1.6845672714461515) < 1e-9);

    // One critical branch diverges while a parallel stable branch and the seed
    // itself keep finite expectations.
    const divergence = h.cascadeReport({
      seed: 2,
      terms: [
        { target: 0, source: 0, alpha: 1, beta: 1 },
        { target: 1, source: 1, alpha: 0.5, beta: 1 },
        { target: 0, source: 2, alpha: 0.2, beta: 1 },
        { target: 1, source: 2, alpha: 0.3, beta: 1 },
      ],
    });
    assert.equal(divergence.expected.conditionalCounts[0], Infinity);
    assert.equal(divergence.expected.diverged[0], true);
    assert(Math.abs(divergence.expected.conditionalCounts[1] - 0.6) < 1e-12);
    assert.equal(divergence.expected.conditionalCounts[2], 1);

    // The same analysis accepts the existing model shape directly.
    const fromModel = h.cascadeReport({ model: m, seed: 0 });
    assert.equal(fromModel.end.logProbability, 0);
    assert(Math.abs(fromModel.expected.conditionalCounts[0] - 1.1838006230529594) < 1e-12);

    return {
      workflow: 'cross-station-cascade-decay',
      evidence: {
        channels: complete.size,
        seed: complete.seed,
        origin: complete.origin,
        cutoff: 3,
        stations: stations.map(s => ({ id: s.id, heldTerms: s.terms.length, records: s.events.length, coverage: s.report })),
      },
      mergedReproduction: complete.kernel.reproduction,
      rootForecast: {
        logEndProbability: complete.end.logProbability,
        endProbability: complete.end.probability,
        conditionalArrivalsIncludingTrigger: complete.expected.conditionalCounts,
        diverged: complete.expected.diverged,
        verdict: 'subcritical: the trigger chain ends with probability 1',
      },
      completePrefix: {
        completeness: complete.prefix.completeness.status,
        authoritative: complete.prefix.authoritative,
        observedCountsIncludingRoot: complete.prefix.observedCountsIncludingRoot,
        logEndProbabilityAfterHistory: complete.prefix.logEndProbability,
        postCutoffConditionalArrivals: complete.prefix.postCutoffExpected.counts,
        cumulativeConditionalAfterPrefix: complete.prefix.expectedCumulativeAfterPrefix.counts,
      },
      pendingPrefix: {
        completeness: pending.prefix.completeness.status,
        authoritative: pending.prefix.authoritative,
        awaitingStations: pending.prefix.completeness.awaiting,
        provisionalLogEndProbability: pending.prefix.logEndProbability,
        provisionalPostCutoffConditionalArrivals: jsonSafe(pending.prefix.postCutoffExpected.counts),
        verdict: 'silence is ambiguous: some stations have not confirmed complete reporting',
      },
      stationCentralConsistency: cross.stations.map(row => ({
        stationId: row.stationId,
        matchesSameEvidenceCentral: row.consistency.matches,
        sameEvidenceMaxRelDiff: row.consistency.sameEvidenceMaxRelDiff,
        stationLogEndProbability: row.report.end.logProbability,
        stationConditionalArrivals: jsonSafe(row.report.expected.conditionalCounts),
      })),
      extremeReadability: {
        mass: tiny.kernel.reproduction[0][0],
        logEndProbability: tiny.end.logProbability,
        conditionalArrivals: jsonSafe(tiny.expected.conditionalCounts),
        note: 'log probability stays finite when the extinction probability underflows',
      },
      supercriticalExample: {
        mass: 2,
        logEndProbability: super2.end.logProbability,
        conditionalArrivals: super2.expected.conditionalCounts,
      },
      partialDivergence: {
        seed: 2,
        conditionalArrivals: jsonSafe(divergence.expected.conditionalCounts),
        diverged: divergence.expected.diverged,
        finiteChannelsStillReported: { channel1: divergence.expected.conditionalCounts[1], seedChannel2: divergence.expected.conditionalCounts[2] },
      },
      existingModelAdapter: {
        logEndProbability: fromModel.end.logProbability,
        conditionalArrivals: fromModel.expected.conditionalCounts,
      },
    };
  },
};
const id = process.argv[2];
const aliases = { chain: 'cascade', decay: 'cascade', 'chain-decay': 'cascade', 'cross-station': 'cascade', extinction: 'cascade' };
const runId = aliases[id] ?? id;
if (runId && !Object.hasOwn(runs, runId)) throw new RangeError('unknown workflow');
console.log(JSON.stringify(runId ? runs[runId]() : Object.fromEntries(Object.entries(runs).map(([k, f]) => [k, f()]))));
