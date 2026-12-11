import { requireState } from './state.js';
import { time } from './time.js';
import { channel } from './channel.js';
import { likelihood } from './likelihood.js';
import { scoreBlock } from './window-factor.js';
import {
  normalizePlan, normalizeWindow, windowIndexAt, extendSchedule,
  buildQuotaIndex, throttleForWindow, positiveInteger,
} from './collection-plan.js';

// Mixed-log joint scoring.
//
// The log combines three observation kinds over a known Hawkes initial state:
//   events        逐条记录  { at, type }                 (exact arrival times)
//   quotaReports  限额回报  { at?, channel, start, end,
//                             limit, reached }            (window-tail threshold)
//   countReports  结案计数  { at?, channel, start, end,
//                             count }                     (possibly late total)
//
// `at` on reports is the receipt (补报) time, exogenous to the arrival process.
// Scoring the complete bundle uses every record; as-of cursors (forecasts) use
// only records whose receipt time is <= the query timestamp.

function isObject(value) { return value !== null && typeof value === 'object'; }

function parseEvent(raw) {
  if (Array.isArray(raw)) {
    return { at: time(raw[0]), type: raw[1], receivedAt: time(raw[0]) };
  }
  if (!isObject(raw)) throw new RangeError('invalid event record');
  const at = raw.at ?? raw.time ?? raw.timestamp ?? raw.t;
  const type = raw.type ?? raw.channel ?? raw.target ?? raw.eventType;
  if (at == null || type == null) throw new RangeError('event record needs at and type');
  const parsedAt = time(at);
  return {
    at: parsedAt,
    type,
    receivedAt: time(raw.receivedAt ?? raw.received ?? raw.ingestedAt ?? parsedAt),
  };
}

function windowOf(raw) {
  if (raw.window && isObject(raw.window)) {
    return normalizeWindow({
      start: raw.window.start ?? raw.window.from,
      end: raw.window.end ?? raw.window.to,
      length: raw.window.length,
      id: raw.window.id,
    }, 0);
  }
  const start = raw.start ?? raw.windowStart ?? raw.from ?? raw.begins;
  const end = raw.end ?? raw.windowEnd ?? raw.to ?? raw.finishes;
  if (start == null || end == null) return null;
  return normalizeWindow({ start, end, id: raw.windowId ?? raw.id }, 0);
}

function parseQuota(raw) {
  if (!isObject(raw)) throw new RangeError('invalid quota report');
  const win = windowOf(raw);
  if (!win) throw new RangeError('quota report needs a collection window');
  const chRaw = raw.channel ?? raw.type ?? raw.target;
  if (chRaw == null) throw new RangeError('quota report needs a channel');
  const limit = positiveInteger(raw.limit ?? raw.quota ?? raw.threshold ?? raw.cap, 'quota limit');
  let reached = raw.reached ?? raw.hit ?? raw.flag ?? raw.quotaReached ?? raw.atLimit;
  if (typeof reached === 'string') reached = reached === 'true' || reached === '1' || reached === 'yes';
  if (reached == null) throw new RangeError('quota report needs reached flag');
  reached = reached === true || reached === 1 || reached === '1';
  const receipt = raw.at ?? raw.time ?? raw.reportedAt ?? raw.receivedAt ?? raw.ingestedAt ?? win.end;
  return { kind: 'quota', channel: chRaw, window: win, limit, reached, at: time(receipt) };
}

function parseCount(raw) {
  if (!isObject(raw)) throw new RangeError('invalid count report');
  const win = windowOf(raw);
  if (!win) throw new RangeError('count report needs a collection window');
  const chRaw = raw.channel ?? raw.type ?? raw.target;
  if (chRaw == null) throw new RangeError('count report needs a channel');
  const count = raw.count ?? raw.n ?? raw.total ?? raw.number ?? raw.arrivals;
  if (!(Number.isSafeInteger(count) && count >= 0)) throw new RangeError('invalid closed count');
  const receipt = raw.at ?? raw.time ?? raw.reportedAt ?? raw.receivedAt ?? raw.ingestedAt ?? win.end;
  return { kind: 'count', channel: chRaw, window: win, count, at: time(receipt) };
}

