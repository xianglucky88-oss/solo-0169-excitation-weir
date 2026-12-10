import { intensity } from './intensity.js';
import { logsOf, logAdd } from './decay.js';
import { channel } from './channel.js';
export function parentShares(model, before, type) {
  channel(type, model.size);
  const logs = logsOf(before)[type];
  const total = intensity(model, before)[type];
  const hidden = before.tails[type].some((x, j) => x === 0 && logs[j] > -Infinity);
  if (total > 0 && !hidden) {
    return { background: model.base[type] / total, triggeredByChannel: before.tails[type].map(x => x / total) };
  }
  // The numeric intensity underflowed (at least partly): attribute in the log
  // domain so a historically excited arrival keeps its source shares.
  const backgroundLog = model.base[type] > 0 ? Math.log(model.base[type]) : -Infinity;
  const logTotal = logs.reduce((sum, x) => logAdd(sum, x), backgroundLog);
  if (logTotal === -Infinity) return null;
  const background = model.base[type] > 0 ? Math.exp(backgroundLog - logTotal) : 0;
  return { background, triggeredByChannel: logs.map(x => (x === -Infinity ? 0 : Math.exp(x - logTotal))) };
}
