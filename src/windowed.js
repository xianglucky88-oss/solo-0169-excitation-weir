import { intensity } from './intensity.js';
import { decay } from './decay.js';
import { jump } from './jump.js';
import { history } from './history.js';
import { requireState } from './state.js';
import { time } from './time.js';
import { total } from './total.js';
import { draw, asRandom, restoreRandom } from './random.js';
import { selectChannel } from './categorical.js';
import { model as buildModel } from './model.js';

export const WINDOW_RECORD_FORMAT = 'excitation-weir/window-record';
export const WINDOW_RECORD_VERSION = 1;
export const WINDOW_TERMINAL_FORMAT = 'excitation-weir/window-terminal';

const DEFAULT_BUDGET = { maxEvents: 1000, maxProposals: 10000 };

function normalizeBudgets(options = {}) {
  const maxEvents = options.maxEvents ?? DEFAULT_BUDGET.maxEvents;
  const maxProposals = options.maxProposals ?? DEFAULT_BUDGET.maxProposals;
  if (![maxEvents, maxProposals].every(x => Number.isSafeInteger(x) && x > 0)) {
    throw new RangeError('invalid simulation budget');
  }
  return { maxEvents, maxProposals };
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

// Cuts are half-open windows [cuts[j], cuts[j + 1]): an event exactly at
// cuts[j] (window head) belongs to window j; an event exactly at cuts[j + 1]
// (window tail) belongs to window j + 1.
export function windowIndexAt(cuts, at) {
  if (!Array.isArray(cuts) || cuts.length < 2) throw new RangeError('invalid window cuts');
  let index = 0;
  while (index < cuts.length - 1 && at >= cuts[index + 1]) index++;
  return index;
}

export function partitionEvents(cuts, events) {
  const buckets = Array.from({ length: cuts.length - 1 }, () => []);
  for (const event of events) {
    const index = windowIndexAt(cuts, event.at);
    if (index < 0 || index >= buckets.length) throw new RangeError('event outside window schedule');
    buckets[index].push({ at: event.at, type: event.type });
  }
  return buckets;
}

function normalizeCuts(cuts, state) {
  if (!Array.isArray(cuts) || cuts.length < 2) {
    throw new RangeError('window cuts must be an array with a start and an end');
  }
  const schedule = cuts.map(cut => time(cut));
  if (schedule[0] !== state.time) {
    throw new RangeError('first window cut must equal the state time');
  }
  for (let i = 1; i < schedule.length; i++) {
    if (!(schedule[i] > schedule[i - 1])) throw new RangeError('window cuts must be strictly increasing');
  }
  return schedule;
}

// Accepts either a plain cut schedule [c0, c1, ..., cn] or an array of
// half-open window descriptors [{ start, end }, ...] (also `from`/`to`).
function toCuts(input, state) {
  if (Array.isArray(input) && input.length > 0 && typeof input[0] === 'object' && input[0] !== null) {
    const descriptors = input.map((window, index) => {
      const start = window.start ?? window.from ?? window.begin;
      const end = window.end ?? window.to ?? window.finish;
      if (start === undefined || end === undefined) {
        throw new RangeError(`window ${index} needs start and end`);
      }
      return { start: time(start), end: time(end) };
    });
    const cuts = [descriptors[0].start];
    for (const window of descriptors) {
      if (window.start !== cuts[cuts.length - 1]) {
        throw new RangeError('windows must be contiguous and ordered');
      }
      if (!(window.end > window.start)) throw new RangeError('invalid window interval');
      cuts.push(window.end);
    }
    return normalizeCuts(cuts, state);
  }
  return normalizeCuts(input, state);
}

function snapshotModel(model) {
  return {
    size: model.size,
    base: model.base.slice(),
    alpha: model.alpha.map(row => row.slice()),
    beta: model.beta.map(row => row.slice()),
  };
}

function keyedState(model, state) {
  return { modelKey: model.key, time: state.time, tails: state.tails.map(row => row.slice()) };
}

// Canonical conditional-intensity state at an arbitrary cut, replayed through
// the same history/decay/jump path as the rest of the library. Events exactly
// at the cut are excluded: they are delivered by the following window.
function stateAtCut(model, initial, events, cut) {
  const prior = events.filter(event => event.at < cut);
  return history(model, initial, prior, cut);
}

/**
 * Create the serializable checkpoint for the first window of a plan.
 *
 * `cuts` is the full strictly increasing schedule including the start
 * (`cuts[0] === state.time`) and the final horizon. `randomOrSeed` is a seed
 * number, a `seeded(seed)` callable, or a random snapshot. The returned record
 * is plain JSON data and can be written to disk and loaded in another process.
 */
export function createWindowRecord(model, state, cuts, randomOrSeed = 0, options = {}) {
  requireState(model, state);
  const budget = normalizeBudgets(options);
  const schedule = toCuts(cuts, state);
  const random = asRandom(randomOrSeed);
  const record = {
    format: WINDOW_RECORD_FORMAT,
    version: WINDOW_RECORD_VERSION,
    modelKey: model.key,
    model: snapshotModel(model),
    initial: keyedState(model, state),
    schedule: schedule.slice(),
    windowIndex: 0,
    window: { start: schedule[0], end: schedule[1] },
    rng: typeof random.snapshot === 'function' ? random.snapshot() : null,
    cursor: { phase: 'ready', state: keyedState(model, state) },
    boundary: keyedState(model, state),
    events: [],
    counts: { proposals: 0, events: 0 },
    budget,
    status: 'open',
  };
  return record;
}

function validateRecord(record) {
  if (!record || record.format !== WINDOW_RECORD_FORMAT || record.version !== WINDOW_RECORD_VERSION) {
    throw new RangeError('invalid window record');
  }
  if (!record.model || !Array.isArray(record.schedule) || record.schedule.length < 2 ||
      !record.cursor || !record.budget || !record.counts || !record.initial) {
    throw new RangeError('incomplete window record');
  }
  return record;
}

function resolveModel(modelArg, record) {
  if (modelArg) {
    if (modelArg.key !== record.modelKey) throw new RangeError('window record belongs to another model');
    return modelArg;
  }
  const { base, alpha, beta } = record.model;
  return buildModel(base, alpha, beta);
}

function looksLikeRecord(value) {
  return value && typeof value === 'object' && typeof value.format === 'string';
}

function normalizeRunArgs(a, b) {
  // runWindow(record) or runWindow(model, record)
  if (looksLikeRecord(a)) return { modelArg: null, record: a };
  return { modelArg: a, record: b };
}

/**
 * Execute exactly one window from a checkpoint record.
 *
 * The proposal chain is the same Ogata-thinning machine as `simulate`: each
 * proposal draws the arrival inversion then the thinning threshold. When a
 * proposal's candidate reaches this window's tail before the global horizon,
 * the machine is checkpointed *between* the two draws (cursor `thin`) together
 * with the PRNG state, so the next process continues the identical stream
 * instead of restarting the chain at the cut.
 *
 * Accepts `runWindow(record)` or `runWindow(model, record)`. Returns
 * `{ status, events, state, attempts, record }`. `record` is the checkpoint
 * for the next window (null when the whole plan reached a terminal status).
 * `state` is the window-tail state when `record` is present and the final
 * simulation state otherwise; `intensity(model, state)` is valid.
 */
export function runWindow(a, b, c) {
  const { modelArg, record: inputRecord } = normalizeRunArgs(a, b);
  const record = cloneJson(validateRecord(inputRecord));
  const model = resolveModel(modelArg, record);
  const random = restoreRandom(record.rng);
  return executeWindow(model, record, random);
}

// Internal: run one chunk with a live (possibly shared) random callable.
// The chunk executes the identical proposal chain as simulate(); window
// ownership is applied afterwards as a pure time partition of the canonical
// event log, so an event resolved while carrying a proposal across a cut is
// always delivered to the window whose half-open range contains its time.
function executeWindow(model, record, random) {
  const cuts = record.schedule;
  const j = record.windowIndex;
  const end = cuts[j + 1];
  const horizon = cuts[cuts.length - 1];
  const budget = record.budget;

  const allEvents = record.events; // cumulative canonical events (plain {at,type,window?})
  let proposalCount = record.counts.proposals;
  let eventCount = record.counts.events;
  let chunkProposals = 0;
  let cursor = record.cursor; // { phase:'ready', state } | { phase:'thin', state, envelope, at }
  let terminal = null;

  const noteEvent = (event) => {
    allEvents.push({ at: event.at, type: event.type, window: windowIndexAt(cuts, event.at) });
    eventCount += 1;
  };

  const windowBucket = () => partitionEvents(cuts, allEvents)[j];
  const plainLog = () => allEvents.map(event => ({ at: event.at, type: event.type }));

  const completeThin = (thin) => {
    // Second draw of a proposal whose arrival draw was consumed by the
    // previous window chunk. Arithmetic mirrors proposal.js exactly.
    const before = decay(model, thin.state, thin.at);
    const rates = intensity(model, before);
    const threshold = thin.envelope * draw(random);
    if (threshold >= total(rates)) return { kind: 'rejected', state: before };
    const type = selectChannel(rates, threshold);
    return { kind: 'accepted', state: jump(model, before, type), event: { at: thin.at, type } };
  };

  // Resume a half-finished proposal carried from the previous window.
  if (cursor.phase === 'thin') {
    const outcome = completeThin(cursor);
    if (outcome.kind === 'accepted') {
      noteEvent(outcome.event);
      cursor = { phase: 'ready', state: outcome.state };
      if (eventCount === budget.maxEvents) {
        terminal = { status: 'event-budget', state: outcome.state };
      }
    } else {
      cursor = { phase: 'ready', state: outcome.state };
    }
  }

  while (!terminal) {
    if (proposalCount >= budget.maxProposals) {
      terminal = { status: 'proposal-budget', state: cursor.state };
      break;
    }

    const state = cursor.state;
    const upper = total(intensity(model, state));
    if (upper === 0) {
      terminal = { status: 'absorbed', state: decay(model, state, horizon) };
      break;
    }

    proposalCount += 1;
    chunkProposals += 1;
    const arrivalDraw = draw(random);
    const at = state.time - Math.log(arrivalDraw) / upper;
    if (!(at > state.time)) throw new RangeError('timestamp resolution exhausted');

    // Global horizon decision is identical to simulate()/proposal().
    if (at >= horizon) {
      terminal = { status: 'horizon', state: decay(model, state, horizon) };
      break;
    }

    // The candidate reaches this window's tail before the final horizon:
    // settle the window now and checkpoint the unfinished proposal. The
    // arrival draw has already been consumed; the thinning draw belongs to
    // the next window's continuation.
    if (at >= end) {
      const nextIndex = j + 1;
      const nextRecord = {
        format: WINDOW_RECORD_FORMAT,
        version: WINDOW_RECORD_VERSION,
        modelKey: record.modelKey,
        model: record.model,
        initial: record.initial,
        schedule: record.schedule,
        windowIndex: nextIndex,
        window: { start: cuts[nextIndex], end: cuts[nextIndex + 1] },
        rng: typeof random.snapshot === 'function' ? random.snapshot() : null,
        cursor: { phase: 'thin', state, envelope: upper, at },
        boundary: stateAtCut(model, record.initial, allEvents, end),
        events: allEvents,
        counts: { proposals: proposalCount, events: eventCount },
        budget,
        status: 'open',
      };
      return {
        status: 'window',
        events: windowBucket(),
        state: nextRecord.boundary,
        attempts: chunkProposals,
        proposalsTotal: proposalCount,
        eventsTotal: eventCount,
        log: plainLog(),
        record: nextRecord,
      };
    }

    // Candidate lies inside this window: complete the thinning proposal in
    // the exact same order as src/proposal.js + src/simulate.js.
    const before = decay(model, state, at);
    const rates = intensity(model, before);
    const threshold = upper * draw(random);
    if (threshold >= total(rates)) {
      cursor = { phase: 'ready', state: before };
    } else {
      const type = selectChannel(rates, threshold);
      noteEvent({ at, type });
      const jumped = jump(model, before, type);
      cursor = { phase: 'ready', state: jumped };
      if (eventCount === budget.maxEvents) {
        terminal = { status: 'event-budget', state: jumped };
        break;
      }
    }

    if (proposalCount >= budget.maxProposals) {
      terminal = { status: 'proposal-budget', state: cursor.state };
      break;
    }
  }

  return {
    status: terminal.status,
    events: windowBucket(),
    state: terminal.state,
    attempts: chunkProposals,
    proposalsTotal: proposalCount,
    eventsTotal: eventCount,
    log: plainLog(),
    record: null,
  };
}

/**
 * Run a complete cut schedule in one process with one continuous stream.
 *
 * The event trajectory is the same deterministic thinning chain as
 * `simulate(model, state, cuts.at(-1), random, options)`; cutting only changes
 * delivery grouping and produces per-window tail states/checkpoints. Every
 * scheduled window is reported, including windows whose time range the chain
 * crosses in a single terminal proposal (they deliver no events). Pass a seed
 * number, a `seeded(seed)` source, or a snapshot as `randomOrSeed`.
 */
export function simulateWindows(model, state, cuts, randomOrSeed = 0, options = {}) {
  requireState(model, state);
  const budget = normalizeBudgets(options);
  const schedule = toCuts(cuts, state);
  const random = asRandom(randomOrSeed);

  const firstRecord = createWindowRecord(model, state, schedule, random, budget);
  // Keep the live stream across chunks so draws are consumed exactly once in
  // global order; records still carry snapshots for external resume.
  const chunkOutcomes = [];
  // Checkpoints are independent point-in-time JSON snapshots so a caller can
  // resume any returned record after the whole chain has finished.
  const checkpoints = [cloneJson(firstRecord)];
  let record = firstRecord;
  let terminal = null;

  for (;;) {
    const outcome = executeWindow(model, record, random);
    chunkOutcomes.push({ index: record.windowIndex, outcome });
    if (outcome.record) {
      record = outcome.record;
      checkpoints.push(cloneJson(record));
    } else {
      terminal = outcome;
      break;
    }
  }

  const canonical = terminal.log;
  const buckets = partitionEvents(schedule, canonical);
  const outcomeByIndex = new Map(chunkOutcomes.map(entry => [entry.index, entry.outcome]));

  const windows = schedule.slice(0, -1).map((start, j) => {
    const end = schedule[j + 1];
    const outcome = outcomeByIndex.get(j);
    const tailState = stateAtCut(model, firstRecord.initial, canonical, end);
    return {
      index: j,
      start,
      end,
      events: buckets[j],
      state: tailState,
      status: outcome ? (outcome.status === 'window' ? 'open' : outcome.status) : 'silent',
      attempts: outcome ? outcome.attempts : 0,
      checkpoint: outcome && outcome.record ? cloneJson(outcome.record) : null,
    };
  });

  return {
    status: terminal.status,
    events: canonical,
    state: terminal.state,
    attempts: terminal.proposalsTotal,
    eventsTotal: terminal.eventsTotal,
    windows,
    checkpoints,
    records: checkpoints,
  };
}

/**
 * Chain every remaining window from a checkpoint record, handing each record
 * through JSON serialization/parsing so the path is identical to saving and
 * loading between processes. Delivered windows are never replayed.
 *
 * Accepts `continueWindows(record)` or `continueWindows(model, record)`.
 */
export function continueWindows(a, b, c) {
  let modelArg;
  let inputRecord;
  let options;
  if (looksLikeRecord(a)) {
    modelArg = null;
    inputRecord = a;
    options = b || {};
  } else {
    modelArg = a;
    inputRecord = b;
    options = c || {};
  }
  const currentChecked = validateRecord(cloneJson(inputRecord));
  let current = currentChecked;
  const model = resolveModel(modelArg, current);
  const chunkOutcomes = [];
  const checkpoints = [cloneJson(current)];
  let terminal = null;
  const planCuts = current.schedule;
  const planInitial = current.initial;

  for (;;) {
    const outcome = runWindow(model, current, options);
    chunkOutcomes.push({ index: current.windowIndex, outcome });
    if (outcome.record) {
      current = outcome.record;
      checkpoints.push(cloneJson(current));
    } else {
      terminal = outcome;
      break;
    }
  }

  const canonical = terminal.log;
  const buckets = partitionEvents(planCuts, canonical);
  const outcomeByIndex = new Map(chunkOutcomes.map(entry => [entry.index, entry.outcome]));
  const windows = planCuts.slice(0, -1).map((start, j) => {
    const end = planCuts[j + 1];
    const outcome = outcomeByIndex.get(j);
    return {
      index: j,
      start,
      end,
      events: buckets[j],
      state: stateAtCut(model, planInitial, canonical, end),
      status: outcome ? (outcome.status === 'window' ? 'open' : outcome.status) : 'silent',
      attempts: outcome ? outcome.attempts : 0,
      checkpoint: outcome && outcome.record ? cloneJson(outcome.record) : null,
    };
  });

  return {
    status: terminal.status,
    events: canonical,
    state: terminal.state,
    attempts: terminal.proposalsTotal,
    windows,
    checkpoints,
    records: checkpoints,
  };
}

export function serializeWindowRecord(record) {
  return JSON.stringify(validateRecord(record));
}

export function parseWindowRecord(text) {
  return validateRecord(JSON.parse(text));
}

// Convenience aliases for callers that prefer another verb.
export const simulateWindowed = simulateWindows;
export const simulateChunks = simulateWindows;
export const simulateChunked = simulateWindows;
export const simulateByWindows = simulateWindows;
export const windowSimulation = simulateWindows;
export const windowedSimulate = simulateWindows;
export const runWindowed = runWindow;
export const runWindows = continueWindows;
export const runChunk = runWindow;
export const resumeWindow = runWindow;
export const continueSimulation = continueWindows;
export const continueFromRecord = continueWindows;
export const startWindowRecord = createWindowRecord;
export const createCheckpoint = createWindowRecord;
