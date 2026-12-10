import { observe } from './step.js';
import { decay } from './decay.js';
import { windowEnd } from './window.js';
import { requireState } from './state.js';
import { mergedHistory } from './merge.js';
export function history(model, state, events, end) {
  if (model && model.kind === 'merged') return mergedHistory(model, state, events, end);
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
