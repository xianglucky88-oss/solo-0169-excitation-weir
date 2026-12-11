import * as h from '../src/index.js';
const m = h.model([1], [[0]], [[1]]);
const s = h.initial(m, 0);
const board = h.createForecastBoard(m, s, { end: 1, events: [] });
console.log('board.forecast:', typeof board.forecast, '| board.predict:', typeof board.predict,
  '| board.addRecord:', typeof board.addRecord, '| board.getForecast:', typeof board.getForecast);
console.log('queryArrivalProbability:', typeof h.queryArrivalProbability,
  '| jointLogLikelihood:', typeof h.jointLogLikelihood,
  '| MixedLogBoard:', typeof h.MixedLogBoard,
  '| finalizeAsOfCursor:', typeof h.finalizeAsOfCursor);
const cursor = {
  ...s,
  plan: { normalized: true, modes: ['event'], quotas: [null], windows: [{ start: 0, end: 10, key: '0|10' }] },
  policy: { throttle: [false], schedule: [{ start: 0, end: 10, key: '0|10' }] },
};
const f = h.forecastArrivalRecord(m, cursor, { asOf: 0, start: 0, end: 1 });
console.log('forecast aliases p/value:', f.p === f.probability, f.value === f.probability, f.probability.toFixed(6));
const q = h.queryArrivalProbability(m, s, { end: 2, windows: [{ start: 0, end: 2 }], events: [] }, { asOf: 0, start: 0, end: 1 });
console.log('queryArrivalProbability result:', q.probability.toFixed(6), q.method);
const score = h.jointLogScore(m, s, { end: 1, events: [] });
console.log('score aliases:', score.logLikelihood === score.value, score.logScore === score.value);
