import { observe } from './step.js';
import { logIntensity } from './intensity.js';
import { compensator } from './compensator.js';
import { decay } from './decay.js';
import { scoreLedger, charge } from './ledger.js';
export function likelihood(model, initial, events, end) {
  const ledger = scoreLedger(model.size);
  let state = initial;
  let previous = null;
  for (const event of events) {
    if (event.at >= end || (previous !== null && event.at <= previous)) throw new RangeError('event order outside scoring window');
    const step = observe(model, state, event);
    charge(ledger, step.area);
    // Fall back to the log-domain rate when the numeric intensity underflowed
    // over a long quiet gap, so the event keeps a finite log score.
    const logRate = step.rate > 0 ? Math.log(step.rate) : logIntensity(model, step.before)[event.type];
    ledger.logTerms[event.type] += logRate;
    ledger.counts[event.type]++;
    ledger.residuals.push(step.area.reduce((sum, x) => sum + x, 0));
    previous = event.at;
    state = step.state;
  }
  charge(ledger, compensator(model, state, end));
  const value = ledger.logTerms.reduce((sum, x, i) => sum + x - ledger.integrated[i], 0);
  return { ...ledger, value, state: decay(model, state, end) };
}
