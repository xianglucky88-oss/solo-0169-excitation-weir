import * as h from '../src/index.js';

const m = h.model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);
const start = h.initial(m, 0);
const gen = h.simulateMixedLog(m, start, {
  end: 5, windowLength: 1, seed: 20261211,
  channels: [
    { channel: 0, mode: 'event', quota: 2 },
    { channel: 1, mode: 'count', quota: 2 },
  ],
  countReceipt: (wi, w) => w.end + 0.8,
});
const board = h.createForecastBoard(m, start, gen.log, { plan: gen.plan, forecast: { samples: 6000 } });

for (const asOf of [2, 3, 3.9]) {
  let t = Date.now();
  const c = board.cursorAt(asOf);
  console.log('cursorAt', asOf, Date.now() - t, 'ms; components', c.components.map(x => `${x.kind}:${x.method}`).join(','));
  t = Date.now();
  const f = h.forecastArrivalRecord(m, c, { asOf, start: asOf === 2 ? 2 : asOf === 3 ? 3 : 3.9, end: asOf === 2 ? 3 : asOf === 3 ? 4 : 4.9 }, { samples: 6000 });
  console.log('  forecast', Date.now() - t, 'ms p=', f.probability.toFixed(3));
}

let t = Date.now();
const pub = board.publish({ id: 'x', asOf: 2, start: 2, end: 3 });
console.log('publish asOf2 total', Date.now() - t, 'ms', pub.result.probability);
