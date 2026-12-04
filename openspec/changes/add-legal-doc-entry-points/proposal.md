# Proposal

## Why

M5 开门已执行（真机匿名 `GET facet/api/whoami` → `accessMode:"open"`）但三条对外 web（facet / 萬星 / 壹座 platform / 官网）**均无用户协议与隐私政策入口**，而合规材料早已把这个工程位挂账：

- `docs/compliance-opening-assessment.md:31-34` §1.3「结论：各线登录页/对话页**均无**用户协议与隐私政策入口」；
- `docs/registry-maintenance.md:1975` 开门实录「③ 用户协议/隐私政策文案位**待挂**（法务出文本）」；
- 同文档 `:93-94` 把「用户协议+隐私政策文本」列为开门前置待办（工程侧出文案位、法务出文本）。

实际代码核实：`facet/web/src/PageFooter.tsx` 的 `FilingLine` 只有备案双链接（ICP `粤ICP备2026118740号-1` + 公网安备，如实展示）；全仓 `git grep 隐私政策|privacy-policy|用户协议` 在 `web/src`、`facet/web/src` 零命中。

后果：首批外部用户进门第一跳就无合规文本可读；且「文案位待挂」这项工程承诺在开门后仍未落地。

## What Changes

- 新增两张静态法律页（隐私政策 / 用户协议）的**挂载位**：路由 + 页脚双链接 + 登录页链接，文案从 locale 键取（文本内容由法务提供后填入；未提供时页面如实标注「文本编制中」而非空白页/假文本）。
- 覆盖 facet、萬星、壹座 platform 的页脚与登录页；小程序端按提审材料已有隐私声明则不重复。
- 建立单一法律页源（避免三处漂移）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。落地合规材料已挂账的工程项，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/web/src/PageFooter.tsx`、`web/src/**`（壹座页脚/登录）、`fd-wanxing/wanxing-web`、locale 文件、静态路由。
- 影响人群：首批外部用户（合规可读性）、公司合规义务。

**Non-goals**：不编写法务文本（公司侧）；不改备案展示（已如实）；不实现等检定级。
