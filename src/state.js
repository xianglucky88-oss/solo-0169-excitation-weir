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
  // `logTails` is optional for compatibility with states created before the
  // log view existed; when present it must match the channel grid. `null`
  // (or -Infinity in memory) encodes "no excitation".
  if (state.logTails !== undefined) {
    const valid = Array.isArray(state.logTails) && state.logTails.length === model.size &&
      state.logTails.every(row => Array.isArray(row) && row.length === model.size &&
        row.every(x => x === null || x === -Infinity || Number.isFinite(x)));
    if (!valid) throw new RangeError('incompatible state');
  }
  time(state.time);
  return state;
}
