export const RNG_ALGORITHM = 'weir.prng.xorshift32.v1';

// Deterministic xorshift-style stream. The recurrence is kept identical to the
// original seeded() generator so that single-segment simulations are unchanged.
export function createRng(seed) {
  if (!Number.isSafeInteger(seed)) throw new RangeError('invalid seed');
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return (((value ^ (value >>> 14)) >>> 0) + 0.5) / 2 ** 32;
  };
  // The internal 32-bit state fully determines the next draw; snapshot/restore
  // make the stream position checkpointable for cross-process window resume.
  random.snapshot = () => ({ algorithm: RNG_ALGORITHM, state });
  random.getState = () => state;
  random.setState = (value) => {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError('invalid random state');
    state = value >>> 0;
    return random;
  };
  return random;
}

export function seeded(seed) {
  return createRng(seed);
}

export function draw(random) {
  const r = random();
  if (!(r > 0 && r < 1)) throw new RangeError('random source must produce values in (0,1)');
  return r;
}

// Rebuild a callable random source at the position recorded by snapshot().
export function restoreRandom(snapshot) {
  if (!snapshot || snapshot.algorithm !== RNG_ALGORITHM ||
      !Number.isInteger(snapshot.state) || snapshot.state < 0 || snapshot.state > 0xffffffff) {
    throw new RangeError('invalid random snapshot');
  }
  return createRng(snapshot.state);
}

// Normalize a seed number, a seeded() callable (optionally snapshot capable),
// or a raw snapshot into a callable random source.
export function asRandom(source = 0) {
  if (typeof source === 'number') return createRng(source);
  if (source && typeof source === 'function') {
    if (typeof source.snapshot === 'function') return source;
    const wrapped = () => source();
    wrapped.snapshot = () => null;
    return wrapped;
  }
  if (source && typeof source === 'object' && source.algorithm === RNG_ALGORITHM) {
    return restoreRandom(source);
  }
  throw new RangeError('invalid random source');
}
