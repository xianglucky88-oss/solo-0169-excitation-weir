import { history } from './history.js';
import { initial } from './state.js';
import { likelihood } from './likelihood.js';
import { rescaledCDF } from './calibration.js';
export function compareModels(candidates, start, split, end, events) {
  if (split < start || split > end) throw new RangeError('invalid holdout boundary');
  const prefix = events.filter(event => event.at < split);
  const holdout = events.filter(event => event.at >= split);
  return candidates.map(({ id, model }) => {
    const state = history(model, initial(model, start), prefix, split);
    const score = likelihood(model, state, holdout, end);
    return { id, value: score.value, ...rescaledCDF(score.residuals) };
  }).sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));
}
