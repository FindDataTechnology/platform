# Tasks

## 1. 构建面

- [x] 1.1 新增 `Dockerfile.facet`（两阶段；runtime 只装闭包 + 薄 SPA；单角色 CMD）
- [x] 1.2 `facet-image.yml` 改用 `Dockerfile.facet`，paths 扩到闭包依赖目录
- [x] 1.3 `scripts/check-facet-image-modules.mjs` 支持整目录 COPY 判据（+ 自测）
- [x] 1.4 体积门（`SIZE_BUDGET_MB=1000`）与角色自证冒烟（`/api/health` → `service:"facet"`）

## 2. 发布面

- [x] 2.1 `fd-infra-deploy/tools/relay/repos.conf` 登记 `law-bench/facet`
- [x] 2.2 `tools/deploy-relay.sh` 派生到 cheap9 节点并核对 `/etc/tcr-relay/repos.conf`（2026-12-21 已派生，sha 两侧一致）
- [ ] 2.3 首片出片：GHA `facet-image` 绿（记录体积与 digest）
- [ ] 2.4 ccr 硬门：`skopeo inspect ccr.../law-bench/facet:facet-<sha>` 通过

## 3. 部署面（GitOps）

- [ ] 3.1 `all-services/prod/facet.yaml` image 换成 `law-bench/facet:facet-<sha>`
- [ ] 3.2 ArgoCD hard refresh + `rollout status deploy/facet`
- [ ] 3.3 线上验证：`/api/health` `service=facet`、`/api/packs` 200/401、市场首页 200

## 4. 验证（真跑路径，按 AGENTS.md「验证真实性」点名）

- [ ] 4.1 **真构建**：`docker build -f Dockerfile.facet` 产出镜像（GHA runner，真 FS/真网络拉依赖）
- [ ] 4.2 **真启动**：容器内 `node facet/index.js` 起进程、答 `/api/health`（真进程 + 真端口）
- [ ] 4.3 **真读库**：`/api/packs` 在 AUTH_MODE=none 下走真实 packs 路由（真 SQLite/内存注册表）
- [ ] 4.4 **真部署**：cheap-8 上 pod Ready、`crictl images` 体积记录、市场面 200

## 5. 说明与台账

- [x] 5.1 `docs/facet-image.md`（边界、数字、出片/上线/回滚、与 packs 的关系）
- [ ] 5.2 上线后回填 `docs/facet-image.md` 的「发布记录」表（sha / digest / 体积）
