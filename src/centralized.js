// 集中式参考路径：当中心持有同一批确认记录（等价于各站段包合并后的统计）时，
// 直接用既有窗口似然重算，用于与站点接续评分、统计量路径做一致性对照。
import { initial } from './state.js';
import { history } from './history.js';
import { likelihood } from './likelihood.js';
import { logLikelihood, poolStats } from './stats-math.js';

// 用逐条记录对 [start, end) 评分；prefix 为 start 之前的全部记录（提供前史尾迹）。
// horizonStart 为整个试验的起点（空历史）。
export function centralizedScoreFromRecords(model, horizonStart, start, end, allEvents) {
  const ordered = allEvents.slice().sort((a, b) => a.at - b.at);
  const prefix = ordered.filter(e => e.at < start);
  const inside = ordered.filter(e => e.at >= start && e.at < end);
  const warm = history(model, initial(model, horizonStart), prefix, start);
  return likelihood(model, warm, inside, end).value;
}

// 用合并统计量评分（与段包路径同构）。
export function centralizedScoreFromStats(model, statsList) {
  const pooled = poolStats(model.size, statsList);
  return logLikelihood(model.base, model.alpha, pooled);
}
