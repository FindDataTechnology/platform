// 能力详情页的纯视图模型（mobile-clients / S-mobile-control-plane-read A1）。
//
// 原生与小程序共用同一份能力目录（@platform/core 的 fetchAbilities 归一化），
// 这里只做「按 abilityId 找条目 + 状态/版本词」的纯计算，好让 node --test 直接
// import：未知 id 必须明确走 missing，绝不拿第一条能力顶替。

import type { AbilitySummary } from "@platform/core";

export function normalizeAbilityId(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const value = normalizeAbilityId(item);
      if (value) return value;
    }
  }
  return "";
}

/** 按能力标识查条目：精确优先，其次大小写不敏感；查不到返回 null（不造假）。 */
export function findAbilityById(
  list: AbilitySummary[] | null | undefined,
  abilityId: string,
): AbilitySummary | null {
  const want = normalizeAbilityId(abilityId);
  if (!want || !Array.isArray(list) || list.length === 0) return null;
  const exact = list.find((a) => a && typeof a.id === "string" && a.id === want);
  if (exact) return exact;
  const lower = want.toLowerCase();
  return list.find((a) => a && typeof a.id === "string" && a.id.toLowerCase() === lower) ?? null;
}

export type AbilityStatus = "in_use" | "deprecated" | "unknown";

/** 状态由目录条目推出来：deprecated 优先；有任一版本才算在用；都没有是「状态未知」
 *  （不是「在用」——旧实例可能没带版本字段）。 */
export function abilityStatus(ability: AbilitySummary | null | undefined): AbilityStatus {
  if (!ability) return "unknown";
  if (ability.deprecated) return "deprecated";
  if (ability.stableVersion || ability.latestVersion) return "in_use";
  return "unknown";
}

export interface AbilityDetailResolution {
  state: "loading" | "ready" | "missing";
  ability: AbilitySummary | null;
  domain: string | null;
  /** 同一域里除本能力外的其它条目数（用 groupAbilitiesByDomain 的结果算）。 */
  siblingCount: number;
}

export function resolveAbilityDetail(input: {
  abilityId: string;
  rows: AbilitySummary[] | null;
  groups?: Array<{ domain: string | null; items: AbilitySummary[] }>;
}): AbilityDetailResolution {
  const { abilityId, rows, groups } = input;
  if (!rows) return { state: "loading", ability: null, domain: null, siblingCount: 0 };
  const id = normalizeAbilityId(abilityId);
  const ability = id ? findAbilityById(rows, id) : null;
  if (!ability) return { state: "missing", ability: null, domain: null, siblingCount: 0 };
  const group = (groups ?? []).find((g) => (g.items ?? []).some((x) => x.id === ability.id));
  return {
    state: "ready",
    ability,
    domain: group?.domain ?? ability.domain ?? null,
    siblingCount: group ? Math.max(0, group.items.length - 1) : 0,
  };
}
