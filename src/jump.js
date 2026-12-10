import { channel } from './channel.js';
import { mergedJump } from './merge.js';
export function jump(model, state, type, source = null) {
  if (model && model.kind === 'merged') return mergedJump(model, state, type, source);
  channel(type, model.size);
  return { ...state, tails: state.tails.map((row, i) => row.map((value, j) => j === type ? value + model.alpha[i][j] : value)) };
}
