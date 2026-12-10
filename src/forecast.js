import { emptyTails, windowSourceExpectation, windowExpectationFromTags, replayTagged } from './cohort.js';

// One-shot source-attributed window forecast.
//
// Three conditioning modes:
//   1. `anchor` at the fixed origin only  -> baseline ex-ante expectation,
//      propagating both cohorts through any preceding intervals so chains
//      crossing window boundaries are counted;
//   2. `tags` positioned at the window start -> direct segment projection;
//   3. `records` (confirmed prefix through window.start) + `anchor` -> rolling
//      continuation forecast conditioned on the confirmed history.
//
// The result always carries per-channel `legacy` (roots before the fixed
// origin) and `background` (origin-or-later immigrants and descendants)
// expected arrival counts plus their `total`.

export function forecastWindow(model, options = {}) {
  const { origin, window: win } = options;
  if (!win || !Number.isFinite(win.start) || !Number.isFinite(win.end)) {
    throw new RangeError('forecastWindow needs a valid window');
  }
  if (options.tags) {
    return windowExpectationFromTags(model, win, options.tags);
  }
  if (Array.isArray(options.records)) {
    if (!options.anchor) throw new RangeError('records-based forecast needs the origin anchor state');
    const replay = replayTagged(model, options.anchor, options.records, win.start);
    return windowExpectationFromTags(model, win, {
      legacy: replay.legacyTails,
      background: replay.backgroundTails,
    });
  }
  if (!options.anchor) throw new RangeError('forecastWindow needs an origin anchor state or tags');
  return windowSourceExpectation(model, origin, win, {
    legacy: options.anchor.tails ?? emptyTails(model.size),
    background: emptyTails(model.size),
  });
}
