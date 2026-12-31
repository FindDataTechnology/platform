/**
 * 控件配方表 — 视觉归一的唯一事实源（JS 版）。
 *
 * 新仓从**空表**开始，这是刻意的：配方是设计决策，不能从别的仓抄。
 * 抄一个带 `bg-primary-deep` 这种别仓专属 token 的表过来，页面一旦选到它
 * 就是「类名没报错、样式没生效」——最难查的一类静默失败。
 *
 * 规矩：
 *  1. 页面不直接写视觉类：写 recipe="icon.sm"，或 className 只留布局类。
 *  2. 新配方进这张表，且能被测量台量（dsm visual）。表外就地手写视觉类 = 闸门红。
 *  3. 改这张表 = 改全站；改动附测量台 before/after。
 */

/** 独立配方：自带完整视觉。空表 = 该仓只有接入面，还没开始归一。 */
export const RECIPE = {}

/** 状态叠加：不单独使用，叠在配方之上（active / selected / invalid / mono…）。 */
export const STATE = {}

/** 旧写法 → 配方 的收敛对照（键逐字符等于旧 className）。 */
export const RECIPE_FROM = {}

/**
 * 布局类白名单：不决定「长什么样」，只决定「放在哪」，允许由调用方 className 追加。
 */
export const LAYOUT_TOKENS = [
  "w-full", "w-fit", "min-w-0", "max-w-full",
  "flex-1", "flex-none", "shrink-0", "grow", "grow-0", "basis-0",
  "ml-auto", "mr-auto", "mx-auto", "ml-1", "ml-2", "mr-1", "mr-2",
  "mt-1", "mt-2", "mt-3", "mt-4", "mb-1", "mb-2",
  "self-start", "self-center", "self-stretch",
  "hidden", "block", "inline-flex", "grid", "place-items-center",
  "fixed", "absolute", "relative", "sticky", "inset-0",
  "left-0", "right-0", "top-0", "bottom-0", "z-10", "z-30", "z-50",
  "overflow-y-auto", "overflow-hidden", "truncate", "min-h-0",
]

/**
 * 有意收敛（有差异但接受）。键是旧 className，值是差在哪、为什么。
 * 测量台逐一核对：实际差异必须**恰好**等于这里写的，多一像素也算红。
 */
export const ACCEPTED_DELTAS = {}
