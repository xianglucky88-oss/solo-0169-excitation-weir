import { time } from './time.js';

// Canonical, versioned record of collection-station confirmations.
//
// Each time slice (window) has an append-only revision history. A delivery is
// accepted only when its version is strictly newer than the current one.
// Late deliveries carrying an old version are recorded as stale and can never
// overwrite the current confirmed records, so they cannot roll settlements or
// downstream forecasts back to old results. Re-delivering the same version
// with the same records is idempotent; the same version with different
// records is a conflict and is rejected.

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function canonicalRecords(events) {
  return events
    .map(e => ({ at: e.at, type: e.type }))
    .sort((a, b) => a.at - b.at || a.type - b.type);
}

export function recordsDigest(events, version) {
  const canonical = JSON.stringify({
    v: version,
    e: canonicalRecords(events).map(e => [e.at, e.type]),
  });
  return fnv1a(canonical).toString(16).padStart(8, '0');
}

// Stable content hash for an ordered record prefix; used to make derived
// artifact ids and impact detection independent of station partitioning.
export function hashRecords(events) {
  const canonical = JSON.stringify(canonicalRecords(events).map(e => [e.at, e.type]));
  return fnv1a(canonical).toString(16).padStart(8, '0');
}

export function createConfirmationStore({ clock = () => null } = {}) {
  const slices = new Map(); // sliceId -> { version, events, stationId, digest, receivedAt }
  const revisions = new Map(); // sliceId -> [revision,...]
  const deliveries = []; // every delivery attempt, including rejections
  let globalRevision = 0;

  function snapshot() {
    const versionVector = {};
    const confirmed = {};
    for (const [id, current] of slices) {
      versionVector[id] = current.version;
      confirmed[id] = {
        version: current.version,
        stationId: current.stationId ?? null,
        digest: current.digest,
        events: current.events.map(e => ({ ...e })),
      };
    }
    return { revision: globalRevision, versionVector, slices: confirmed };
  }

  function digest() {
    const parts = [...slices.keys()].sort().map(id => {
      const cur = slices.get(id);
      return `${id}:${cur.version}:${cur.digest}`;
    });
    return fnv1a(parts.join('|')).toString(16).padStart(8, '0');
  }

  function put(sliceId, delivery) {
    const { version, events, stationId = null } = delivery ?? {};
    if (typeof sliceId !== 'string' || !sliceId) throw new RangeError('invalid slice id');
    if (!Number.isSafeInteger(version) || version <= 0) throw new RangeError('confirmation version must be a positive safe integer');
    if (!Array.isArray(events)) throw new RangeError('confirmation events must be an array');
    const normalized = events.map(e => ({
      at: time(e?.at),
      type: Number.isSafeInteger(e?.type) && e.type >= 0 ? e.type : (() => { throw new RangeError('invalid confirmed channel'); })(),
    }));
    const ordered = canonicalRecords(normalized);
    for (let i = 1; i < ordered.length; i++) {
      if (ordered[i].at <= ordered[i - 1].at) throw new RangeError('confirmed events must be strictly ordered without ties');
    }
    const contentDigest = recordsDigest(ordered, version);
    const previous = slices.get(sliceId) ?? null;
    const attempt = {
      seq: deliveries.length + 1,
      sliceId,
      version,
      stationId,
      digest: contentDigest,
      at: clock(),
      result: null,
    };

    if (previous && version < previous.version) {
      attempt.result = 'stale-version';
      attempt.currentVersion = previous.version;
      deliveries.push(attempt);
      return { ok: false, accepted: false, status: 'stale-version', sliceId, version,
        currentVersion: previous.version, revision: globalRevision, attempt };
    }
    if (previous && version === previous.version) {
      if (previous.digest === contentDigest) {
        attempt.result = 'duplicate';
        deliveries.push(attempt);
        return { ok: true, accepted: false, duplicate: true, status: 'duplicate', sliceId,
          version, revision: globalRevision, digest: contentDigest, attempt };
      }
      attempt.result = 'version-conflict';
      attempt.currentVersion = previous.version;
      deliveries.push(attempt);
      return { ok: false, accepted: false, status: 'version-conflict', sliceId, version,
        currentVersion: previous.version, revision: globalRevision, attempt };
    }

    globalRevision += 1;
    const record = {
      sliceId,
      version,
      events: ordered.map(e => ({ ...e })),
      stationId,
      digest: contentDigest,
      receivedAt: clock(),
      revision: globalRevision,
    };
    slices.set(sliceId, record);
    if (!revisions.has(sliceId)) revisions.set(sliceId, []);
    revisions.get(sliceId).push({ ...record, events: record.events.map(e => ({ ...e })) });
    attempt.result = 'accepted';
    attempt.revision = globalRevision;
    deliveries.push(attempt);
    return { ok: true, accepted: true, status: 'accepted', sliceId, version,
      revision: globalRevision, digest: contentDigest, record: { ...record, events: record.events.map(e => ({ ...e })) }, attempt };
  }

  function get(sliceId) {
    const cur = slices.get(sliceId);
    return cur ? { ...cur, events: cur.events.map(e => ({ ...e })) } : null;
  }

  function history(sliceId) {
    return (revisions.get(sliceId) ?? []).map(r => ({ ...r, events: r.events.map(e => ({ ...e })) }));
  }

  function deliveryLog() {
    return deliveries.map(d => ({ ...d }));
  }

  // Import a handoff snapshot produced by another station/process. The
  // imported content becomes the canonical current view; revision counters
  // continue monotonically and stale deliveries are still rejected.
  function importSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.slices) throw new RangeError('invalid handoff snapshot');
    slices.clear();
    revisions.clear();
    let maxRevision = globalRevision;
    for (const [id, confirmed] of Object.entries(snapshot.slices)) {
      const record = {
        sliceId: id,
        version: confirmed.version,
        events: canonicalRecords(confirmed.events ?? []),
        stationId: confirmed.stationId ?? null,
        digest: confirmed.digest ?? recordsDigest(confirmed.events ?? [], confirmed.version),
        receivedAt: null,
        revision: confirmed.revision ?? 0,
      };
      slices.set(id, record);
      revisions.set(id, [{ ...record, events: record.events.map(e => ({ ...e })) }]);
      maxRevision = Math.max(maxRevision, record.revision);
    }
    globalRevision = Math.max(globalRevision, snapshot.revision ?? 0, maxRevision);
    return { ok: true, revision: globalRevision, digest: digest(), versionVector: snapshot.versionVector ?? versionVector() };
  }

  function versionVector() {
    return Object.fromEntries([...slices.entries()].map(([id, cur]) => [id, cur.version]));
  }

  return { put, get, history, snapshot, digest, versionVector, deliveryLog, importSnapshot,
    get revision() { return globalRevision; } };
}
