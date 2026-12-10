import { offspringMatrix } from './kernel-mass.js';
import { mergedStability } from './merge.js';
export function stability(model) {
  if (model && model.kind === 'merged') return mergedStability(model);
  const mass = offspringMatrix(model);
  const columnTotals = model.base.map((_, j) => mass.reduce((sum, row) => sum + row[j], 0));
  const maximum = Math.max(...columnTotals);
  return { columnTotals, maximum, certifiedSubcritical: maximum < 1 };
}
