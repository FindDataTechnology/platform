# Tasks

> 分支：paas `integrate/cellmcp-deploy`（worktree `/tmp/paas-cellmcp`）；openspec 同名分支。
> 本 change 当前只出提案与取证脚本，不动生产安装面；1da/2b 的安装补齐待复议授权后另走实现项。
> 3.1 的 child 握手超时归 harness `diagnose-mcp-streamable-http-ingress-hang`，不在本 change。

## 0. slice10 真机取证（只读）

- [x] 0.1 三 cell 安装面逐层拉取并归类。证据：`notes/2026-12-08-slice10-install-layers.txt`；
  探针 `/tmp/probe-install-layers.mjs`（容器内 stdin 跑，读 `app.db` 与 tool-filter，不写库）。
  入库版：`tmp/probe-install-layers.mjs`（同口径，只读，`--input-type=module` 进容器即用）。
  - 归类：`1da519d4…` 缺 pack 安装（连带 ext 行/预设/filter 面），凭据行已具备；
    `2b043ce0…` 缺 pack 安装且 registry 凭据行为空；镜像能力层排除（同镜像 `sha-5a541e3`）。
  - 源码锚点：`pack-store.js:288-345`（`installMcpRef`）、`:322-327`（`addMcpServer` 写行）、
    `:309-317`（凭据门）、`:482-489`（遍历 manifest.mcpServers）；`db.js:4375`
    INSERT `extension_configs`；`db.js:4689` INSERT `installed_packs`。

## 1. 复验脚本预置（harness 传输修复合片后一条命令重跑）

- [x] 1.1 `scripts/verify-cellmcp-rollout.mjs` 输出三层安装检查：`extension_configs` 承诺行、
  `installed_packs` manifest allowTools、tool-filter 暴露面、registry 凭据行；跨 cell
  installed_tools 数量与名称 parity 比对，缺层逐 cell 点名到 server/tool。
  - 实装五层：`pack` / `config` / `credential` / `exposure` / `patch`（`patch` = `mcp.patch.yml`
    声明，`credential` = `credentialRef=registry` 时的 `user_registry_credentials` 行）。
    状态四值 `present | missing | n/a | unknown`；**读不到记 unknown，不冒充 missing**（含
    `app.db` 打不开、`tool-filter.json` 解析失败、`mcp.patch.yml` 坏掉）。
  - 采集与判定分开：容器内 `tmp/probe-install-layers.mjs` 只读采快照（快照契约见
    `notes/install-surface-snapshot.md`），判定端零依赖。这样本机无 `node_modules` 也能复跑判据。
  - selftest 覆盖空 DB 行与全量六工具集，共 15 条：
    `node --test scripts/verify-cellmcp-rollout.mjs` → `# pass 15 / # fail 0`。
    其中「三 cell 同包装齐 → 六条一致、`match=true`」一条钉住 spec 主场景（判据要能过，
    不能只会报红）；「manifest/top 面各少一条」两条钉住工具级点名。
  - biome 0 error（2.6.9 跑仓库 `biome.json`）：
    `biome check scripts/verify-cellmcp-rollout.mjs tmp/probe-install-layers.mjs` → 仅配置
    schema 版本提示（`2.5.11` vs `2.6.9`），无 lint 诊断。
  - 离线门：`node scripts/check-syntax.mjs` → `✓ 754 个运行时文件语法合法`；新增文件不在单测
    发现面 `scripts/test-*.mjs`（`scripts/unit-shard.mjs:35`）内，不影响既有分片。
    **全量离线套件本工作树跑不了（无 `node_modules`），交 CI 判。**
- [x] 1.2 反向自证用例：3fdc 现状为正对照（安装层齐全，传输状态另列），1da/2b 为负对照
  （manifest 无 commitment allowTools，被标出）；判据不把传输握手问题计入安装缺口。
  - 夹具 `notes/fixtures/reconstructed-slice10-3cell.ndjson`（按 `notes/2026-12-08-slice10-install-layers.txt`
    对照表复刻、经探针真读 sqlite 产出；**不是线上 dump**）。
  - 正对照单跑：`--cell 3fdc7b8e8ac03b68` → `VERDICT OK`、退出码 0；逐层输出里
    `transport unregistered state=reconnecting lastError="Error: MCP operation timed out"`
    **只出现在 transport 行，未进 gaps**。
  - 负对照单跑：`--cell 1da519d4c1c0bf89 --cell 2b043ce050ca134c` → 退出码 2；1da 被点名
    `pack/config/exposure/patch` 四层（`credential present`，凭据层具备）；2b 额外被点名
    `credential`（凭据行空）。三 cell 合跑 `parity MISMATCH`，`absent` 点名 1da/2b。
  - selftest 同名用例把这条判据钉在导出函数上（`反向自证：3fdc 正对照不被传输问题误标…`）。

## 2. 安装面补齐（待复议授权，未实现）

- [ ] 2.1 承诺包在 1da/2b 的安装落地路径明确：经 pack 安装流写 `installed_packs` 行 +
  `extension_configs` 行 + 预设/filter 面；`2b043ce0…` 另补 registry 凭据行。实现与
  生产改动需授权后另开提交，本 change 提案阶段不预支。
- [ ] 2.2 补齐后复验：三 cell parity `match=true`，六工具名集合一致；3fdc 传输修复后
  再由 `converge-mcp-child-tool-registry` 3.1 勾承诺工具注册。
