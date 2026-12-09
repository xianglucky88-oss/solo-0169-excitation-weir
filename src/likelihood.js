import { observe } from './step.js';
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
    ledger.logTerms[event.type] += Math.log(step.rate);
    ledger.counts[event.type]++;
    ledger.residuals.push(step.area.reduce((sum, x) => sum + x, 0));
    previous = event.at;
    state = step.state;
  }
  charge(ledger, compensator(model, state, end));
  const value = ledger.logTerms.reduce((sum, x, i) => sum + x - ledger.integrated[i], 0);
  return { ...ledger, value, state: decay(model, state, end) };
}
