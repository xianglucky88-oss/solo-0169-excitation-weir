import { blockInverseExpectation } from './block-expectation.js';

// 无条件（不以消退为条件）的期望总后裔矩阵，解 (I - M) X = I。
// 临界/超临界强连通块及其上游依赖列发散为 Infinity，其余列保持有限。
export function unconditionalProgeny(matrix) {
  return blockInverseExpectation(matrix);
}
