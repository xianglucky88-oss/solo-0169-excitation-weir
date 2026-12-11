import * as h from '../src/index.js';

let failures = 0;
const assert = (cond, msg) => { if (!cond) { failures++; console.log('FAIL:', msg); } };

function randomModel(rng, size) {
  const base = Array.from({ length: size }, () => +(0.1 + rng() * 1.2).toFixed(3));
  const alpha = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => +(rng() * 0.6).toFixed(3)));
  const beta = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => +(0.5 + rng() * 2.5).toFixed(3)));
  return h.model(base, alpha, beta);
}
function rngFactory(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6d2b79f5) >>> 0; return s / 2 ** 32; }; }

for (let scenario = 0; scenario < 14; scenario++) {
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
  let gen;
  try {
    gen = h.simulateMixedLog(model, start, {
      end, windowLength, seed: 500 + scenario, channels,
      countReceipt: (wi, w) => w.end + windowLength * (0.3 + rng() * 0.9),
    });
  } catch (e) {
    assert(false, `scenario ${scenario} generation threw: ${e.message}`);
    continue;
  }

  // Central score without passing the normalized plan (log carries config).
  let central;
  try { central = h.jointLogScore(model, start, gen.log); }
  catch (e) { assert(false, `scenario ${scenario} central score threw: ${e.stack}`); continue; }
  assert(Number.isFinite(central.value), `scenario ${scenario} non-finite score ${central.value}`);

  // With explicit plan too.
  const centralP = h.jointLogScore(model, start, gen.log, { plan: gen.plan });
  assert(Math.abs(centralP.value - central.value) < 1e-8, `scenario ${scenario} plan/no-plan score differ ${centralP.value} vs ${central.value}`);

  // Random segmentation cuts (counts and boundary arrays).
  const cutMode = scenario % 3;
  const cuts = cutMode === 0 ? 2 + Math.floor(rng() * 4)
    : cutMode === 1 ? [1, Math.max(1, Math.floor(central.components.length / 2))]
      : Math.max(1, central.components.length);
  const seg = h.scoreMixedLogSegments(model, start, gen.log, cuts, { plan: gen.plan });
  assert(seg.maxAbsDiff < 1e-9, `scenario ${scenario} seg diff ${seg.maxAbsDiff}`);

  // Board queries at several as-of times; probabilities valid and deterministic.
  const board = h.createForecastBoard(model, start, gen.log, { plan: gen.plan, forecast: { samples: 400 } });
  for (const asOf of [windowLength, end - windowLength * 0.5, end]) {
    const q = { asOf, start: asOf, end: Math.min(end + windowLength, asOf + windowLength) };
    if (q.end <= q.start) continue;
    let f1, f2;
    try {
      f1 = board.query(q);
      f2 = board.query(q);
    } catch (e) { assert(false, `scenario ${scenario} forecast asOf=${asOf} threw: ${e.message}`); continue; }
    assert(f1.probability >= -1e-12 && f1.probability <= 1 + 1e-12, `scenario ${scenario} p out of range ${f1.probability}`);
    assert(f1.probability === f2.probability, `scenario ${scenario} nondeterministic forecast`);
    const pub = board.publish({ id: `s${scenario}-${asOf}`, ...q });
    assert(pub.result.probability === f1.probability, `scenario ${scenario} publish mismatch`);
    assert(board.getPublication(pub.id).result.probability === f1.probability, `scenario ${scenario} retrieval changed`);
  }

  // Segmented as-of forecast equivalence at asOf = end (all info).
  try {
    const asOf = end;
    const q = { asOf, start: asOf, end: end + windowLength };
    const cC = h.buildAsOfCursor(model, start, gen.log, asOf, { plan: gen.plan });
    const fC = h.forecastArrivalRecord(model, cC, q, { samples: 400 });
    const prepared = h.prepareSteps(model, start, gen.log, { plan: gen.plan, asOf });
    const applicable = prepared.steps.filter(s => s.end <= asOf + 1e-12);
    let handoff = h.createMixedCursor(model, start, prepared.plan);
    const mid = Math.ceil(applicable.length / 2);
    handoff = h.processMixedSegment(model, handoff, { steps: applicable.slice(0, mid) }, {}).handoff;
    handoff = JSON.parse(JSON.stringify(handoff));
    handoff = h.processMixedSegment(model, handoff, { steps: applicable.slice(mid) }, {}).handoff;
    h.finalizeAsOfCursor(model, handoff, prepared, asOf);
    const fS = h.forecastArrivalRecord(model, handoff, q, { samples: 400 });
    assert(fS.probability === fC.probability, `scenario ${scenario} seg forecast ${fS.probability} != central ${fC.probability}`);
  } catch (e) {
    assert(false, `scenario ${scenario} segmented forecast threw: ${e.stack}`);
  }

  console.log(`scenario ${scenario} K=${size} end=${end} L=${windowLength} score=${central.value.toFixed(3)} blocks=${central.components.length} OK`);
}
console.log(failures === 0 ? 'FUZZ ALL PASS' : `${failures} FUZZ FAILURES`);
process.exit(failures ? 1 : 0);
