import { total } from './total.js';
import { compensator } from './compensator.js';
export function quietProbability(model, state, end) {
  return Math.exp(-total(compensator(model, state, end)));
}
