import { channel } from './channel.js';
export function jump(model, state, type) {
  channel(type, model.size);
  return { ...state, tails: state.tails.map((row, i) => row.map((value, j) => j === type ? value + model.alpha[i][j] : value)) };
}
