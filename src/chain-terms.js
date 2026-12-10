import { channel } from './channel.js';
import { rates } from './parameter.js';

// A chain kernel is a collection of raw excitation terms. Each term is held by
// exactly one station and keeps its original amplitude `alpha` and decay
// `beta`; several terms may describe the same target/source action and are
// combined as parallel exponential kernels (their mean masses add).

export const ALPHA_LIMIT = 1e8;
export const BETA_MIN = 1e-8;
export const BETA_MAX = 1e8;

export function chainSize(size) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError('invalid channel count');
  return size;
}

function stationId(value, index) {
  if (value === undefined || value === null) return `station-${index + 1}`;
  if (typeof value !== 'string' || !value.length) throw new RangeError('invalid station id');
  return value;
}

// Validate raw terms and return a frozen, indexed term list. The raw alpha/beta
// are preserved verbatim on each normalized term (only their derived mass is added).
export function normalizeTerms(rawTerms, size) {
  if (!Array.isArray(rawTerms) || rawTerms.length === 0) throw new RangeError('chain requires at least one excitation term');
  chainSize(size);
  const used = new Set();
  return Object.freeze(rawTerms.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new RangeError('invalid excitation term');
    const target = channel(raw.target, size);
    const source = channel(raw.source, size);
    const alpha = rates([raw.alpha], 1, false)[0];
    if (alpha > ALPHA_LIMIT) throw new RangeError('invalid amplitude');
    const beta = rates([raw.beta], 1, true)[0];
    if (beta < BETA_MIN || beta > BETA_MAX) throw new RangeError('invalid decay rate');
    const station = stationId(raw.station, index);
    const id = raw.id === undefined ? `term-${index}` : String(raw.id);
    if (used.has(id)) throw new RangeError('duplicate term id');
    used.add(id);
    return Object.freeze({ id, station, target, source, alpha, beta, mass: alpha / beta });
  }));
}

// Adapt the single-kernel-per-pair `model` shape into station-held terms.
export function termsFromModel(model, station = 'model') {
  if (!model || !Array.isArray(model.alpha) || !Array.isArray(model.beta)) throw new RangeError('invalid model');
  const terms = [];
  for (let target = 0; target < model.size; target++) {
    for (let source = 0; source < model.size; source++) {
      terms.push({ id: `pair-${target}-${source}`, station, target, source,
        alpha: model.alpha[target][source], beta: model.beta[target][source] });
    }
  }
  return terms;
}

// Aggregate mean offspring matrix M[target][source] = sum alpha/beta over terms.
export function reproductionMatrix(terms, size) {
  const matrix = Array.from({ length: size }, () => Array(size).fill(0));
  for (const term of terms) matrix[term.target][term.source] += term.mass;
  return matrix.map(row => Object.freeze(row.slice()));
}

export function columnTotals(matrix) {
  return matrix[0].map((_, source) => matrix.reduce((sum, row) => sum + row[source], 0));
}

// Power iteration estimate of the spectral radius (non-negative matrix), used
// only as a regime hint; the exact extinction solve and expectation solver do
// not depend on it.
export function spectralRadius(matrix, { iterations = 2000, tolerance = 1e-12 } = {}) {
  const n = matrix.length;
  let vector = Array(n).fill(1 / Math.sqrt(n));
  let radius = 0;
  for (let k = 0; k < iterations; k++) {
    const next = Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) next[i] += matrix[i][j] * vector[j];
    const norm = Math.hypot(...next);
    if (!Number.isFinite(norm) || norm === 0) return 0;
    const candidate = norm;
    vector = next.map(x => x / norm);
    if (Math.abs(candidate - radius) <= tolerance * Math.max(1, candidate)) { radius = candidate; break; }
    radius = candidate;
  }
  return radius;
}
