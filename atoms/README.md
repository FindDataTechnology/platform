# @ds/atoms —— 原子件的唯一实现

11 个仓曾经各持一份 `src/components/ui/*.tsx`。它们逐字节相同（除配方），也就是说
同一份代码被复制了 8 遍，改一次要改 8 个地方——这不是组件库，是 8 份副本。

这个目录把实现收成一份。**契约、判据、测量台都不动**，动的只是"代码从哪来"。
现状：8/11 仓已收敛（`npm run fleet` 看实时数）。

## 里面有什么

| 层 | 件 | 规则 |
|---|---|---|
| 表单 | Button Input Select Textarea Checkbox Radio Range FileInput ColorInput | 有交互 → 发事件；带 `bare/unstyled` 过渡模式 |
| 展示 | Card Label Table | **只有 render，不发事件**（展示件不越界：不该因为"画了个卡片"就往遥测里写一条） |
| 浮层与导航 | Dialog Switch Tooltip Tabs | 保留键盘契约；Switch 发 toggle 事件 |

`cn` 与 `observe` 也在包里（见下）。**没有业务语义**：状态枚举、页面骨架、站点标记这类
东西不放这里，它们属于组合层（见文末）。

## 依赖方向

```
页面  →  仓的 src/components/ui/<name>.tsx（一行 re-export）
                ↓
           @ds/atoms/<name>.tsx   ← 唯一实现（本目录）
                ↓                    ↓
        ./cn ./observe           @ds/recipes（仓注入）
```

- `cn.ts` / `observe.ts` 进包：8 个仓逐字节相同，且 observe 必须**单实例**，
  页面配置的 sink 与组件发事件必须是同一个模块实例，所以只能有一份。
- `recipes.ts` **不进包**：它是各仓皮肤的唯一事实源（`rounded` 在 paas-tide 是 10px、
  在别处是 6px），跨仓复制就是错的。包内组件从 `@ds/recipes` 导入，由各仓在
  vite alias / tsconfig paths 里指向自己的 `src/components/ui/recipes.ts`。
- **不引第三方**：不引 lucide-react、不引任何 UI 库，也不依赖 `tailwindcss-animate`
  这类插件类（宿主没装插件时那些类是"死类"：写了不生效、构建还不报错，只会骗人）。
  皮肤差异走 CSS 变量单点注入（例：Switch 的选中填充是 `--switch-on`，没定义退回 `--color-primary`）——
  靠 `className` 覆盖内置 utility 是不可靠的，`cn` 是零依赖字符串拼接，不做 tailwind-merge。

## 在一个仓里接上（8 个仓的机械活已做成命令）

```bash
node .ds-tooling/ds/scripts/atoms-wire.mjs --root <仓>/web          # 只打印计划
node .ds-tooling/ds/scripts/atoms-wire.mjs --root <仓>/web --apply  # 改完立刻验证，失败自动回滚
node .ds-tooling/ds/scripts/atoms-wire.mjs --root <仓>/web --check  # 只验已接线的
```

它做的事，以及每一条的理由：

1. `src/components/ui/<name>.tsx` 改成一行 `export * from "@ds/atoms/<name>";`（页面零改动）。
   `cn`/`observe` 是 `.ts` 不是 `.tsx`（Vite 解析顺序里 `.ts` 优先，写成 `.tsx` 会留下一个不生效的文件）。
2. `vite.config.ts` 加 `resolve.alias`（`@ds/atoms` / `@ds/recipes`）+ `server.fs.allow`
   （atoms 在仓外，dev 要放行）。已有 `resolve.alias` 就往表里插两项，不新建同名键；已有 `server` 段就跳过 `fs.allow`（只影响 dev）。
3. `src/index.css`（或 `src/styles/globals.css`）加 `@source "<从 CSS 所在目录到 ds/atoms 的相对路径>"`。
   **相对基准是 CSS 文件所在目录，不是项目根**——算错一级 Tailwind 会静默忽略，build 照样成功。
4. `tsconfig`（include 含 src 的那份）加 `paths`，**不写 `baseUrl`**（已废弃，报 TS5101），值必须以 `./` 开头（否则 TS5090）：
   ```jsonc
   "@ds/atoms/*": ["./<ds 相对路径>/atoms/*"],
   "@ds/recipes": ["./src/components/ui/recipes.ts"],
   // atoms 在仓外，TS 从它所在位置向上找 node_modules，会拿到两份 @types/react + 两份 csstype，
   // 报成 atoms 里某个 style 属性不兼容（TS2322），看着像组件写错了。必须锁到仓内单源：
   "react": ["./node_modules/@types/react"],
   "react/jsx-runtime": ["./node_modules/@types/react/jsx-runtime"],
   "react-dom": ["./node_modules/@types/react-dom"],
   "csstype": ["./node_modules/csstype"]
   ```
   显式限制了 `"types": [...]` 的 tsconfig 还要补 `"node"`（否则插进来的 `node:path` import 报 TS2307）。

