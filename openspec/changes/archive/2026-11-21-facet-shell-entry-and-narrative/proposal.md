# Proposal

## Why

谦面（facet）今天是个「能装、能逛，但不会说话」的市场：介绍页只讲 pack 的**机制**（技能 / MCP 引用 / 人格 / 版本快照），完全不讲这套东西**能干什么**。而盘面事实是——141 个在架包里 45 个是团队模板（近三分之一），创作台能把一句话变成一支按节奏开跑的团队，CLI 能装进 6 个 AI 编辑器；这三件事介绍页一个字都没提。

第二个问题更直接：**点「登录」等于回到介绍页**。`App.tsx` 两处登录按钮都没带 `rd`，`safeReturnPath` 落到 `/`；只有「订阅时被迫登录」那个入口传了。于是登录这个动作在谦面是**净损失**——用户付出登录成本，换来的是回到原点。

## What Changes

- **登录落地页改为创作台**：`/auth/login` 的 `rd` 缺省从 `/` 改为 `#/studio`。已登录访客打开 `#/` 时，介绍页给一个显眼的「进入创作台」主 CTA（不强制重定向——`#/` 是谦面的公开门面地址，把登录用户弹走会让这个地址对他们的语义改变）。
- **介绍页重写为四段叙事**：①这是什么（多 harness 可装）②团队模板能干什么（岗位 / 节奏 / KPI 槽位 / 编排边 / 验收断言）③从一句话到一支在跑的团队（创作台：AI 起草 → 人工采用 → 铸造发布 → 建队）④装到哪里（编辑器 / 平台）。
- **遵守既有「不放计数」约束**：`facet-platform` spec 已写明「Facts SHALL be limited to what is verifiable at build time — no counts」。因此不写「141 个包」「6 个 harness」，改为定性表述；相应地在规格里把这条约束的边界写清楚（可以点名**有**哪些 harness 目标，因为那是契约而非计数）。
- **五语同步**：`facetIntro.*` 键在 zh-CN / en / es / fr / ja 五语重写，`check-locales.js` 键集对等。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `facet-platform`: ①新增 / 修改「登录后落地」的要求（原 spec 只规定了登录通道，没规定落地页）；②介绍视图 requirement 的叙事内容从「机制导览」改为「能力叙事 + 团队模板 + 创作台入口」，同时把「不放计数」约束的边界说清。

## Impact

- **代码**：`facet/web/src/App.tsx`（`goLogin` 的 rd、已登录时的主 CTA）、`facet/web/src/IntroView.tsx`（结构）、`web/src/locales/{zh-CN,en,es,fr,ja}/common.json`（`facetIntro.*`）。
- **服务端**：`server/logto-auth.js` 的 `safeReturnPath` **不改**——它已经能正确接收并校验 `rd`；本次只改调用方传什么。默认值 `"/"` 是否改成 `"/#/studio"` 是一个决策点（见 design），倾向**只改前端调用方**，因为 `safeReturnPath` 是共享给壹座的。
- **不受影响**：市场、注册处、发布门、CLI、舰队面（那是另一个 change）。介绍页仍完全静态、不依赖任何 live API。
- **风险**：`#/studio` 需要登录才可达；若某部署关掉了 Logto 直登（`logtoAuth` 为 null），`rd=#/studio` 会落到一个要求登录但登录不可用的页。design 里要给一条降级路径。
