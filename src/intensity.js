import { logsOf, logAdd } from './decay.js';
import { requireState } from './state.js';

function logTotal(model, i, logs) {
  let value = model.base[i] > 0 ? Math.log(model.base[i]) : -Infinity;
  for (const entry of logs[i]) value = logAdd(value, entry);
  return value;
}

export function logIntensity(model, state) {
  requireState(model, state);
  const logs = logsOf(state);
  return logs.map((row, i) => logTotal(model, i, logs));
}

export function intensity(model, state) {
  requireState(model, state);
  const logs = logsOf(state);
  return state.tails.map((row, i) => {
    // Prefer the ordinary sum so ordinary results stay bit-identical.
    const sum = row.reduce((total, x) => total + x, model.base[i]);
    const hidden = row.some((x, j) => x === 0 && logs[i][j] > -Infinity);
    if (sum > 0 && !hidden) return sum;
    // A numeric tail underflowed over a long quiet gap: use the log domain so
    // the historical excitation still contributes its magnitude.
    const value = logTotal(model, i, logs);
    return value === -Infinity ? sum : Math.exp(value);
  });
}