const EVENT_KINDS = new Set(['event', 'arrival', 'record', 'arrivalRecord', 'tick']);
const QUOTA_KINDS = new Set(['quota', 'quotaReport', 'quota-report', 'threshold', 'limit', 'quotaFlag']);
const COUNT_KINDS = new Set(['count', 'countReport', 'count-report', 'closed', 'closedCount', 'closure', 'total', 'totalReport']);

function classifyUnified(raw) {
  const kind = raw.kind ?? raw.recordKind ?? raw.type;
  if (typeof kind === 'string') {
    const k = kind.toLowerCase();
    if (EVENT_KINDS.has(k)) return 'event';
    if (QUOTA_KINDS.has(k)) return 'quota';
    if (COUNT_KINDS.has(k)) return 'count';
  }
  if (raw.count != null || raw.total != null || raw.n != null) return 'count';
  if (raw.reached != null || raw.limit != null || raw.quota != null || raw.threshold != null) return 'quota';
  return 'event';
}

export function parseMixedLog(log) {
  if (log == null) throw new RangeError('missing mixed log');
  let eventRaw = [];
  let quotaRaw = [];
  let countRaw = [];
  if (Array.isArray(log)) {
    for (const raw of log) {
      const cls = classifyUnified(raw);
      if (cls === 'event') eventRaw.push(raw);
      else if (cls === 'quota') quotaRaw.push(raw);
      else countRaw.push(raw);
    }
  } else if (isObject(log)) {
    if (Array.isArray(log.records)) {
      for (const raw of log.records) {
        const cls = classifyUnified(raw);
        if (cls === 'event') eventRaw.push(raw);
        else if (cls === 'quota') quotaRaw.push(raw);
        else countRaw.push(raw);
      }
    }
    eventRaw = [...eventRaw, ...(log.events ?? log.arrivals ?? log.eventRecords ?? log.eventRecordsList ?? [])];
    quotaRaw = [...quotaRaw, ...(log.quotaReports ?? log.quotas ?? log.quotaReportsList ?? [])];
    countRaw = [...countRaw, ...(log.countReports ?? log.counts ?? log.closedCounts ?? log.closures ?? [])];
  } else {
    throw new RangeError('mixed log must be an object or record array');
  }

  const events = eventRaw.map(parseEvent).map(e => ({ ...e, type: e.type }));
  const quotas = quotaRaw.map(parseQuota);
  const counts = countRaw.map(parseCount);
  return { events, quotas, counts };
}

function filterAsOf(records, asOf) {
  if (asOf == null) return records;
  time(asOf);
  return records.filter(r => r.at <= asOf || r.receivedAt <= asOf);
}

function resolveWindows(model, plan, parsed, log) {
  const map = new Map();
  for (const w of plan.windows) map.set(w.key, w);
  for (const q of parsed.quotas) map.set(q.window.key, q.window);
  for (const c of parsed.counts) map.set(c.window.key, c.window);
  const windows = [...map.values()].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < windows.length; i++) {
    if (windows[i].start < windows[i - 1].end) {
      throw new RangeError(`overlapping collection windows at ${windows[i].start}`);
    }
  }
  // Re-freeze with stable indices.
  return Object.freeze(windows.map((w, i) => Object.freeze({ ...w, id: w.id ?? `w${i}`, index: i })));
}

function reconcileChannelEvidence(quotaItems, countItems, ch) {
  let evidence = null;
  if (countItems.length) {
    const n = countItems[0].count;
    if (countItems.some(c => c.count !== n)) {
      throw new RangeError(`conflicting closed counts for channel ${ch}`);
    }
    evidence = { kind: 'count', channel: ch, count: n };
  }
  if (quotaItems.length) {
    const first = quotaItems[0];
    for (const q of quotaItems) {
      if (q.limit !== first.limit || q.reached !== first.reached) {
        throw new RangeError(`conflicting quota reports for channel ${ch}`);
      }
    }
    if (evidence && evidence.kind === 'count') {
      const expected = evidence.count >= first.limit;
      if (expected !== first.reached) {
        throw new RangeError(
          `quota flag inconsistent with closed count for channel ${ch}: ` +
          `count=${evidence.count} limit=${first.limit} reached=${first.reached}`);
      }
    } else {
      evidence = { kind: 'quota', channel: ch, limit: first.limit, reached: first.reached };
    }
  }
  return evidence;
}

