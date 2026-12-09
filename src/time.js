export function time(value) {
  if (!(Number.isFinite(value) && Math.abs(value) <= 1e12)) throw new RangeError('invalid timestamp');
  return value;
}
