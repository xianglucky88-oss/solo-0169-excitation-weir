import { time } from './time.js';
import { mergedInitial, requireMergedState } from './merge.js';
export function initial(model, start) {
  if (model && model.kind === 'merged') return mergedInitial(model, start);
  return { time: time(start), modelKey: model.key,
    tails: Array.from({ length: model.size }, () => Array(model.size).fill(0)) };
}
export function requireState(model, state) {
  if (model && model.kind === 'merged') return requireMergedState(model, state);
  if (state.modelKey !== model.key || state.tails.length !== model.size ||
      state.tails.some(row => row.length !== model.size || row.some(x => !Number.isFinite(x) || x < 0))) {
    throw new RangeError('incompatible state');
  }
  time(state.time);
  return state;
}
