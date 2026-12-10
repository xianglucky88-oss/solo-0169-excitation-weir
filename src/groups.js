// 同组通道归并的分组约束。
//
// 分组既可以是“组 -> 原通道编号”的数组（[[0,1],[2,3]]），
// 也可以是“原通道 -> 组号”的归属数组（[0,0,1,1]）。
// 只允许同一组内的通道互相合并；分组必须恰好覆盖全部原通道。
export function normalizeGroups(groups, size) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError('invalid channel count');
  if (groups && !Array.isArray(groups) && Array.isArray(groups.members) && Array.isArray(groups.of)) {
    if (groups.of.length !== size || groups.members.length !== groups.count) {
      throw new RangeError('invalid normalized grouping');
    }
    return groups;
  }
  if (!Array.isArray(groups) || groups.length === 0) {
    throw new RangeError('groups must be a non-empty array of channel lists');
  }

  const members = [];
  const of = new Array(size).fill(-1);

  const isAssignment = groups.every(entry => Number.isSafeInteger(entry));
  if (isAssignment) {
    // 归属数组的组号允许不连续（如 [0,0,2,2]），按首次出现顺序规范化为 0..k-1。
    const canonical = new Map();
    groups.forEach((rawGroup, channel) => {
      if (channel >= size) throw new RangeError('group assignment references unknown channel');
      if (!Number.isSafeInteger(rawGroup) || rawGroup < 0) {
        throw new RangeError('group id must be a non-negative safe integer');
      }
      if (!canonical.has(rawGroup)) canonical.set(rawGroup, canonical.size);
      const group = canonical.get(rawGroup);
      if (members[group] === undefined) members[group] = [];
      members[group].push(channel);
      of[channel] = group;
    });
  } else if (groups.every(entry => entry && !Array.isArray(entry) &&
      Array.isArray(entry.channels ?? entry.members ?? entry.ids))) {
    groups.forEach((raw, group) => {
      const list = (raw.channels ?? raw.members ?? raw.ids);
      if (!list.length) throw new RangeError(`group ${group} must be a non-empty channel list`);
      const seen = new Set();
      for (const channel of list) {
        if (!Number.isSafeInteger(channel) || channel < 0 || channel >= size) {
          throw new RangeError(`group ${group} references unknown channel ${channel}`);
        }
        if (seen.has(channel)) throw new RangeError(`channel ${channel} duplicated inside group ${group}`);
        if (of[channel] !== -1) throw new RangeError(`channel ${channel} belongs to multiple groups`);
        seen.add(channel);
      }
      const sorted = list.slice().sort((a, b) => a - b);
      sorted.forEach(channel => { of[channel] = group; });
      members.push(sorted);
    });
  } else {
    groups.forEach((raw, group) => {
      if (!Array.isArray(raw) || raw.length === 0) {
        throw new RangeError(`group ${group} must be a non-empty channel list`);
      }
      const list = [];
      const seen = new Set();
      for (const channel of raw) {
        if (!Number.isSafeInteger(channel) || channel < 0 || channel >= size) {
          throw new RangeError(`group ${group} references unknown channel ${channel}`);
        }
        if (seen.has(channel)) throw new RangeError(`channel ${channel} duplicated inside group ${group}`);
        if (of[channel] !== -1) throw new RangeError(`channel ${channel} belongs to multiple groups`);
        seen.add(channel);
        list.push(channel);
        of[channel] = group;
      }
      list.sort((a, b) => a - b);
      members.push(list);
    });
  }

  if (of.some(group => group === -1)) {
    throw new RangeError('groups must cover every original channel (ungrouped channel)');
  }
  if (members.length !== of.reduce((max, g) => Math.max(max, g), -1) + 1 ||
      members.some(member => !Array.isArray(member) || member.length === 0)) {
    throw new RangeError('groups must form contiguous non-empty groups');
  }
  return Object.freeze({
    count: members.length,
    members: Object.freeze(members.map(list => Object.freeze(list.slice()))),
    of: Object.freeze(of.slice()),
  });
}

function asGrouping(groups, size) {
  if (groups && Array.isArray(groups.members)) return groups;
  return normalizeGroups(groups, size);
}

// 把原通道向量按组求和，得到归并后的各组读数。
export function groupVector(values, groups) {
  const grouping = asGrouping(groups, Array.isArray(values) ? values.length : 0);
  return grouping.members.map(member => member.reduce((sum, channel) => sum + values[channel], 0));
}

// 原模型在给定状态下的各组条件强度。
export function groupedIntensity(model, state, groups) {
  const grouping = asGrouping(groups, model.size);
  const rates = state.tails.map((row, i) => row.reduce((sum, x) => sum + x, model.base[i]));
  return groupVector(rates, grouping);
}
