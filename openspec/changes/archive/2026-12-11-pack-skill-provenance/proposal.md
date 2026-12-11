# pack-skill-provenance — Proposal

## Why

调研开源技能包后，tide 会挑 `superpowers`、`anthropics/skills`、`planning-with-files` 等 vendor 技能进 pack；但 `skills[]` 目前只有 `name/description/content/files`，没有来源、commit、license。`pack-skill-eligibility` 只对 MCP 候选列表发 warning，`external-skill-sources` 只管市场安装，都不覆盖「pack 内联 vendor 技能」。没有 provenance，就无法回答「这行脚本从哪来、能不能再取到、许可证是否允许分发」。

## What Changes

- `skills[]` 增加可选 `provenance`：`kind`（`inline`/`vendor`/`external`）、`origin`、`revision`、`license`、`license_text`/`license_file`。
- `kind=vendor` 必须带 origin、不可变 revision（40 位 commit 或签名 tag）、license；分支名/`HEAD`/`main` 拒收。
- 发布 preflight 对缺 provenance 的 vendor 技能判红；`inline` 可省略；`external` 沿用市场安装 provenance。
- vendor 技能的 license header 必须保留，preflight 比对，不许剥头。
- 读面展示来源、revision、license；运行时工具面不变。

## Capabilities

### New Capabilities

- `pack-skill-provenance`: vendor 技能的来源、不可变版本与许可证契约。

## Impact

- `paas/lib/pack-manifest.js`、`validate_manifest.py`：`skills[].provenance` 校验。
- pack 发布 preflight：vendor 缺 provenance 判红。
- `skill-files.js` / `skill-materialize.js`：license header 保留检查。
- tide 5.10 的 vendor 选包：每个 vendor 技能带 `origin` + commit + license。
