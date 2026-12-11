import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as h from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const m = h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
const poisson = h.model([0.8, 0.5], [[0, 0], [0, 0]], [[1, 1], [1, 1]]);
const start = h.initial(m, 0);
const events = [
  { at: 0.5, type: 0 }, { at: 0.8, type: 1 },
  { at: 1.2, type: 1 }, { at: 1.9, type: 0 },
];

test('public mixed-log API is exported', () => {
  for (const name of [
    'jointLogScore', 'scoreMixedLog', 'mixedLogLikelihood', 'processMixedSegment',
    'scoreMixedLogSegments', 'buildAsOfCursor', 'createMixedCursor', 'normalizePlan',
    'forecastArrivalRecord', 'arrivalRecordProbability', 'createForecastBoard',
    'forecastMixedLog', 'simulateMixedLog', 'scoreBlock',
  ]) {
    assert.equal(typeof h[name], 'function', `missing export ${name}`);
  }
});

test('exact-only mixed log equals the existing event likelihood', () => {
  const expected = h.likelihood(m, start, events, 2).value;
  const oneShot = h.jointLogScore(m, start, { start: 0, end: 2, events });
  assert.ok(Math.abs(oneShot.value - expected) < 1e-12);

  const plan = h.normalizePlan(m, { start: 0, end: 2, windowLength: 0.5 });
  const tiled = h.jointLogScore(m, start, { windows: plan.windows, events }, { plan });
  assert.ok(Math.abs(tiled.value - expected) < 1e-10, `${tiled.value} vs ${expected}`);
});

test('joint score validates ordering and report consistency', () => {
  assert.throws(() => h.jointLogScore(m, start, { end: 2, events: [events[0], events[0]] }), RangeError);
  const badCount = {
    end: 2,
    windows: [{ start: 0, end: 1 }],
    channels: [{ channel: 1, mode: 'count' }],
    countReports: [{ channel: 1, start: 0, end: 1, count: 3, at: 1.5 }],
    quotaReports: [{ channel: 1, start: 0, end: 1, limit: 2, reached: false, at: 1 }],
  };
  assert.throws(() => h.jointLogScore(m, start, badCount), RangeError);
  const badFlag = {
    end: 1,
    windows: [{ start: 0, end: 1 }],
    channels: [{ channel: 0, mode: 'event', quota: 2 }],
    events: [{ at: 0.4, type: 0 }],
    quotaReports: [{ channel: 0, start: 0, end: 1, limit: 2, reached: true, at: 1 }],
  };
  assert.throws(() => h.jointLogScore(m, start, badFlag), RangeError);
  assert.throws(() => h.jointLogScore(m, start, { end: 2, events: [{ at: 3, type: 0 }] }), RangeError);
});

test('generated mixed log: centralized vs arbitrary segmentation agree exactly', () => {
  const gen = h.simulateMixedLog(m, start, {
    end: 5, windowLength: 1, seed: 20261211,
    channels: [
      { channel: 0, mode: 'event', quota: 2 },
      { channel: 1, mode: 'count', quota: 2 },
    ],
    countReceipt: (wi, w) => w.end + 0.8,
  });
  const central = h.jointLogScore(m, start, gen.log, { plan: gen.plan });
  assert.ok(Number.isFinite(central.value));
  const byCount = h.scoreMixedLogSegments(m, start, gen.log, 4, { plan: gen.plan });
  assert.equal(byCount.equal, true);
  assert.equal(byCount.maxAbsDiff, 0);
  const byBoundaries = h.scoreMixedLogSegments(m, start, gen.log, [1, 2, 4], { plan: gen.plan });
  assert.ok(byBoundaries.maxAbsDiff < 1e-12);
});

