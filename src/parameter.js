export function rates(values, length, positive) {
  if (!Array.isArray(values) || values.length !== length || !values.every(x => Number.isFinite(x) && x >= 0 && x <= 1e8 && (!positive || x >= 1e-8))) {
    throw new RangeError('invalid rate vector');
  }
  return Object.freeze(values.slice());
}
