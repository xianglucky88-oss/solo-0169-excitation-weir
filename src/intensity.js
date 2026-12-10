import { requireState } from './state.js';
import { mergedIntensity } from './merge.js';
export function intensity(model, state) {
  if (model && model.kind === 'merged') return mergedIntensity(model, state);
  requireState(model, state);
  return state.tails.map((row, i) => row.reduce((sum, x) => sum + x, model.base[i]));
}
