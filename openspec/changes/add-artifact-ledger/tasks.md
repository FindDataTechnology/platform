# Tasks: add-artifact-ledger

- [x] 定义 Artifact 纯核心契约、渲染器注册表、revision 规则与发布门禁（`lib/artifact-ledger.js`）
- [x] 实现 PG 存储三张表、事务评审/发布/归档与租户隔离（`lib/artifact-ledger-store.js`）
- [x] 接入 HTTP 路由与 CLI 命令（`facet/artifact-routes.js`、`facet/cli/artifact-commands.mjs`、`facet/cli/facet.js`）
- [x] 人侧看板 `/artifacts` 与观测看板/内置 dashboard 入口
- [x] 纯核心 / 路由 / CLI 测试（含新鲜度、同毫秒顺序、旧审批失效、发布门禁）
- [x] 真实 PG + Facet 3399 运行验证、架构图登记/评审/发布、看板截图
- [x] 新增 `packs/architecture-artifacts` 三个技能与开源范式参考，通过结构闸与 manifest 校验
- [x] 重新生成 RBAC host 路由并收编 `/api/artifacts*`
- [x] 更新 Tide 产品架构图 v4（协作面加入“成果与产出物”）并登记为 Artifact 新 revision
- [x] 编写 `docs/artifact-ledger.md` 与本 change 规范
- [x] 提交并推送分支（合并/归档由 Tide 收口）