// 上线复核：比对原系统与接管端的到达回执、窗口读数。
//
// 偏差来源被分解为三类信号：
//   1. 交接起点/首条新到达前的分组强度不一致 -> 交接前历史的影响；
//   2. 同一到达的响应跳变（response/jump）不一致 -> 新到达的响应；
//   3. 两者都被直接观测到不一致 -> 两处都有。
// 若只看到总体偏差而回执字段不足以把两类来源分开，结论保留 pending（待确认）。

export const REVIEW_VERDICTS = Object.freeze({
  consistent: '一致',
  history: '交接前历史的影响',
  response: '新到达的响应',
  both: '交接前历史与新到达响应两处都有',
  pending: '待确认',
});

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function vectorMaxDelta(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return null;
  let worst = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (!finite(a[i]) || !finite(b[i])) return null;
    worst = Math.max(worst, Math.abs(a[i] - b[i]));
  }
  return worst;
}

function closeVector(a, b, relativeTolerance) {
  const delta = vectorMaxDelta(a, b);
  if (delta === null) return null;
  let scale = 1;
  for (const x of a) scale = Math.max(scale, Math.abs(x));
  for (const x of b) scale = Math.max(scale, Math.abs(x));
  return delta <= relativeTolerance * scale + 1e-12;
}

function readingVectors(reading) {
  if (!reading || typeof reading !== 'object') return {};
  return {
    intensity: reading.intensity ?? reading.groups ?? reading.groupIntensity ?? reading.rates ?? null,
    compensator: reading.compensator ?? reading.exposure ?? reading.integrated ?? null,
  };
}

function receiptBefore(receipt) {
  return receipt?.intensity ?? receipt?.groups ?? receipt?.beforeGroups ?? receipt?.rates ?? null;
}

function receiptResponse(receipt) {
  const direct = receipt?.response ?? receipt?.jumpGroups ?? receipt?.jump ?? receipt?.added ?? null;
  if (Array.isArray(direct)) return direct;
  const before = receiptBefore(receipt);
  const after = receipt?.afterGroups ?? receipt?.after ?? receipt?.postIntensity ?? null;
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    return after.map((x, i) => x - before[i]);
  }
  return null;
}

