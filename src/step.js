import { event } from './observation.js';
import { compensator } from './compensator.js';
import { decay } from './decay.js';
import { intensity } from './intensity.js';
import { jump } from './jump.js';
import { mergedObserve } from './merge.js';
export function observe(model, state, raw) {
  if (model && model.kind === 'merged') return mergedObserve(model, state, raw);
  const { at, type } = event(raw, model.size);
  const area = compensator(model, state, at);
  const before = decay(model, state, at);
  const rate = intensity(model, before)[type];
  return { area, rate, before, state: jump(model, before, type) };
}