test('raw records stay at nodes; JSON handoff continuation matches centralized', () => {
  const gen = h.simulateMixedLog(m, start, {
    end: 5, windowLength: 1, seed: 20261211,
    channels: [
      { channel: 0, mode: 'event', quota: 2 },
      { channel: 1, mode: 'count', quota: 2 },
    ],
    countReceipt: (wi, w) => w.end + 0.8,
  });
  const central = h.jointLogScore(m, start, gen.log, { plan: gen.plan });
  const inRange = (r, a, b) => r.start >= a && r.end <= b;
  const chunk = (a, b) => ({
    windows: gen.log.windows.filter(w => w.start >= a && w.end <= b),
    events: gen.log.events.filter((e) => {
      const w = gen.truth.windows.find(x => e.at >= x.start && e.at < x.end);
      return w && w.start >= a && w.end <= b;
    }),
    quotaReports: gen.log.quotaReports.filter(r => inRange(r, a, b)),
    countReports: gen.log.countReports.filter(r => inRange(r, a, b)),
  });
  let handoff = h.createMixedCursor(m, start, gen.plan);
  const a = h.processMixedSegment(m, handoff, { log: chunk(0, 3), end: 3 });
  // The handoff is plain JSON data and survives serialization across nodes.
  handoff = JSON.parse(JSON.stringify(a.handoff));
  const b = h.processMixedSegment(m, handoff, { log: chunk(3, 5), end: 5 });
  assert.ok(Math.abs(b.value - central.value) < 1e-10);
});

test('quadrature count factors match seeded Monte Carlo', () => {
  const state = h.history(m, start, events.slice(0, 2), 1.2);
  const block = {
    start: 1.2, end: 2.2, exactEvents: [],
    aggregate: [{ kind: 'count', channel: 0, count: 1 }, { kind: 'count', channel: 1, count: 0 }],
    latentChannels: [0, 1],
  };
  const q = h.scoreBlock(m, state, block);
  const mc = h.estimateBlockMC(m, state, block, { samples: 60000, seed: 31 });
  assert.equal(q.method, 'quadrature');
  assert.ok(Math.abs(q.probability - mc.probability) < 0.02, `${q.probability} vs ${mc.probability}`);

  const zero = h.scoreBlock(poisson, h.initial(poisson, 0), {
    start: 0, end: 1, exactEvents: [],
    aggregate: poisson.base.map((_, ch) => ({ kind: 'count', channel: ch, count: 0 })),
    latentChannels: [0, 1],
  });
  assert.ok(Math.abs(zero.probability - Math.exp(-1.3)) < 1e-9);
});

test('forecast analytic shortcuts for fixed masks', () => {
  const planAll = h.normalizePlan(poisson, { start: 0, end: 10, channels: [{ channel: 0, mode: 'event' }, { channel: 1, mode: 'event' }] });
  const cursorAll = {
    ...h.initial(poisson, 0), plan: planAll,
    policy: { asOf: 0, throttle: [false, false], windowIndex: 0, schedule: [{ start: 0, end: 10, key: '0|10' }] },
  };
  const fAll = h.forecastArrivalRecord(poisson, cursorAll, { asOf: 0, start: 0, end: 1 });
  assert.equal(fAll.method, 'analytic');
  assert.ok(Math.abs(fAll.probability - (1 - Math.exp(-1.3))) < 1e-12);

  const planMasked = h.normalizePlan(poisson, { start: 0, end: 10, channels: [{ channel: 0, mode: 'event' }, { channel: 1, mode: 'count' }] });
  const cursorMasked = {
    ...h.initial(poisson, 0), plan: planMasked,
    policy: { asOf: 0, throttle: [false, true], windowIndex: 0, schedule: [{ start: 0, end: 10, key: '0|10' }] },
  };
  const fMasked = h.forecastArrivalRecord(poisson, cursorMasked, { asOf: 0, start: 0, end: 1 });
  assert.ok(Math.abs(fMasked.probability - (1 - Math.exp(-0.8))) < 1e-12);
});

