export function scoreLedger(size) {
  return { logTerms: Array(size).fill(0), integrated: Array(size).fill(0), counts: Array(size).fill(0), residuals: [] };
}
export function charge(ledger, area) {
  for (const [i, value] of area.entries()) ledger.integrated[i] += value;
}
