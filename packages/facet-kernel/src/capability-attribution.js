// ── Capability attribution + revision proposals ─────────────────────────────
//
// 验证体系驱动的自迭代闭环的内核（纯函数、零 IO、零缓存）：
//
//   1. capabilityAttribution({tasks, evidence, ledger, catalog, window})
//      把「装配快照 ↔ 真实执行结果」join 成按能力的归因指标：
//        · selectedCount / executedTaskCount / enteredExecutionRate
//        · executionCount / passCount / failCount / unknownCount / acceptancePassRate
//        · deferred 原因分布（no_match / budget / max_optional）
//        · excluded 原因分布（permission，含缺失权限名）
//        · 声明成本（catalog atom.cost）与真实 usage token 的偏差分布
//      inputs 都是宿主读出来的记录数组（work store 的 tasks / evidence / ledger
//      与 lib/capability-catalog.js 造出的 catalog），本模块不碰磁盘与数据库。
//
//   2. proposeCapabilityRevisions(attribution, {thresholds})
//      按阈值把归因结果转成对四类对象的「修订草稿」：
//        · capability-manifest  能力清单（验收多失败 / 成本长期偏离）
//        · resource             自有资源（长期 no_match 的触发词/资源描述）
//        · team-profile         智能体团队档案（长期被权限排除，需要申请权限）
//        · verification-system  验证体系本身（unknown 判定过多 → 判据可机判化）
//      草稿一律 status="draft" + requiresHumanApproval=true，绝不自动生效；
//      verification-system 的草稿额外标 requiresIndependentReview=true
//      （验证判据的修订须与被测对象分层独立复核）。

export const CAPABILITY_ATTRIBUTION_SCHEMA = "capability-attribution/1";
export const CAPABILITY_PROPOSALS_SCHEMA = "capability-proposals/1";

/** |costDeviationRatio| <= this band counts as aligned (declared cost honest). */
export const COST_DEVIATION_ALIGNED_BAND = 0.3;

export const DEFAULT_PROPOSAL_THRESHOLDS = Object.freeze({
  minExecutions: 3,
  minPassRate: 0.5,
  minDeferredNoMatch: 3,
  minCostDeviation: 0.5,
  minCostSamples: 2,
  minUnknownRate: 0.34,
  minPermissionExclusions: 3,
});

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function toMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function normalizeWindow(window) {
  if (!isPlainObject(window)) return null;
  const since = window.since == null ? null : toMs(window.since);
  const until = window.until == null ? null : toMs(window.until);
  if (window.since != null && since == null) throw new Error("window.since is not a valid instant");
  if (window.until != null && until == null) throw new Error("window.until is not a valid instant");
  if (since != null && until != null && since > until) throw new Error("window.since must not be after window.until");
  if (since == null && until == null) return null;
  return { since, until };
}

function inWindow(ts, window) {
  if (!window) return true;
  if (ts == null) return false;
  if (window.since != null && ts < window.since) return false;
  if (window.until != null && ts > window.until) return false;
  return true;
}

function realTokensFromUsage(usage) {
  if (!isPlainObject(usage)) return null;
  const tin = Number(usage.tokensIn);
  const tout = Number(usage.tokensOut);
  const hasIn = usage.tokensIn != null && Number.isFinite(tin);
  const hasOut = usage.tokensOut != null && Number.isFinite(tout);
  if (!hasIn && !hasOut) return null;
  return (hasIn ? tin : 0) + (hasOut ? tout : 0);
}

function realTokensFromLedger(row) {
  if (isPlainObject(row?.tokens)) {
    const tin = Number(row.tokens.in);
    const tout = Number(row.tokens.out);
    const hasIn = row.tokens.in != null && Number.isFinite(tin);
    const hasOut = row.tokens.out != null && Number.isFinite(tout);
    if (hasIn || hasOut) return (hasIn ? tin : 0) + (hasOut ? tout : 0);
  }
  const viaLegacy = realTokensFromUsage(row);
  return viaLegacy;
}

function normalizeOutcome(raw) {
  const s = String(raw ?? "").toLowerCase();
  if (s === "pass" || s === "committed") return "pass";
  if (s === "fail" || s === "predicate_failed") return "fail";
  return "unknown";
}

