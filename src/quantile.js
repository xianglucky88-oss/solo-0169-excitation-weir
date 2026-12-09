import { compensator } from './compensator.js';
import { total } from './total.js';
import { windowEnd } from './window.js';
export function arrivalQuantile(model, state, probability, end) {
  windowEnd(state.time, end);
  if (!(probability > 0 && probability < 1)) throw new RangeError('invalid probability');
  const target = -Math.log1p(-probability);
  const exposure = time => total(compensator(model, state, time));
  if (exposure(end) < target) return null;
  let lo = state.time;
  let hi = end;
  while (true) {
    const mid = lo + (hi - lo) / 2;
    if (mid === lo || mid === hi) break;
    if (exposure(mid) < target) lo = mid;
    else hi = mid;
  }
  return hi;
}
