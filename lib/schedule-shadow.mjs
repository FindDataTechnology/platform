// lib/schedule-shadow.js —— tide-coordinator-scheduling 1.1 影子排期纯函数。
//
// 病（proposal）：排期是 rankDispatchable 的纯机械排序，协调岗没有可比较的产物。
// 这里只做两件无 IO 的判定（接线、事件写入归 1.2 的 drive）：
//   - compareSchedule：机械 launch 顺序 vs 协调岗计划，归出 一致 / 缺批(missing) /
//     多批(extra) / 顺序不同(order) 四类，给出可回放的分歧清单与一致率。
//   - validatePlan：计划 schema 守卫——批次只能引用真实候选 changeId，且拒收
//     含「立案 / 新 change」字段的计划（proposer 边界，见 proposal.md）。
//
// 一致率口径：分母是机械项与计划项的并集，故多出来的计划项与缺失的机械项都会
// 拉低一致率——计划为空时一致率必为 0（spec 负例），不会静默通过。

/** 计划里出现即拒收的 proposer 边界字段（立案 / 新 change 语义）。 */
const PROPOSER_FIELDS = ["newChanges", "newChange", "createChange", "newProposal"];

/** 计划的 launch 顺序 = 各批 changes 依批序摊平。 */
export function launchOrderOf(proposed) {
  const batches = Array.isArray(proposed?.batches) ? proposed.batches : [];
  const out = [];
  for (const b of batches) {
    for (const id of Array.isArray(b?.changes) ? b.changes : []) {
      if (typeof id === "string" && id.trim()) out.push(id);
    }
  }
  return out;
}

export function compareSchedule({ mechanical, proposed } = {}) {
  const mech = Array.isArray(mechanical) ? mechanical : [];
  const plan = launchOrderOf(proposed);
  const mechIndex = new Map(mech.map((id, i) => [id, i]));
  const planIndex = new Map(plan.map((id, i) => [id, i]));
  const union = [...new Set([...mech, ...plan])];

  const disagree = [];
  let agree = 0;
  for (const id of union) {
    const m = mechIndex.get(id);
    const p = planIndex.get(id);
    if (m === undefined) disagree.push({ changeId: id, kind: "extra", planIndex: p });
    else if (p === undefined) disagree.push({ changeId: id, kind: "missing", mechanicalIndex: m });
    else if (m !== p) disagree.push({ changeId: id, kind: "order", mechanicalIndex: m, planIndex: p });
    else agree += 1;
  }

  return { agree, disagree, agreementRate: union.length === 0 ? 1 : agree / union.length };
}

export function validatePlan(plan, { candidateChangeIds } = {}) {
  const errors = [];
  const candidates = new Set(Array.isArray(candidateChangeIds) ? candidateChangeIds : []);

  if (!plan || typeof plan !== "object") return { ok: false, errors: ["plan is not an object"] };
  for (const f of PROPOSER_FIELDS) {
    if (f in plan) errors.push(`plan carries proposer field '${f}' (立案/新 change 不在协调岗边界内)`);
  }
  if (!Array.isArray(plan.batches) || plan.batches.length === 0) {
    errors.push("plan.batches must be a non-empty array");
    return { ok: false, errors };
  }

  const seen = new Set();
  plan.batches.forEach((b, bi) => {
    for (const f of PROPOSER_FIELDS) {
      if (b && typeof b === "object" && f in b) {
        errors.push(`batches[${bi}] carries proposer field '${f}' (立案/新 change 不在协调岗边界内)`);
      }
    }
    const changes = Array.isArray(b?.changes) ? b.changes : [];
    if (changes.length === 0) errors.push(`batches[${bi}].changes must be a non-empty array`);
    for (const id of changes) {
      if (!candidates.has(id)) errors.push(`batches[${bi}] references non-candidate change '${id}'`);
      if (seen.has(id)) errors.push(`change '${id}' appears in more than one batch`);
      seen.add(id);
    }
  });

  return { ok: errors.length === 0, errors };
}
