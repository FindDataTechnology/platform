# Tasks

## 1. 前置核验（不核就停）

- [x] 1.1 确认 `sha-9364018` 此刻真在 ccr：`skopeo inspect --raw docker://ccr.ccs.tencentyun.com/law-bench/platform:sha-9364018`，或从集群任意节点 `crictl pull` 一次。不在 → 停，改走出片。
  验证：命令成功返回 manifest，digest 以 `sha256:` 开头。（实测：`--override-arch amd64 --override-os linux` → digest `sha256:8f16e1055ff75c1507b8490e4b6f677e4d5d69ec07ee4bbd60c25a36b4e85e2e`，与 platform.yaml 注释记录一致；created 2026-11-19T17:14Z）

- [x] 1.2 核 `sha-9364018` 对应的源码 `3235f2720` 含三支柱三件套：`git show 3235f2720:lib/pack-pillars.js | head -1`、`git show 3235f2720:lib/team-derivation.js | wc -l`（应为 190）、`git show 3235f2720:gateway/packs.js | grep -c derivePillars`（应 ≥4）。
  验证：三条命令输出非空/行数吻合。（实测：首行 `── Three pillars...`；190 行；derivePillars 5 次；preview-pillars 路由 1 处）

## 2. 谦面跟片

- [x] 2.1 改 `fd-infra-deploy/all-services/prod/facet.yaml` 第 82 行的 image tag：`sha-75a3389` → `sha-9364018`，并在注释里写明本片携带的三支柱内容与回滚值 `sha-75a3389`。
  验证：`grep -n 'law-bench/platform:sha-' all-services/prod/facet.yaml` 显示 `sha-9364018`，且与 `platform.yaml` 同片。（实测：facet.yaml / platform.yaml 两份都是 sha-9364018；YAML 解析 2 doc OK）

- [x] 2.2 提交并等 ArgoCD sync，然后**进 pod 核实际镜像**（不看 ArgoCD 徽标）。
  验证：`kubectl -n fd-prod get pod -l app.kubernetes.io/name=facet -o jsonpath='{...imageID}'` 的 digest 与 1.1 的 digest 一致；容器 `Ready` 且重启数为 0。（实测：commit e5df7593 推 gitee/main；pod facet-86b848ff99-5rk9c imageID `sha256:8f16e1055ff75c1507b8490e4b6f677e4d5d69ec07ee4bbd60c25a36b4e85e2e` = 1.1 digest；restarts=0 ready=true。注意 label 是 `app.kubernetes.io/name=facet`，不是 `app=facet`）

- [x] 2.3 核 facet 的 pack 读面真的带上了三支柱。
  验证：`curl -s https://facet.finddatatech.cloud/api/packs?pageSize=1` 取一个 id，再 `curl -s https://facet.finddatatech.cloud/api/packs/<id> | python3 -c "import json,sys;d=json.load(sys.stdin);print('pillars' in d, 'team' in d)"` 输出 `True True`；`POST /api/packs/preview-pillars` 不再 404。（实测：has pillars=True, has team=True；preview-pillars 由 404 → 401 Authentication required，路由已存在）

- [x] 2.4 核两域名同构：同一个 pack 在两个详情页给出相同的段落集合与状态。
  验证：取一个声明了 `memory` 和 `console` 的包（如「投研团队评测舰」），分别在 `platform.finddatatech.cloud` 与 `facet.finddatatech.cloud` 的 `/api/packs/<id>` 上比对 `pillars.memory.state`、`pillars.dashboard.state`、`team.state` 三值逐字相同。（实测：投研团队评测舰 NBUjv3Z8HWNpEjblQzB6Ow 两处均 memory=present / dashboard=present / team=present / roster=2）

## 3. 介绍页文案

- [x] 3.1 改五语 `facetIntro.subtitle` 与 `facetIntro.card.contents.body`，措辞按 design D2/D3：技能 / MCP 引用 / 角色人格，团队模板可另声明记忆、看板与编制，未声明的显式写「未声明」。
  验证：`node scripts/check-locales.js` 通过（键集五语对等）；`git diff --stat web/src/locales` 恰好五个文件、每个两个键。（实测：5 个文件各 2 键；check-locales 输出 `all 5 locales OK`，3883 键对等。保留原词「MCP 引用」而非 design 里误写的「工具面」，同一概念两个名字是净损失）

- [x] 3.2 核介绍页渲染与规格新增的两条场景一致（可选内容写成可声明项；介绍页点名的类别详情页都能渲染）。
  验证：本地 `npm --prefix facet/web run build` 后核 bundle；`grep -o '本包未声明记忆' facet/web/dist/assets/index-*.js | head -1` 有命中（说明镜像里的规格书文案也在）。（实测：build 通过（1902 modules）；bundle 含「团队模板还可声明记忆」×2、「声明了的逐段呈现」×1、「本包未声明记忆」×1、「本包不声明团队编制」×1。dist/ 被 gitignore，Dockerfile 内重建）

## 4. 文案出片与上线

- [x] 4.1 从 gitee/main 切快照出片（不走 cherry-pick），镜像进 ccr 后核 tag 存在。
  验证：`fd-build-channel pick paas` 先判路；出片完成后 `skopeo inspect` 新 tag 成功。（实测：判路指向公开免费线 `FindDataTechnology/platform`；该仓 5be789c1c 的 baseCommit = paas gitee/main 8b8b77d7e（含 a0ad2ba3c），image run success @03:44Z；ccr `sha-5be789c` digest `sha256:e187e307923d1` created 03:47Z。**注**：`scs001/platform-image-verify` 已归档只读，旧 skill 记载的该路线已失效）

- [x] 4.2 `facet.yaml` 滚到新 tag，注释写明含介绍页文案，回滚值记为 `sha-9364018`。
  验证：进 pod 核 digest；`curl -s https://facet.finddatatech.cloud/assets/index-*.js` 里 grep 到新措辞的关键片段。（实测：commit 6d05bea9 推 gitee；ArgoCD refresh 后 spec=sha-5be789c；pod facet-5b5d779bc7-9c4r5 imageID `sha256:e187e307923d1d2d650eeca4b9615408c64400fb6894fcb8303ec24d70c482b9` = ccr digest，ready=true restarts=0）

- [x] 4.3 线上验收：谦面 `#/` 显示新文案，且详情页仍显示三支柱（防止「文案上了、跟片被回滚」的组合态）。
  验证：两件事同一次检查——`#/` 的 subtitle 含新词，且任一团队包详情页有「记忆」「团队编制」段。（实测：线上 bundle `index-ZbvGjv6R.js` 含「团队模板还可声明记忆」×2、「声明了的逐段呈现」×1、旧文案 0 次；同时含「本包未声明记忆」「本包不声明团队编制」；`/api/packs/<id>` 仍返回 pillars=true team=true）

## Workflow follow-up

- 归档本 change 时 `openspec archive align-facet-intro-with-pillar-surfaces` 会把 `facet-platform` 的 delta 同步进主 spec。
- 词汇债（`board` vs `console`）不在本变更范围：4 个已发布包（门店巡检三岗、优化团队、评测团队、蓝图构造师）声明 `board` 但详情页显示「本包未声明看板」，建议另立 change 决定是给发布门加未知顶层键告警、还是把这批包的 `board` 迁成 `console`。
