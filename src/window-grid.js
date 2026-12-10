import { time } from './time.js';
import { event as normalizeEvent } from './observation.js';

// Time-slice grid for rolling source-attributed windows. A grid is an ordered
// list of half-open intervals [start, end) with stable string ids. The fixed
// prediction origin is independent of the grid and never changes when the
// grid is re-partitioned or a station handover happens.

export function normalizeWindows(windows) {
  if (!Array.isArray(windows) || windows.length === 0) throw new RangeError('windows must be a non-empty array');
  const ids = new Set();
  const normalized = windows.map((raw, index) => {
    if (!raw || typeof raw.id !== 'string' || !raw.id) throw new RangeError(`window ${index} needs a string id`);
    if (ids.has(raw.id)) throw new RangeError(`duplicate window id ${raw.id}`);
    ids.add(raw.id);
    const start = time(raw.start);
    const end = time(raw.end);
    if (!(end > start)) throw new RangeError(`window ${raw.id} must have end > start`);
    return Object.freeze({ id: raw.id, start, end });
  });
  for (let i = 1; i < normalized.length; i++) {
    const previous = normalized[i - 1];
    const current = normalized[i];
    if (current.start < previous.end) {
      throw new RangeError(`window ${current.id} overlaps ${previous.id}`);
    }
    if (current.start < previous.start) throw new RangeError('windows must be ordered by start');
  }
  return Object.freeze(normalized);
}

export function findWindow(windows, windowId) {
  const window = windows.find(w => w.id === windowId);
  if (!window) throw new RangeError(`unknown window ${windowId}`);
  return window;
}

// Validate confirmed records against one slice and the model channel count.
// Returns normalized, strictly ordered records inside [start, end).
export function validateSliceRecords(window, events, size, origin = -Infinity) {
  if (!Array.isArray(events)) throw new RangeError('confirmed events must be an array');
  let previous = null;
  return events.map(raw => {
    const e = normalizeEvent(raw, size);
    if (e.at < window.start || e.at >= window.end) {
      throw new RangeError(`event at ${e.at} outside window ${window.id} [${window.start}, ${window.end})`);
    }
    if (e.at < origin) throw new RangeError('confirmed event before fixed origin');
    if (previous !== null && e.at <= previous) throw new RangeError('tied or decreasing confirmed events');
    previous = e.at;
    return e;
  });
}

// Merge per-channel station deliveries for one slice into a single ordered
// confirmation batch. Used when stations are partitioned by channel instead of
// by time slice. Every input batch is { channel, version, events }; the merged
// batch keeps one slice-level version (the maximum supplied version must be
// shared by the channel batches of the same confirmation round).
export function mergeChannelBatches(batches, size) {
  if (!Array.isArray(batches) || batches.length === 0) throw new RangeError('channel batches required');
  const versions = new Set(batches.map(b => b.version));
  if (versions.size !== 1) throw new RangeError('channel batches of one slice must share a confirmation version');
  const version = batches[0].version;
  const byChannel = new Map();
  const all = [];
  for (const batch of batches) {
    if (!Number.isSafeInteger(batch.channel) || batch.channel < 0 || batch.channel >= size) {
      throw new RangeError('invalid channel partition');
    }
    if (byChannel.has(batch.channel)) throw new RangeError(`duplicate channel batch ${batch.channel}`);
    byChannel.set(batch.channel, batch.events.length);
    for (const raw of batch.events ?? []) {
      const e = normalizeEvent(raw, size);
      if (e.type !== batch.channel) throw new RangeError('channel batch contains a foreign channel event');
      all.push(e);
    }
  }
  all.sort((a, b) => a.at - b.at || a.type - b.type);
  for (let i = 1; i < all.length; i++) {
    if (all[i].at <= all[i - 1].at) throw new RangeError('merged channel records contain tied events');
  }
  return { version, events: all, channels: [...byChannel.keys()].sort((a, b) => a - b) };
}

// Collect canonical confirmed records whose slices end at or before
// `boundary`, in global time order. With half-open grid intervals this is the
// confirmed prefix available at a window start (boundary = window.start) or
// the full history through a settled window end (boundary = window.end).
export function prefixRecords(store, windows, boundary) {
  const records = [];
  for (const window of windows) {
    const confirmed = store.get(window.id);
    if (!confirmed) continue;
    if (window.end <= boundary) {
      records.push(...confirmed.events.map(e => ({ at: e.at, type: e.type })));
    }
  }
  records.sort((a, b) => a.at - b.at);
  for (let i = 1; i < records.length; i++) {
    if (records[i].at <= records[i - 1].at) throw new RangeError('canonical confirmed history contains tied events');
  }
  return records;
}
