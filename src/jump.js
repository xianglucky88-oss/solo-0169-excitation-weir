import { channel } from './channel.js';
import { logAdd, logsOf, toLog } from './decay.js';
export function jump(model, state, type) {
  channel(type, model.size);
  const logs = logsOf(state);
  const logTails = logs.map((row, i) => row.map((value, j) => {
    if (j !== type || model.alpha[i][j] === 0) return toLog(value);
    return toLog(logAdd(value, Math.log(model.alpha[i][j])));
  }));
  const tails = state.tails.map((row, i) => row.map((value, j) => {
    if (j !== type) return value;
    // Original numeric jump, unchanged: a numerically absent tail contributes
    // no visible mass, exactly as before (the hidden history lives in the log
    // view only and takes over once the visible growth decays away).
    return value + model.alpha[i][j];
  }));
  return { ...state, tails, logTails };
}
