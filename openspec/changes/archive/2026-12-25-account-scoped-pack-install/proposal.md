---
stories:
  - us-fm-account-scoped-install
  - us-fm-install-without-repack
---

# account-scoped-pack-install — 插件装给账号，不装给 pod

（蓝图故事：product-blueprints/facet-market.yaml `us-fm-account-scoped-install`、`us-fm-install-without-repack`；用户 2026-12-17 00:5x：「platform 下载插件什么的就不应该是和 pod 绑定，而是和账号绑定的……很多用户需要独特的插件，我觉得选择肯定有很大的问题，架构设计有问题」）

## Stories

- us-fm-account-scoped-install
- us-fm-install-without-repack

## Why（2026-12-17 逐点核实）

| 现状 | 证据 |
|---|---|
| 安装不按账号 | `installed_packs` 主键 `pack_id`，无 owner/account 列（db.js:516） |
| 购买与安装两张皮 | `market_purchases.buyer_email` 按账号，`installed_packs` 全局一份 |
| 安装状态钉在节点上 | 物化落 `PLATFORM_DATA_DIR` 下 `storeDir("packs")`；prod 的 /data 是 hostPath `/opt/platform` + nodeSelector 钉死 cheap-7 |
| 装插件要重打镜像 | builtin packs 走镜像内 bootstrap；市场包装进共享进程后，任何隔离诉求只能靠「给每个组合出一个镜像」 |
| 爆炸半径 | A 装的独特插件对所有账号可见可调；换节点/重建靠那台盘 |

结论：插件生命周期绑在「进程+节点+镜像」上，而它应该是「账号」的属性。预置 packs
是公共层（随镜像合理），但**用户独特插件必须落账号、与 pod 解耦**。

## What Changes

1. **账号级安装表**：`pack_installs`（`owner_kind`=account|team|builtin, `owner_id`,
   `pack_id`, `version`, `manifest`, `source`, 时间戳；唯一键 (owner_kind,owner_id,pack_id)）。
   `installed_packs` 保留为 builtin 公共层的投影（迁移期双读，读侧优先级：账号层 > 公共层）。
2. **安装写面按身份**：安装/卸载/升级端点从请求身份取 owner（与市场购买同一身份源）；
   运营者代装（代某账号装）走 admin 面并审计。**负例**：无身份的进程级安装仅允许 builtin。
3. **存储与 pod 解耦**：安装行与物化引用（文件/技能的 content hash + 源 URL）入库；
   物化目录落 PVC（或按需拉取缓存），pod 重建/换节点后按行重放物化——安装状态不依赖本地盘。
4. **会话装配按账号**：agent 会话组装（工具面/技能/persona）读「builtin ∪ 请求身份已装」，
   而非全局 `installed_packs`。负例：B 账号会话不得列出 A 装插件的工具。
5. **不回镜像**：市场 pack 的安装/升级不改变 platform 镜像 tag（对应故事 us-fm-install-without-repack；
   前提是 3 的按需物化）。

## Out of Scope

- 市场计费/分成逻辑不动（购买已按账号，本 change 让安装与其对齐）。
- 预置 builtin packs 的镜像内 bootstrap 保留（公共层该随镜像）。
- 多租户的组织模型（team owner 先复用现有 groups，不新造 ACL）。
