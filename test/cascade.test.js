import test from 'node:test';
import assert from 'node:assert/strict';
import * as h from '../src/index.js';

const approx = (actual, expected, tol = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)),
    `expected ${actual} ≈ ${expected} (tol ${tol})`);

function scalarExtinction(m) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (mid - Math.exp(-m * (1 - mid)) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

test('subcritical single channel ends with certainty and geometric counts', () => {
  const report = h.cascadeReport({ seed: 0, terms: [{ target: 0, source: 0, alpha: 0.5, beta: 1 }] });
  assert.equal(report.end.logProbability, 0);
  assert.equal(report.end.probability, 1);
  assert.deepEqual(report.expected.conditionalCounts, [2]);
  assert.deepEqual(report.expected.diverged, [false]);
  assert.deepEqual(report.expected.unconditionalCounts, [2]);
});

test('supercritical single channel: log extinction readable and tilt mean', () => {
  const m = 2;
  const q = scalarExtinction(m);
  const report = h.cascadeReport({ seed: 0, terms: [{ target: 0, source: 0, alpha: m, beta: 1 }] });
  approx(report.end.logProbability, Math.log(q), 1e-10);
  assert.ok(report.end.logProbability < -1.5);
  approx(report.expected.conditionalCounts[0], 1 / (1 - m * q), 1e-9);
  // Unconditional progeny diverges in the supercritical regime.
  assert.equal(report.expected.unconditionalCounts[0], Infinity);
  assert.deepEqual(report.expected.unconditionalDiverged, [true]);
});

test('astronomically small extinction probability stays a finite log', () => {
  const report = h.cascadeReport({ seed: 0, terms: [{ target: 0, source: 0, alpha: 1e8, beta: 1e-8 }] });
  assert.equal(report.kernel.reproduction[0][0], 1e16);
  assert.ok(Number.isFinite(report.end.logProbability));
  assert.ok(report.end.logProbability < -1e15);
  assert.equal(report.end.probability, 0); // underflow is expected; the log carries the value
  assert.deepEqual(report.expected.conditionalCounts, [1]);
});

test('critical boundary diverges for that channel only', () => {
  const report = h.cascadeReport({ seed: 0, terms: [{ target: 0, source: 0, alpha: 1, beta: 1 }] });
  assert.equal(report.end.logProbability, 0);
  assert.equal(report.expected.conditionalCounts[0], Infinity);
  assert.deepEqual(report.expected.diverged, [true]);
  assert.equal(report.expected.method, 'neumann');
});

test('multi-channel example model matches the analytic inverse column', () => {
  const model = h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
  const report = h.cascadeReport({ model, seed: 0 });
  assert.deepEqual(report.kernel.reproduction, [[0.05, 0.2], [0.5, 0.05]]);
  assert.equal(report.end.logProbability, 0);
  approx(report.expected.conditionalCounts[0], 1.1838006230529594, 1e-12);
  approx(report.expected.conditionalCounts[1], 0.6230529595015576, 1e-12);
  const seed1 = h.cascadeReport({ model, seed: 1 });
  approx(seed1.expected.conditionalCounts[0], 0.24922118380062305, 1e-12);
  approx(seed1.expected.conditionalCounts[1], 1.1838006230529594, 1e-12);
});

test('partial divergence keeps finite sibling channels usable', () => {
  // Seed channel 2 feeds a critical self-loop branch (0) and a stable branch (1).
  const terms = [
    { target: 0, source: 0, alpha: 1, beta: 1 },
    { target: 1, source: 1, alpha: 0.5, beta: 1 },
    { target: 0, source: 2, alpha: 0.2, beta: 1 },
    { target: 1, source: 2, alpha: 0.3, beta: 1 },
  ];
  const seed2 = h.cascadeReport({ seed: 2, terms });
  assert.equal(seed2.end.logProbability, 0);
  assert.equal(seed2.expected.conditionalCounts[0], Infinity);
  assert.equal(seed2.expected.diverged[0], true);
  approx(seed2.expected.conditionalCounts[1], 0.3 * (1 / (1 - 0.5)), 1e-9); // 0.6
  assert.equal(seed2.expected.conditionalCounts[2], 1); // trigger itself
  assert.deepEqual(seed2.expected.diverged, [true, false, false]);

  const seed1 = h.cascadeReport({ seed: 1, terms });
  assert.deepEqual(seed1.expected.conditionalCounts, [0, 2, 0]);
  assert.deepEqual(seed1.expected.diverged, [false, false, false]);
});

const demoStations = [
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
      { target: 0, source: 0, alpha: 0.2, beta: 2 }, // same action 0<-0, second holder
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

test('complete prefix updates the end log and post-cutoff conditional means', () => {
  const report = h.cascadeReport({ seed: 0, origin: 0, cutoff: 3, stations: demoStations });
  assert.equal(report.end.logProbability, 0); // merged kernel is subcritical
  assert.equal(report.prefix.completeness.status, 'complete');
  assert.equal(report.prefix.completeness.complete, true);
  assert.equal(report.prefix.authoritative, true);
  assert.equal(report.prefix.provisional, false);
  approx(report.prefix.residualRootMeans[0], 0.05650871778342245, 1e-12);
  approx(report.prefix.residualRootMeans[1], 0.021281013469510206, 1e-12);
  assert.equal(report.prefix.logEndProbability, 0);
  approx(report.prefix.postCutoffExpected.counts[0], 0.12553943672686996, 1e-10);
  approx(report.prefix.postCutoffExpected.counts[1], 0.07525977701079811, 1e-10);
  assert.deepEqual(report.prefix.observedCountsIncludingRoot, [1, 1]);
  approx(report.prefix.expectedCumulativeAfterPrefix.counts[0], 1.12553943672687, 1e-10);
  approx(report.prefix.expectedCumulativeAfterPrefix.counts[1], 1.075259777010798, 1e-10);
});

test('pending station keeps the silence ambiguous and marks the update provisional', () => {
  const pending = demoStations.map(s => s.id === 'east'
    ? { ...s, report: { complete: false, through: 2.5 } }
    : s);
  const report = h.cascadeReport({ seed: 0, cutoff: 3, stations: pending });
  assert.equal(report.prefix.completeness.status, 'pending');
  assert.equal(report.prefix.completeness.complete, false);
  assert.equal(report.prefix.authoritative, false);
  assert.equal(report.prefix.provisional, true);
  assert.deepEqual(report.prefix.completeness.awaiting, [
    { stationId: 'east', reason: 'incomplete-report', through: 2.5 },
  ]);
});

test('missing station report is distinguished from a certified silence', () => {
  const noReport = demoStations.map(s => ({ ...s, report: undefined }));
  const report = h.cascadeReport({ seed: 0, cutoff: 3, stations: noReport });
  assert.equal(report.prefix.completeness.status, 'pending');
  assert.ok(report.prefix.completeness.awaiting.map(a => a.stationId).includes('north'));
  assert.ok(report.prefix.completeness.awaiting.every(a => a.reason === 'unreported'));
});

test('prefix at origin reproduces the root extinction log exactly', () => {
  const report = h.cascadeReport({
    seed: 0, origin: 0, cutoff: 0, complete: true,
    terms: [{ target: 0, source: 0, alpha: 2, beta: 1 }],
  });
  approx(report.prefix.logEndProbability, report.end.logProbability, 1e-12);
});

test('origin trigger record is accepted as the anchor and counted once', () => {
  const report = h.cascadeReport({
    seed: 0, origin: 10, cutoff: 12, complete: true,
    terms: [{ target: 0, source: 0, alpha: 0.5, beta: 1 }],
    events: [{ at: 10, type: 0 }, { at: 11, type: 0 }],
  });
  assert.deepEqual(report.prefix.observedCountsIncludingRoot, [2]); // anchor + one later record
  assert.equal(report.prefix.eventCount, 1);
});

test('station results equal the centralized analysis over the same evidence', () => {
  const cross = h.crossStationCascade({ seed: 0, cutoff: 3, stations: demoStations });
  assert.equal(cross.stations.length, 3);
  for (const row of cross.stations) {
    assert.equal(row.consistency.matches, true, `${row.stationId} consistency`);
    assert.equal(row.consistency.sameEvidenceMaxRelDiff, 0);
  }
  const northLocal = h.stationCascade(demoStations[0], { seed: 0, cutoff: 3 });
  const northCentralSame = h.cascadeReport({
    seed: 0, cutoff: 3, ...h.mergeStationEvidence({ stations: [demoStations[0]] }),
  });
  assert.equal(northLocal.end.logProbability, northCentralSame.end.logProbability);
  assert.deepEqual(northLocal.expected.conditionalCounts, northCentralSame.expected.conditionalCounts);
  assert.equal(northLocal.prefix.logEndProbability, northCentralSame.prefix.logEndProbability);
});

test('same-evidence consistency holds for a non-zero seed and prefix', () => {
  const stations = [
    {
      id: 'a',
      terms: [
        { target: 0, source: 1, alpha: 0.4, beta: 1 },
        { target: 1, source: 1, alpha: 0.3, beta: 2 },
      ],
      events: [{ at: 1.5, type: 1 }],
      report: { complete: true, through: 4 },
    },
  ];
  const cross = h.crossStationCascade({ seed: 1, origin: 0, cutoff: 4, stations });
  assert.equal(cross.stations[0].consistency.matches, true);
  assert.equal(cross.stations[0].consistency.sameEvidenceMaxRelDiff, 0);
  const local = h.stationCascade(stations[0], { seed: 1, cutoff: 4 });
  assert.equal(local.seed, 1);
  assert.ok(local.prefix);
});

test('merge preserves raw holder parameters and stacks equal actions', () => {
  const merged = h.mergeStationEvidence({ stations: demoStations });
  assert.equal(merged.terms.length, 5);
  const pair00 = merged.terms.filter(t => t.target === 0 && t.source === 0);
  assert.equal(pair00.length, 2);
  const byStation = Object.fromEntries(pair00.map(t => [t.station, [t.alpha, t.beta]]));
  assert.deepEqual(byStation.north, [0.3, 1]);
  assert.deepEqual(byStation.south, [0.2, 2]);
  const matrix = h.reproductionMatrix(merged.terms, merged.size);
  approx(matrix[0][0], 0.3 / 1 + 0.2 / 2, 0);
});

test('analysis is deterministic for identical evidence', () => {
  const a = h.cascadeReport({ seed: 0, cutoff: 3, stations: demoStations });
  const b = h.cascadeReport({ seed: 0, cutoff: 3, stations: demoStations });
  assert.equal(JSON.stringify(a.expected.conditionalCounts), JSON.stringify(b.expected.conditionalCounts));
  assert.equal(a.prefix.logEndProbability, b.prefix.logEndProbability);
});

test('invalid evidence is rejected', () => {
  const term = (overrides) => ({ target: 0, source: 0, alpha: 1, beta: 1, ...overrides });
  assert.throws(() => h.cascadeReport({ seed: 0, terms: [term({ beta: 0 })] }), RangeError);
  assert.throws(() => h.cascadeReport({ seed: 0, terms: [term({ beta: 1e-12 })] }), RangeError);
  assert.throws(() => h.cascadeReport({ seed: 0, terms: [term({ alpha: -0.1 })] }), RangeError);
  assert.throws(() => h.cascadeReport({ seed: 3, terms: [term()] }), RangeError);
  assert.throws(() => h.cascadeReport({ seed: 0, cutoff: 1, origin: 2, terms: [term()] }), RangeError);
  assert.throws(() => h.cascadeReport({
    seed: 0, cutoff: 3, terms: [term()],
    events: [{ at: 2, type: 0 }, { at: 2, type: 0 }],
  }), RangeError);
  assert.throws(() => h.cascadeReport({
    seed: 0, cutoff: 3, terms: [term()], events: [{ at: 4, type: 0 }],
  }), RangeError);
  assert.throws(() => h.mergeStationEvidence({
    stations: [{ id: 'a', terms: [term()], report: { stationId: 'b', complete: true } }],
    reports: [{ stationId: 'ghost', complete: true }],
  }), RangeError);
  assert.throws(() => h.crossStationCascade({ seed: 0, stations: [] }), RangeError);
});
