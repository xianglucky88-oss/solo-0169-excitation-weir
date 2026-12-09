export function rescaledCDF(residuals) {
  if (!residuals.length) return { sampleSize: 0, ksDistance: null };
  const values = residuals.map(value => -Math.expm1(-value)).sort((a, b) => a - b);
  const n = values.length;
  const ksDistance = values.reduce((answer, value, i) => Math.max(answer, value - i / n, (i + 1) / n - value), 0);
  return { sampleSize: n, ksDistance };
}
