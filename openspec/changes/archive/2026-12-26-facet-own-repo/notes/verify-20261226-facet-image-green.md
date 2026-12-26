# facet-own-repo 3.1 复核：facet 独立仓 facet-image CI 已真跑绿（2026-12-26 18:29 CST）

## 结论（解除 BLOCKED(needs-environment)）
- `FindDataTechnology/facet` 是 PUBLIC 仓、默认分支 `main`；`facet/index.js` 存在，workflow `facet-image`（`.github/workflows/facet-image.yml`）为 active。
- `facet-image` 最近一次真跑绿：**run 51934082666**（head `5761439ef447`，2026-12-26T10:29Z / 18:29 CST，conclusion=`success`）。
  - `Facet runtime modules in image` success
  - `Build image (load, no push)` success；`facet image size: 447MB (426MiB) [sha-5761439]`（预算 1000MB）
  - `Facet smoke (/api/health + /api/packs)` success：`facet smoke: /api/health healthy after ~5s: {"ok":true,"service":"facet"}`；`GET /api/packs -> 200`
  - 已推 `hkccr.ccs.tencentyun.com/finddata/zhiyantai-facet:sha-5761439` + `:main`（digest `sha256:b6304752ff2339ca37d02d20d0dcbcbda710409b031d2c41f38752b54ca7df3b`），铸不可变 tag `facet-5761439`。
- 前一次绿 run：**51933900412**（head `6f2f90c459f2`，tag `facet-6f2f90c`，digest `sha256:83a093b4f99674719ab806a1c0fcfbe28155eba8f86631e90b507e8bda834798`，同 447MB、同 smoke 结果）。
- 验收命令实证：
  - `gh api repos/FindDataTechnology/facet/contents/facet/index.js --jq .name` → `index.js`
  - `gh api repos/FindDataTechnology/facet/actions/workflows --jq ...` → `facet-image .github/workflows/facet-image.yml active`
  - `gh api repos/FindDataTechnology/facet/actions/runs?per_page=1` → 51934082666 `success`

## 从红到绿的根因链与修复
1. repo secrets `TCR_USERNAME` / `TCR_PASSWORD` 已配（2026-12-26T09:23Z）后 login 通过，但暴露独立仓只有 `facet/**`、`packages/facet-*/**`、`.github/workflows/facet-image.yml`；`facet-image` 在 `Facet runtime modules in image` 报缺 `scripts/check-facet-image-modules.mjs`，根上是 split 镜像范围没覆盖 `Dockerfile.facet` 的构建输入。
2. paas-tide 修复（gitee/main）：
   - `638b1d1ca5`：`tools/split-facet-repo.mjs` 镜像范围扩为 `Dockerfile.facet` 全部构建输入——`facet/**`、`packages/**`、`gateway/**`、`server/**`、`lib/**`、`fd-payments/**`、`scripts/**`、`rbac/**`、`packs/**`、`site-plaza/**`、`web/**`、`services/search-relay/scoped-token.js`、`.github/workflows/facet-image.yml`、`Dockerfile.facet`、`.dockerignore`、根运行态 `*.js` / JSON / `package*.json`；`openspec/`、`docs/`、`AGENTS.md`、其他 workflow、`services/search-relay/keys.json` 继续排除；同步更新 `tools/split-facet-repo.test.mjs` 正反 fixture 与 mirror / facet-image workflow paths。
   - `d045c38a76`：补 `app/src/**` 与 `miniapp/src/**`——`facet/web` build 前置 `scripts/check-locales.js` 要读 `app/src/i18n` 并扫描两棵源树，否则 `Build image` 红在缺 `app/src/i18n`。
   - 本地独立镜像树演练：`node scripts/check-facet-image-modules.mjs --dockerfile Dockerfile.facet`、`node scripts/check-locales.js`、root/web/facet/web `npm ci` + `npm --prefix facet/web run build` 全过；Dockerfile 显式 COPY 输入无缺失。
   - 并行会话在 main 的旧启动链修复一并进入本次绿跑：`e0a86395e7`（facet smoke 自带 PostgreSQL service）、`006b1050c5`（FACET-only 全域 PG 兜底 + 可写数据目录）、`a733332ca2`（基线迁移不再硬绑 `OWNER TO platform`）、`314e1361fa`（facet 自举先建完整 platform schema 再补 facet 表，避免精简 fleets 抢建）。
3. 产物去向：`hkccr.ccs.tencentyun.com/finddata/zhiyantai-facet:main` / `facet-5761439` 已由 GHA 推送；cheap9 `tcr-relay` 当时卡在 `zhiyantai-platform` 重试，已用本机 skopeo 把 `facet-5761439` 与 `main` 从 hkccr 回灌 ccr，`skopeo inspect --raw` sha256 两边逐字节一致（`facet-5761439`=979c2d59…，`main`=abf12f29…），ccr tags 现含 `facet-5761439`、`main`（relay 后续轮次幂等跳过）。
