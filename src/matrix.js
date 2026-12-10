// Small dense linear algebra helpers used by the source-cohort expectation
// propagator. Dimensions here are at most channelCount^2 + channelCount + 1,
// so a scaling-and-squaring Taylor matrix exponential is ample and dependency
// free.

export function identity(size) {
  return Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => (i === j ? 1 : 0)));
}

export function matMul(a, b) {
  const rows = a.length;
  const inner = b.length;
  const cols = b[0].length;
  const out = Array.from({ length: rows }, () => new Array(cols).fill(0));
  for (let i = 0; i < rows; i++) {
    const rowOut = out[i];
    for (let p = 0; p < inner; p++) {
      const value = a[i][p];
      if (value === 0) continue;
      const rowB = b[p];
      for (let j = 0; j < cols; j++) rowOut[j] += value * rowB[j];
    }
  }
  return out;
}

export function matVec(a, v) {
  return a.map(row => row.reduce((sum, x, j) => sum + x * v[j], 0));
}

function maxAbs(matrix) {
  let max = 0;
  for (const row of matrix) for (const x of row) {
    const ax = Math.abs(x);
    if (ax > max) max = ax;
  }
  return max;
}

// expm(a) via Taylor series on a scaled matrix followed by repeated squaring.
// The scaling keeps the Taylor argument with infinity norm <= 1.
export function matrixExp(a) {
  const size = a.length;
  let norm = 0;
  for (const row of a) {
    let rowNorm = 0;
    for (const x of row) rowNorm += Math.abs(x);
    if (rowNorm > norm) norm = rowNorm;
  }
  let squarings = 0;
  let scaled = a;
  if (!(norm <= 1) && Number.isFinite(norm)) {
    squarings = Math.max(1, Math.ceil(Math.log2(norm)));
    const factor = 2 ** squarings;
    scaled = a.map(row => row.map(x => x / factor));
  }
  let power = identity(size); // scaled^0 / 0!
  let series = identity(size);
  for (let k = 1; k <= 40; k++) {
    power = matMul(power, scaled).map(row => row.map(x => x / k));
    series = series.map((row, i) => row.map((x, j) => x + power[i][j]));
    if (maxAbs(power) <= 1e-18 * Math.max(1, maxAbs(series))) break;
  }
  let result = series;
  for (let s = 0; s < squarings; s++) result = matMul(result, result);
  return result;
}

// Solve v(t) = expm(a * t) * v0 for a linear system.
export function expApply(a, t, v0) {
  const scaled = a.map(row => row.map(x => x * t));
  return matVec(matrixExp(scaled), v0);
}
