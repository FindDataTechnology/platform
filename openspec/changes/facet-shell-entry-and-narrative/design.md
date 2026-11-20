# Design

## Context

见 `proposal.md` — Why。四条影响做法的现状事实（均已实测）：

1. **登录链路本身是好的，错在调用方。** `server/logto-auth.js` 的 `safeReturnPath` 已经正确接收并校验 `rd`（相对路径、单前导斜杠、非同源降级为 `/`）。`App.tsx:317` 的订阅入口传了 `rd`，`App.tsx:381/397` 两处登录按钮没传。
2. **`safeReturnPath` 是壹座与谦面共用的**（`server/logto-auth.js` 被两边挂载）。改它的默认值会同时改变壹座的登录行为。
3. **介绍页现在是三卡片静态页**（`IntroView.tsx` 131 行，`CARDS = ["contents","install","version"]`），文案全在 `facetIntro.*`。
4. **规格有一条硬约束**：「Facts SHALL be limited to what is verifiable at build time — no counts」。写「141 个包」会违规。

## Goals / Non-Goals

**Goals:**
- 主动登录落在创作台；被动登录仍回原处。
- 介绍页讲清「能干什么」，把团队模板与创作台摆到正面。
- 五语文案键集对等，页面仍完全静态。

**Non-Goals:**
- 不改 `safeReturnPath` 的语义（它是共享的）。
- 不做「已登录自动重定向到创作台」。
- 不在介绍页放任何计数。
- 不碰舰队面（那是 `facet-owns-its-fleets`）。

## Decisions

### D1：只改调用方传的 `rd`，不改 `safeReturnPath` 的默认值

主动登录改成 `?rd=${encodeURIComponent("/#/studio")}`。

**为什么不改服务端默认值**：`safeReturnPath` 被壹座共用，把默认 `/` 改成 `/#/studio` 会让壹座所有不带 `rd` 的登录也落向谦面的创作台地址——那是跨站点的语义污染。

**替代方案**：在 `logto-auth` 加一个 `defaultReturnPath` 配置项。否决：为两个调用点加一个配置面，不如调用方直接说清楚要回哪。

### D2：已登录访客不自动跳走，给主 CTA

`#/` 是谦面的公开地址。自动跳走会让「收藏了 facet.cloud 的人」在登录后打不开门面。

**替代方案**：登录后强制 `location.replace("#/studio")`。否决：破坏地址语义，且与规格「intro renders as the landing」冲突。

### D3：介绍页结构从「三卡片」扩为「三段叙事 + 三卡片 + 路径图 + 快捷开始」

新增两段：`team-templates`（团队模板能干什么）、`creation-path`（创作台的四个阶段）。

**为什么不塞进卡片**：卡片是等宽网格，塞长段叙事会把三张卡挤变形；且这两段的重要性高于「订阅与安装是两件事」，不该同级。

**替代方案**：把三卡改成五卡。否决：卡片的视觉语言是「并列的三件小事」，团队模板与创作台是「两件大事」，混在一起读者分不出主次。

### D4：「不放计数」的边界写清楚：可以点名额，不可以报数目

规格原句只写了「no counts」，没说「6 个 harness」算不算。本次在 spec 里明确：**点名哪些编辑器是 CLI 契约的一部分，允许**；「141 个包」「近三分之一」这类会被新数据证伪的，禁止。

这条不是文字游戏——`IntroView` 是静态页，任何数字都硬编码在 bundle 里，包数一变就是假话。

### D5：登录态未知时不渲染 CTA

`App.tsx` 的 `Whoami` 是异步 fetch。若先渲染 CTA 再消失，页面会闪。做法：CTA 只在 `user !== null` 时渲染；`user === undefined`（探测中）与 `null`（匿名）同样不渲染。现有代码里 `WhoamiUser = {...} | null`，需要区分「未返回」与「已确认匿名」——把初值从 `null` 改成 `undefined`。

**替代方案**：用骨架占位。否决：CTA 是个小按钮，占位比闪一下更难看。

## Risks / Trade-offs

- **未启用直登的部署**（`logtoAuth` 为 null，facet 启动时 `console.warn("direct login disabled")`）→ 登录按钮仍会渲染（实测 `App.tsx` 没有 `logtoEnabled` 守卫），点击后 `/auth/login` 不存在 → 404 或挂住。`rd=#/studio` 会让这个既有缺陷更显眼。→ 缓解：本次补一个 `whoami` 返回的 `loginEnabled` 字段，登录按钮按它渲染（这是既有缺陷的修复，属本 change 范围）。
- **闭环节点的截图检查可能失效**：介绍页结构大改会让既有的 `data-testid="intro-cta-packs"` 等锚点位移。→ 保留全部既有 testid，只新增。
- **五语翻译质量**：es/fr/ja 的长段落机翻容易生硬。→ 本次只改结构键，逐语人工润色；`check-locales` 只保证键集，不保证质量。
- **`whoami` 三态改造的波及面**：把 `WhoamiUser` 的初值从 `null` 改成 `undefined` 会让 `if (user)` 之类的既有判断仍然成立（undefined 与 null 同为假），但 `user === null` 的严格比较会变。→ 先 grep 全部 `=== null` 用法再改。

## Migration Plan

1. 改 `App.tsx` 两处登录按钮的 `rd` + 区分 `undefined`/`null`。
2. 新增 `IntroView` 两段 + CTA（保留既有 testid）。
3. 五语 `facetIntro.*` 新增键 + 重写 subtitle/contents。
4. 本地 `npm --prefix facet/web run build` 核 bundle 含新键、无裸键。
5. 出片上产（走公开出片仓，叠提交不 force），线上核 `#/` 与登录落地。

回滚：整体 revert 该 change 的提交；无数据迁移、无服务端改动。

## Open Questions

无。
