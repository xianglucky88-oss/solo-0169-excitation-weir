import { time } from './time.js';
export function initial(model, start) {
  return { time: time(start), modelKey: model.key,
    tails: Array.from({ length: model.size }, () => Array(model.size).fill(0)) };
}
export function requireState(model, state) {
  if (state.modelKey !== model.key || state.tails.length !== model.size ||
      state.tails.some(row => row.length !== model.size || row.some(x => !Number.isFinite(x) || x < 0))) {
    throw new RangeError('incompatible state');
  }
  time(state.time);
  return state;
}
