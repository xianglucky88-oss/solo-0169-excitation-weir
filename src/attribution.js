import { intensity } from './intensity.js';
import { channel } from './channel.js';
export function parentShares(model, before, type) {
  channel(type, model.size);
  const total = intensity(model, before)[type];
  if (total === 0) return null;
  return { background: model.base[type] / total, triggeredByChannel: before.tails[type].map(x => x / total) };
}
