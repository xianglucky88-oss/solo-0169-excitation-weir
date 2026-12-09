import { decay } from './decay.js';
import { observe } from './step.js';
import { requireState } from './state.js';
import { windowEnd } from './window.js';
export function history(model, state, events, end) {
  requireState(model, state);
  windowEnd(state.time, end);
  let time = null;
  for (const raw of events) {
    if (raw.at >= end || (time !== null && raw.at <= time)) throw new RangeError('events must be strictly ordered in a half-open window');
    state = observe(model, state, raw).state;
    time = raw.at;
  }
  return decay(model, state, end);
}
