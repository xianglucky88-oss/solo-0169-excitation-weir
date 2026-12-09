export function decayArea(rate, duration) { return -Math.expm1(-rate * duration) / rate; }
