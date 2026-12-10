import { hashRecords } from './confirmations.js';
import { prefixRecords } from './window-grid.js';

// Trace the blast radius of a confirmed correction. Given the canonical store
// and the session's current derived artifacts, report:
//   - the settlement of the corrected slice itself and every later settlement
//     whose conditional lineage replays that slice's records;
//   - the still-in-use (current) rolling forecasts for later windows whose
//     conditioning prefix contains the superseded confirmation.
// The report is read-only; reconcile() rebuilds the affected artifacts.

export function reviewImpact({ grid, correctedSliceId, store, settlements, forecasts }) {
  const order = new Map(grid.map((w, i) => [w.id, i]));
  if (!order.has(correctedSliceId)) throw new RangeError(`unknown corrected slice ${correctedSliceId}`);
  const correctedOrder = order.get(correctedSliceId);
  const current = store.get(correctedSliceId);
  const currentVersion = current?.version ?? null;

  const affectedSettlements = [];
  for (const w of grid) {
    const settlement = settlements.get(w.id);
    if (!settlement) continue;
    const dependsOn = settlement.dependsOn ?? [];
    const touched = w.id === correctedSliceId || dependsOn.includes(correctedSliceId);
    if (!touched) continue;
    const canonicalDigest = hashRecords(prefixRecords(store, grid, w.end));
    const needsReconcile = settlement.dependencyDigest !== canonicalDigest;
    affectedSettlements.push({
      windowId: w.id,
      settlementId: settlement.id,
      confirmedVersion: settlement.confirmedVersion,
      reason: w.id === correctedSliceId ? 'corrected-slice' : 'downstream-conditional-lineage',
      dependencyDigest: settlement.dependencyDigest,
      currentDigest: canonicalDigest,
      needsReconcile,
    });
  }

  const affectedForecasts = [];
  for (const w of grid) {
    const forecast = forecasts.get(w.id);
    if (!forecast) continue; // settled/closed windows have no in-use forecast
    if (order.get(w.id) <= correctedOrder) continue;
    const canonicalDigest = hashRecords(prefixRecords(store, grid, w.start));
    const usedVersion = forecast.basedOn?.versionVector?.[correctedSliceId] ?? null;
    const versionStale = currentVersion !== null && usedVersion !== null && usedVersion < currentVersion;
    const contentStale = forecast.prefixDigest !== canonicalDigest;
    if (versionStale || contentStale) {
      affectedForecasts.push({
        windowId: w.id,
        forecastId: forecast.id,
        basedOnVersion: usedVersion,
        currentVersion,
        prefixDigest: forecast.prefixDigest,
        currentPrefixDigest: canonicalDigest,
        reason: 'active-forecast-conditioned-on-superseded-confirmation',
        action: 'reissue',
        needsReconcile: true,
      });
    }
  }

  return {
    correctedSliceId,
    currentVersion,
    revision: store.revision,
    digest: store.digest(),
    affectedSettlements,
    affectedForecasts,
    hasImpact: affectedSettlements.some(s => s.needsReconcile) || affectedForecasts.length > 0,
  };
}
