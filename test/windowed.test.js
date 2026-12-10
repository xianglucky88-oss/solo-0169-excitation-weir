import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as h from '../src/index.js';

const model = h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
const poisson = h.model([0.8, 0.5], [[0, 0], [0, 0]], [[1, 1], [1, 1]]);
const T = 10;

function assertSameEvents(actual, expected, label = '') {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < expected.length; i++) {
    assert.equal(actual[i].at, expected[i].at, `${label}: time ${i}`);
    assert.equal(actual[i].type, expected[i].type, `${label}: channel ${i}`);
  }
}

test('windowed stream is byte-for-byte the whole simulation for many cuts/seeds', () => {
  const cutsList = [
    [0, T],
    [0, 5, T],
    [0, 3.3, 7.7, T],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, T],
    [0, 0.5, 2.25, 5.5, 9.9, T],
  ];
  for (const seed of [1, 91, 12345, 777, 0]) {
    const whole = h.simulate(model, h.initial(model, 0), T, h.seeded(seed));
    for (const cuts of cutsList) {
      const bySeed = h.simulateWindows(model, h.initial(model, 0), cuts, seed);
      assertSameEvents(bySeed.events, whole.events, `seed ${seed} cuts ${cuts.join('/')}`);
      assert.equal(bySeed.status, whole.status);
      assert.equal(bySeed.attempts, whole.attempts);

      const byFunction = h.simulateWindows(model, h.initial(model, 0), cuts, h.seeded(seed));
      assertSameEvents(byFunction.events, whole.events, `fn seed ${seed}`);

      const record = h.createWindowRecord(model, h.initial(model, 0), cuts, seed);
      const chained = h.continueWindows(model, JSON.parse(JSON.stringify(record)));
      assertSameEvents(chained.events, whole.events, `record chain seed ${seed}`);
      assert.deepEqual(chained.state, whole.state);
    }
  }
});

test('window descriptors ({start,end}) are accepted', () => {
  const seed = 91;
  const whole = h.simulate(model, h.initial(model, 0), T, h.seeded(seed));
  const windows = [
    { start: 0, end: 2.5 },
    { start: 2.5, end: 5.5 },
    { start: 5.5, end: 8 },
    { start: 8, end: 10 },
  ];
  const split = h.simulateWindows(model, h.initial(model, 0), windows, seed);
  assertSameEvents(split.events, whole.events);
  assert.equal(split.windows.length, 4);
  assert.deepEqual(split.windows.map(w => [w.start, w.end]), windows.map(w => [w.start, w.end]));
});

test('events at a cut follow the half-open delivery rule', () => {
  const seed = 91;
  const whole = h.simulate(model, h.initial(model, 0), T, h.seeded(seed),
    { maxEvents: 100000, maxProposals: 1000000 });
  const boundary = whole.events[5];
  assert.ok(boundary.at > 0 && boundary.at < T);
  const cuts = [0, boundary.at, T];
  const split = h.simulateWindows(model, h.initial(model, 0), cuts, seed,
    { maxEvents: 100000, maxProposals: 1000000 });
  assertSameEvents(split.events, whole.events);
  assert.ok(split.windows[0].events.every(e => e.at < boundary.at));
  assert.ok(split.windows[1].events.some(e => e.at === boundary.at && e.type === boundary.type));
  assert.equal(h.windowIndexAt(cuts, boundary.at), 1);
  assert.deepEqual(
    h.partitionEvents([0, 2, 5, 10], [{ at: 2, type: 0 }, { at: 5, type: 1 }])
      .map(bucket => bucket.map(e => e.at)),
    [[], [2], [5]],
  );
});

test('every window tail exposes the correct conditional intensity', () => {
  const cuts = [0, 2.5, 5.5, 8, 10];
  const whole = h.simulate(model, h.initial(model, 0), T, h.seeded(91));
  const split = h.simulateWindows(model, h.initial(model, 0), cuts, 91);
  assert.equal(split.windows.length, cuts.length - 1);
  for (const window of split.windows) {
    assert.equal(window.state.time, window.end);
    const rates = h.intensity(model, window.state);
    assert.ok(rates.every(Number.isFinite));
    const reference = h.intensity(
      model,
      h.history(model, h.initial(model, 0), whole.events.filter(e => e.at < window.end), window.end),
    );
    rates.forEach((rate, channel) => {
      assert.ok(Math.abs(rate - reference[channel]) <= 1e-12 * Math.max(1, reference[channel]));
    });
  }
});

