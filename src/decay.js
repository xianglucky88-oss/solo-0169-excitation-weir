import { windowEnd } from './window.js';
import { requireState } from './state.js';

// Tails are carried both as plain numbers (the historical state shape, with
// the original arithmetic preserved bit-for-bit) and as JSON-safe logarithms
// (`null` meaning "no excitation"). The log view is an auxiliary account of
// the same excitation: it keeps a historically excited channel recoverable even
// after the numeric value has underflowed to zero over a long quiet gap, and it
// survives serialization when a state is handed from one window to the next.
export function logAdd(a, b) {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const hi = a > b ? a : b;
  const lo = a > b ? b : a;
  return hi + Math.log1p(Math.exp(lo - hi));
}

export function toLog(value) {
  return value === -Infinity ? null : value;
}

export function logsOf(state) {
  if (state.logTails) {
    return state.logTails.map((row, i) => row.map((value, j) => {
      const log = value === null || value === undefined ? -Infinity : value;
      // Tolerate hand-written/legacy states that only populate numeric tails.
      const x = state.tails[i][j];
      return log === -Infinity && x > 0 ? Math.log(x) : log;
    }));
  }
  return state.tails.map(row => row.map(x => (x > 0 ? Math.log(x) : -Infinity)));
}

export function decay(model, state, to) {
  requireState(model, state);
  const duration = windowEnd(state.time, to);
  const logs = logsOf(state);
  const logTails = logs.map((row, i) => row.map((value, j) => toLog(value === -Infinity
    ? value : value - model.beta[i][j] * duration)));
  const tails = state.tails.map((row, i) => row.map((x, j) => {
    // Original numeric decay, unchanged, when it does not underflow.
    if (x > 0) {
      const value = x * Math.exp(-model.beta[i][j] * duration);
      if (value > 0) return value;
    }
    // Numeric tail vanished: recover it from the log view if it still exists.
    const log = logs[i][j];
    return log === -Infinity ? 0 : Math.exp(log - model.beta[i][j] * duration);
  }));
  return { ...state, time: to, tails, logTails };
}
