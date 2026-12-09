import { requireState } from './state.js';
export function intensity(model, state) {
  requireState(model, state);
  return state.tails.map((row, i) => row.reduce((sum, x) => sum + x, model.base[i]));
}
