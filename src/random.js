export function seeded(seed) {
  if (!Number.isSafeInteger(seed)) throw new RangeError('invalid seed');
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return (((value ^ (value >>> 14)) >>> 0) + 0.5) / 2 ** 32;
  };
}
export function draw(random) {
  const r = random();
  if (!(r > 0 && r < 1)) throw new RangeError('random source must produce values in (0,1)');
  return r;
}
