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
console.log('truth counts', JSON.stringify(gen.truth.windowCounts));
console.log('event records', gen.log.events.length, 'quotas', gen.log.quotaReports.length, 'counts', gen.log.countReports.length);
console.log('count receipts', gen.log.countReports.map(c => `${c.start}-${c.end} ch${c.channel} n=${c.count} at=${c.at}`));

const central = h.jointLogScore(m, start, gen.log, { plan: gen.plan });
console.log('central score', central.value);
const seg = h.scoreMixedLogSegments(m, start, gen.log, 4, { plan: gen.plan });
console.log('seg diff', seg.maxAbsDiff, 'chunks', seg.chunks, 'segVals', seg.segmentValues.map(x => x.toFixed(4)));

// Raw-record node split by window ownership with JSON handoff.
const splitByWindow = (wStart, wEnd) => {
  const inRange = r => r.start >= wStart && r.end <= wEnd;
  return {
    windows: gen.log.windows.filter(w => w.start >= wStart && w.end <= wEnd),
    events: gen.log.events.filter(e => {
      const wi = gen.truth.windows.findIndex(w => e.at >= w.start && e.at < w.end);
      return wi >= 0 && gen.truth.windows[wi].start >= wStart && gen.truth.windows[wi].end <= wEnd;
    }),
    quotaReports: gen.log.quotaReports.filter(inRange),
    countReports: gen.log.countReports.filter(inRange),
  };
};
let handoff = h.createMixedCursor(m, start, gen.plan);
const chunkA = splitByWindow(0, 3);
const rA = h.processMixedSegment(m, handoff, { log: chunkA, end: 3 });
handoff = JSON.parse(JSON.stringify(rA.handoff));
const chunkB = splitByWindow(3, 5);
const rB = h.processMixedSegment(m, handoff, { log: chunkB, end: 5 });
console.log('raw split score', rB.value, 'diff central', Math.abs(rB.value - central.value));

// Board operator flow.
const board = h.createForecastBoard(m, start, gen.log, { plan: gen.plan, forecast: { samples: 6000 } });
const pub = board.publish({ id: 'pub-1', asOf: 2, start: 2, end: 3 });
console.log('pub at asOf2 [2,3]:', pub.result.probability.toFixed(4), pub.result.method);
const qBefore = board.query({ asOf: 2, start: 2, end: 3 });
const qAfter = board.query({ asOf: 3.0, start: 3, end: 4 });
console.log('query asOf3 [3,4]:', qAfter.probability.toFixed(4), qAfter.method);
const qAfter2 = board.query({ asOf: 4.0, start: 4, end: 5 });
console.log('query asOf4 [4,5]:', qAfter2.probability.toFixed(4), qAfter2.method);
const got = board.getPublication('pub-1');
console.log('pub immutable:', got.result.probability === pub.result.probability, Object.isFrozen(got));
// One-shot functional forecast for the same asOf via segmented cursor equivalence
const c1 = h.buildAsOfCursor(m, start, gen.log, 3, { plan: gen.plan });
const f1 = h.forecastArrivalRecord(m, c1, { asOf: 3, start: 3, end: 4 }, { samples: 6000 });
console.log('cursor forecast match board:', Math.abs(f1.probability - qAfter.probability) < 1e-12, f1.probability.toFixed(4));
