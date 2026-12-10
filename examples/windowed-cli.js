#!/usr/bin/env node
// Cross-process windowed simulation driver for Excitation Weir.
//
// Usage:
//   node examples/windowed-cli.js init  --seed 91 --cuts 0,3,7,10 --out /tmp/cp0.json
//   node examples/windowed-cli.js run    --record /tmp/cp0.json --next /tmp/cp1.json --events /tmp/ev0.json
//   node examples/windowed-cli.js run    --record /tmp/cp1.json --next /tmp/cp2.json --events /tmp/ev1.json
//   ... each `run` is a fresh process: it loads the previous window's record,
//       executes exactly one window, writes the next record and this window's
//       delivered events. The final `run` writes a terminal marker instead of
//       a next record.
//   node examples/windowed-cli.js chain  --seed 91 --cuts 0,3,7,10
//
// The demo model matches examples/workflows.js simulation().
import * as h from '../src/index.js';

function demoModel() {
  return h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      args[key] = value;
    } else {
      args._.push(token);
    }
  }
  return args;
}

function parseCuts(text) {
  const cuts = String(text).split(',').map(Number);
  if (cuts.some(x => !Number.isFinite(x))) throw new RangeError('invalid --cuts');
  return cuts;
}

function emit(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function cmdInit(args) {
  const seed = Number(args.seed ?? 1);
  const cuts = parseCuts(args.cuts ?? '0,2,5,10');
  const out = args.out;
  if (!out) throw new RangeError('--out is required');
  const model = demoModel();
  const record = h.createWindowRecord(model, h.initial(model, cuts[0]), cuts, seed);
  h.saveWindowRecord(out, record);
  emit({ command: 'init', seed, cuts, windows: cuts.length - 1, record: out });
}

function cmdRun(args) {
  const recordPath = args.record;
  const nextPath = args.next;
  const eventsPath = args.events;
  if (!recordPath || !nextPath) throw new RangeError('--record and --next are required');
  const record = h.loadWindowRecord(recordPath);
  const outcome = h.runWindow(record); // model is rebuilt from the record
  if (eventsPath) h.writeJson(eventsPath, outcome.events);
  if (outcome.record) {
    h.saveWindowRecord(nextPath, outcome.record);
    emit({
      command: 'run', windowIndex: record.windowIndex,
      start: record.window.start, end: record.window.end,
      delivered: outcome.events.length, status: 'open', hasNext: true,
      next: nextPath, events: eventsPath ?? null,
    });
  } else {
    h.writeJson(nextPath, {
      format: h.WINDOW_TERMINAL_FORMAT,
      status: outcome.status,
      state: outcome.state,
      events: outcome.log,
      attempts: outcome.proposalsTotal,
    });
    emit({
      command: 'run', windowIndex: record.windowIndex,
      start: record.window.start, end: record.window.end,
      delivered: outcome.events.length, status: outcome.status, hasNext: false,
      terminal: nextPath, events: eventsPath ?? null, totalEvents: outcome.log.length,
    });
  }
}

function cmdChain(args) {
  const seed = Number(args.seed ?? 91);
  const cuts = parseCuts(args.cuts ?? '0,2.5,5.5,8,10');
  const model = demoModel();
  const whole = h.simulate(model, h.initial(model, cuts[0]), cuts.at(-1), h.seeded(seed));
  const split = h.simulateWindows(model, h.initial(model, cuts[0]), cuts, seed);
  const recordChain = h.continueWindows(model, h.createWindowRecord(model, h.initial(model, cuts[0]), cuts, seed));
  const sameAsWhole = JSON.stringify(split.events.map(e => [e.at, e.type])) ===
    JSON.stringify(whole.events.map(e => [e.at, e.type]));
  const chainSameAsWhole = JSON.stringify(recordChain.events.map(e => [e.at, e.type])) ===
    JSON.stringify(whole.events.map(e => [e.at, e.type]));
  emit({
    command: 'chain', seed, cuts,
    whole: { status: whole.status, events: whole.events.length, attempts: whole.attempts },
    windowed: { status: split.status, events: split.events.length, attempts: split.attempts },
    recordChain: { status: recordChain.status, events: recordChain.events.length },
    matchesWhole: sameAsWhole && chainSameAsWhole,
    windows: split.windows.map(w => ({
      index: w.index, start: w.start, end: w.end,
      events: w.events.length, status: w.status,
      intensityAtTail: h.intensity(model, w.state),
    })),
  });
  if (!sameAsWhole || !chainSameAsWhole) process.exitCode = 1;
}

const [command, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
if (command === 'init') cmdInit(args);
else if (command === 'run') cmdRun(args);
else if (command === 'chain') cmdChain(args);
else {
  process.stderr.write('usage: windowed-cli.js <init|run|chain> [options]\n');
  process.exit(2);
}