// Build the ordered canonical steps (free exact segments and window blocks).
export function prepareSteps(model, initialState, log, options = {}) {
  requireState(model, initialState);
  const size = model.size;
  const planInput = options.plan ?? (isObject(log) ? log.plan : null) ?? log;
  const plan = normalizePlan(model, planInput ?? {});
  const parsedAll = parseMixedLog(log);
  const asOf = options.asOf;
  const parsed = {
    events: filterAsOf(parsedAll.events, asOf).map(e => ({ ...e, type: channel(e.type, size) })),
    quotas: filterAsOf(parsedAll.quotas, asOf),
    counts: filterAsOf(parsedAll.counts, asOf),
  };
  // Validate channel numbers now that model size is known.
  for (const q of parsed.quotas) q.channel = channel(q.channel, size);
  for (const c of parsed.counts) c.channel = channel(c.channel, size);

  const windows = resolveWindows(model, plan, parsed, log);
  const effectivePlan = { ...plan, windows };
  const spanStart = initialState.time;
  let spanEnd = options.end ?? (isObject(log) ? log.end ?? log.to ?? log.finish : null);
  if (spanEnd == null) {
    spanEnd = windows.reduce((m, w) => Math.max(m, w.end), spanStart);
    for (const e of parsed.events) spanEnd = Math.max(spanEnd, e.at);
  }
  time(spanEnd);
  if (spanEnd < spanStart) throw new RangeError('score end precedes initial state time');
  for (const e of parsed.events) {
    if (e.at >= spanEnd) throw new RangeError('event outside scoring window');
  }
  // Global strict ordering of exact records, matching the model contract.
  let previous = null;
  for (const e of parsed.events) {
    if (previous !== null && e.at <= previous) throw new RangeError('events must be strictly ordered');
    previous = e.at;
  }

  const eventsInWindow = new Map(windows.map(w => [w.key, []]));
  const freeEvents = [];
  for (const e of parsed.events) {
    const wi = windowIndexAt({ windows }, e.at);
    const w = wi >= 0 ? windows[wi] : null;
    if (w && e.at >= w.start && e.at < w.end) eventsInWindow.get(w.key).push(e);
    else freeEvents.push(e);
  }

  const quotaByKeyCh = new Map();
  for (const q of parsed.quotas) {
    const k = `${q.window.key}|${q.channel}`;
    if (!quotaByKeyCh.has(k)) quotaByKeyCh.set(k, []);
    quotaByKeyCh.get(k).push(q);
  }
  const countByKeyCh = new Map();
  for (const c of parsed.counts) {
    const k = `${c.window.key}|${c.channel}`;
    if (!countByKeyCh.has(k)) countByKeyCh.set(k, []);
    countByKeyCh.get(k).push(c);
  }
  const quotaIndex = buildQuotaIndex(parsed.quotas.map(q => ({
    windowKey: q.window.key, channel: q.channel, reached: q.reached, limit: q.limit, at: q.at,
  })));

  const steps = [];
  let cursorTime = spanStart;

  const pushFree = (start, end, events) => {
    const inside = events.filter(e => e.at >= start && e.at < end).sort((a, b) => a.at - b.at);
    if (end > start) steps.push({ kind: 'free', start, end, events: inside });
  };

  for (const w of windows) {
    if (w.end <= spanStart || w.start >= spanEnd) continue;
    const ws = Math.max(w.start, spanStart);
    const we = Math.min(w.end, spanEnd);
    if (ws > cursorTime) pushFree(cursorTime, ws, freeEvents);
    if (we <= ws) continue;

    const exactEvents = (eventsInWindow.get(w.key) ?? [])
      .filter(e => e.at >= ws && e.at < we)
      .sort((a, b) => a.at - b.at);
    const recordedChannels = new Set(exactEvents.map(e => e.type));

    const throttleMap = {};
    for (let ch = 0; ch < size; ch++) throttleMap[ch] = throttleForWindow(effectivePlan, quotaIndex, w.index, ch);

    const aggregate = [];
    const latentChannels = [];
    for (let ch = 0; ch < size; ch++) {
      const qItems = quotaByKeyCh.get(`${w.key}|${ch}`) ?? [];
      const cItems = countByKeyCh.get(`${w.key}|${ch}`) ?? [];
      const hasEvidence = qItems.length || cItems.length;
      // Policy-active per-event reporting means the event stream for this
      // channel-window is complete (an empty list means zero arrivals).
      const eventReportingActive = plan.modes[ch] === 'event' && throttleMap[ch] !== true;
      if (eventReportingActive || recordedChannels.has(ch)) {
        // Exact records are the complete observation; reports must agree.
        if (hasEvidence) {
          const ev = reconcileChannelEvidence(qItems, cItems, ch);
          const observed = exactEvents.filter(e => e.type === ch).length;
          if (ev.kind === 'count' && ev.count !== observed) {
            throw new RangeError(`closed count disagrees with event records in window ${w.key} channel ${ch}`);
          }
          if (ev.kind === 'quota' && (observed >= ev.limit) !== ev.reached) {
            throw new RangeError(`quota flag disagrees with event records in window ${w.key} channel ${ch}`);
          }
        }
        continue;
      }
      // Aggregate-only channel (static count mode or paused in this window).
      if (hasEvidence) {
        const ev = reconcileChannelEvidence(qItems, cItems, ch);
        aggregate.push(ev);
        latentChannels.push(ch);
      } else {
        // Scheduled aggregate channel whose report is absent: marginalize its
        // count up to the engine cap instead of silently dropping excitation.
        aggregate.push({ kind: 'quota', channel: ch, limit: (options.maxLatentEvents ?? 6) + 1, reached: false, virtual: true });
        latentChannels.push(ch);
      }
    }

    if (aggregate.length) {
      steps.push({
        kind: 'window', start: ws, end: we,
        block: {
          id: w.id, windowKey: w.key, start: ws, end: we,
          exactEvents, aggregate, latentChannels,
          throttle: throttleMap,
        },
      });
    } else {
      steps.push({ kind: 'window-exact', start: ws, end: we, events: exactEvents, windowKey: w.key });
    }
    cursorTime = we;
  }
  if (cursorTime < spanEnd) pushFree(cursorTime, spanEnd, freeEvents);

  steps.sort((a, b) => a.start - b.start || (a.kind === 'free' ? -1 : 1));
  return { plan: effectivePlan, parsed, steps, spanStart, spanEnd, windows };
}

