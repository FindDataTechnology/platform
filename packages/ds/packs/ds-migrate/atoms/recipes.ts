/**
 * 控件配方表 — 视觉归一的唯一事实源。
 *
 * 这张表在**新仓里是空的**，这是刻意的：配方是设计决策，不能从别的仓抄过来。
 * paas-tide 那 50 个配方里有 `bg-primary-deep`、`micro-label` 这种只有那个仓的主题
 * 才定义的类；抄一个空壳过去，页面一旦选到它就是「类名没报错、样式没生效」——
 * 最难查的一类静默失败。所以新仓从这里开始，配方随该仓自己的主题长出来。
 * （已在归一的仓保留自己的表，脚手架不会覆盖既有文件。）
 *
 * 三条规矩：
 *  1. 页面不再直接写视觉类。写 `recipe="icon.sm"`，或让 `className` 只剩布局类
 *     （w-full / flex-1 / mt-* / ml-auto 这类不影响「长什么样」的）。
 *  2. 新配方要进这张表，并且能被测量台量（dsm visual）。表外就地手写视觉类 = 闸门会红。
 *  3. 改这张表 = 改全站。改动必须附测量台 before/after 数字。
 *
 * 与 ds 契约的关系：本文件是「接入面」的皮肤口径，不是原子件契约。原子件
 * （Button/Input/Select/Textarea）只负责语义与可访问性；皮肤口径在这里集中，
 * 等收敛完再回灌成 ds 的 variant/size。
 */

export const RECIPE = {} as const

/** 配方名联合类型。空表时是 never —— 写了 recipe 就通不过类型检查，这是保护，不是缺陷。 */
export type Recipe = keyof typeof RECIPE

/** 输入域原子件（Input/Select/Textarea）能用的配方：只收 field.* 这一族。 */
export type FieldRecipe = Extract<Recipe, `field.${string}`>

/** 状态叠加：不单独使用，叠在配方之上（如 row.nav + active）。 */
export const STATE = {} as const

export type StateName = keyof typeof STATE

/**
 * 旧写法 → 配方 的收敛对照。
 *
 * 这张表的用途不是「曾经这样写过」，而是让 `dsm recipes` 能算出债务：
 * 一个仓里还有多少个 distinct className 没收敛、每一个该去哪。
 * 键必须逐字符等于旧 className（去掉首尾空白），否则会被报成 unmapped。
 */
export const RECIPE_FROM: Record<string, Recipe> = {}


/**
 * 布局类白名单：这些类不决定「长什么样」，只决定「放在哪里」，
 * 允许在配方之外由调用方用 className 追加。
 * `dsm recipes` 用它区分「还在手写视觉」和「只是排位置」。
 */
export const LAYOUT_TOKENS = [
  "w-full", "w-fit", "w-24", "w-56", "w-8", "min-w-0", "max-w-full",
  "flex-1", "flex-none", "shrink-0", "grow", "grow-0", "basis-0",
  "ml-auto", "mr-auto", "mx-auto", "ml-1", "ml-2", "mr-1", "mr-2",
  "mt-0.5", "mt-1", "mt-1.5", "mt-2", "mt-3", "mt-4", "mb-1", "mb-2",
  "self-start", "self-center", "self-stretch",
  "hidden", "block", "inline-flex", "grid", "place-items-center",
  "fixed", "absolute", "relative", "sticky",
  "left-2", "right-2", "top-2.5", "bottom-0", "z-10", "z-30", "z-50",
  "md:block", "md:hidden", "sm:block", "lg:hidden",
  "min-h-0", "min-h-7", "overflow-y-auto", "overflow-hidden", "truncate",
  "opacity-0", "pointer-events-none", "cursor-pointer", "touch-none",
] as const

/**
 * 有意收敛（有差异但接受）。
 *
 * 键是旧 className；值描述「新配方比旧写法的差」，数值字段是差值（新 − 旧），
 * 颜色字段是 `旧 → 新`。测量台逐字段核对：实际差异必须**恰好**等于这里写的值，
 * 多一像素也算红。没有出现在这里的对照，必须逐字段完全相同。
 */
export const ACCEPTED_DELTAS: Record<
  string,
  { reason: string; light?: Record<string, number | string>; dark?: Record<string, number | string> }
> = {}
