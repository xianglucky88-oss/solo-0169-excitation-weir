import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeIntervals, intervalDuration, clipIntervals, intersectIntervals, containsTime,
} from '../src/intervals.js';

test('normalize merges overlapping and touching half-open intervals', () => {
  assert.deepEqual(normalizeIntervals([[5, 8], [0, 2], [2, 5], [7, 9]]), [[0, 9]]);
  assert.deepEqual(normalizeIntervals([[0, 1], [3, 4]]), [[0, 1], [3, 4]]);
});

test('interval duration sums merged lengths', () => {
  assert.equal(intervalDuration([[3, 6], [7, 10], [7, 12]]), 3 + 5);
  assert.equal(intervalDuration([]), 0);
});

test('clip keeps only the intersection with a half-open window', () => {
  assert.deepEqual(clipIntervals([[0, 10]], 3, 6), [[3, 6]]);
  assert.deepEqual(clipIntervals([[0, 4], [5, 9]], 3, 7), [[3, 4], [5, 7]]);
  assert.deepEqual(clipIntervals([[0, 2]], 3, 6), []);
});

test('intersectIntervals computes pairwise overlap', () => {
  assert.deepEqual(intersectIntervals([[1, 5]], [[4, 9]]), [[4, 5]]);
  assert.deepEqual(intersectIntervals([[1, 2]], [[2, 3]]), []); // touching is not overlap
});

test('containsTime respects half-open ends', () => {
  assert.equal(containsTime([[3, 6]], 3), true);
  assert.equal(containsTime([[3, 6]], 6), false);
  assert.equal(containsTime([[3, 6]], 5.999), true);
});

test('invalid intervals are rejected', () => {
  assert.throws(() => normalizeIntervals([[9, 2]]), RangeError);
  assert.throws(() => normalizeIntervals([[Number.NaN, 2]]), RangeError);
  assert.throws(() => clipIntervals([[0, 1]], 5, 2), RangeError);
});
