import { test } from 'node:test';
import assert from 'node:assert/strict';
import { model } from '../src/model.js';
import { initial } from '../src/state.js';
import { history } from '../src/history.js';
import { countMoments, expectedCount } from '../src/count-moments.js';
import { stability } from '../src/stability.js';

const poisson = model([0.8, 0.5], [[0, 0], [0, 0]], [[1, 1], [1, 1]]);
const exciting = model([0.8, 0.5], [[0.1, 0.2], [0.5, 0.1]], [[2, 1], [1, 2]]);

test('poisson moments are exact: means are rate times covered duration', () => {
  const state = initial(poisson, 0);
  const disjoint = countMoments(poisson, state, 0, [[1, 3]], [[4, 6]]);
  assert.ok(Math.abs(disjoint.expectedA - 1.6) < 1e-12);
  assert.ok(Math.abs(disjoint.expectedB - 1.6) < 1e-12);
  assert.ok(Math.abs(disjoint.covariance - 0) < 1e-12);
  assert.ok(Math.abs(disjoint.varianceA - 1.6) < 1e-12);

  const overlap = countMoments(poisson, state, 0, [[1, 4]], [[3, 6]]);
  assert.ok(Math.abs(overlap.expectedA - 2.4) < 1e-12);
  assert.ok(Math.abs(overlap.covariance - 0.8) < 1e-12); // rate * intersection length
});

test('when both sets coincide the covariance equals the variance', () => {
  const state = history(exciting, initial(exciting, 0),
    [{ at: 0.5, type: 0 }, { at: 0.8, type: 1 }, { at: 1.2, type: 1 }, { at: 1.9, type: 0 }], 3);
  const moments = countMoments(exciting, state, 0, [[3, 9]], [[3, 9]]);
  assert.ok(Math.abs(moments.covariance - moments.varianceA) < 1e-12);
  assert.ok(moments.varianceA > moments.expectedA); // clustering inflates variance
});

test('excitation makes disjoint same-channel counts positively covary across a gap', () => {
  const state = initial(exciting, 0);
  const near = countMoments(exciting, state, 0, [[1, 2]], [[3, 4]]);
  const far = countMoments(exciting, state, 0, [[1, 2]], [[8, 9]]);
  assert.ok(near.covariance > 0);
  assert.ok(far.covariance > 0);
  // Tail decay weakens the linkage as the separating gap grows.
  assert.ok(far.covariance < near.covariance);
  // The zero-kernel reference has no cross-window covariance at all.
  const p = countMoments(poisson, initial(poisson, 0), 0, [[1, 2]], [[3, 4]]);
  assert.equal(p.covariance, 0);
});

test('fragmented coverage is propagated through the gaps inside the span', () => {
  const state = initial(exciting, 0);
  const fragmented = countMoments(exciting, state, 0, [[1, 2], [2.5, 3]], [[5, 6]]);
  const continuous = countMoments(exciting, state, 0, [[1, 3]], [[5, 6]]);
  // Same total first-set duration (2) but different arrangement: the moments
  // must reflect the missing [2,2.5) collection gap rather than just length.
  assert.notEqual(fragmented.expectedA, continuous.expectedA);
  assert.ok(Number.isFinite(fragmented.covariance));
});

test('expectedCount matches the first marginal of countMoments', () => {
  const state = initial(exciting, 0);
  const value = expectedCount(exciting, state, 1, [[0, 5]]);
  const moments = countMoments(exciting, state, 1, [[0, 5]], []);
  assert.ok(Math.abs(value - moments.expectedA) < 1e-12);
});

test('reference fixture is certified subcritical', () => {
  const check = stability(exciting);
  assert.equal(check.certifiedSubcritical, true);
  assert.equal(check.maximum, 0.55);
});

test('non-subcritical parameters are flagged by the stability check', () => {
  const explosive = model([1, 1], [[2, 0], [0, 0]], [[1, 1], [1, 1]]);
  const check = stability(explosive);
  assert.equal(check.certifiedSubcritical, false);
  assert.ok(check.maximum >= 1);
});