test('forecast integrates throttling triggered inside the prediction horizon', () => {
  const one = h.model([0.8], [[0]], [[1]]);
  const s = h.initial(one, 0);
  const log = {
    start: 0, end: 2,
    windows: [{ start: 0, end: 1 }, { start: 1, end: 2 }],
    channels: [{ channel: 0, mode: 'event', quota: 1 }],
    events: [], quotaReports: [], countReports: [],
  };
  // Quota limit 1 over two independent Poisson windows: zero records iff both
  // windows have zero arrivals (a hit in w0 is itself a record and pauses w1).
  const f = h.forecastMixedLog(one, s, log, { asOf: 0, start: 0, end: 2 }, { samples: 15000 });
  assert.equal(f.method, 'monte-carlo');
  assert.ok(Math.abs(f.probability - (1 - Math.exp(-1.6))) < 0.015, `p=${f.probability}`);
  // Deterministic reproducibility.
  const f2 = h.forecastMixedLog(one, s, log, { asOf: 0, start: 0, end: 2 }, { samples: 15000 });
  assert.equal(f2.probability, f.probability);
});

test('received quota state deterministically pauses the next window in forecast', () => {
  const one = h.model([0.8], [[0]], [[1]]);
  const s = h.initial(one, 0);
  const hitLog = {
    start: 0, end: 2,
    windows: [{ start: 0, end: 1 }, { start: 1, end: 2 }],
    channels: [{ channel: 0, mode: 'event', quota: 1 }],
    events: [{ at: 0.4, type: 0 }],
    quotaReports: [{ at: 1, channel: 0, start: 0, end: 1, limit: 1, reached: true }],
    countReports: [],
  };
  const hit = h.forecastMixedLog(one, s, hitLog, { asOf: 1, start: 1, end: 2 }, { samples: 2000 });
  assert.equal(hit.probability, 0);

  const missLog = {
    ...hitLog, events: [],
    quotaReports: [{ at: 1, channel: 0, start: 0, end: 1, limit: 1, reached: false }],
  };
  const miss = h.forecastMixedLog(one, s, missLog, { asOf: 1, start: 1, end: 2 });
  assert.equal(miss.method, 'analytic');
  assert.ok(Math.abs(miss.probability - (1 - Math.exp(-0.8))) < 1e-12);
});

test('late supplementary count changes the as-of forecast; publications stay frozen', () => {
  const strong = h.model([0.5], [[1.4]], [[1]]);
  const s = h.initial(strong, 0);
  const plan = h.normalizePlan(strong, {
    start: 0, end: 3, windowLength: 1,
    channels: [{ channel: 0, mode: 'event', quota: 10, initialThrottle: true }],
  });
  const logWithSupplement = {
    start: 0, end: 3,
    windows: [{ id: 'w0', start: 0, end: 1 }, { id: 'w1', start: 1, end: 2 }, { id: 'w2', start: 2, end: 3 }],
    channels: [{ channel: 0, mode: 'event', quota: 10, initialThrottle: true }],
    events: [],
    quotaReports: [{ kind: 'quota', at: 1, channel: 0, start: 0, end: 1, limit: 10, reached: false }],
    countReports: [{ kind: 'count', at: 1.8, channel: 0, start: 0, end: 1, count: 5 }],
  };
  const query = { asOf: 1.8, start: 1.8, end: 2 };
  const withCount = h.forecastMixedLog(strong, s, logWithSupplement, query, { plan });
  const quotaOnly = h.forecastMixedLog(strong, s, { ...logWithSupplement, countReports: [] }, query, { plan });
  assert.equal(withCount.method, 'analytic');
  assert.equal(quotaOnly.method, 'analytic');
  assert.ok(withCount.probability > quotaOnly.probability + 0.1,
    `supplement should raise forecast: ${withCount.probability} vs ${quotaOnly.probability}`);

  // Board: published snapshot is immutable and retrievable after new queries.
  const board = h.createForecastBoard(strong, s, logWithSupplement, { plan, forecast: { samples: 4000 } });
  const pub = board.publish({ id: 'pub-late', asOf: 1.8, start: 1.8, end: 2 });
  const original = pub.result.probability;
  assert.ok(Object.isFrozen(pub) && Object.isFrozen(pub.result));
  board.query({ asOf: 2.5, start: 2.5, end: 3 });
  const retrieved = board.getPublication('pub-late');
  assert.equal(retrieved.result.probability, original);
  assert.equal(board.listPublications().length, 1);
  assert.throws(() => board.getPublication('missing'), RangeError);
});

