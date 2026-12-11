import * as h from '../src/index.js';

const m = h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
const start = h.initial(m, 0);
const t0 = Date.now();
const gen = h.simulateMixedLog(m, start, {
  end: 5, windowLength: 1, seed: 20261211,
  channels: [
    { channel: 0, mode: 'event', quota: 2 },
    { channel: 1, mode: 'count', quota: 2 },
  ],
  countReceipt: (wi, w) => w.end + 0.8,
});
console.log('generate', Date.now() - t0, 'ms');

let t = Date.now();
const central = h.jointLogScore(m, start, gen.log, { plan: gen.plan });
console.log('central score', Date.now() - t, 'ms', central.value);
for (const c of central.components) console.log('  ', c.kind, c.method, c.start, c.end, 'lf=', c.logFactor ?? c.value);

t = Date.now();
const seg = h.scoreMixedLogSegments(m, start, gen.log, 4, { plan: gen.plan });
console.log('segments (includes central again)', Date.now() - t, 'ms', seg.maxAbsDiff);

t = Date.now();
const cursor3 = h.buildAsOfCursor(m, start, gen.log, 3, { plan: gen.plan });
console.log('asOf cursor', Date.now() - t, 'ms');

t = Date.now();
const f = h.forecastArrivalRecord(m, cursor3, { asOf: 3, start: 3, end: 4 }, { samples: 2000 });
console.log('forecast 2000', Date.now() - t, 'ms', f.probability, f.method);

t = Date.now();
const f2 = h.forecastArrivalRecord(m, cursor3, { asOf: 3, start: 3, end: 4 }, { samples: 6000 });
console.log('forecast 6000', Date.now() - t, 'ms', f2.probability);
