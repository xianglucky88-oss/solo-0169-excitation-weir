import { intensity } from './intensity.js';
import { decay } from './decay.js';
import { total } from './total.js';
import { draw } from './random.js';
import { selectChannel } from './categorical.js';
export function proposal(model, state, end, random) {
  const upper = total(intensity(model, state));
  if (upper === 0) return { status: 'absorbed', state: decay(model, state, end) };
  const at = state.time - Math.log(draw(random)) / upper;
  if (at >= end) return { status: 'horizon', state: decay(model, state, end) };
  if (at <= state.time) throw new RangeError('timestamp resolution exhausted');
  const before = decay(model, state, at);
  const rates = intensity(model, before);
  const threshold = upper * draw(random);
  if (threshold >= total(rates)) return { status: 'rejected', state: before };
  return { status: 'accepted', state: before, event: { at, type: selectChannel(rates, threshold) } };
}
