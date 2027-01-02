// ── 挂载期驻留规划（ability-residency-plan/1）────────────────────────────────
//
// 客户在挂载里只写「要哪个能力」，不该关心它跑在本地还是云端。这一层就是那句话的实现：
// 同一个 binding 清单，落成 `local` / `cloud` / `blocked` 三态，并说明**为什么**。
//
// 规则（确定性、无 I/O）：
//   1. 本地装得下 → `local`（本机优先：延迟与离线都不吃亏）
//   2. 本地没有、云端目录里有且需要登录 → `cloud`，并标 `requires: "login"`
//   3. 云端目录里是匿名可用（`auth: none`）→ `cloud`，`requires: null`
//   4. 两边都没有 → `blocked`，带 code（`ability_not_available` / `ability_not_granted`）
//
// 不做的事：不在这里猜价格、不在这里决定配额（那是计量与账务的事）。这里只回答
// "这次挂载，每个能力从哪儿跑、卡在哪一环"。

export const ABILITY_RESIDENCY_PLAN_SCHEMA = "ability-residency-plan/1";

function norm(id) {
  return String(id ?? "").trim();
}

function cloudEntryFor(catalog, id) {
  const list = Array.isArray(catalog?.abilities) ? catalog.abilities : [];
  return list.find((e) => norm(e?.ability?.id) === id) ?? null;
}

/**
 * @param {object} input
 * @param {Array<{id:string, range?:string}>} input.bindings 挂载声明（客户只写能力名）
 * @param {Array<string|{id:string}>} [input.local] 本机已装载的能力（id 或 {id}）
 * @param {object} [input.catalog] 云端目录（buildCloudCatalog 的输出）
 * @param {Array<{abilityId:string, tools?:string[]}>} [input.grants] 云侧已授权（决定 cloud 能不能真调）
 */
export function planAbilityResidency({ bindings = [], local = [], catalog = null, grants = [] } = {}) {
  const localIds = new Set((Array.isArray(local) ? local : []).map((v) => norm(typeof v === "string" ? v : v?.id)));
  const granted = new Map();
  for (const g of Array.isArray(grants) ? grants : []) {
    const id = norm(g?.abilityId ?? g?.id);
    if (!id) continue;
    const tools = Array.isArray(g?.tools) ? g.tools.map(String).sort() : [];
    const prev = granted.get(id);
    granted.set(id, prev && prev.length > tools.length ? prev : tools);
  }

  const plan = [];
  for (const b of Array.isArray(bindings) ? bindings : []) {
    const id = norm(typeof b === "string" ? b : b?.id);
    if (!id) continue;
    const range = typeof b?.range === "string" ? b.range : typeof b?.version === "string" ? b.version : null;

    if (localIds.has(id)) {
      plan.push({ ability: { id, range }, mode: "local", requires: null, tools: null, code: null, reason: "local-installed" });
      continue;
    }

    const entry = cloudEntryFor(catalog, id);
    if (!entry) {
      plan.push({ ability: { id, range }, mode: "blocked", requires: null, tools: null, code: "ability_not_available", reason: "not-local-and-not-in-cloud-catalog" });
      continue;
    }

    // 云端有，但客户还没授权：能"看见"不等于能"调用"，这里如实标成 blocked，而不是假装 cloud 可用。
    const tools = granted.get(id) ?? null;
    if (tools === null) {
      plan.push({
        ability: { id, range },
        mode: "blocked",
        requires: entry.eval?.loginRequired === false ? null : "login",
        tools: null,
        code: "ability_not_granted",
        reason: "cloud-hosted-but-no-grant",
        cloud: { version: entry.ability.version, serviceFace: entry.serviceFace ?? null, heavy: Boolean(entry.heavy) },
      });
      continue;
    }

    plan.push({
      ability: { id, range },
      mode: "cloud",
      requires: entry.eval?.loginRequired === false ? null : "login",
      tools,
      code: null,
      reason: entry.heavy ? "cloud-heavy-service-face" : "cloud-hosted",
      cloud: { version: entry.ability.version, serviceFace: entry.serviceFace ?? null, heavy: Boolean(entry.heavy) },
    });
  }

  plan.sort((a, b) => (a.ability.id < b.ability.id ? -1 : a.ability.id > b.ability.id ? 1 : 0));

  const counts = { local: 0, cloud: 0, blocked: 0 };
  for (const p of plan) counts[p.mode] += 1;

  return {
    schema: ABILITY_RESIDENCY_PLAN_SCHEMA,
    counts,
    // 客户视角的一句话：有几个能在本机跑，几个得走云端，几个现在还不通（带原因）。
    summary: `本地 ${counts.local} · 云端 ${counts.cloud} · 不通 ${counts.blocked}`,
    plan,
  };
}
