export { model } from './model.js';
export { initial } from './state.js';
export { observe } from './step.js';
export { intensity } from './intensity.js';
export { compensator } from './compensator.js';
export { history } from './history.js';
export { likelihood } from './likelihood.js';
export { stability } from './stability.js';
export { explain } from './mark.js';
export { simulate } from './simulate.js';
export { seeded } from './random.js';
export { quietProbability } from './survival.js';
export { arrivalQuantile } from './quantile.js';
export { compareModels } from './benchmark.js';
export { rescaledCDF } from './calibration.js';

// 多站试验 · 共同激励幅度拟合与接续评分。
export { cappedSimplex, weightedCappedSimplex, projectColumns } from './geometry.js';
export {
  emptyStats, mergeStats, poolStats, logLikelihood, gradient,
  projectFeasible, maximize, maximizeFixedEdge,
} from './stats-math.js';
export { nearOptimalRanges, profileValue } from './edge-profile.js';
export {
  createCollector, ingest, finish, createWindowState, segmentPacket, cloneStats,
} from './collector.js';
export {
  createTrialHub, receiveSegment, confirmedContinuum, windowStatus,
  collectWindowStats, isCompleteThrough,
} from './trial-hub.js';
export {
  validateCaps, fitSharedAmplitudes, verifyAmplitudes, gatherEntries,
  createModelRegistry, publishVersion, versionAt,
} from './fitting.js';
export {
  takeoverCollector, runTakeoverSegment, scoreWithModel,
  deliveredModel, compareContinuation,
} from './scoring.js';
export {
  centralizedScoreFromRecords, centralizedScoreFromStats,
} from './centralized.js';
