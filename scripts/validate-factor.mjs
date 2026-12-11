import * as h from '../src/index.js';

// Validate the deterministic quadrature count engine against seeded Monte
// Carlo frequencies under the same block contract (all channels latent, no
// fixed events -> factor equals the multivariate count probability).
const models = [
  { name: 'poisson', m: h.model([0.8, 0.5], [[0, 0], [0, 0]], [[1, 1], [1, 1]]) },
  { name: 'exciting2', m: h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]) },
  { name: 'exciting3', m: h.model([0.2, 0.3, 0.1], [[0.3, 0.1, 0.05], [0.1, 0.2, 0.1], [0.05, 0.1, 0.2]],
    [[3, 2, 1.5], [2, 3, 1], [1.5, 2, 3]]) },
];

let failures = 0;
const check = (label, q, mc, tol = 0.015) => {
  const abs = Math.abs(q.probability - mc.probability);
  const ok = q.method === 'quadrature' && abs < tol;
  if (!ok) failures++;
  console.log(`${label}: q=${q.probability.toFixed(5)} mc=${mc.probability.toFixed(5)} abs=${abs.toFixed(4)} ${ok ? 'OK' : 'MISMATCH'}`);
};

for (const { name, m } of models) {
  const state0 = h.initial(m, 0);
  const warm = [{ at: 0.2, type: 0 }, { at: 0.5, type: Math.min(1, m.size - 1) }, { at: 0.9, type: 0 }]
    .filter(e => e.type < m.size);
  const state = h.history(m, state0, warm, 1.2);
  const start = 1.2, end = 2.2;

  const vectors = m.size === 2 ? [[0, 0], [1, 0], [0, 1], [2, 1]] : [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]];
  for (const vec of vectors) {
    const block = { start, end, exactEvents: [], aggregate: vec.map((n, ch) => ({ kind: 'count', channel: ch, count: n })), latentChannels: vec.map((_, ch) => ch) };
    const q = h.scoreBlock(m, state, block);
    const mc = h.estimateBlockMC(m, state, block, { samples: 80000, seed: 4242 + vec.reduce((a, b) => a * 7 + b, 0) });
    check(`${name} count[${vec.join(',')}]`, q, mc);
  }

  // Threshold evidence on ch0 together with an exact zero count on ch1 gives
  // an analytic Poisson contract: P(N0 <= 1, N1 = 0).
  if (name === 'poisson') {
    const z = h.initial(m, 0);
    for (const [reached, expected] of [
      [false, Math.exp(-0.5) * Math.exp(-0.8) * (1 + 0.8)],
      [true, Math.exp(-0.5) * (1 - Math.exp(-0.8) * (1 + 0.8))],
    ]) {
      const block = {
        start: 0, end: 1, exactEvents: [],
        aggregate: [
          { kind: 'quota', channel: 0, limit: 2, reached },
          { kind: 'count', channel: 1, count: 0 },
        ],
        latentChannels: [0, 1],
      };
      const q = h.scoreBlock(m, z, block);
      const err = Math.abs(q.probability - expected);
      // reached-tail enumeration is bounded (tailSpan=2); allow the truncated
      // far tail for this deliberately high-limit analytic contract.
      const ok = q.method === 'quadrature' && err < 2e-3;
      if (!ok) failures++;
      console.log(`poisson quota ch0 ${reached ? '>=2' : '<2'} + N1=0: q=${q.probability.toFixed(8)} expected=${expected.toFixed(8)} err=${err.toExponential(2)} method=${q.method} ${ok ? 'OK' : 'MISMATCH'}`);
    }
  }
}
console.log(failures === 0 ? 'ALL CHECKS PASS' : `${failures} FAILURES`);
process.exit(failures ? 1 : 0);
