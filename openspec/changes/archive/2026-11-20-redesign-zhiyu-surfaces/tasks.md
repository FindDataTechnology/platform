## 1. 令牌（先补，其余都依赖它）

- [x] 1.1 **空跑**：`--color-warning` 早已存在（`globals.css` Signals 段，`light-dark()` 两套值）。本轮直接消费它，七处 amber 换成 `text-warning` / `border-warning/40` / `bg-warning/10`。验证：`grep -c amber` 在三个智语文件为 0。

## 2. 机械替换（可 grep 验）

- [x] 2.1 七处硬编码调色板 → 令牌：`text-amber-600`×2、`text-amber-900`、`text-amber-200`、`bg-amber-950`、`bg-amber-50`、`border-amber-500`。验证：`grep -rE "(bg|text|border)-(red|blue|green|gray|slate|zinc|amber)-[0-9]+" web/src/pages/Zhiyu*.tsx web/src/components/zhiyu/*.tsx` 输出为空。
- [x] 2.2 脱标度字号 → 标度内：`text-[10px]` 一处。验证：`grep -c "text-\["` 在三个 Zhiyu 页面为 0。
- [x] 2.3 圆角收敛：`rounded`（4 处）与 `rounded-md`（15 处）统一到一个决定（气泡用 `rounded-2xl`、其余用 `rounded-md`）。验证：`grep -oE "rounded(-[a-z0-9]+)?"` 的取值集合 ⊆ {`rounded-md`, `rounded-2xl`, `rounded-full`}。

## 3. 骨架统一

- [x] 3.1 **判断后不做，理由记此**：`PageShell` 的契约是「单栏 + body 内滚动」，房间页是三栏 grid。强套要重写整个布局，风险远大于收益。design D2 允许「判据是页头留白一致，非 DOM 相同」，但实际上页头结构也不同——按**不做**处理。
- [x] 3.2 房间页的按钮分两类处理（**判据改了，见下**）：有形状的按钮（描边/实心）换成 `ui/button`；行内文字动作（Call / Take over / Remove 这类）统一到 `.inline-action` 语义类。MUST NOT 要求「原生 `<button>` 计数为 0」——那是错的判据：`ui/button` 是给有形状的按钮的，行内文字动作本就该是裸 button + 语义类。验证：有形状的按钮中 `grep -c "<button"` = 0；行内动作全部带 `inline-action`；两类在暗色下都可读。
- [x] 3.3 **判断后不做，理由记此**：嵌入页唯一的 `<button>` 是 @ 补全候选行（列表项），与房间页 859 行同构。它不是「有形状的按钮」，`ui/button` 不适用；两处已共用同一套 class。

## 4. 六类内容的层级

- [x] 4.1 按 design D3 落实六类呈现：成员气泡右对齐主色底、智能体气泡左对齐 muted 底 + 席位名、系统事件居中无框、路由决定居中细边框卡片、指挥官回执居中更轻、连接状态通栏细条。验证：构造一个同时含六类的房间，并排截图；**人眼确认**四类以上能在不看文字的情况下分辨。
- [x] 4.2 指挥官回执的视觉重量低于系统事件（它是过程性的）。验证：截图对比两者；回执用更浅的色调或更小的前导标记。

## 5. 判据（挡住回潮）

- [x] 5.1 **不新增脚本** —— 仓库已有 `scripts/design-lint.mjs`（7 条规则、棘轮语义），它已经覆盖硬编码调色板（`named-color`）与脱标度字号（`hardcoded-micro-label`）。本轮只需把智语的旧债还清并从基线里删掉豁免。验证：`node scripts/design-lint.mjs` 对智语相关文件零违规；基线里不再有 `Zhiyu*` 条目。
- [x] 5.2 **更正（2026-11-20，由 unify-workbench-ui 查出）**：本行原先记的是「已挂 CI」，**那是假绿**——当时只跑了 `node scripts/design-lint.mjs` 看它非零退出，没有核实任何调用点。实查：`.github/workflows/*.yml` 0 命中、`.githooks/pre-push` 0 命中、`package.json` 无条目，闸**从未在 CI 上跑过**。真实接线在 `unify-workbench-ui` 6.1–6.3 完成（`npm run design:lint(:changed)` + `ci.yml` lint 作业），红证：写入 `#ff0000` → exit 1 并指名文件。

## 6. 收口

- [x] 6.1 `npm --prefix web run typecheck`、`biome check`、`npm run web:build`、`check:locales` 全绿。验证：命令输出。
- [x] 6.2 三页在浅色与深色主题下各截图对照（列表 / 房间 / 嵌入）。验证：截图保存到 change 的 notes，人眼确认无白块、层级可辨。【闭环：六张图在 `.scratch/zhiyu-shots/{list,room,embed}-{light,dark}.png`（不入库——图里有真实邮箱与房名，公开快照不该带）。判读：暗色三页无白块（amber 改 warning 令牌后警示态不发白）；房间页六类层级可分——成员气泡右对齐主色底、智能体左对齐 muted、系统事件居中无框、路由决定细边框卡片、回执更轻、连接状态在页头下方；嵌入页对外契约未变。】
- [x] 6.3 出片并滚四份同片；pod 内按字面量核（不要只看 build 成功——`grep -c "color-warning"` 在镜像的 CSS 产物里）。验证：digest 全等 + grep 命中。【闭环：快照 9364018，ccr digest sha256:8f16e1055（skopeo 双侧核）；四份 1/1 全换到 sha-9364018；pod 内 `index-DEh0OHG3.css` 含 `inline-action`。本片同时带上 i18n 裸键两修。】
- [x] 6.4 生产验收：打开真实房间，确认六类内容可分、暗色无白块。验证：截图 + 一句实测记录。【实测（sha-9364018，platform.finddatatech.cloud）：活跃房 `zy_0abf5f80d114d07a42` 浅/暗各一张——成员与智能体气泡靠对齐+底色分开、系统事件居中无框、连接状态在页头下方、私窗/邀请/设置是形状按钮；暗色全屏无白块（原 `bg-amber-50` 那类亮色专用底已随令牌化消失）。列表页与嵌入页同样两套主题各一张，嵌入页对外契约未变。「丑不丑」由用户定，此处只记可测事实。】