// 按时间对齐两侧回执（同一物理到达时间相同；允许微小时间容差）。
export function alignReceipts(originalReceipts, takeoverReceipts, timeTolerance = 1e-9) {
  const left = (originalReceipts ?? []).slice().sort((a, b) => a.at - b.at);
  const right = (takeoverReceipts ?? []).slice().sort((a, b) => a.at - b.at);
  const used = new Set();
  const pairs = [];
  for (const a of left) {
    let bestIndex = -1;
    let bestDistance = Infinity;
    right.forEach((b, index) => {
      if (used.has(index)) return;
      const distance = Math.abs(a.at - b.at);
      const tolerance = timeTolerance * Math.max(1, Math.abs(a.at), Math.abs(b.at));
      if (distance <= tolerance && distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });
    if (bestIndex >= 0) {
      used.add(bestIndex);
      pairs.push({ original: a, takeover: right[bestIndex], at: (a.at + right[bestIndex].at) / 2 });
    } else {
      pairs.push({ original: a, takeover: null, at: a.at, unmatched: 'takeover-missing' });
    }
  }
  right.forEach((b, index) => {
    if (!used.has(index)) pairs.push({ original: null, takeover: b, at: b.at, unmatched: 'original-missing' });
  });
  pairs.sort((a, b) => a.at - b.at);
  return pairs;
}

function findWindow(windows, at) {
  if (!Array.isArray(windows)) return null;
  const exact = windows.find(w => w && (w.to === at || w.at === at));
  if (exact) return exact;
  return windows.find(w => w && finite(w.to) && Math.abs(w.to - at) <= 1e-9 * Math.max(1, Math.abs(at)));
}

export function reconcileReview(input = {}) {
  const {
    handover,
    original = {},
    takeover = {},
    tolerance = 1e-9,
    timeTolerance = 1e-9,
  } = input;

  const checks = [];
  const findings = [];
  const pendingReasons = [];
  const warnings = [];

  const addCheck = check => checks.push(check);
  const addFinding = finding => findings.push(finding);

  // --- 信号 1：交接起点的分组强度窗口读数 ---
  const hoOriginal = findWindow(original.windows, handover);
  const hoTakeover = findWindow(takeover.windows, handover);
  let baselineVerdict = null; // true 一致 / false 不一致 / null 无证据
  if (hoOriginal && hoTakeover) {
    const { intensity: a } = readingVectors(hoOriginal);
    const { intensity: b } = readingVectors(hoTakeover);
    const ok = closeVector(a, b, tolerance);
    if (ok === null) {
      pendingReasons.push('交接窗口读数缺少可比较的分组强度向量');
    } else {
      baselineVerdict = ok;
      const delta = vectorMaxDelta(a, b);
      addCheck({ kind: 'handover-intensity', at: handover, ok, delta });
      if (!ok) addFinding({ code: 'handover-intensity-mismatch', at: handover, delta });
    }
  } else {
    pendingReasons.push('缺少交接时刻双方的窗口读数');
  }

  // --- 对齐到达回执 ---
  const pairs = alignReceipts(original.receipts, takeover.receipts, timeTolerance);
  const aligned = pairs.filter(p => !p.unmatched);
  const unmatched = pairs.filter(p => p.unmatched);
  if (unmatched.length) {
    pendingReasons.push(`有 ${unmatched.length} 条到达回执无法按时间对齐`);
    unmatched.forEach(p => addFinding({ code: 'receipt-unmatched', at: p.at, side: p.unmatched }));
  }
  if ((original.receipts?.length ?? 0) !== (takeover.receipts?.length ?? 0)) {
    warnings.push('两侧回执条数不同');
  }

  // --- 信号 1b：第一条新到达前的分组强度（此时尚无新响应，只含交接前历史） ---
  let firstBeforeVerdict = null;
  const firstPair = aligned[0];
  if (firstPair) {
    const a = receiptBefore(firstPair.original);
    const b = receiptBefore(firstPair.takeover);
    const ok = closeVector(a, b, tolerance);
    if (ok === null) {
      pendingReasons.push('首条新到达回执缺少双方分组强度');
    } else {
      firstBeforeVerdict = ok;
      const delta = vectorMaxDelta(a, b);
      addCheck({ kind: 'first-arrival-before-intensity', at: firstPair.at, ok, delta });
      if (!ok) addFinding({ code: 'first-before-intensity-mismatch', at: firstPair.at, delta });
    }
  }

  const historyMismatch = findings.some(f =>
    f.code === 'handover-intensity-mismatch' || f.code === 'first-before-intensity-mismatch');
  const historyBaselineVerified = baselineVerdict === true || firstBeforeVerdict === true;

  // --- 信号 2：每条到达的响应跳变 ---
  let responseComparable = 0;
  let responseMatched = 0;
  let responseMismatch = false;
  for (const pair of aligned) {
    const a = receiptResponse(pair.original);
    const b = receiptResponse(pair.takeover);
    if (a === null || b === null) continue;
    responseComparable += 1;
    const ok = closeVector(a, b, tolerance);
    if (ok === null) {
      pendingReasons.push(`到达 ${pair.at} 的响应向量不可比`);
      continue;
    }
    const delta = vectorMaxDelta(a, b);
    addCheck({ kind: 'arrival-response', at: pair.at, ok, delta });
    if (ok) responseMatched += 1;
    else {
      responseMismatch = true;
      addFinding({ code: 'arrival-response-mismatch', at: pair.at, delta });
    }
  }
  const responseCoverage = aligned.length === 0 ? 0 : responseComparable / aligned.length;
  if (aligned.length > 0 && responseComparable === 0) {
    pendingReasons.push('回执未携带可比较的到达响应（jump/after-before）字段');
  } else if (responseComparable < aligned.length) {
    pendingReasons.push(`仅 ${responseComparable}/${aligned.length} 条回执含可比较响应`);
  }
  const responseFullyChecked = aligned.length > 0 && responseComparable === aligned.length && responseMismatch === false;

  // --- 窗口读数（暴露/静默）整体比对 ---
  const windowPairs = [];
  for (const wo of original.windows ?? []) {
    const wt = (takeover.windows ?? []).find(w => w && w.from === wo.from && w.to === wo.to);
    if (!wt) continue;
    windowPairs.push([wo, wt]);
    for (const key of ['compensator', 'intensity']) {
      const va = readingVectors(wo)[key];
      const vb = readingVectors(wt)[key];
      const ok = closeVector(va, vb, tolerance);
      if (ok === false) {
        addFinding({ code: `window-${key}-mismatch`, from: wo.from, to: wo.to, delta: vectorMaxDelta(va, vb) });
      }
    }
    if (finite(wo.quiet) && finite(wt.quiet)) {
      const ok = Math.abs(wo.quiet - wt.quiet) <= tolerance * Math.max(1, wo.quiet, wt.quiet) + 1e-12;
      addCheck({ kind: 'window-quiet', from: wo.from, to: wo.to, ok });
      if (!ok) addFinding({ code: 'window-quiet-mismatch', from: wo.from, to: wo.to });
    }
  }
  const windowMismatch = findings.some(f => f.code.startsWith('window-'));

  // --- 裁决 ---
  let verdict;
  if (findings.length === 0) {
    verdict = 'consistent';
  } else if (historyMismatch && responseMismatch) {
    verdict = 'both';
  } else if (historyMismatch && !responseMismatch) {
    if (responseFullyChecked) verdict = 'history';
    else verdict = 'pending';
  } else if (responseMismatch && !historyMismatch) {
    if (historyBaselineVerified) verdict = 'response';
    else verdict = 'pending';
  } else {
    // 只有窗口级偏差或回执不对齐，无法定位来源。
    verdict = 'pending';
  }

  // 证据不足但已有倾向性信号时，保留待确认并给出怀疑方向。
  const suspected = [];
  if (historyMismatch) suspected.push('history');
  if (responseMismatch) suspected.push('response');
  if (verdict === 'pending' && suspected.length === 0 && (windowMismatch || unmatched.length)) {
    if (windowMismatch) pendingReasons.push('窗口读数存在偏差但缺少逐条回执响应证据');
    if (unmatched.length) pendingReasons.push('回执未完整对齐，无法按到达归因');
  }

  const summary = {
    consistent: '双方回执与窗口读数一致，未发现交接或响应偏差',
    history: '偏差可归因于交接前历史迁移：起点强度/首条到达前强度不一致，而新到达响应一致',
    response: '偏差可归因于新到达的响应：交接基线一致，到达响应跳变不一致',
    both: '交接前历史影响与新到达响应均检测到不一致',
    pending: '现有回执/窗口读数不足以区分偏差来源，保留待确认',
  }[verdict];

  return Object.freeze({
    verdict,
    verdictLabel: REVIEW_VERDICTS[verdict],
    summary,
    tolerance,
    handover,
    alignedReceipts: aligned.length,
    unmatchedReceipts: unmatched.length,
    responseCoverage,
    suspected: Object.freeze(suspected),
    checks: Object.freeze(checks.map(c => Object.freeze(c))),
    findings: Object.freeze(findings.map(f => Object.freeze(f))),
    pendingReasons: Object.freeze(pendingReasons),
    warnings: Object.freeze(warnings),
  });
}

export const reconcile = reconcileReview;
export const reviewReceipts = reconcileReview;
