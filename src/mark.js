import { observe } from './step.js';
import { parentShares } from './attribution.js';
export function explain(model, state, events) {
  let previous = null;
  return events.map(event => {
    if (previous !== null && event.at <= previous) throw new RangeError('tied or decreasing events');
    previous = event.at;
    const row = observe(model, state, event);
    state = row.state;
    return { event: { ...event }, intensity: row.rate, attribution: parentShares(model, row.before, event.type) };
  });
}
