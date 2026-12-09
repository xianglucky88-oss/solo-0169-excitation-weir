import { decayArea } from './area.js';
import { windowEnd } from './window.js';
import { requireState } from './state.js';
export function compensator(model, state, end) {
  requireState(model, state);
  const duration = windowEnd(state.time, end);
  return state.tails.map((row, i) => row.reduce((sum, x, j) => sum + x * decayArea(model.beta[i][j], duration),
    model.base[i] * duration));
}
