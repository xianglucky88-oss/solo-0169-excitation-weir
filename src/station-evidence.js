// Evidence packages live at collection stations: each station keeps its raw
// excitation terms and its own arrival records. Merging is a deterministic
// concatenation only — raw alpha/beta and station ownership are preserved on
// every term and record. The centralized analyzer and a station-side analyzer
// run the same pure cascadeReport over the same evidence, so their numbers
// agree exactly.

import { chainSize, normalizeTerms } from './chain-terms.js';

export function normalizeStationBundle(bundle, sizeHint) {
  if (!bundle || typeof bundle !== 'object') throw new RangeError('invalid station evidence');
  const id = typeof bundle.id === 'string' && bundle.id.length ? bundle.id : null;
  if (!id) throw new RangeError('station requires an id');
  const rawTerms = Array.isArray(bundle.terms) ? bundle.terms : [];
  const rawEvents = Array.isArray(bundle.events) ? bundle.events : [];
  const size = chainSize(sizeHint ?? inferSize(rawTerms, rawEvents));
  const terms = rawTerms.length
    ? normalizeTerms(rawTerms.map(term => ({ ...term, station: term.station ?? id })), size)
    : Object.freeze([]);
  const events = rawEvents.map(event => ({ ...event, stationId: event.stationId ?? id }));
  const report = bundle.report ? { ...bundle.report } : null;
  return Object.freeze({ id, terms, events, report });
}

export function inferSize(rawTerms, rawEvents) {
  let max = -1;
  for (const term of rawTerms ?? []) {
    if (Number.isSafeInteger(term?.target)) max = Math.max(max, term.target);
    if (Number.isSafeInteger(term?.source)) max = Math.max(max, term.source);
  }
  for (const event of rawEvents ?? []) {
    if (Number.isSafeInteger(event?.type)) max = Math.max(max, event.type);
  }
  return max + 1;
}

// Merge station bundles (and optional flat terms/events/reports) into one
// evidence package consumed by cascadeReport.
export function mergeStationEvidence(input = {}) {
  const stations = (input.stations ?? []).map(bundle => normalizeStationBundle(bundle, input.size));
  const flatTerms = Array.isArray(input.terms) && input.terms.length
    ? normalizeTerms(input.terms.map(term => ({ ...term, station: term.station ?? 'central' })),
      chainSize(input.size ?? inferSize(input.terms, input.events)))
    : Object.freeze([]);
  const flatEvents = Array.isArray(input.events)
    ? input.events.map(event => ({ ...event, stationId: event.stationId ?? 'central' }))
    : [];
  const reports = Array.isArray(input.reports) ? input.reports.map(report => ({ ...report })) : [];
  for (const report of reports) {
    if (typeof report.stationId !== 'string' || !report.stationId) {
      throw new RangeError('each completeness report requires a stationId');
    }
  }

  // Top-level reports override embedded station reports by station id.
  const reportById = new Map(reports.map(report => [report.stationId, report]));
  const stationViews = stations.map(station => {
    const override = reportById.get(station.id);
    if (override) {
      if (override.complete !== true && override.complete !== false) {
        throw new RangeError('invalid station completeness flag');
      }
      return { ...station, report: { ...(station.report ?? {}), ...override, stationId: station.id } };
    }
    return station.report ? { ...station, report: { ...station.report, stationId: station.id } } : station;
  });
  for (const report of reports) {
    if (!stations.some(station => station.id === report.stationId) && report.stationId !== 'central') {
      throw new RangeError(`unknown reporting station: ${report.stationId}`);
    }
  }

  const terms = [...flatTerms, ...stationViews.flatMap(station => station.terms)];
  const events = [...flatEvents, ...stationViews.flatMap(station => station.events)];
  const size = chainSize(input.size ?? inferSize(terms, events));

  return Object.freeze({
    chainEvidence: true,
    size,
    terms,
    events,
    stations: Object.freeze(stationViews.map(station => Object.freeze({
      id: station.id,
      termCount: station.terms.length,
      eventCount: station.events.length,
      report: station.report ? Object.freeze({ ...station.report }) : null,
    }))),
    reports: Object.freeze(stationViews.map(station => station.report).filter(Boolean)),
  });
}