test('global budgets are counted across windows and stay equivalent', () => {
  for (const options of [
    { maxEvents: 1 },
    { maxEvents: 4 },
    { maxProposals: 1 },
    { maxProposals: 6 },
    { maxEvents: 100000, maxProposals: 1000000 },
  ]) {
    const cuts = [0, 1.7, 4.2, 8.1, 10];
    const whole = h.simulate(model, h.initial(model, 0), T, h.seeded(91), options);
    const split = h.simulateWindows(model, h.initial(model, 0), cuts, 91, options);
    assertSameEvents(split.events, whole.events, JSON.stringify(options));
    assert.equal(split.status, whole.status);
    assert.equal(split.attempts, whole.attempts);
    assert.deepEqual(split.state, whole.state);
    const chained = h.continueWindows(
      model, h.createWindowRecord(model, h.initial(model, 0), cuts, 91, options));
    assertSameEvents(chained.events, whole.events);
    assert.equal(chained.status, whole.status);
  }
});

test('record files survive save/load in a fresh JSON round trip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'weir-test-'));
  try {
    const cuts = [0, 3, 7, 10];
    let record = h.createWindowRecord(model, h.initial(model, 0), cuts, 91);
    const path = join(dir, 'cp0.json');
    h.saveWindowRecord(path, record);
    let loaded = h.loadWindowRecord(path);
    assert.deepEqual(loaded, record);

    const delivered = [];
    let terminal = null;
    for (let k = 0; k < cuts.length - 1; k++) {
      const nextPath = join(dir, `cp${k + 1}.json`);
      const outcome = h.runWindow(h.parseWindowRecord(h.serializeWindowRecord(loaded)));
      delivered.push(...outcome.events);
      if (outcome.record) {
        h.saveWindowRecord(nextPath, outcome.record);
        record = h.loadWindowRecord(nextPath);
        loaded = record;
      } else {
        terminal = outcome;
        break;
      }
    }
    const whole = h.simulate(model, h.initial(model, 0), T, h.seeded(91));
    assertSameEvents(delivered, whole.events);
    assert.ok(terminal);
    assert.equal(terminal.status, whole.status);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('poisson (zero excitation) model windows match too', () => {
  const seed = 3;
  const cuts = [0, 2, 6, 10];
  const whole = h.simulate(poisson, h.initial(poisson, 0), T, h.seeded(seed));
  const split = h.simulateWindows(poisson, h.initial(poisson, 0), cuts, seed);
  assertSameEvents(split.events, whole.events);
  for (const window of split.windows) {
    const rates = h.intensity(poisson, window.state);
    assert.deepEqual(rates, [0.8, 0.5]);
  }
});

test('records reject mismatched models and bad schedules', () => {
  const record = h.createWindowRecord(model, h.initial(model, 0), [0, 1, 10], 1);
  const other = h.model([1], [[0]], [[1]]);
  assert.throws(() => h.runWindow(other, record), /another model/);
  assert.throws(() => h.createWindowRecord(model, h.initial(model, 0), [1, 2], 1), /first window cut/);
  assert.throws(() => h.createWindowRecord(model, h.initial(model, 0), [0, 0, 10], 1), /strictly increasing/);
  assert.throws(() => h.runWindow({ format: 'unknown' }), /invalid window record/);
  assert.throws(() => h.createWindowRecord(model, h.initial(model, 0), [0, 10], 1, { maxEvents: 0 }), /budget/);
});

test('a checkpoint returned by a finished plan can resume the tail exactly', () => {
  const seed = 91;
  const cuts = [0, 2.5, 5.5, 8, 10];
  const whole = h.simulate(model, h.initial(model, 0), T, h.seeded(seed));
  const plan = h.simulateWindows(model, h.initial(model, 0), cuts, seed);
  // checkpoints[1] is the start record for window 1, captured mid-plan.
  const resumed = h.continueWindows(model, plan.checkpoints[1]);
  assertSameEvents(resumed.events, whole.events, 'resume from returned checkpoint');
  assert.equal(resumed.status, whole.status);
  // Re-running window 1 from its own start checkpoint reproduces its bucket.
  const one = h.runWindow(model, plan.checkpoints[1]);
  assert.deepEqual(one.events, plan.windows[1].events);
});

test('seeded snapshot restores the exact stream position', () => {
  const a = h.seeded(91);
  const b = h.seeded(91);
  a(); a();
  b(); b();
  const snapshot = a.snapshot();
  const restored = h.restoreRandom(snapshot);
  for (let i = 0; i < 50; i++) assert.equal(a(), restored());
  assert.equal(b.snapshot().state, snapshot.state);
});
