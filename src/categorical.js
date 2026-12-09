export function selectChannel(rates, threshold) {
  for (const [type, rate] of rates.entries()) {
    if (threshold < rate) return type;
    threshold -= rate;
  }
  const last = rates.findLastIndex(rate => rate > 0);
  if (last < 0) throw new RangeError('no channel has positive intensity');
  return last;
}
