import { normalizeIntervals } from './intervals.js';

function canonicalCoverage(intervals) {
  return normalizeIntervals(intervals).map(([start, end]) => `${start}:${end}`).join('|');
}

function normalizeReceipt(raw) {
  if (!raw || typeof raw !== 'object') throw new RangeError('invalid collection receipt');
  const status = raw.status ?? 'confirmed';
  if (status !== 'confirmed' && status !== 'provisional' && status !== 'pending') {
    throw new RangeError('invalid receipt status');
  }
  const segments = raw.segments ?? raw.ranges ?? raw.intervals ?? [];
  const alternatives = raw.alternatives ?? raw.coverages ?? raw.candidates ?? null;
  return {
    id: raw.id ?? null,
    stationId: raw.stationId ?? null,
    status: status === 'pending' ? 'provisional' : status,
    replaces: raw.replaces ?? raw.supersedes ?? null,
    confirmed: status === 'confirmed',
    segments: normalizeIntervals(segments),
    alternatives: Array.isArray(alternatives)
      ? alternatives.map(variant => normalizeIntervals(variant))
      : null,
  };
}

// Apply confirmation receipts: a confirmed receipt carrying `replaces` removes
// the provisional receipt with that id. Returns fresh normalized receipts and
// never mutates the caller's batch.
export function resolveReceipts(receipts) {
  if (!Array.isArray(receipts)) throw new RangeError('invalid receipt batch');
  const normalized = receipts.map(normalizeReceipt);
  const replacedIds = new Set(
    normalized.filter(r => r.replaces).map(r => r.replaces),
  );
  const resolved = normalized.filter(r => !(r.id !== null && replacedIds.has(r.id) && !r.replaces));
  return resolved.map(r => ({ ...r, segments: r.segments.map(segment => [...segment]),
    alternatives: r.alternatives ? r.alternatives.map(variant => variant.map(segment => [...segment])) : null }));
}

function receiptVariants(receipt) {
  // A confirmed receipt pins its final valid segments; provisional receipts may
  // temporarily support several candidate coverages.
  if (receipt.confirmed) return [receipt.segments];
  if (receipt.alternatives && receipt.alternatives.length > 0) return receipt.alternatives;
  return [receipt.segments];
}

function cartesian(variantLists) {
  let combinations = [[]];
  for (const variants of variantLists) {
    const next = [];
    for (const chosen of combinations) {
      for (const variant of variants) next.push([...chosen, variant]);
    }
    combinations = next;
  }
  return combinations;
}

// Enumerate every distinct global coverage supported by the receipt batch.
// Coverage is the union of all stations' segments: overlapping collection on
// the same timeline is merged, and station grouping does not matter.
export function coverageHypotheses(receipts) {
  const resolved = resolveReceipts(receipts);
  const variantLists = resolved.map(receiptVariants);
  const combinations = cartesian(variantLists);
  const seen = new Set();
  const hypotheses = [];
  combinations.forEach((choice, index) => {
    const pieces = choice.flat();
    const coverage = normalizeIntervals(pieces);
    const key = canonicalCoverage(coverage);
    if (seen.has(key)) return;
    seen.add(key);
    hypotheses.push({
      id: `coverage-${hypotheses.length + 1}`,
      index: hypotheses.length,
      coverage,
      key,
      choice: choice.map(variant => canonicalCoverage(variant)),
    });
  });
  if (hypotheses.length === 0) {
    hypotheses.push({ id: 'coverage-1', index: 0, coverage: [], key: '', choice: [] });
  }
  return { receipts: resolved, hypotheses };
}