export function createMixedCursor(model, initialState, plan, value = 0) {
  requireState(model, initialState);
  if (!plan) throw new RangeError('collection plan required');
  return {
    v: 1,
    modelKey: model.key,
    time: initialState.time,
    tails: initialState.tails.map(row => row.slice()),
    value,
    plan,
    components: [],
    ledger: {
      logTerms: Array(model.size).fill(0),
      integrated: Array(model.size).fill(0),
      counts: Array(model.size).fill(0),
    },
  };
}

function restoreCursor(model, handoff) {
  if (handoff && handoff.v === 1 && Array.isArray(handoff.tails)) {
    requireState(model, handoff);
    return handoff;
  }
  // A bare Hawkes state plus an externally supplied plan.
  requireState(model, handoff);
  if (!handoff.plan) throw new RangeError('handoff cursor is missing the collection plan');
  return createMixedCursor(model, handoff, handoff.plan, handoff.value ?? 0);
}

export function applyStep(model, cursor, step, options = {}) {
  requireState(model, cursor);
  if (step.kind === 'free' || step.kind === 'window-exact') {
    const result = likelihood(model, cursor, step.events ?? [], step.end);
    cursor.time = result.state.time;
    cursor.tails = result.state.tails;
    cursor.value += result.value;
    for (let i = 0; i < model.size; i++) {
      cursor.ledger.logTerms[i] += result.logTerms[i];
      cursor.ledger.integrated[i] += result.integrated[i];
      cursor.ledger.counts[i] += result.counts[i];
    }
    cursor.components.push({
      kind: step.kind === 'free' ? 'free' : 'window-exact',
      start: step.start, end: step.end, value: result.value,
      counts: result.counts,
    });
  } else if (step.kind === 'window') {
    if (Math.abs(cursor.time - step.start) > 1e-12) {
      // Steps are contiguous; if the cursor lagged (e.g. as-of cropping),
      // decay the deterministic summary to the block start.
      const decayed = likelihood(model, cursor, [], step.start);
      cursor.time = decayed.state.time;
      cursor.tails = decayed.state.tails;
    }
    const scored = scoreBlock(model, cursor, step.block, options);
    cursor.value += scored.logFactor;
    cursor.time = scored.stateAtEnd.time;
    cursor.tails = scored.stateAtEnd.tails;
    const exactCounts = Array(model.size).fill(0);
    for (const e of step.block.exactEvents) exactCounts[e.type]++;
    for (let i = 0; i < model.size; i++) cursor.ledger.counts[i] += exactCounts[i];
    cursor.components.push({
      kind: 'window-aggregate',
      windowKey: step.block.windowKey,
      start: step.start, end: step.end,
      logFactor: scored.logFactor,
      probability: scored.probability,
      method: scored.method,
      evidence: step.block.aggregate.map(e => ({ ...e })),
      latentChannels: step.block.latentChannels.slice(),
      exactCounts,
    });
  } else {
    throw new RangeError(`unknown mixed step kind: ${step.kind}`);
  }
  return cursor;
}

