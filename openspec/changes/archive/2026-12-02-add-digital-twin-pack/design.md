# Design

## Context

见 `proposal.md` — Why。约束来自既有真源：

- `packs/facade-builder/manifest.json` 已经是「采访 → 语料 → manifest → 发布指引」的可用实现；新包照它的形状做，不重造平台能力。
- pack 之间不能引用彼此的技能（只能引 registry MCP），所以新包必须内联自己的两份技能正文——这是结构决定的重复，不是复制粘贴偷懒。
- `principal-facade` / `pack-authoring` / `pack-marketplace` 已经覆盖门面块、guide 三段结构、发布/部署/目录呈现；本变更只产出内容，不改需求，故 `skip_specs: true`。
- 发布门校验 `guide.steps` 必须恰好三步；`facade.reception` 必须指向本包带 `serving` 的 agent；`facade.corpus` 必须是本包技能名；i18n 只做 `en` 副轨，中文是主轨。

## Goals / Non-Goals

**Goals:**
- 谦面市场出现一个以「数智分身」命名的可安装入口，用户装完就能开始造自己的分身。
- manifest 草稿可过真校验器（`lib/pack-manifest.js`），发布后详情页能显示三步 guide 与分身徽标。
- 验收走真链：造出 manifest → 发布 → 部署 → 访客对话，而不是只验 JSON 合法。

**Non-Goals:**
- 不改分身工坊，不做 v7 换叙事；两个包并列，服务不同入口词。
- 不做新 MCP server、不做新 app/UI、不做新计费形态（`hosted` 沿用三层瀑布）。
- 不做「舰队模板」或「多岗位分身」；v1 纯接待、零委派。
- 不做 es/fr/ja 副轨；按平台纪律回填中文原文，不机翻。

## Decisions

### D1 新包而非改包

选 `paas/packs/digital-twin/` 新包。理由：用户要的是谦面上一个可搜、可装的「数智分身」领域方案入口；改 `facade-builder` 会丢掉老名字的可发现性，也让已有用户侧引用断掉。代价是两份技能正文与旧包语义重叠——pack 结构不提供技能引用，接受这个重复。

### D2 复用分身工坊的四步流程，改名不改纪律

技能正文沿用四步（身份 → 语料 → 生成 → 发布指引），但叙事主语从「工坊助手」改为「数智分身导师」；硬约束原样保留：一次一个问题、不改写事实、语料标截至日期、隐私闸（公开分身不写密码/客户隐私）、产出工作区文件 + 对话内全文 + 发布三步指引、manifest 自检。

### D3 `facade` 块：纯接待、`hosted`

`reception: mentor`，`corpus` 列两份技能，`delegation: []`，`stance: hosted`。接待角色声明 `serving.toolFace: "chat"`——裁掉环境触手，和分身工坊 v6 的自示范一致。v1 不做委派目标，避免把「能替人做事」的边界讲过头。

### D4 `guide` 就是市场详情页的方案说明

三步 guide 分别写「装包选角色 / 答采访贴素材 / 拿 manifest 去发布部署并分享链接」。说明放在 pack 自己的 `description` + `guide` 里，与 plaza 的能力域卡、官网领域页互不引用——三个面是不同真源。

### D5 manifest 草稿放 change 内，不放 `packs/`

草稿落 `openspec/changes/add-digital-twin-pack/drafts/pack-manifest.json`，实施时再复制到 `paas/packs/digital-twin/manifest.json`。理由：探索/捕获阶段不改产品目录，避免与并行会话抢同一批文件。

## Risks / Trade-offs

- [技能正文与分身工坊重复] → 接受；pack 形态没有跨包技能引用。将来若做「包依赖引用」能力，再收敛。
- [重复包让用户困惑] → 两个包的 `description` 明确分工：「数智分身」=给自己造一个；「分身工坊」=已有的工坊入口。若上线后两者都无人安装，合并为一个包并留重定向说明。
- [guide / 英文副轨过校验门] → 用 `validate_manifest.py` 对拍真校验器；英文别用绝对化措辞，description 与 guide 正文长度比不超过 3:1。
- [发布成功但访客聊不到] → 验收必须走到部署后的对话页并真发一句；只过发布门不算完成。

## Migration Plan

1. 从草稿复制 manifest 到 `paas/packs/digital-twin/`。
2. 跑 `~/.claude/skills/facet-pack-builder/scripts/validate_manifest.py` 对拍真校验器。
3. 走创作者通道发布到 facet（新包 mint packId，不 force）。
4. 真跑验收：装包 → 对话产出 manifest → 从清单发布分身包 → 部署为服务 → 匿名访客从目录直达对话页发一句。
5. 回滚：不删已发布版本（版本不可变）；停止部署实例并在市场下架/标废弃，本地目录可 revert。

## Open Questions

无。领域范围、包形态、入口词、验收口径均已在探索轮定下。
