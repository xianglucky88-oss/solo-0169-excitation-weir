import { settleRecords } from './cohort.js';

// One-shot measured settlement for one time slice.
//
// `records` is the globally ordered confirmed history from the fixed origin
// through the settled window end (earlier slices included so lineage through
// prior windows is preserved). The settlement returns the confirmed per
// channel counts (`actual`) and the conditional two-class expected counts
// (`legacy`, `background`) obtained by propagating posterior root-cohort
// responsibility through every observed chain. The class totals equal the
// confirmed counts; forecast expected values are never part of this account.

export function settleWindow(model, options = {}) {
  const { origin, anchor, window: win, records } = options;
  if (!Number.isFinite(origin) || !anchor || !win || !Array.isArray(records)) {
    throw new RangeError('settleWindow needs origin, anchor, window and records');
  }
  return settleRecords(model, origin, anchor, records, win);
}