export function applySteps(model, cursor, steps, options = {}) {
  for (const step of steps) applyStep(model, cursor, step, options);
  return cursor;
}

function finalizeResult(model, cursor, prepared) {
  const state = { modelKey: cursor.modelKey, time: cursor.time, tails: cursor.tails.map(r => r.slice()) };
  return {
    value: cursor.value,
    score: cursor.value,
    logScore: cursor.value,
    logLikelihood: cursor.value,
    loglik: cursor.value,
    state,
    cursor,
    components: cursor.components.map(c => ({ ...c })),
    ledger: {
      logTerms: cursor.ledger.logTerms.slice(),
      integrated: cursor.ledger.integrated.slice(),
      counts: cursor.ledger.counts.slice(),
    },
    span: { start: prepared.spanStart, end: prepared.spanEnd },
    windowCount: prepared.windows.length,
  };
}

// Centralized joint log score for the complete mixed log.
export function jointLogScore(model, initialState, log, options = {}) {
  if (typeof options === 'number') options = { end: options };
  const prepared = prepareSteps(model, initialState, log, options);
  const cursor = createMixedCursor(model, initialState, prepared.plan);
  applySteps(model, cursor, prepared.steps, options);
  return finalizeResult(model, cursor, prepared);
}

// Backwards-friendly aliases.
export const scoreMixedLog = jointLogScore;
export const jointLogLikelihood = jointLogScore;
export const mixedLogLikelihood = jointLogScore;
export const scoreCollectionLog = jointLogScore;
export const evaluateMixedLog = jointLogScore;

// Continue a segment from a handoff cursor.  A segment carries either canonical
// `steps`/`blocks`, or raw `records`/a log-like object normalized with the
// plan carried by the handoff.  The returned handoff is plain JSON data.
export function processMixedSegment(model, handoff, segment = {}, options = {}) {
  const cursor = restoreCursor(model, handoff);
  const startValue = cursor.value;
  let steps;
  if (Array.isArray(segment.steps)) steps = segment.steps;
  else if (Array.isArray(segment.blocks)) steps = segment.blocks;
  else {
    const logLike = segment.log ?? segment;
    const prepared = prepareSteps(model, { modelKey: model.key, time: cursor.time, tails: cursor.tails }, logLike, {
      ...options,
      plan: cursor.plan,
      end: segment.end ?? options.end,
    });
    steps = prepared.steps.filter(s => s.end > cursor.time + 1e-12);
  }
  applySteps(model, cursor, steps, options);
  return {
    value: cursor.value,
    score: cursor.value,
    logScore: cursor.value,
    segmentValue: cursor.value - startValue,
    handoff: cursor,
    state: { modelKey: cursor.modelKey, time: cursor.time, tails: cursor.tails.map(r => r.slice()) },
  };
}

