import { model } from './model.js';
import { channel } from './channel.js';
import { offspringMatrix } from './kernel-mass.js';
import { extinctionSolution } from './extinction.js';
import { conditionedMatrix, totalProgeny } from './conditioned.js';
import { unconditionalProgeny } from './unconditional.js';

// 一条由 trigger 通道单次触发开始、此前无历史、此后无新背景到达的连锁。
// 报告最终消退对数概率，以及以最终消退为条件、各通道累计到达期望（含最初触发）。
// 同时给出无条件期望：超临界链上的通道期望发散（Infinity），其余通道仍有限可用。
export function cascadeReport(rawModel, trigger, options = {}) {
  const m = rawModel.key ? rawModel : withModel(rawModel);
  channel(trigger, m.size);
  const q = cascadeQuantities(m, options);

  const conditionedArrivals = q.progeny.values.map(row => row[trigger]);
  const unconditionalArrivals = q.unconditional.values.map(row => row[trigger]);
  return Object.freeze({
    trigger,
    critical: q.critical,
    spectralRadius: q.radius,
    logExtinction: q.logProbability[trigger],
    extinctionProbability: q.probability[trigger],
    logProbabilityByChannel: q.logProbability.slice(),
    probabilityByChannel: q.probability.slice(),
    // 以连锁最终结束为条件的累计到达期望（含最初触发），始终有限。
    expectedArrivals: conditionedArrivals,
    // 无条件累计到达期望；超临界可达通道为 Infinity。
    unconditionalExpectedArrivals: unconditionalArrivals,
    divergent: q.unconditional.divergent[trigger].slice(),
  });
}

// 条件矩阵、无条件与条件总后裔等原始材料，供前缀更新与分站汇总复用同一套证据。
export function cascadeQuantities(rawModel, options = {}) {
  const m = rawModel.key ? rawModel : withModel(rawModel);
  const mass = offspringMatrix(m);
  const extinction = extinctionSolution(mass, options);
  const conditioned = conditionedMatrix(mass, extinction.logProbability);
  const progeny = totalProgeny(conditioned);
  const unconditional = unconditionalProgeny(mass);
  return Object.freeze({
    mass,
    logProbability: extinction.logProbability,
    probability: extinction.probability,
    conditioned,
    progeny,
    unconditional,
    spectralRadius: extinction.radius,
    critical: extinction.critical,
  });
}

function withModel(raw) {
  return model(raw.background, raw.alpha ?? raw.amplitudes, raw.beta ?? raw.decays);
}
