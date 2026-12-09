import { time } from './time.js';
export function windowEnd(from, to) {
  time(to);
  if (to < from) throw new RangeError('decreasing event time');
  return to - from;
}
