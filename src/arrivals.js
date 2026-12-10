import { time } from './time.js';
import { containsTime } from './intervals.js';

// The same physical arrival is identified by an explicit stable id when the
// stations provide one; otherwise its (timestamp, channel) pair is the identity
// (the model forbids tied arrivals on one timeline).
export function arrivalKey(record) {
  if (!record || typeof record !== 'object') throw new RangeError('invalid arrival record');
  if (record.id !== undefined && record.id !== null &&
      (typeof record.id === 'string' || Number.isSafeInteger(record.id))) {
    return `id:${record.id}`;
  }
  const at = time(record.at ?? record.time);
  const type = record.type ?? record.channel;
  if (!Number.isSafeInteger(type) || type < 0) throw new RangeError('unknown event channel');
  return `at:${at}#${type}`;
}

export function normalizeArrival(record, stationId) {
  const at = time(record.at ?? record.time);
  const type = record.type ?? record.channel;
  if (!Number.isSafeInteger(type) || type < 0) throw new RangeError('unknown event channel');
  const key = arrivalKey({ ...record, at, type });
  return { key, at, type, id: record.id ?? null, stationId: record.stationId ?? stationId ?? null };
}

// Merge copies of one arrival reported by overlapping collection. Original
// station records are never mutated or moved.
export function dedupeArrivals(records) {
  if (!Array.isArray(records)) throw new RangeError('invalid record batch');
  const groups = new Map();
  let inputCount = 0;
  for (const raw of records) {
    inputCount++;
    const arrival = normalizeArrival(raw);
    const existing = groups.get(arrival.key);
    if (!existing) {
      groups.set(arrival.key, { ...arrival, stations: arrival.stationId ? [arrival.stationId] : [] });
    } else {
      if (arrival.stationId && !existing.stations.includes(arrival.stationId)) {
        existing.stations.push(arrival.stationId);
      }
      if (existing.id === null && arrival.id !== null) existing.id = arrival.id;
    }
  }
  const arrivals = [...groups.values()].sort((a, b) => (a.at - b.at) || (a.type - b.type) || a.key.localeCompare(b.key));
  return { arrivals, uniqueCount: arrivals.length, duplicateCount: inputCount - arrivals.length, inputCount };
}

export function countArrivals(arrivals, channel, intervals) {
  let count = 0;
  for (const arrival of arrivals) {
    if (arrival.type === channel && containsTime(intervals, arrival.at)) count++;
  }
  return count;
}
