export function offspringMatrix(model) {
  return model.alpha.map((row, i) => row.map((x, j) => x / model.beta[i][j]));
}
