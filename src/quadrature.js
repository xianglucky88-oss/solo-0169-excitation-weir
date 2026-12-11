// Gauss-Legendre quadrature nodes and weights on [-1, 1].
// The rules are generated deterministically with Newton iteration so the
// mixed-log factor engine has no runtime dependency and no randomness.

function legendrePolynomial(n, x) {
  if (n === 0) return 1;
  if (n === 1) return x;
  let p0 = 1;
  let p1 = x;
  for (let k = 2; k <= n; k++) {
    const p2 = ((2 * k - 1) * x * p1 - (k - 1) * p0) / k;
    p0 = p1;
    p1 = p2;
  }
  return p1;
}

function legendreDerivative(n, x) {
  return (n * (x * legendrePolynomial(n, x) - legendrePolynomial(n - 1, x))) / (x * x - 1);
}

export function gaussLegendre(points) {
  if (!Number.isSafeInteger(points) || points < 2 || points > 64) {
    throw new RangeError('invalid quadrature order');
  }
  const nodes = [];
  const weights = [];
  const half = Math.ceil(points / 2);
  for (let i = 0; i < half; i++) {
    let x = Math.cos(Math.PI * (i + 0.75) / (points + 0.5));
    for (let iter = 0; iter < 100; iter++) {
      const p = legendrePolynomial(points, x);
      const d = legendreDerivative(points, x);
      const nx = x - p / d;
      if (Math.abs(nx - x) < 1e-15) { x = nx; break; }
      x = nx;
    }
    const weight = 2 / ((1 - x * x) * legendreDerivative(points, x) ** 2);
    nodes.push(x);
    weights.push(weight);
    if (i !== points - 1 - i) {
      nodes.push(-x);
      weights.push(weight);
    }
  }
  // Sort by node position for predictable evaluation order.
  const pairs = nodes.map((node, i) => ({ node, weight: weights[i] }))
    .sort((a, b) => a.node - b.node);
  return Object.freeze({
    points,
    nodes: Object.freeze(pairs.map(p => p.node)),
    weights: Object.freeze(pairs.map(p => p.weight)),
  });
}

// Map a [-1,1] rule onto [lo, hi]; returns { x, w } samples where the
// quadrature sum is Σ w * f(x) over the original interval.
export function mapRule(rule, lo, hi) {
  if (!(Number.isFinite(lo) && Number.isFinite(hi) && hi > lo)) throw new RangeError('invalid quadrature interval');
  const half = (hi - lo) / 2;
  const mid = (hi + lo) / 2;
  return rule.nodes.map((node, i) => ({ x: mid + half * node, w: half * rule.weights[i] }));
}
