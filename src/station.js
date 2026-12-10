// Collection stations own the itemized per-time-slice arrival logs. The
// central rolling engine only consumes normalized, versioned confirmation
// batches published by stations; raw逐条日志 never leave the station in this
// model. Station partitioning (by time slice, by channel, or a handover
// between shifts) is purely an ownership/transport boundary: every derived
// result is a pure function of the model, the fixed origin, the grid and the
// canonical versioned confirmation records.

export function createStation({ id, partition = 'slice', owns = [] } = {}) {
  if (typeof id !== 'string' || !id) throw new RangeError('station needs an id');
  if (!['slice', 'channel'].includes(partition)) throw new RangeError('unknown station partition');
  const sliceLogs = new Map(); // sliceId -> detailed log entries (station-local)
  const channelLogs = new Map(); // `${sliceId}:${channel}` -> entries
  const published = [];

  function logKey(sliceId, channel) {
    return `${sliceId}\u0000${channel ?? '*'}`;
  }

  // Append one or many detailed log entries for a time slice. Entries may
  // carry station-local sequence/probe metadata; only at/type are canonical.
  function append(sliceId, entries, { channel = null } = {}) {
    if (!Array.isArray(entries)) throw new RangeError('log entries must be an array');
    const bucketKey = channel === null ? sliceId : logKey(sliceId, channel);
    if (!sliceLogs.has(bucketKey)) sliceLogs.set(bucketKey, []);
    const bucket = sliceLogs.get(bucketKey);
    for (const [index, entry] of entries.entries()) {
      if (!entry || !Number.isFinite(entry.at) || !Number.isSafeInteger(entry.type) || entry.type < 0) {
        throw new RangeError('invalid station log entry');
      }
      bucket.push(Object.freeze({ seq: bucket.length + 1, ...entry, logIndex: index }));
    }
    return bucket.length;
  }

  function log(sliceId, { channel = null } = {}) {
    const key = channel === null ? sliceId : logKey(sliceId, channel);
    return (sliceLogs.get(key) ?? []).map(e => ({ ...e }));
  }

  // Publish a confirmed batch to a canonical confirmation store. When
  // `events` is omitted the station's own slice log is normalized and used.
  function publish(store, sliceId, { version, events, channel = null, note = null } = {}) {
    let records = events;
    if (records === undefined) {
      records = log(sliceId, { channel }).map(e => ({ at: e.at, type: e.type }));
    }
    const delivery = store.put(sliceId, { version, events: records, stationId: id });
    const envelope = Object.freeze({
      envelopeId: `env:${id}:${sliceId}:${version}`,
      stationId: id,
      partition,
      channel,
      sliceId,
      version,
      note,
      status: delivery.status,
      digest: delivery.digest ?? store.get(sliceId)?.digest ?? null,
      delivered: delivery.accepted === true,
    });
    published.push(envelope);
    return { delivery, envelope };
  }

  return Object.freeze({
    id,
    partition,
    owns: Object.freeze([...owns]),
    append,
    log,
    publish,
    published: () => published.map(e => ({ ...e })),
  });
}

// Build the handover manifest passed from one station/shift to the next. It
// pins the fixed origin, model key, grid, the warm-start anchor state at the
// origin (the all-legacy source partition basis) and the exact canonical
// confirmed version (version vector + content digest). The receiving side
// reconstructs the same rolling session from this manifest and therefore
// produces the same settlements and handoff forecasts as centralized use of
// that record version.
export function createHandover({ model, origin, windows, store, anchor = null, fromStationId = null, toStationId = null, note = null }) {
  const snapshot = store.snapshot();
  return Object.freeze({
    kind: 'station-handover',
    format: 1,
    origin,
    modelKey: model.key,
    channels: model.size,
    windows: windows.map(w => ({ id: w.id, start: w.start, end: w.end })),
    anchor: anchor ? {
      time: anchor.time,
      modelKey: anchor.modelKey,
      tails: anchor.tails.map(row => row.slice()),
    } : null,
    fromStationId,
    toStationId,
    note,
    confirmed: snapshot,
    versionVector: snapshot.versionVector,
    confirmedRevision: snapshot.revision,
    digest: store.digest(),
  });
}
