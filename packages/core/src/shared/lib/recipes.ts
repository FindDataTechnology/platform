/**
 * 控件配方表 — 视觉归一的唯一事实源。
 *
 * 为什么需要它：Wave 0 把 614 个原生控件机械搬进了原子件，但保留了调用方
 * 442 种不同的 className。同一件东西（侧栏图标钮）在 39 个页面里有 11 种写法，
 * 这不是风格多样，是没有设计语言。配方表把「写法」收敛成有限个有名字的口径，
 * 每个口径的几何都被 scripts/dsm 在真 Chromium 里量过（见 .dsm/recipes.baseline.json）。
 *
 * 三条规矩：
 *  1. 页面不再直接写视觉类。写 `recipe="icon.sm"`，或让 `className` 只剩布局类
 *     （w-full / flex-1 / mt-* / ml-auto 这类不影响「长什么样」的）。
 *  2. 新配方要进这张表，并且能被测量台量。表外就地手写视觉类 = 闸门会红。
 *  3. 改这张表 = 改全站。改动必须附测量台 before/after 数字。
 *
 * 与 ds 契约的关系：本文件是「接入面」的皮肤口径，不是原子件契约。原子件
 * （Button/Input/Select/Textarea）只负责语义与可访问性；皮肤口径在这里集中，
 * 等收敛完再回灌成 ds 的 variant/size。
 */

/** 独立配方：自带完整视觉，可单独渲染。 */
export const RECIPE = {
  // ── 图标钮（正方形，只放一个图标）──────────────────────────────
  // 32×32：原 `p-2` 写法（8px 内距 + 16px 图标）在几何上等价
  "icon.md":
    "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50 max-md:h-11 max-md:w-11",
  // 28×28：原 `p-1.5` 写法（6px + 16px 图标）在几何上等价；也覆盖原 `h-7 w-7`
  "icon.sm":
    "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50 max-md:h-11 max-md:w-11",

  // ── 行（列表项 / 导航项 / 菜单项，整行可点）────────────────────
  // 常规行：28.5px 高（12px 字 × 1.5 行高 + 上下 6px）
  "row.nav":
    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:min-h-11",
  // 分节头：micro-label 自带宽字距小字，整行可点以折叠
  "row.section":
    "micro-label flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:min-h-11",
  // 分节头（可点展开/切换）：micro-label + 加粗 + 满对比，撑满可用宽度
  "row.head":
    "micro-label flex min-h-7 min-w-0 flex-1 items-center gap-1 text-left font-semibold text-foreground transition-colors hover:text-foreground/80 max-md:min-h-11",
  // 密集行：11px 字，锁 28px 高，用于长列表
  "row.dense":
    "flex w-full items-center gap-1 rounded-md px-2 py-1 min-h-7 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
  // 紧行：4px 内距，用于嵌套在行里的次级动作
  "row.tight":
    "flex w-full items-center gap-1 rounded-md px-1 py-1 min-h-7 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
  // 双行块：标题 + 元信息
  "row.tile":
    "flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted",

  // ── 分段控件 ────────────────────────────────────────────────
  "seg.item": "inline-flex min-h-7 flex-1 items-center justify-center rounded px-1.5 py-0.5 text-[11px] transition-colors",

  // ── 小按钮（三档语义：实心提交 / 描边切换 / 纯文字链接）────────
  "btn.primary.2xs":
    "inline-flex items-center justify-center gap-1 rounded-md bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50",
  "btn.outline.xs":
    "inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
  "btn.text.2xs":
    "text-left text-[10px] text-muted-foreground transition-colors hover:text-foreground",

  // ── 输入域 ──────────────────────────────────────────────────
  // field.md / field.sm 刻意不含 w-full：宽度是调用点的排版决定，
  // 把它写进配方会让「本来按内容宽的输入框」无声变成整行宽（测量台也比不出宽度差）。
  "field.md":
    "rounded-md border border-border bg-background px-2 py-1.5 text-sm",
  "field.sm":
    "min-h-7 rounded-md border border-border bg-background px-2 py-1 text-xs max-md:min-h-11 max-md:text-base",
  "btn.outline.sm":
    "rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50",
  "field.xs":
    "w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary disabled:opacity-50 max-md:min-h-11 max-md:text-base",
} as const

export type Recipe = keyof typeof RECIPE

/** 输入域原子件（Input/Select/Textarea）能用的配方：字段档位，不含按钮/行的口径 */
export type FieldRecipe = Extract<Recipe, `field.${string}`>

/** 状态叠加：不单独使用，叠在配方之上（如 row.nav + active）。 */
export const STATE = {
  /** 当前项：底色 + 提高前景对比（分段控件选中态） */
  active: "bg-muted font-medium text-foreground",
  /** 只加底色（列表里「你正在看的那一条」） */
  selected: "bg-muted",
  /** 只加强调（菜单里「当前生效的那一个」） */
  current: "font-medium text-foreground",
  /** 校验失败 */
  invalid: "border-destructive focus:border-destructive",
  /** 分段控件未选中态 */
  segOff: "text-muted-foreground hover:text-foreground",
  /** 等宽文本（路径、命令） */
  mono: "font-mono",
} as const

