// Expected cumulative arrivals of a cascade, conditional on eventual extinction.
//
// Conditioning a Poisson multi-type branching process on extinction tilts the
// offspring law: a type-j parent's children of type i become independent
// Poisson with mean M[i][j] * q_i, where q_i is the extinction probability of
// a single type-i root. The tilted mean matrix is
//   Mq[i][j] = M[i][j] q_i.
// For a seed channel s, expected total counts per channel (seed counted once)
// are the column s of (I - Mq)^-1 when the tilted process is subcritical:
//   E[N_k | end] = ((I - Mq)^-1)[k][s].
//
// At a critical boundary the mean matrix stays singular (some block has
// reproduction mean exactly 1); the corresponding expectations diverge while
// disconnected/subcritical channels stay finite. The solver therefore reports
// each channel separately: finite numbers where the Neumann series converges,
// Infinity with diverged=true for channels fed by a non-decaying block.

import { spectralRadius } from './chain-terms.js';

// Gauss-Jordan elimination on [matrix | rhs], where rhs is an n x rhsCount
// matrix supplied as columns. Returns the solved RHS block (rows x rhsCount)
// or null when the matrix is singular beyond the pivot tolerance.
function gaussJordan(matrix, rhsColumns) {
  const n = matrix.length;
  const rhsCount = rhsColumns.length;
  const width = n + rhsCount;
  const a = matrix.map((row, i) => {
    const augmented = row.slice();
    for (let r = 0; r < rhsCount; r++) augmented.push(rhsColumns[r][i]);
    return augmented;
  });
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const pivotValue = a[col][col];
    const columnScale = Math.max(1, ...matrix.map(row => Math.abs(row[col])));
    if (!Number.isFinite(pivotValue) || Math.abs(pivotValue) < 1e-14 * columnScale) return null;
    for (let c = col; c < width; c++) a[col][c] /= pivotValue;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let c = col; c < width; c++) a[row][c] -= factor * a[col][c];
    }
  }
  return a.map(row => row.slice(n));
}

function solveSingle(matrix, seed) {
  const n = matrix.length;
  const rhs = [Array.from({ length: n }, (_, i) => (i === seed ? 1 : 0))];
  const solved = gaussJordan(matrix, rhs);
  if (!solved) return { singular: true };
  return { singular: false, value: solved.map(row => row[0]) };
}

// Generational Neumann accumulation sum_{g>=0} K^g e_seed. Generation 0 is the
// seed itself. For divergent/boundary matrices this yields exact finite totals
// for components not fed by a non-decaying block and flags the diverging
// channels instead of failing the whole report.
function neumannProgeny(meanMatrix, seed, maxGenerations = 40000) {
  const n = meanMatrix.length;
  let generation = Array(n).fill(0);
  generation[seed] = 1;
  const cumulative = generation.slice();
  let generations = 0;
  for (let g = 1; g <= maxGenerations; g++) {
    const next = Array(n).fill(0);
    for (let target = 0; target < n; target++) {
      let sum = 0;
      for (let source = 0; source < n; source++) sum += meanMatrix[target][source] * generation[source];
      next[target] = sum;
    }
    for (let i = 0; i < n; i++) cumulative[i] += next[i];
    generation = next;
    generations = g;
    if (cumulative.some(x => !Number.isFinite(x))) break;
  }
  const values = [];
  const diverged = [];
  for (let i = 0; i < n; i++) {
    // A component still receiving material comparable to its accumulated total
    // after the cap (or overflowing) has no finite expectation.
    const stillFlowing = generation[i] > 1e-9 * Math.max(cumulative[i], 1);
    if (!Number.isFinite(cumulative[i]) || stillFlowing) {
      values.push(Infinity);
      diverged.push(true);
    } else {
      values.push(cumulative[i]);
      diverged.push(false);
    }
  }
  return { values, diverged, generations, method: 'neumann' };
}