function packOfId(id) {
  const idx = typeof id === "string" ? id.indexOf(":") : -1;
  return idx > 0 ? id.slice(0, idx) : null;
}

/**
 * Join assembly snapshots (task cards) with executions (evidence / ledger) and
 * the catalog into per-capability attribution metrics.
 */
export function capabilityAttribution({ tasks = [], evidence = [], ledger = [], catalog = [], window = null } = {}) {
  const range = normalizeWindow(window);
  const atomInfo = new Map();
  const noteAtom = (id, info) => {
    if (!id) return;
    const prev = atomInfo.get(id) ?? {};
    const next = { ...prev };
    for (const [k, v] of Object.entries(info)) {
      if (v !== undefined && v !== null && next[k] === undefined) next[k] = v;
    }
    atomInfo.set(id, next);
  };
  for (const atom of Array.isArray(catalog) ? catalog : []) {
    if (!atom || typeof atom.id !== "string") continue;
    noteAtom(atom.id, {
      pack: atom.pack ?? packOfId(atom.id),
      kind: atom.kind ?? null,
      declaredCost: Number.isFinite(atom.cost) ? atom.cost : null,
      permissions: Array.isArray(atom.permissions) ? atom.permissions : [],
    });
  }

  const stats = new Map();
  const ensure = (id) => {
    if (!stats.has(id)) {
      stats.set(id, {
        id,
        selectedCount: 0,
        executionCount: 0,
        passCount: 0,
        failCount: 0,
        unknownCount: 0,
        realTokensShareSum: 0,
        realTokensSamples: 0,
        deferredNoMatchCount: 0,
        deferredBudgetCount: 0,
        deferredMaxOptionalCount: 0,
        excludedPermissionCount: 0,
        missingPermissions: new Set(),
        selectedTaskIds: new Set(),
        executedTaskIds: new Set(),
      });
    }
    return stats.get(id);
  };

  // 1) snapshots on task cards: selection, deferred/excluded reason distributions
  const deferredReasons = { no_match: 0, budget: 0, max_optional: 0, other: 0 };
  const excludedReasons = { permission: 0, other: 0 };
  let snapshotCount = 0;
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const snap = task?.card?.capabilitySet;
    if (!isPlainObject(snap) || !Array.isArray(snap.selected)) continue;
    const ts = toMs(task.updatedAt ?? task.createdAt ?? task.at ?? null);
    if (!inWindow(ts, range)) continue;
    snapshotCount += 1;
    const seenSelected = new Set();
    for (const item of snap.selected) {
      const id = typeof item === "string" ? item : item?.id;
      if (!id || seenSelected.has(id)) continue;
      seenSelected.add(id);
      noteAtom(id, {
        pack: item?.pack ?? packOfId(id),
        kind: item?.kind ?? null,
        declaredCost: Number.isFinite(item?.cost) ? item.cost : null,
      });
      const s = ensure(id);
      s.selectedCount += 1;
      if (task.id) s.selectedTaskIds.add(task.id);
    }
    for (const item of Array.isArray(snap.deferred) ? snap.deferred : []) {
      const id = item?.id;
      if (!id) continue;
      noteAtom(id, { kind: item?.kind ?? null, declaredCost: Number.isFinite(item?.cost) ? item.cost : null });
      const s = ensure(id);
      if (item.reason === "no_match") s.deferredNoMatchCount += 1;
      else if (item.reason === "budget") s.deferredBudgetCount += 1;
      else if (item.reason === "max_optional") s.deferredMaxOptionalCount += 1;
      if (Object.prototype.hasOwnProperty.call(deferredReasons, item.reason)) deferredReasons[item.reason] += 1;
      else deferredReasons.other += 1;
    }
    for (const item of Array.isArray(snap.excluded) ? snap.excluded : []) {
      const id = item?.id;
      if (!id) continue;
      noteAtom(id, { kind: item?.kind ?? null });
      const s = ensure(id);
      if (item.reason === "permission") {
        s.excludedPermissionCount += 1;
        for (const p of Array.isArray(item.missing) ? item.missing : []) s.missingPermissions.add(String(p));
        excludedReasons.permission += 1;
      } else {
        excludedReasons.other += 1;
      }
    }
  }

  // 2) executions: evidence rows carrying a capabilitySet ref are authoritative;
  //    ledger rows fill real tokens (or stand in as executions when evidence is
  //    missing for that task).
  const executions = [];
  const evidenceByTask = new Map();
  for (const row of Array.isArray(evidence) ? evidence : []) {
    const ref = row?.capabilitySet;
    if (!isPlainObject(ref) || !Array.isArray(ref.selected)) continue;
    const ts = toMs(row.at ?? null);
    if (!inWindow(ts, range)) continue;
    const selected = [...new Set(ref.selected.map(String))];
    const exec = {
      source: "evidence",
      taskId: row.taskId ?? null,
      at: ts,
      digest: ref.digest ?? null,
      role: ref.role ?? null,
      selected,
      outcome: normalizeOutcome(row.verdict?.outcome),
      realTokens: realTokensFromUsage(row.evidence?.usage),
    };
    executions.push(exec);
    if (exec.taskId) {
      if (!evidenceByTask.has(exec.taskId)) evidenceByTask.set(exec.taskId, []);
      evidenceByTask.get(exec.taskId).push(exec);
    }
  }
  for (const row of Array.isArray(ledger) ? ledger : []) {
    const ref = row?.capabilitySet;
    if (!isPlainObject(ref) || !Array.isArray(ref.selected)) continue;
    const ts = toMs(row.ts ?? row.windowEnd ?? row.endedAt ?? null);
    if (!inWindow(ts, range)) continue;
    const tokens = realTokensFromLedger(row);
    const taskId = row.taskId ?? row.task ?? null;
    const ledgerSelected = [...new Set(ref.selected.map(String))];
    const candidates = (taskId && evidenceByTask.get(taskId)) || [];
    const match = candidates.find(
      (e) => e.realTokens == null && (e.digest ?? null) === (ref.digest ?? null) && e.selected.join(",") === ledgerSelected.join(","),
    );
    if (match) {
      if (tokens != null) match.realTokens = tokens;
      continue;
    }
    if (taskId && candidates.some((e) => (e.digest ?? null) === (ref.digest ?? null))) {
      // same task+digest already represented by an evidence execution → duplicate, not a new execution
      continue;
    }
    executions.push({
      source: "ledger",
      taskId,
      at: ts,
      digest: ref.digest ?? null,
      role: ref.role ?? null,
      selected: ledgerSelected,
      outcome: normalizeOutcome(row.outcome),
      realTokens: tokens,
    });
  }

  // 3) aggregate executions per capability
  const totals = { snapshots: snapshotCount, executions: executions.length, evidenceExecutions: 0, ledgerExecutions: 0, pass: 0, fail: 0, unknown: 0 };
  for (const exec of executions) {
    totals[exec.outcome] += 1;
    if (exec.source === "evidence") totals.evidenceExecutions += 1;
    else totals.ledgerExecutions += 1;
    const selected = exec.selected.filter(Boolean);
    const share = exec.realTokens != null && selected.length > 0 ? exec.realTokens / selected.length : null;
    for (const id of selected) {
      const s = ensure(id);
      s.executionCount += 1;
      if (exec.outcome === "pass") s.passCount += 1;
      else if (exec.outcome === "fail") s.failCount += 1;
      else s.unknownCount += 1;
      if (exec.taskId) s.executedTaskIds.add(exec.taskId);
      if (share != null) {
        s.realTokensShareSum += share;
        s.realTokensSamples += 1;
      }
    }
  }

  // 4) per-capability rows + cost deviation buckets
  const costDeviation = { overestimated: 0, aligned: 0, underestimated: 0, unknown: 0 };
  const capabilities = [...stats.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((s) => {
      const info = atomInfo.get(s.id) ?? {};
      const declaredCost = Number.isFinite(info.declaredCost) ? info.declaredCost : null;
      const avgRealTokens = s.realTokensSamples > 0 ? Math.round(s.realTokensShareSum / s.realTokensSamples) : null;
      const costDeviationRatio =
        declaredCost != null && declaredCost > 0 && avgRealTokens != null ? Number(((avgRealTokens - declaredCost) / declaredCost).toFixed(4)) : null;
      if (costDeviationRatio == null) costDeviation.unknown += 1;
      else if (costDeviationRatio < -COST_DEVIATION_ALIGNED_BAND) costDeviation.overestimated += 1;
      else if (costDeviationRatio > COST_DEVIATION_ALIGNED_BAND) costDeviation.underestimated += 1;
      else costDeviation.aligned += 1;
      return {
        id: s.id,
        pack: info.pack ?? packOfId(s.id),
        kind: info.kind ?? null,
        declaredCost,
        selectedCount: s.selectedCount,
        executedTaskCount: s.executedTaskIds.size,
        enteredExecutionRate: s.selectedCount > 0 ? Number((s.executedTaskIds.size / s.selectedCount).toFixed(4)) : null,
        executionCount: s.executionCount,
        passCount: s.passCount,
        failCount: s.failCount,
        unknownCount: s.unknownCount,
        acceptancePassRate: s.executionCount > 0 ? Number((s.passCount / s.executionCount).toFixed(4)) : null,
        realTokensSamples: s.realTokensSamples,
        avgRealTokens,
        costDeviationRatio,
        deferredNoMatchCount: s.deferredNoMatchCount,
        deferredBudgetCount: s.deferredBudgetCount,
        deferredMaxOptionalCount: s.deferredMaxOptionalCount,
        excludedPermissionCount: s.excludedPermissionCount,
        missingPermissions: [...s.missingPermissions].sort(),
      };
    });

  return {
    schema: CAPABILITY_ATTRIBUTION_SCHEMA,
    window: range ?? null,
    totals: { ...totals, capabilities: capabilities.length, catalogAtoms: atomInfo.size },
    capabilities,
    deferredReasons,
    excludedReasons,
    costDeviation,
    note: "realTokens: 单次执行的 usage token（tokensIn+tokensOut）按本次 selected 能力数均摊；declaredCost 来自 catalog 的成本估值，二者偏差仅作修订提示，不自动改配置。",
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Turn attribution metrics into human-approval revision drafts for the four
 * object kinds (capability-manifest / resource / team-profile /
 * verification-system). Pure: no file writes, no automatic application.
 */
export function proposeCapabilityRevisions(attribution, { thresholds = {}, generatedAt = null } = {}) {
  if (!isPlainObject(attribution) || !Array.isArray(attribution.capabilities)) {
    throw Object.assign(new Error("attribution must be a capability-attribution/1 result"), { code: "INVALID_ATTRIBUTION" });
  }
  const t = { ...DEFAULT_PROPOSAL_THRESHOLDS, ...(isPlainObject(thresholds) ? thresholds : {}) };
  const proposals = [];
  const push = (p) => {
    proposals.push({
      id: `prop:${p.target}:${p.capabilityId ?? "global"}:${p.action}`,
      target: p.target,
      action: p.action,
      capabilityId: p.capabilityId ?? null,
      title: p.title,
      reason: p.reason,
      evidence: p.evidence,
      proposedChange: p.proposedChange,
      status: "draft",
      requiresHumanApproval: true,
      requiresIndependentReview: p.requiresIndependentReview === true,
      ...(generatedAt != null ? { generatedAt } : {}),
    });
  };

  for (const cap of attribution.capabilities) {
    // (a) capability-manifest: selected repeatedly but acceptance keeps failing
    if (cap.executionCount >= t.minExecutions && cap.acceptancePassRate != null && cap.acceptancePassRate < t.minPassRate) {
      push({
        target: "capability-manifest",
        action: "revise-capability",
        capabilityId: cap.id,
        title: `能力 ${cap.id} 连续被选但验收通过率偏低`,
        reason: `${cap.executionCount} 次执行中通过 ${cap.passCount} 次（通过率 ${cap.acceptancePassRate} < ${t.minPassRate}），该能力被装配却未能带来通过结果。`,
        evidence: {
          executionCount: cap.executionCount,
          passCount: cap.passCount,
          failCount: cap.failCount,
          unknownCount: cap.unknownCount,
          acceptancePassRate: cap.acceptancePassRate,
        },
        proposedChange: `复核并修订 ${cap.id} 的 triggers/summary/requires 或为它补可机判决言；连续仍不达标则降级或从能力清单移除声明`,
      });
    }
    // (b) capability-manifest: declared cost far from real token usage
    if (
      cap.executionCount >= t.minCostSamples &&
      cap.costDeviationRatio != null &&
      Math.abs(cap.costDeviationRatio) > t.minCostDeviation
    ) {
      const direction = cap.costDeviationRatio > 0 ? "低估" : "高估";
      push({
        target: "capability-manifest",
        action: "recalibrate-cost",
        capabilityId: cap.id,
        title: `能力 ${cap.id} 的声明成本长期${direction}`,
        reason: `声明 cost=${cap.declaredCost}，${cap.realTokensSamples} 次执行实测均摊 ${cap.avgRealTokens} tokens（偏差 ${cap.costDeviationRatio}，阈值 ±${t.minCostDeviation}）。`,
        evidence: {
          executionCount: cap.executionCount,
          declaredCost: cap.declaredCost,
          avgRealTokens: cap.avgRealTokens,
          realTokensSamples: cap.realTokensSamples,
          costDeviationRatio: cap.costDeviationRatio,
          suggestedCost: cap.avgRealTokens,
        },
        proposedChange: `把 ${cap.id} 的声明 cost 从 ${cap.declaredCost} 调整为约 ${cap.avgRealTokens}（按实测均摊，修订后重算目录摘要）`,
      });
    }
    // (c) resource: triggers never match any goal while snapshots keep noting it
    if (cap.deferredNoMatchCount >= t.minDeferredNoMatch && cap.selectedCount === 0) {
      push({
        target: "resource",
        action: "rewrite-triggers",
        capabilityId: cap.id,
        title: `能力 ${cap.id} 长期 no_match，从未被选中`,
        reason: `${cap.deferredNoMatchCount} 次装配把它记为 no_match 且 selectedCount=0：触发词/摘要或资源描述与真实目标用语脱节。`,
        evidence: { deferredNoMatchCount: cap.deferredNoMatchCount, selectedCount: cap.selectedCount },
        proposedChange: `复核 ${cap.id} 的 triggers/summary 与对应资源（SKILL.md/工具描述）是否覆盖真实目标用语；必要时改写资源说明`,
      });
    }
    // (d) team-profile: repeatedly excluded because permissions were not granted
    if (cap.excludedPermissionCount >= t.minPermissionExclusions) {
      const missing = cap.missingPermissions.length > 0 ? cap.missingPermissions : ["(未记录权限名)"];
      push({
        target: "team-profile",
        action: "request-permission",
        capabilityId: cap.id,
        title: `能力 ${cap.id} 多次因权限被排除`,
        reason: `${cap.excludedPermissionCount} 次装配中该能力因缺少权限 ${missing.join(", ")} 被 excluded(reason=permission)。`,
        evidence: { excludedPermissionCount: cap.excludedPermissionCount, missingPermissions: cap.missingPermissions },
        proposedChange: `在团队/岗位能力需求档案中为 ${cap.id} 申请权限 ${missing.join(", ")}（由 RBAC 裁决批准，批准后下一次装配生效）`,
      });
    }
  }

  // (e) verification-system: too many executions settle "unknown"
  const totals = isPlainObject(attribution.totals) ? attribution.totals : {};
  const totalExec = Number(totals.executions ?? 0);
  const unknownExec = Number(totals.unknown ?? 0);
  if (totalExec >= 1 && unknownExec > 0 && unknownExec / totalExec >= t.minUnknownRate) {
    const rate = round2(unknownExec / totalExec);
    push({
      target: "verification-system",
      action: "calibrate-acceptance",
      capabilityId: null,
      title: "验收判定 unknown 占比偏高",
      reason: `${totalExec} 次结算中 ${unknownExec} 次 verdict=unknown（${rate} ≥ ${t.minUnknownRate}）：验收断言不可机判或缺少 judge，结果无法归因到能力。`,
      evidence: { unknownExecutions: unknownExec, totalExecutions: totalExec, unknownRate: rate },
      proposedChange: "为相关卡片补可机判断言（command-succeeds / exit-code / file-contains）或提供 judge；验证判据的修订须与被测对象分层独立复核后由人批准",
      requiresIndependentReview: true,
    });
  }

  proposals.sort((a, b) => a.target.localeCompare(b.target) || String(a.capabilityId ?? "").localeCompare(String(b.capabilityId ?? "")) || a.action.localeCompare(b.action));
  return {
    schema: CAPABILITY_PROPOSALS_SCHEMA,
    attributionSchema: attribution.schema ?? null,
    thresholds: t,
    count: proposals.length,
    proposals,
  };
}