## 判据：不是"build 成功"

**构建产物 CSS 里必须出现只有 atoms 才有的类**（`atoms-wire` 自动算这个集合）。
`build` 成功说明不了任何事——这三种假通过都真的发生过：

1. `@source` 算错一级 → Tailwind 静默忽略，build 成功，样式全丢。
2. 判据用 `r.tsc !== 'fail'` 比字符串，而实际值是 `'fail: 详情'` → tsc 挂了也判过。
3. 只认 `dist` 里的 CSS，而 build 根本没跑起来（`vite: command not found`），判据读到的是 5 小时前的旧产物。

所以现在：只采信**这一轮 build 之后写出**的 CSS；tsc 用前缀判断；命中不足时打印缺哪几个类。
有测量基线的仓还会跑 `dsm visual`（真 Chrome）逐字段比对配方几何，未声明差异必须为 0。


## 语义色 token：`tokens.css`

atoms 的 Card / Input / Tooltip 会写 `bg-card`、`bg-input`、`ring-ring`、`border-border`。
Tailwind v4 对**未定义的 token 不生成 utility**——类写了、构建成功、样式静默不存在。

这不是理论风险。2026-12-24 实测：8 个接入了 atoms 的仓里有 6 个从没定义过这些 token，
于是 Card 没有背景色、Input 没有底色和焦点环、`border border-border` 的描边退回 currentColor。
判据之所以一直绿，是因为它当时只覆盖那 10 件原子件的类；扩到 16 件后依赖才露出来
（`atoms-wire` 现在会逐个报「本仓未定义的语义色 N 个：...」）。

处理方式：`atoms/tokens.css` 提供一份**默认值**，宿主 `@import` 它即可让类正常生成；
想换皮肤就在自己的 `@theme` 里重写同名变量——**后出现的胜出**，所以导入必须放在宿主 `@theme` 之前。

```css
@import "tailwindcss";
@import "../../../.ds-tooling/ds/atoms/tokens.css";  /* 必须在下面 @theme 之前 */
@source "../../../.ds-tooling/ds/atoms";
@source "../../../.ds-tooling/ds/blocks";

@theme { --color-card: ...; /* 想换的在这里重写，覆盖上面的默认值 */ }
```

默认值取 Tailwind v4 neutral 阶（与 shadcn 的语义变量同源），只保证层次关系，不主张品牌色。
`--color-status-*` **故意不放进 tokens.css**：宿主没定义状态色时组件应当可见地降级（颜色退回继承），
而不是被组件库偷偷补成一个假的状态色。

## 运行时单实例（接线第 7 件，最容易漏）

组件实现住在项目根之外，Node 从**文件所在位置**向上找 `node_modules`，于是拿到的是 ds 仓
自己那份 `react`。宿主页面用宿主的 react —— 两个 React 实例，hooks 直接炸：

```
TypeError: Cannot read properties of null (reading 'useMemo')
 ❯ SkeletonList ../../.ds-tooling/ds/blocks/states-kit.tsx:31:18
```

**这个洞在只跑 tsc + build 的时候完全看不见**：build 把 react 当 external，产物正常。
只有 dev 与 test 会暴露，而 test 若连 `@ds/*` 都解析不到，会报 "no tests" 而不是失败
—— 比失败更难发现。

修法（`atoms-wire` 自动补）：`vite.config.*` **和** `vitest.config.*` 的 `resolve.dedupe`
都要有 react：

```ts
resolve: { dedupe: ["react", "react-dom"] }
```

`dedupe` 而不是 alias：字符串形式的 alias `"react"` 会前缀匹配到 `react-dom`，把它替换成
react 目录 + `-dom`，报错点跑到别的地方去。独立的 `vitest.config.ts` 还需要单独的 `@ds/*`
alias（它不走 vite.config），且 `@ds/*` 要用字符串 find（前缀匹配子路径）。

## 组合层：`@ds/blocks`（已建，见 `../blocks/README.md`）

对照上一节的分界——**换掉业务还成立，才往上走**：

| paas-tide 那 9 件 | 去哪 | 为什么 |
| --- | --- | --- |
| `states-kit` `page-shell` `route-skeleton` `status-pill` `confirm-dialog` `prompt-dialog` `toast` | **进 blocks** | 空/错/不可用态、标题层级、懒加载骨架、六态标签、安全侧确认、队列提示——都是通识，换个产品照样成立 |
| `icon` | **留宿主** | 它是宿主对 `lucide-react` 的适配出口，属于"这家选哪套图标" |
| `site-mark` | **留宿主** | `#A6402F` 是这家的封泥色，品牌资产换产品就不成立 |

blocks 的依赖闭包被压到 **react + react-dom + @ds/atoms + 本目录相对路径**，
为此 `icons.tsx` 内联了三个描边图标（lucide v0.469.0，ISC）、`prompt-dialog` 去掉了
`react-i18next`（labels 必填，i18n 留宿主 adapter）。接 blocks 的仓不需要多装任何包。
