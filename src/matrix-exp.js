function identity(size) {
  return Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => (i === j ? 1 : 0)));
}

export function matMul(a, b) {
  const n = a.length;
  const k = b.length;
  const m = b[0].length;
  const out = Array.from({ length: n }, () => new Array(m).fill(0));
  for (let i = 0; i < n; i++) {
    const row = a[i];
    const outRow = out[i];
    for (let p = 0; p < k; p++) {
      const value = row[p];
      if (value === 0) continue;
      const bRow = b[p];
      for (let j = 0; j < m; j++) outRow[j] += value * bRow[j];
    }
  }
  return out;
}

function infinityNorm(matrix) {
  let norm = 0;
  for (const row of matrix) {
    let sum = 0;
    for (const value of row) sum += Math.abs(value);
    if (sum > norm) norm = sum;
  }
  return norm;
}

// Scaling-and-squaring Taylor exponential for small dense matrices.
export function expMatrix(matrix) {
  const size = matrix.length;
  if (!matrix.every(row => Array.isArray(row) && row.length === size)) {
    throw new RangeError('invalid square matrix');
  }
  const norm = infinityNorm(matrix);
  if (!Number.isFinite(norm)) throw new RangeError('non-finite matrix');
  let squarings = 0;
  let scaled = matrix;
  if (norm > 0.5) {
    squarings = Math.max(1, Math.ceil(Math.log2(norm / 0.5)));
    const factor = 2 ** squarings;
    scaled = matrix.map(row => row.map(value => value / factor));
  }
  let result = identity(size);
  let term = identity(size);
  for (let degree = 1; degree <= 80; degree++) {
    term = matMul(term, scaled).map(row => row.map(value => value / degree));
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) result[i][j] += term[i][j];
    }
    if (infinityNorm(term) <= 1e-17 * Math.max(1, infinityNorm(result))) break;
  }
  for (let s = 0; s < squarings; s++) result = matMul(result, result);
  return result;
}

export function integrateAffine(y, a, c, delta) {
  const p = y.length;
  const size = p + 1;
  const augmented = Array.from({ length: size }, () => new Array(size).fill(0));
  for (let i = 0; i < p; i++) {
    for (let j = 0; j < p; j++) augmented[i][j] = a[i][j] * delta;
    augmented[i][p] = c[i] * delta;
  }
  // The last coordinate is the constant 1: its derivative is zero.
  augmented[p][p] = 0;
  const exponential = expMatrix(augmented);
  return y.map((_, i) => {
    let value = exponential[i][p];
    for (let j = 0; j < p; j++) value += exponential[i][j] * y[j];
    return value;
  });
}
