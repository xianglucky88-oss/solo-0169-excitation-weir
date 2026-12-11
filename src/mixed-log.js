// Convenience facade for the mixed collection-log feature.  The implementation
// lives in the focused modules; this path is the stable entry point for the
// joint log score, as-of arrival-record forecasts, and the forecast board.
export {
  jointLogScore,
  scoreMixedLog,
  mixedLogLikelihood,
  scoreCollectionLog,
  evaluateMixedLog,
  prepareSteps,
  parseMixedLog,
  createMixedCursor,
  applyStep,
  applySteps,
  processMixedSegment,
  scoreMixedLogSegments,
  buildAsOfCursor,
  finalizeAsOfCursor,
} from './mixed-score.js';
export {
  normalizePlan,
  normalizeWindow,
  windowIndexAt,
  extendSchedule,
  throttleForWindow,
  buildQuotaIndex,
  hashString,
} from './collection-plan.js';
export { scoreBlock, estimateBlockMC, estimateWindowCountsMC } from './window-factor.js';
export { gaussLegendre, mapRule } from './quadrature.js';
export {
  forecastArrivalRecord,
  arrivalRecordProbability,
  forecastArrival,
} from './record-forecast.js';
export {
  ForecastBoard,
  MixedLogBoard,
  createForecastBoard,
  createMixedBoard,
  createPredictionBoard,
  createForecastRegistry,
  createMixedSession,
  forecastMixedLog,
  queryArrivalProbability,
  publishMixedForecast,
  publishForecast,
  getPublishedForecast,
  getForecast,
} from './forecast-board.js';
export { simulateMixedLog } from './mixed-simulate.js';
