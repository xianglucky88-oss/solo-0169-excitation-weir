import { rates } from './parameter.js';
export function model(background, amplitudes, decays) {
  const size = background.length;
  if (!size || amplitudes.length !== size || decays.length !== size) throw new RangeError('invalid channel count');
  const base = rates(background, size, false);
  const alpha = Object.freeze(amplitudes.map(row => rates(row, size, false)));
  const beta = Object.freeze(decays.map(row => rates(row, size, true)));
  return Object.freeze({ size, base, alpha, beta, key: JSON.stringify([base, alpha, beta]) });
}
