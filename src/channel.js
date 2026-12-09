export function channel(type, size) {
  if (!(Number.isSafeInteger(type) && type >= 0 && type < size)) throw new RangeError('unknown event channel');
  return type;
}
