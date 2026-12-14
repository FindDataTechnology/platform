# Design

## Context

三个实锤（skill 文档+记忆）：
1. 同名静默覆盖：`facet install` 只撤台账记过的字节，MCP 配置不动、技能同名覆盖、人设同名覆盖（facet-install skill）
2. 升级覆盖本地改动：`facet update` 重装，本地手改被覆盖，无 diff、无三向合并
3. 权限闸不透明：skill 说「要 group/scope/metering 权限」，但权限从哪查、怎么给、过期怎么续，**无 CLI 面**

## Goals / Non-Goals

**Goals**
- 冲突检测 + 三策略（force/skip/rename）
- 升级三向合并（base/theirs/ours）+ dry-run
- 权限 CLI（check/grant/revoke/list）
- 依赖可视化（pack deps）

**Non-Goals**
- 不改 pack 格式、注册表、市场
- 不做自动冲突解决（需人工确认或显性策略）
- 不做权限的细粒度 RBAC（沿用现有 group/scope/metering 模型）

## Decisions

**D1：冲突策略三选一，默认拒绝。** 最安全；`--rename-conflicts` 自动加 pack 前缀（`packname-skill`），避免人工起名。

**D2：升级用 diff3 三向合并。** base=旧 pack 版本（注册表缓存或本地备份）、theirs=新 pack 版本、ours=本地文件。Node 原生无 diff3，用 `diff-match-patch` 或外部 `diff3`；冲突生成 `.rej` 不静默覆盖。

**D3：权限 CLI 直连注册表。** `facet permission` 直接调 MCP 注册表 API（或本地缓存），不经过 marketplace；权限模型沿用现有 group/scope/metering。

**D4：依赖图读 pack manifest + 技能声明。** pack manifest 已有 skills/mcp/persona 清单，`facet pack deps` 读 manifest + 已装技能的依赖声明（如有）组装树。

## Risks / Trade-offs

- [三向合并冲突多] → 生成 `.rej` 供人工处理，不静默覆盖；`--dry-run` 先看 diff 再决定
- [权限注册表 API 变更] → CLI 只调现有 API，若 API 变更只改 CLI 适配层
- [依赖图循环依赖] → 打印时检测循环并标注，不死循环

## Migration Plan

1. `facet/cli/facet.js`：install 冲突扫描/策略、update 三向合并/dry-run、permission 子命令、pack deps
2. 技能：facet-install / facet-pack-builder 补冲突策略、升级合并、权限 CLI、依赖可视化
3. 收口：validate → archive

## Open Questions

无。