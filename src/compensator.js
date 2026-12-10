import { decayArea } from './area.js';
import { logsOf } from './decay.js';
import { windowEnd } from './window.js';
import { requireState } from './state.js';

function logDecayArea(rate, duration) {
  // log((1 - exp(-rate*duration)) / rate), evaluated without cancellation.
  return Math.log(-Math.expm1(-rate * duration)) - Math.log(rate);
}

export function compensator(model, state, end) {
  requireState(model, state);
  const duration = windowEnd(state.time, end);
  if (duration === 0) return state.tails.map(() => 0);
  const logs = logsOf(state);
  return state.tails.map((row, i) => {
    let sum = model.base[i] * duration;
    row.forEach((x, j) => {
      if (x > 0) {
        sum += x * decayArea(model.beta[i][j], duration);
      } else if (logs[i][j] > -Infinity) {
        // The numeric tail underflowed, but history still contributes.
        const area = logDecayArea(model.beta[i][j], duration);
        if (area > -Infinity) sum += Math.exp(logs[i][j] + area);
      }
    });
    return sum;
  });
}
