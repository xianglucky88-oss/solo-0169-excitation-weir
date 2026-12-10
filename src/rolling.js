import { time } from './time.js';
import { initial } from './state.js';
import { decay } from './decay.js';
import { history } from './history.js';
import {
  LEGACY,
  emptyTails,
  windowSourceExpectation,
  windowExpectationFromTags,
  replayTagged,
  settleRecords,
} from './cohort.js';
import {
  createConfirmationStore,
  hashRecords,
} from './confirmations.js';
import { normalizeWindows, findWindow, validateSliceRecords, prefixRecords } from './window-grid.js';
import { reviewImpact } from './impact.js';
import { createHandover } from './station.js';

// Rolling source-attributed window session.
//
// One fixed `origin` partitions every arrival into the legacy cohort (roots
// before the origin) and the origin-background cohort (immigrants at/after
// the origin plus descendants). The grid may be re-partitioned or ownership
// moved between collection stations at any time; the origin, model key and
// canonical confirmed-record version stay fixed, so settlements and
// continuation forecasts are partition independent.
//
// Forecasts are expectations only and live in separate artifacts; the
// actuals ledger is built exclusively from accepted confirmation records.

function resolveAnchor(model, origin, anchor, originEvents) {
  if (anchor) {
    const checked = anchor;
    if (checked.modelKey !== model.key || !Array.isArray(checked.tails)) {
      throw new RangeError('incompatible anchor state');
    }
    return decay(model, checked, origin);
  }
  if (Array.isArray(originEvents) && originEvents.length > 0) {
    const warmStart = initial(model, originEvents[0].at);
    return history(model, warmStart, originEvents, origin);
  }
  return initial(model, origin);
}

