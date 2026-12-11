import * as h from '../src/index.js';
function rngFactory(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6d2b79f5) >>> 0; return s / 2 ** 32; }; }
function randomModel(rng, size) {
  const base = Array.from({ length: size }, () => +(0.1 + rng() * 1.2).toFixed(3));
  const alpha = Array.from({ length: size }, () => Array.from({ length: size }, () => +(rng() * 0.6).toFixed(3)));
  const beta = Array.from({ length: size }, () => Array.from({ length: size }, () => +(0.5 + rng() * 2.5).toFixed(3)));
  return h.model(base, alpha, beta);
}
const scenario = 2;
const rng = rngFactory(1000 + scenario * 77);
const size = 1 + Math.floor(rng() * 3);
const model = randomModel(rng, size);
const start = h.initial(model, 0);
const end = 2 + Math.floor(rng() * 4);
const windowLength = rng() < 0.5 ? 0.5 : 1;
const channels = model.base.map((_, ch) => {
  const r = rng();
  const cfg = { channel: ch, mode: r < 0.35 ? 'count' : 'event' };
  if (rng() < 0.7) cfg.quota = 1 + Math.floor(rng() * 3);
  if (rng() < 0.15) cfg.initialThrottle = true;
  return cfg;
});
console.log({ size, end, windowLength, channels });
const gen = h.simulateMixedLog(model, start, { end, windowLength, seed: 500 + scenario, channels, countReceipt: (wi, w) => w.end + windowLength * (0.3 + rng() * 0.9) });
const c1 = h.jointLogScore(model, start, gen.log);
const c2 = h.jointLogScore(model, start, gen.log, { plan: gen.plan });
console.log('standalone score', c1.value, 'with plan', c2.value, 'diff', Math.abs(c1.value - c2.value));
const seg = h.scoreMixedLogSegments(model, start, gen.log, 3, { plan: gen.plan });
console.log('seg diff', seg.maxAbsDiff);