// Split the canonical step list into contiguous chunks and fold each chunk
// through a serialized handoff, proving segmentation invariance.
export function scoreMixedLogSegments(model, initialState, log, cuts = 3, options = {}) {
  const prepared = prepareSteps(model, initialState, log, options);
  const steps = prepared.steps;
  let boundaries;
  if (Array.isArray(cuts)) boundaries = cuts.slice();
  else if (typeof cuts === 'number' && cuts > 0) {
    const n = Math.min(cuts, Math.max(1, steps.length));
    boundaries = Array.from({ length: n - 1 }, (_, i) => Math.ceil(((i + 1) * steps.length) / n));
  } else boundaries = [];
  const chunks = [];
  let lo = 0;
  for (const b of [...boundaries, steps.length]) {
    chunks.push(steps.slice(lo, b));
    lo = b;
  }

  const central = jointLogScore(model, initialState, log, options);
  let handoff = createMixedCursor(model, initialState, prepared.plan);
  const segmentValues = [];
  const handoffs = [];
  for (const chunk of chunks) {
    const result = processMixedSegment(model, handoff, { steps: chunk }, options);
    segmentValues.push(result.segmentValue);
    handoff = result.handoff;
    handoffs.push(result.handoff);
  }
  const segmentedValue = handoff.value;
  const maxAbsDiff = Math.abs(segmentedValue - central.value);
  return {
    value: segmentedValue,
    centralValue: central.value,
    segmentValues,
    handoffs,
    maxAbsDiff,
    equal: maxAbsDiff <= (options.tolerance ?? 1e-10),
    chunks: chunks.length,
  };
}

// Attach the as-of decay and collection-policy snapshot to a folded cursor.
// Shared by the centralized builder and by segmented/node continuation folds so
// that a forecast at the same information time is identical under any cut.
export function finalizeAsOfCursor(model, cursor, prepared, asOf) {
  if (cursor.time < asOf) {
    const decayed = likelihood(model, cursor, [], asOf);
    cursor.time = decayed.state.time;
    cursor.tails = decayed.state.tails;
  }
  // Extend the collection schedule past the information time so the window
  // current at `asOf` (including a window starting exactly on a boundary) and
  // its policy state are resolved.
  const lastWindow = prepared.windows[prepared.windows.length - 1];
  const lead = prepared.plan.windowLength ?? (lastWindow ? lastWindow.end - lastWindow.start : 1);
  const horizon = asOf + Math.max(lead, 1e-9);
  let schedule;
  if (prepared.windows.length) {
    schedule = extendSchedule(prepared.plan, horizon);
  } else {
    // No schedule was supplied: provide a single covering window so the
    // policy/forecast layer has a valid collection arrangement.
    schedule = Object.freeze([Object.freeze({
      id: 'w0', start: cursor.time >= asOf ? asOf : prepared.spanStart, end: horizon,
      key: `${prepared.spanStart}|${horizon}`, index: 0,
    })]);
  }
  const wi = windowIndexAt({ windows: schedule }, asOf);
  const quotaIndex = buildQuotaIndex(prepared.parsed.quotas.map(q => ({
    windowKey: q.window.key, channel: q.channel, reached: q.reached, limit: q.limit, at: q.at,
  })));
  const throttle = Array.from({ length: model.size }, (_, ch) => {
    const idx = wi < 0 ? 0 : wi;
    return throttleForWindow({ ...prepared.plan, windows: schedule }, quotaIndex, idx, ch);
  });
  cursor.policy = { asOf, windowIndex: wi, throttle, schedule };
  cursor.plan = { ...prepared.plan, windows: schedule };
  return cursor;
}

// Build the deterministic continuation cursor representing exactly the
// information received by `asOf` (receipt-time filtering + decay to asOf).
export function buildAsOfCursor(model, initialState, log, asOf, options = {}) {
  const prepared = prepareSteps(model, initialState, log, { ...options, asOf });
  const cursor = createMixedCursor(model, initialState, prepared.plan);
  // Fold only steps fully at/before asOf; steps crossing asOf are cropped by
  // the receipt filter already (reports reference closed windows), but free
  // steps may extend past asOf.
  const applicable = prepared.steps.filter(s => s.end <= asOf + 1e-12);
  applySteps(model, cursor, applicable, options);
  return finalizeAsOfCursor(model, cursor, prepared, asOf);
}