function cloneArtifact(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createRollingSession(model, config = {}) {
  const origin = time(config.origin);
  const windows = normalizeWindows(config.windows ?? []);
  if (windows.some(w => w.start < origin)) {
    throw new RangeError('every grid window must start at or after the fixed origin');
  }
  const store = config.store ?? createConfirmationStore(config.storeOptions ?? {});
  const anchorState = resolveAnchor(model, origin, config.anchor ?? null, config.originEvents ?? null);
  const stationId = config.stationId ?? null;

  const baseline = new Map(); // windowId -> baseline ex-ante forecast artifact
  const forecasts = new Map(); // windowId -> current in-use rolling forecast
  const forecastLog = [];
  const settlements = new Map(); // windowId -> current settlement artifact
  const settlementLog = [];
  const events = []; // session-level audit events

  function audit(type, detail) {
    events.push({ seq: events.length + 1, type, ...detail });
  }

  function baselineForecast(windowId) {
    const w = findWindow(windows, windowId);
    const result = windowSourceExpectation(model, origin, w, {
      [LEGACY]: anchorState.tails,
      background: emptyTails(model.size),
    });
    const artifact = Object.freeze({
      id: `baseline:${w.id}:origin${origin}`,
      kind: 'forecast',
      mode: 'baseline',
      windowId: w.id,
      origin,
      interval: { start: w.start, end: w.end },
      expected: { legacy: result.legacy, background: result.background, total: result.total },
      basedOn: { type: 'origin-history', anchorRevision: anchorState.time },
    });
    baseline.set(w.id, artifact);
    return cloneArtifact(artifact);
  }

  function planAll() {
    return windows.map(w => baselineForecast(w.id));
  }

  function computeForecast(w) {
    const prefix = prefixRecords(store, windows, w.start);
    const replay = replayTagged(model, anchorState, prefix, w.start);
    const result = windowExpectationFromTags(model, w, {
      legacy: replay.legacyTails,
      background: replay.backgroundTails,
    });
    const usedSlices = windows
      .filter(x => x.end <= w.start && store.get(x.id))
      .map(x => x.id);
    const prefixDigest = hashRecords(prefix);
    const versionVector = store.versionVector();
    const artifact = Object.freeze({
      id: `forecast:${w.id}:${prefixDigest}`,
      kind: 'forecast',
      mode: 'rolling',
      windowId: w.id,
      origin,
      interval: { start: w.start, end: w.end },
      expected: { legacy: result.legacy, background: result.background, total: result.total },
      basedOn: {
        revision: store.revision,
        digest: store.digest(),
        prefixDigest,
        versionVector: Object.fromEntries(usedSlices.map(id => [id, versionVector[id]])),
        slices: usedSlices,
        recordCount: prefix.length,
      },
      prefixDigest,
    });
    return artifact;
  }

  function issueForecast(windowId) {
    const w = findWindow(windows, windowId);
    const artifact = computeForecast(w);
    forecasts.set(w.id, artifact);
    if (!forecastLog.some(f => f.id === artifact.id)) forecastLog.push(artifact);
    audit('forecast-issued', { windowId: w.id, forecastId: artifact.id, prefixDigest: artifact.prefixDigest });
    return cloneArtifact(artifact);
  }

  function computeSettlement(w) {
    const confirmed = store.get(w.id);
    if (!confirmed) throw new RangeError(`window ${w.id} has no confirmed records`);
    const recordsThrough = prefixRecords(store, windows, w.end);
    const result = settleRecords(model, origin, anchorState, recordsThrough, w);
    const dependsOn = windows
      .filter(x => x.end <= w.end && store.get(x.id))
      .map(x => x.id);
    const dependencyDigest = hashRecords(recordsThrough);
    const artifact = Object.freeze({
      id: `settlement:${w.id}:v${confirmed.version}:d${dependencyDigest.slice(0, 12)}`,
      kind: 'settlement',
      windowId: w.id,
      origin,
      interval: { start: w.start, end: w.end },
      confirmedVersion: confirmed.version,
      stationId: confirmed.stationId ?? null,
      actual: result.actual,
      expected: { legacy: result.legacy, background: result.background },
      events: result.events,
      taggedAtEnd: result.taggedAtEnd,
      dependsOn,
      dependencyDigest,
      storeRevision: store.revision,
    });
    return artifact;
  }

  function settle(windowId) {
    const w = findWindow(windows, windowId);
    const artifact = computeSettlement(w);
    settlements.set(w.id, artifact);
    if (!settlementLog.some(s => s.id === artifact.id)) settlementLog.push(artifact);
    audit('settlement-computed', { windowId: w.id, settlementId: artifact.id, version: artifact.confirmedVersion });
    return cloneArtifact(artifact);
  }

  // Accept a station confirmation batch for one slice, validate it against the
  // grid/model, record the versioned delivery and immediately settle the
  // window from the accepted records. Stale/conflicting deliveries never
  // mutate the canonical store or derived results.
  function confirm(windowId, batch) {
    const w = findWindow(windows, windowId);
    const validEvents = validateSliceRecords(w, batch?.events ?? [], model.size, origin);
    const delivery = store.put(windowId, {
      version: batch.version,
      events: validEvents,
      stationId: batch.stationId ?? stationId,
    });
    if (delivery.accepted) {
      const settlement = settle(windowId);
      audit('confirmation-accepted', { windowId, version: batch.version, revision: delivery.revision });
      return { delivery: { ...delivery, record: undefined }, settlement };
    }
    audit('confirmation-rejected', { windowId, version: batch.version, status: delivery.status });
    return { delivery, settlement: settlements.has(windowId) ? cloneArtifact(settlements.get(windowId)) : null };
  }

  // Deterministic convergence: recompute every current settlement from the
  // canonical confirmed versions and reissue in-use rolling forecasts for
  // every still-unconfirmed window. This is the operation that makes a
  // re-partitioned station layout or a handoff identical to centralized use.
  function reconcile() {
    const settled = [];
    for (const w of windows) {
      if (store.get(w.id)) settled.push(settle(w.id));
    }
    forecasts.clear();
    const predicted = [];
    for (const w of windows) {
      if (!store.get(w.id)) predicted.push(issueForecast(w.id));
    }
    audit('reconcile', { revision: store.revision, settled: settled.map(s => s.windowId), predicted: predicted.map(f => f.windowId) });
    return {
      revision: store.revision,
      digest: store.digest(),
      settlements: settled,
      forecasts: predicted,
    };
  }

  function review(correctedSliceId) {
    return reviewImpact({ grid: windows, correctedSliceId, store, settlements, forecasts });
  }

  // Actuals ledger: counts derived ONLY from accepted confirmation records.
  // Forecast expected counts are never merged into this ledger.
  function actualsLedger() {
    const slices = windows.map(w => {
      const confirmed = store.get(w.id);
      const counts = Array(model.size).fill(0);
      if (confirmed) for (const e of confirmed.events) counts[e.type] += 1;
      return {
        windowId: w.id,
        interval: { start: w.start, end: w.end },
        confirmedVersion: confirmed?.version ?? null,
        stationId: confirmed?.stationId ?? null,
        recordCount: confirmed?.events.length ?? 0,
        counts,
      };
    });
    const byChannel = Array(model.size).fill(0);
    let totalRecords = 0;
    for (const s of slices) {
      s.counts.forEach((c, i) => { byChannel[i] += c; });
      totalRecords += s.recordCount;
    }
    return { origin, digest: store.digest(), versionVector: store.versionVector(), slices, byChannel, totalRecords };
  }

  function handoff(toStationId = null, note = null) {
    return createHandover({
      model, origin, windows, store, anchor: anchorState,
      fromStationId: stationId, toStationId, note,
    });
  }

  function snapshot() {
    return {
      origin,
      modelKey: model.key,
      stationId,
      windows: windows.map(w => ({ ...w })),
      store: store.snapshot(),
      digest: store.digest(),
      baseline: windows.map(w => baseline.get(w.id) ? cloneArtifact(baseline.get(w.id)) : null),
      forecasts: [...forecasts.values()].map(cloneArtifact),
      settlements: [...settlements.values()].map(cloneArtifact),
      forecastLog: forecastLog.map(cloneArtifact),
      settlementLog: settlementLog.map(cloneArtifact),
      deliveries: store.deliveryLog(),
      audit: events.map(e => ({ ...e })),
    };
  }

  return Object.freeze({
    model,
    origin,
    windows,
    store,
    anchorState,
    stationId,
    baselineForecast,
    planAll,
    issueForecast,
    forecast: issueForecast,
    settle,
    confirm,
    reconcile,
    review,
    actualsLedger,
    handoff,
    snapshot,
    getBaseline: id => baseline.has(id) ? cloneArtifact(baseline.get(id)) : null,
    getForecast: id => forecasts.has(id) ? cloneArtifact(forecasts.get(id)) : null,
    getSettlement: id => settlements.has(id) ? cloneArtifact(settlements.get(id)) : null,
    forecastLog: () => forecastLog.map(cloneArtifact),
    settlementLog: () => settlementLog.map(cloneArtifact),
    auditLog: () => events.map(e => ({ ...e })),
  });
}

// Reconstruct a session on the receiving side of a station handoff using the
// pinned manifest. The model must be the same parameterization (key checked).
// `options.originEvents` may supply the pre-origin warm-start history when the
// manifest does not carry the anchor state.
export function sessionFromHandover(model, handover, { stationId = null, originEvents = null } = {}) {
  if (!handover || handover.kind !== 'station-handover') throw new RangeError('invalid station handover');
  if (model.key !== handover.modelKey) throw new RangeError('handover model does not match');
  const store = createConfirmationStore();
  store.importSnapshot(handover.confirmed);
  return createRollingSession(model, {
    origin: handover.origin,
    windows: handover.windows,
    store,
    anchor: handover.anchor ?? null,
    originEvents: handover.anchor ? null : originEvents,
    stationId: stationId ?? handover.toStationId ?? null,
  });
}
