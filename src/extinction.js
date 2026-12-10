// Extinction (chain end) probabilities for the zero-background cascade.
//
// A single event of channel j produces, through every held kernel term, a
// Poisson number of children of channel i with aggregate mean
//   M[i][j] = sum_{terms target=i, source=j} alpha / beta.
// The extinction vector q is the minimal non-negative solution of
//   q_j = exp(-sum_i M[i][j] (1 - q_i)).
//
// We solve the equivalent log form l_j = log q_j <= 0
//   l_j = sum_i M[i][j] * expm1(l_i)
// with damped Newton steps. Working in log space keeps probabilities as small
// as exp(-1e16) readable as the finite number l = -1e16 instead of collapsing
// to Math.log(0) = -Infinity.

function gaussJordanSolve(matrix, rhs) {
  const n = matrix.length;
  const augmented = matrix.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(augmented[row][col]) > Math.abs(augmented[pivot][col])) pivot = row;
    }
    [augmented[col], augmented[pivot]] = [augmented[pivot], augmented[col]];
    const pivotValue = augmented[col][col];
    if (!Number.isFinite(pivotValue) || Math.abs(pivotValue) < 1e-300) {
      throw new RangeError('singular extinction Jacobian');
    }
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = augmented[row][col] / pivotValue;
      for (let c = col; c <= n; c++) augmented[row][c] -= factor * augmented[col][c];
    }
  }
  return augmented.map((row, i) => row[n] / row[i]);
}

function logResidual(log, matrix) {
  return log.map((lj, source) => {
    let driven = 0;
    for (let target = 0; target < matrix.length; target++) {
      driven += matrix[target][source] * Math.expm1(log[target]);
    }
    return lj - driven; // G(l) = l - T(l)
  });
}

const NEAR_CERTAIN_LOG = -1e-11;

export function solveExtinctionLog(matrix, options = {}) {
  const n = matrix.length;
  if (!n || matrix.some(row => !Array.isArray(row) || row.length !== n ||
    row.some(x => !Number.isFinite(x) || x < 0))) {
    throw new RangeError('invalid reproduction matrix');
  }
  const maxIterations = Number.isSafeInteger(options.maxIterations) && options.maxIterations > 0
    ? options.maxIterations : 160;
  const stepTolerance = options.stepTolerance ?? 1e-13;

  // First q fixed-point iterate from q^0 = 0: q^1_j = exp(-columnSum_j),
  // i.e. l^0_j = -sum_i M[i][j]. This lies below the minimal root.
  let log = matrix[0].map((_, source) =>
    -matrix.reduce((sum, row) => sum + row[source], 0));

  let iterations = 0;
  let fallbackSteps = 0;
  let converged = false;
  let maxResidual = Infinity;

  for (iterations = 1; iterations <= maxIterations; iterations++) {
    const residual = logResidual(log, matrix);
    maxResidual = Math.max(...residual.map(Math.abs));
    const residualNorm = maxResidual;

    // Jacobian J[source][k] = dG_source / d l_k = delta_sk - M[k][source] exp(l_k)
    const jacobian = Array.from({ length: n }, (_, source) =>
      Array.from({ length: n }, (_, k) =>
        (source === k ? 1 : 0) - matrix[k][source] * Math.exp(log[k])));

    let direction;
    try {
      direction = gaussJordanSolve(jacobian, residual.map(x => -x));
    } catch {
      direction = null;
    }

    let candidate = null;
    if (direction) {
      let step = 1;
      for (let backtrack = 0; backtrack < 80; backtrack++) {
        const trial = log.map((value, j) => value + step * direction[j]);
        const feasible = trial.every(x => Number.isFinite(x) && x <= 0);
        if (feasible) {
          const trialResidual = logResidual(trial, matrix);
          const trialNorm = Math.max(...trialResidual.map(Math.abs));
          if (trialNorm < residualNorm || trialNorm < 1e-15) {
            candidate = trial;
            break;
          }
        }
        step *= 0.5;
      }
    }

    if (!candidate) {
      // Monotone log fixed-point step T(l); guaranteed to move toward the
      // minimal root from below and keeps the iteration alive near criticality.
      candidate = log.map((_, source) => {
        let driven = 0;
        for (let target = 0; target < n; target++) {
          driven += matrix[target][source] * Math.expm1(log[target]);
        }
        return driven;
      });
      fallbackSteps++;
    }

    const oldLog = log;
    log = candidate;
    const movement = Math.max(...candidate.map((value, j) => Math.abs(value - oldLog[j])));

    const scale = Math.max(1, ...log.map(Math.abs));
    if (movement <= stepTolerance * scale && maxResidual <= 1e-10) {
      converged = true;
      break;
    }
  }

  maxResidual = Math.max(...logResidual(log, matrix).map(Math.abs));

  // Components that converged to the certain-extinction root (l = 0) are
  // reported as exactly zero so downstream conditioning sees q = 1. Genuinely
  // small but non-zero logs (e.g. -0.02) are never snapped.
  const snapped = log.map(value => (value > NEAR_CERTAIN_LOG ? 0 : value));

  const probability = snapped.map(value => {
    const p = Math.exp(value);
    return p > 0 ? p : 0; // underflow is expected for astronomically small q
  });

  return Object.freeze({
    log: Object.freeze(snapped.slice()),
    probability: Object.freeze(probability),
    iterations,
    fallbackSteps,
    converged: converged || maxResidual < 1e-10,
    maxResidual,
  });
}

// Convenience: log probability that a cascade seeded by one channel ends.
export function extinctionLogForSeed(matrix, seed, options) {
  const solved = solveExtinctionLog(matrix, options);
  return solved.log[seed];
}
