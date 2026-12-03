// fleet-vacant-seats.ts — 缺位/冲突清单的读面投影 (name-vacant-fleet-seats)。
//
// 服务端 provisioner 已经逐项返回 `missing`/`conflicts`（各带 `{ref,title,kind}`，
// 冲突项另带占用方）。向导原先把它们压成一个计数，主人看不到「是哪几个、缺的
// 是什么、下一步做什么」。这个纯模块把响应映射成逐项可渲染的行：岗位标题 +
// 按 kind 的成因文案 + 下一步文案。文案本身留在 locale（五语同形），这里只做
// kind → 键的映射；未知 kind 不静默隐去，回落到通用文案。
//
// 无 DOM 测试运行器——按仓内先例（roster-view.ts）把判定逻辑放纯模块，
// scripts/test-fleet-vacant-seats.mjs 直接 import 它做单测。

export interface VacantEntry {
  ref: string;
  title: string;
  kind: string;
  // conflicts 项才带：占用它的舰队/岗位，或本模板内同批占用。
  occupiedBy?: { fleetId: string; fleetName: string; postTitle: string } | null;
  intraTemplate?: boolean;
}

export type Translate = (key: string, opts?: Record<string, unknown>) => string;

export interface VacantSeat {
  title: string;
  kind: string;
  cause: string;
  nextStep: string;
}

export interface ConflictSeat extends VacantSeat {
  occupied: string;
}

export interface VacantSeats {
  missing: VacantSeat[];
  conflicts: ConflictSeat[];
}

// kind → locale 键根。取值与 server/fleet-provisioner.js 的 target.kind 枚举
// 一一对应；`conflict`/`unknown` 是读面自己的两条兜底，不是服务端 kind。
export const VACANT_KIND_KEYS: Record<string, string> = {
  "pack-preset": "packs.wizard.vacantKind.pack-preset",
  auditor: "packs.wizard.vacantKind.auditor",
  "existing-persona": "packs.wizard.vacantKind.existing-persona",
  "existing-cluster": "packs.wizard.vacantKind.existing-cluster",
  "existing-a2a": "packs.wizard.vacantKind.existing-a2a",
  tool: "packs.wizard.vacantKind.tool",
  bot: "packs.wizard.vacantKind.bot",
};

const CONFLICT_ROOT = "packs.wizard.vacantKind.conflict";
const UNKNOWN_ROOT = "packs.wizard.vacantKind.unknown";

function rootFor(kind: string): string {
  return VACANT_KIND_KEYS[kind] ?? UNKNOWN_ROOT;
}

export function vacantSeat(m: VacantEntry, t: Translate): VacantSeat {
  const root = rootFor(m.kind);
  return {
    title: m.title,
    kind: m.kind,
    cause: t(`${root}.cause`),
    nextStep: t(`${root}.next`),
  };
}

export function conflictSeat(c: VacantEntry, t: Translate): ConflictSeat {
  const occupied = c.intraTemplate
    ? t("packs.wizard.vacantOccupiedIntra")
    : t("packs.wizard.vacantOccupiedBy", {
        fleet: c.occupiedBy?.fleetName ?? "?",
        post: c.occupiedBy?.postTitle ?? "?",
      });
  return {
    title: c.title,
    kind: c.kind,
    // 冲突的成因是「唯一岗冲突」，不是底层目标 kind——两者必须可区分。
    cause: t(`${CONFLICT_ROOT}.cause`),
    nextStep: t(`${CONFLICT_ROOT}.next`),
    occupied,
  };
}

// 空清单 → 空组（读面据此不渲染空块）。汇总计数由调用方另行展示。
export function buildVacantSeats(
  missing: VacantEntry[] | undefined,
  conflicts: VacantEntry[] | undefined,
  t: Translate,
): VacantSeats {
  return {
    missing: (missing ?? []).map((m) => vacantSeat(m, t)),
    conflicts: (conflicts ?? []).map((c) => conflictSeat(c, t)),
  };
}
