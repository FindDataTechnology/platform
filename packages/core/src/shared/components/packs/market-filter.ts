// ── 市场列表的纯筛选逻辑（polish-facet-usability 计数口径修复 1.2）─────────────
//
// 抽成纯函数是为了让 `node --test` 能直接验证「显示数 = 可见卡数」而不引入
// React 测试器；组件只负责把 state 传进来。
import type { PackSummary } from "../../lib/packs-api";

/** 空态「清除筛选」要复位的全部输入。URL 写入与 state 复位共用这一份，
 *  否则输入框与地址栏会各说各话。 */
export const EMPTY_MARKET_FILTERS = {
  search: "",
  category: "",
  domain: "",
  unlined: false,
  official: false,
  size: "",
} as const;

/** 客户端可见集：规模与官方两个筛选叠加在服务端返回的行上。
 *  `agentCount` 缺失（旧服务端）的行原样放行，不因升级时序消失。 */
export function filterVisiblePacks(
  packs: PackSummary[],
  { min, max, officialOnly }: { min: number; max: number; officialOnly: boolean },
): PackSummary[] {
  return packs.filter(
    (p) =>
      (p.agentCount === undefined || (p.agentCount >= min && p.agentCount <= max)) &&
      (!officialOnly || p.official === true),
  );
}