// Expected counts for one seed under an arbitrary mean matrix K. The direct
// inverse is used only while the Neumann series is guaranteed convergent
// (spectral radius below 1); otherwise per-channel accumulation reports which
// expectations diverge and keeps the finite ones.
export function expectedProgeny(meanMatrix, seed, options = {}) {
  const n = meanMatrix.length;
  if (!(Number.isSafeInteger(seed) && seed >= 0 && seed < n)) throw new RangeError('unknown seed channel');
  const radius = spectralRadius(meanMatrix);
  if (radius < 1 - 1e-12) {
    const identityMinus = meanMatrix.map((row, i) =>
      row.map((value, j) => (i === j ? 1 : 0) - value));
    const direct = solveSingle(identityMinus, seed);
    if (!direct.singular) {
      const values = direct.value.map(x => (Number.isFinite(x) ? x : Infinity));
      return {
        values: Object.freeze(values),
        diverged: Object.freeze(values.map(x => !Number.isFinite(x))),
        method: 'linear-solve',
        spectralRadius: radius,
        generations: 0,
      };
    }
  }
  const fallback = neumannProgeny(meanMatrix, seed, options.maxGenerations);
  return {
    values: Object.freeze(fallback.values),
    diverged: Object.freeze(fallback.diverged),
    method: fallback.method,
    spectralRadius: radius,
    generations: fallback.generations,
  };
}

function tiltMatrix(reproduction, extinctionLog) {
  const q = extinctionLog.map(l => (l === 0 ? 1 : Math.exp(l)));
  return {
    q,
    tilted: reproduction.map((row, target) => row.map((mass, source) => mass * q[target])),
  };
}

// Conditional-on-extinction expected cumulative counts including the seed.
export function conditionalExpectedCounts(reproduction, extinctionLog, seed, options = {}) {
  const { tilted } = tiltMatrix(reproduction, extinctionLog);
  const result = expectedProgeny(tilted, seed, options);
  return Object.freeze({ ...result, tilted: Object.freeze(tilted.map(row => Object.freeze(row.slice()))) });
}

// All seed columns at once: columns[seed][channel] = E[N_channel | end] for a
// cascade rooted at `seed`. One multi-RHS solve when the tilted system is
// regular and subcritical; otherwise per-seed divergence-aware accumulation.
export function conditionalCountColumns(reproduction, extinctionLog, options = {}) {
  const n = reproduction.length;
  const { tilted, q } = tiltMatrix(reproduction, extinctionLog);
  const identityMinus = tilted.map((row, i) =>
    row.map((value, j) => (i === j ? 1 : 0) - value));
  const radius = spectralRadius(tilted);

  if (radius < 1 - 1e-12) {
    const rhsColumns = Array.from({ length: n }, (_, seed) =>
      Array.from({ length: n }, (_, i) => (i === seed ? 1 : 0)));
    const solvedRows = gaussJordan(identityMinus, rhsColumns);
    if (solvedRows) {
      // solvedRows[channel][seed] = inverse entry [channel][seed].
      const columns = Array.from({ length: n }, (_, seed) =>
        Object.freeze(solvedRows.map(row => row[seed])));
      const diverged = columns.map(col => Object.freeze(col.map(x => !Number.isFinite(x))));
      return Object.freeze({
        columns: Object.freeze(columns),
        diverged: Object.freeze(diverged),
        q: Object.freeze(q),
        method: 'linear-solve',
        spectralRadius: radius,
      });
    }
  }

  const columns = [];
  const diverged = [];
  for (let seed = 0; seed < n; seed++) {
    const result = expectedProgeny(tilted, seed, options);
    columns.push(Object.freeze(result.values));
    diverged.push(Object.freeze(result.diverged));
  }
  return Object.freeze({
    columns: Object.freeze(columns),
    diverged: Object.freeze(diverged),
    q: Object.freeze(q),
    method: 'neumann',
    spectralRadius: radius,
  });
}
