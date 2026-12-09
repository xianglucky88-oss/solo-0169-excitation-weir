import { windowEnd } from './window.js';
import { requireState } from './state.js';
export function decay(model, state, to) {
  requireState(model, state);
  const duration = windowEnd(state.time, to);
  return { ...state, time: to,
    tails: state.tails.map((row, i) => row.map((x, j) => x * Math.exp(-model.beta[i][j] * duration))) };
}