test('board query reflects ingested records and cursor forecast matches direct call', () => {
  const gen = h.simulateMixedLog(m, start, {
    end: 5, windowLength: 1, seed: 20261211,
    channels: [
      { channel: 0, mode: 'event', quota: 2 },
      { channel: 1, mode: 'count', quota: 2 },
    ],
    countReceipt: (wi, w) => w.end + 0.8,
  });
  const board = h.createForecastBoard(m, start, gen.log, { plan: gen.plan, forecast: { samples: 2000 } });
  const viaBoard = board.query({ asOf: 3, start: 3, end: 4 });
  const cursor = h.buildAsOfCursor(m, start, gen.log, 3, { plan: gen.plan });
  const direct = h.forecastArrivalRecord(m, cursor, { asOf: 3, start: 3, end: 4 }, { samples: 2000 });
  assert.equal(viaBoard.probability, direct.probability);
  const pub = board.publish({ asOf: 3, start: 3, end: 4 });
  assert.equal(pub.result.probability, viaBoard.probability);
});

test('same-time forecast from segmented JSON handoff equals centralized', () => {
  const gen = h.simulateMixedLog(m, start, {
    end: 5, windowLength: 1, seed: 20261211,
    channels: [
      { channel: 0, mode: 'event', quota: 2 },
      { channel: 1, mode: 'count', quota: 2 },
    ],
    countReceipt: (wi, w) => w.end + 0.8,
  });
  const asOf = 3;
  const query = { asOf, start: 3, end: 4 };
  const opts = { plan: gen.plan, samples: 2000 };

  const centralCursor = h.buildAsOfCursor(m, start, gen.log, asOf, { plan: gen.plan });
  const central = h.forecastArrivalRecord(m, centralCursor, query, opts);

  const prepared = h.prepareSteps(m, start, gen.log, { plan: gen.plan, asOf });
  const applicable = prepared.steps.filter(s => s.end <= asOf + 1e-12);
  const cut = Math.max(1, Math.ceil(applicable.length / 2));
  let handoff = h.createMixedCursor(m, start, prepared.plan);
  handoff = h.processMixedSegment(m, handoff, { steps: applicable.slice(0, cut) }, {}).handoff;
  handoff = JSON.parse(JSON.stringify(handoff)); // cross-node serialization
  handoff = h.processMixedSegment(m, handoff, { steps: applicable.slice(cut) }, {}).handoff;
  h.finalizeAsOfCursor(m, handoff, prepared, asOf);
  const segmented = h.forecastArrivalRecord(m, handoff, query, opts);

  assert.equal(segmented.probability, central.probability);
  assert.equal(segmented.arrivalProbability, central.arrivalProbability);
});

test('forecast rejects past intervals and bad ranges', () => {
  const cursor = h.buildAsOfCursor(m, start, { end: 2, events: [] }, 1);
  assert.throws(() => h.forecastArrivalRecord(m, cursor, { asOf: 1, start: 0.5, end: 2 }), RangeError);
  assert.throws(() => h.forecastArrivalRecord(m, cursor, { asOf: 1, start: 1, end: 1 }), RangeError);
});

test('example workflows including mixed run all pass', () => {
  const all = execFileSync('node', ['examples/workflows.js'], { cwd: root, encoding: 'utf8' });
  const parsed = JSON.parse(all);
  assert.ok(Number.isFinite(parsed.mixed.score));
  assert.equal(parsed.mixed.segmentMaxAbsDiff, 0);
  const mixedOnly = execFileSync('node', ['examples/workflows.js', 'mixed'], { cwd: root, encoding: 'utf8' });
  assert.ok(JSON.parse(mixedOnly).blocks >= 1);
  try {
    execFileSync('node', ['examples/workflows.js', 'unknown'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.fail('unknown workflow should exit non-zero');
  } catch (err) {
    assert.equal(err.status, 1);
    assert.match(err.stderr ?? '', /unknown workflow/);
  }
});
