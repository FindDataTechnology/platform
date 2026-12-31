// ── 岗位记忆机制运行期（team-builder us-tb-member-memory-choice）────────────
//
// 一轮里成员的记忆召回 + 显式读写访问裁决：
//   · 召回：只保留岗位声明 read.scope 覆盖的分区（专属区 / pack 共享 / 全库），
//     兄弟成员的专属区页面永不进入结果。
//   · 显式访问：读/写兄弟成员的专属区一律拒绝，并在 fleet_memory_decisions
//     追加一条决策记录（可回查）。
//
// db 只需要 appendMemoryDecision（真实运行域传 fleets-db，纯测试可注入内存
// 记录器）。记忆页面来源由调用方注入（pages 或 loadPages），这样单测/路由
// 不依赖在线 fd-memory 也能走真实 DB 路径。

import {
  evaluateMemberMemoryAccess,
  filterMemberMemoryPages,
  memberMemoryNamespaces,
  memoryDecisionRecord,
  resolveMemberMemoryMechanism,
} from "../lib/team-memory.js";

export function memberMemoryView({ fleet, member }) {
  const mechanism = resolveMemberMemoryMechanism(member?.memory ?? null);
  return {
    declared: member?.memory ?? null,
    effective: {
      legacy: mechanism.legacy,
      invalid: mechanism.invalid,
      error: mechanism.error ?? null,
      storeHome: mechanism.storeHome,
      readScope: mechanism.readScope,
      writeAuthority: mechanism.writeAuthority,
      budget: mechanism.budget ?? null,
      guidance: mechanism.guidance ?? null,
    },
    namespaces: member && fleet
      ? memberMemoryNamespaces({ fleetId: fleet.id, memberId: member.id, ownerEmail: fleet.ownerEmail })
      : null,
  };
}

export function evaluateAndRecordMemberMemoryAccess({
  db,
  fleet,
  member,
  action,
  targetNamespace,
  now = Date.now,
} = {}) {
  const evaluated = evaluateMemberMemoryAccess({
    memory: member?.memory ?? null,
    action,
    targetNamespace,
    fleetId: fleet.id,
    memberId: member.id,
    ownerEmail: fleet.ownerEmail ?? null,
  });
  const mechanism = resolveMemberMemoryMechanism(member?.memory ?? null);
  const record = memoryDecisionRecord({
    fleetId: fleet.id,
    memberId: member.id,
    action,
    targetNamespace,
    allowed: evaluated.allowed,
    reason: evaluated.reason,
    layer: evaluated.layer,
    mechanism: {
      legacy: mechanism.legacy,
      invalid: mechanism.invalid,
      storeHome: mechanism.storeHome,
      readScope: mechanism.readScope,
      writeAuthority: mechanism.writeAuthority,
    },
    at: now(),
  });
  const saved = typeof db?.appendMemoryDecision === "function"
    ? db.appendMemoryDecision({ fleetId: fleet.id, memberId: member.id, record })
    : { ...record, id: null };
  return { ...evaluated, decision: saved };
}

/**
 * 实化后的成员触发一轮：召回（声明的读范围）+ 可选显式读写请求。
 *
 * @param {object} input
 * @param {object|null} input.db
 * @param {object} input.fleet
 * @param {object} input.member
 * @param {object[]|null} [input.pages]     全部可见页面（由调用方/上游提供）
 * @param {function} [input.loadPages]      async ({namespaces, mechanism, scope, query}) => pages
 * @param {{action?:string, namespace?:string, targetNamespace?:string}[]} [input.requests]
 * @param {string} [input.query]
 * @param {function} [input.now]
 */
export async function runMemberMemoryTurn({
  db = null,
  fleet,
  member,
  pages = null,
  loadPages = null,
  requests = [],
  query = "",
  now = Date.now,
} = {}) {
  const mechanism = resolveMemberMemoryMechanism(member?.memory ?? null);
  const namespaces = memberMemoryNamespaces({
    fleetId: fleet.id,
    memberId: member.id,
    ownerEmail: fleet.ownerEmail ?? null,
  });
  let allPages = pages;
  if (!Array.isArray(allPages) && typeof loadPages === "function") {
    allPages = await loadPages({
      namespaces,
      mechanism,
      scope: mechanism.readScope,
      query,
    });
  }
  const recall = filterMemberMemoryPages(Array.isArray(allPages) ? allPages : [], {
    memory: member?.memory ?? null,
    fleetId: fleet.id,
    memberId: member.id,
    ownerEmail: fleet.ownerEmail ?? null,
  });
  const accesses = [];
  for (const request of Array.isArray(requests) ? requests : []) {
    const result = evaluateAndRecordMemberMemoryAccess({
      db,
      fleet,
      member,
      action: request?.action ?? "read",
      targetNamespace: request?.targetNamespace ?? request?.namespace ?? null,
      now,
    });
    accesses.push(result);
  }
  return {
    mechanism: {
      legacy: mechanism.legacy,
      invalid: mechanism.invalid,
      error: mechanism.error ?? null,
      storeHome: mechanism.storeHome,
      readScope: mechanism.readScope,
      writeAuthority: mechanism.writeAuthority,
      guidance: mechanism.guidance ?? null,
    },
    namespaces,
    recall,
    accesses,
  };
}