export type StateName = keyof typeof STATE

/**
 * 旧写法 → 配方 的收敛对照。
 *
 * 这张表的用途不是「曾经这样写过」，而是让 `dsm recipes` 能算出债务：
 * 一个仓里还有多少个 distinct className 没收敛、每一个该去哪。
 * 键必须逐字符等于旧 className（去掉首尾空白），否则会被报成 unmapped。
 */
export const RECIPE_FROM: Record<string, Recipe> = {
  // Wave 0.5 · Sidebar（33 个控件 / 15 种写法 → 8 个配方）
  "rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground": "icon.md",
  "shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground": "icon.sm",
  "rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground": "icon.sm",
  "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground": "icon.sm",
  "shrink-0 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground": "icon.sm",
  "micro-label flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left font-medium text-muted-foreground hover:bg-muted hover:text-foreground": "row.section",
  "micro-label flex min-h-7 min-w-0 flex-1 items-center gap-1 font-semibold text-foreground hover:text-foreground/80": "row.head",
  "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted": "row.nav",
  "flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted": "row.tile",
  "flex-1 items-center justify-center rounded px-1.5 py-0.5 text-[11px]": "seg.item",
  "rounded-md bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50": "btn.primary.2xs",
  "inline-flex h-7 items-center rounded-md border border-border px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground": "btn.outline.xs",
  "text-left text-[10px] text-muted-foreground hover:text-foreground": "btn.text.2xs",
  "mt-1 text-left text-[10px] text-muted-foreground hover:text-foreground": "btn.text.2xs",
  "mt-1 flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground": "row.nav",
  "flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground": "row.tight",
  "flex min-h-7 w-full items-center gap-1 rounded-md px-1 py-1 text-left text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground": "row.tight",
  "min-h-7 rounded-md px-2 py-1 text-left text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground": "row.dense",
  "rounded-md px-2 py-1 min-h-7 text-left text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground": "row.dense",
  "w-full rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary": "field.xs",
  "w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm": "field.md",
  "rounded-md border border-border bg-background px-2 py-1.5 text-sm": "field.md",
  "rounded-md border border-border bg-background px-2 py-1 text-xs": "field.sm",
  "rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50": "btn.outline.sm",
}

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
> = {
  // 图标钮：由「内距撑开盒子」改为「固定盒子 + 内容居中」。外框 32px 不变，
  // 内距归零是结构差异，不是视觉差异（图标仍居中）。
  "rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground": {
    reason: "图标钮 32×32 由 p-2 撑开改为 h-8 w-8 固定 + 居中；外框不变，内距归零",
    light: { padTop: -8, padRight: -8, padBottom: -8, padLeft: -8 },
    dark: { padTop: -8, padRight: -8, padBottom: -8, padLeft: -8 },
  },
  "shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground": {
    reason: "同上，28×28 档：p-1.5 撑开改为 h-7 w-7 固定 + 居中",
    light: { padTop: -6, padRight: -6, padBottom: -6, padLeft: -6 },
    dark: { padTop: -6, padRight: -6, padBottom: -6, padLeft: -6 },
  },
  "rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground": {
    reason: "同上（没有 shrink-0 的写法），28×28 档统一为 h-7 w-7 固定 + 居中",
    light: { padTop: -6, padRight: -6, padBottom: -6, padLeft: -6 },
    dark: { padTop: -6, padRight: -6, padBottom: -6, padLeft: -6 },
  },
  // 菜单行：全站统一 6px 圆角；文字统一到 muted，当前项由 state.active 提回前景色。
  "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted": {
    reason: "圆角 10px→6px（全站统一）；文字改为 muted，当前项靠 active 恢复对比",
    light: { radius: -4, color: "rgb(27,27,27) → rgb(93,93,93)" },
    dark: { radius: -4, color: "rgb(242,242,242) → rgb(143,143,143)" },
  },
  // 弹层里的「浏览工作区」行：原 px-1 py-1（24px 高）与同级菜单行不一致，收到 28px 菜单行。
  "mt-1 flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground": {
    reason: "弹层菜单行由 24px 收到 28px（与同级行一致），左右内距 4px→8px",
    light: { h: 4, padTop: 2, padRight: 4, padBottom: 2, padLeft: 4 },
    dark: { h: 4, padTop: 2, padRight: 4, padBottom: 2, padLeft: 4 },
  },
  // 紧行：不锁高的写法（24.5px）统一锁到 28px，避免列表行高抖动。
  "flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground": {
    reason: "紧行锁 28px 高（原 24.5px），消除同组件内 3.5px 的行高差",
    light: { h: 3.5 },
    dark: { h: 3.5 },
  },
}
