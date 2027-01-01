# 本地 FACET 运行时发布机制

本地 canonical FACET（3155 broker、capability-tick、steward、goal-continue 等）不能直接跑在可变的开发 worktree 上。临时在某个功能 worktree 上验收后忘了切回，就会让本机长期停在旧分支；直接对正在被服务读取的目录 `git checkout` + `npm run build` 也可能让服务读到半成品。

## 运行结构

```
~/.facet/runtime/
  config.json              同步配置（repo / remote / 重启服务 / 健康检查）
  state.json               当前版本、上一版本、最近错误、debounce 状态
  current -> releases/<sha> 原子切换的激活符号链接
  releases/<sha>/          每个 main 提交一份干净、不可变的运行版本
  staging/                 持久 staging worktree（每次 reset 到目标提交后用 APFS clonefile 物化 release）
  leases/<id>.json         长驻服务 wrapper 写的释放租约（heartbeat + TTL）
  bin/facet-service.mjs    所有 launchd 服务共用的稳定启动器
  bin/facet-runtime.mjs    稳定 bootstrap（launchd 入口，尝试 manager.mjs，失败回退 manager.previous.mjs）
  bin/manager.mjs          当前验证过的同步/激活/回滚/清理管理器（来自 release，先 --help 验证）
  bin/manager.previous.mjs 上一个可用管理器备份
  logs/sync.log            同步与激活文本日志
  logs/events.jsonl        结构化 JSONL 事件（构建/激活/回滚/清理/磁盘跳过/manager 更新）
  sync.lock                单写者锁
```

- `facet-service.mjs <release 内相对入口> [args...]` 每次启动时解析 `current`，注入 `FACET_RELEASE_DIR`、`FACET_BUILD_SHA`、`FACET_BUILD_AT`、`FACET_WEB_ASSET`、`FACET_WEB_DIST`、`FACET_PACKS_DIR`、`FACET_PROFILES_DIR`，再执行目标入口。**launchd 只指向这个稳定脚本，不再指向任何开发 worktree。**
- `facet-runtime.mjs sync` 是唯一会变更 `releases/` 与 `current` 的写者：`检查磁盘水位 → fetch origin main → 等 debounce → 用 staging reset + APFS clonefile 物化不可变 release（~1s，失败自动回退 git worktree add；clonefile 超时 180s）→ 构建/复用 web dist → 语法检查 → 兼容契约校验 → 原子切 current → 重启 launchd 服务 → 轮询 /api/health 校验 buildSha → 失败自动回滚到上一版本并写入 rollbackHistory`。只保留最近 `keepReleases` 个版本；即使 `active` 已是最新（no-op 路径）也会调用 prune，让此前被长驻进程/租约钉住的旧 release 在引用消失后自动回收。
- **自保护**：`minFreeBytes`（默认 4 GiB）水位以下 `sync` 会先尝试清理旧 release，仍不够就跳过构建并记录 `lastSkip`；`state.json` / release metadata / lease 使用 `RUNTIME_CONTRACT` 版本契约，未知的新版本会被标成 schema unhealthy 并拒绝覆盖。每次构建的 `build_done` 事件、release metadata 和 sync 日志都会带 `freeBytesAtBuild` / `loadAvgAtBuild`，用于区分算法慢还是磁盘/主机负载饱和。
- **租约**：`facet-service.mjs` 为每个子进程写 `leases/<id>.json`（含 releaseDir / pid / heartbeatAt / expiresAt），每 10 秒续约、退出即删；子进程 re-exec 到新 release 时按 argv 跟随。`pruneReleases` 同时检查活租约与 `pgrep -f <releaseDir>`，任一命中就暂缓删除旧 release；no-op 触发的后台 prune 对“仍被钉住”不重复写日志。
- `/api/health` 在由发布启动器拉起时会带上 `buildSha`、`builtAt`、`webAsset`；普通源码直接启动时仍是原来的 `{ok:true, service:"facet"}`。

## 初始化与配置

```bash
node scripts/facet-runtime.mjs init \
  --repo /Users/chengsishi/finddata/paas-tide \
  --shared-node-modules /Users/chengsishi/finddata/paas-tide/node_modules \
  --shared-web-node-modules /Users/chengsishi/.facet/runtime/deps/web/node_modules \
  --shared-host-web-node-modules /Users/chengsishi/finddata/paas-tide/web/node_modules
```

`~/.facet/runtime/config.json` 主要字段：

```json
{
  "repo": "/Users/chengsishi/finddata/paas-tide",
  "remote": "origin",
  "branch": "main",
  "keepReleases": 2,
  "debounceSec": 45,
  "maxDebounceSec": 180,
  "retryDelaySec": 300,
  "healthTimeoutSec": 60,
  "healthPollMs": 1000,
  "minFreeBytes": 4294967296,
  "leaseTtlMs": 45000,
  "leaseHeartbeatMs": 10000,
  "rollbackHistoryLimit": 10,
  "sharedNodeModules": "/Users/chengsishi/finddata/paas-tide/node_modules",
  "sharedWebNodeModules": "/Users/chengsishi/.facet/runtime/deps/web/node_modules",
  "sharedHostWebNodeModules": "/Users/chengsishi/finddata/paas-tide/web/node_modules",
  "restartLabels": [
    "cloud.finddata.facet-broker",
    "cloud.finddata.facet-capability-tick",
    "cloud.finddata.facet-work-steward",
    "cloud.finddata.facet-goal-continue",
    "cloud.finddata.facet-metrics"
  ],
  "healthChecks": [
    { "name": "facet-api-health", "url": "http://127.0.0.1:3155/api/health", "expectBuildSha": true }
  ]
}
```

> 现阶段为了不复制 2.3G 的 root `node_modules`，release 内 `node_modules/` 是逐项符号链接到共享依赖目录的轻量目录；运行时关键依赖（默认必须包含 `pg`）由 `~/.facet/runtime/deps/root/node_modules` 覆盖，避免可变 checkout 的 `npm ci`/缺包直接打断已激活 release。共享目录和 runtime 覆盖目录都缺少关键依赖时构建 fail-fast 并报清晰错误，而不是切流后才 health check 失败回滚。`/api/health` 与 release metadata 会记录实际构建 SHA 和资产名，确保服务进程身份可验证。

## launchd 约定

canonical 服务（broker / tick / steward / goal-continue / metrics）的 `ProgramArguments` 统一形如：

```text
/opt/homebrew/bin/node
/Users/chengsishi/.facet/runtime/bin/facet-service.mjs
facet/index.js
```

或

```text
/opt/homebrew/bin/node
/Users/chengsishi/.facet/runtime/bin/facet-service.mjs
facet/cli/facet.js
capability tick --space tide --packs-dir packs
```

`WorkingDirectory` 统一为 `~/.facet/runtime`；数据/数据库/端口类环境变量保留在 plist 中，代码路径类变量不再写死在 plist 里，由 `facet-service.mjs` 按 active release 注入。`.sh` 入口由 wrapper 自动用 `/bin/bash` 执行，JS 入口用 node 执行。`bin/facet-service.mjs` 每次激活（含失败回滚）前先 `node --check` 再原子刷新；管理器不会直接被 release 覆盖：release 的 `scripts/facet-runtime.mjs` 先以 `--help` 冒烟验证，通过后才提升为 `bin/manager.mjs` 并把旧版留成 `bin/manager.previous.mjs`，launchd 入口 `bin/facet-runtime.mjs` 是稳定 bootstrap（当前 manager 退出 2 / 崩溃时自动回退 previous）。

Tide 主泵（`cloud.finddata.tide-dispatch`）与辅助 worker（`tide-ci-reader` / `tide-eval` / `tide-eval-replay` / `tide-retro` / `tide-ops-probe` / `tide-pump-heartbeat`）同样通过 wrapper 指向 active release；辅助 worker 保留各自 launchd 触发频率，不放进 `restartLabels`，下一次定时触发自动使用新 release。

`tide-dispatch` 把“代码根目录”和“落地仓库”分开：`tide-launch.sh` 从 `FACET_RELEASE_DIR`（fallback 脚本自身所在树）设 `TIDE_CODE_ROOT`，所有 launcher/子脚本（slot supervisor、sprint supervisor、`tide.mjs`/`tide-run-backlog.mjs`、维护探针）都从 `$TIDE_CODE_ROOT/scripts` 启动，而 `PUMP_WT`（`~/.facet/dispatch/launcher.sh` 约定的 `paas-tide-pump-wt`）继续作为可重置落仓承载 worktree、归档提交与 push；`tide-drive.mjs` / `tide-slot-worker.mjs` 也读取 `TIDE_CODE_ROOT` 作为 lane 代码根。launcher 每拍开始检查 `~/.facet/runtime/current`，发现 release 变化后在该拍边界 `exec` 到新 release 的 `scripts/tide-launch.sh`；sprint supervisor 重启时会按 `sprint-runner.json` reattach 已有 runner，不会重复起 18 槽。`facet-runtime.mjs` 的 prune 会用 `pgrep -f <releaseDir>` 检查仍被长驻进程（例如 detached sprint runner）引用的旧 release，命中则暂缓删除，避免新 release 滚动后把旧 runner 的代码目录删掉。

会向仓库写文件的辅助 worker 也把“代码根目录”和“落地仓库”分开：`tide-ci-reader` 用 `TIDE_CI_READER_REPO` 指向可写的 `paas-tide-ci-reader-wt`（它会在 `openspec/changes/` 下立案并 git commit），并用 `PLATFORM_DATA_DIR` 指到 `paas-tide-ci-reader-wt/data`（否则 `paths.js` 会把可写状态钉到 release 根目录），`tide-ops-probe` 用 `--changes-dir` 指向 `paas-tide-pump-wt/openspec/changes`；代码来自不可变 release，写入仍落在原来的活仓库。`tide-pump-heartbeat` 的 `pump-heartbeat-reader.sh` 在 `FACET_RELEASE_DIR` 下运行探针。

自动同步用独立 LaunchAgent，建议 `StartInterval=60`、`RunAtLoad=true`，执行：

```text
/opt/homebrew/bin/node
/Users/chengsishi/.facet/runtime/bin/facet-runtime.mjs
sync
```

`sync` 内部有 45 秒 debounce（连续提交会合并到下一批）、180 秒最长等待（远端持续高频提交时仍会收敛并构建当前最新提交）与单写者锁；构建失败时 300 秒内不重复重试同一失败提交，可用 `--force` 立即重试。web 前端构建**不在本机跑**（用户 2027-01-02 规则：不允许本地大型构建）：`facet/web` 的生产 dist 由 `.github/workflows/facet-web-dist.yml` 在 GitHub 上构建，artifact 名为 `facet-web-dist-<gitee sha>`（快照提交信息里的 `snapshot: paas gitee/main <sha>`；direct 推送则用自己的 sha）。快照树与 gitee 不是逐字节一致（脱敏会改字符串、快照也可能超前一个提交），所以不能用树内容哈希跨仓对齐；改成按 gitee sha 命名、由 runtime 在自己的 gitee 历史上验覆盖：`webDistArtifactCovers` = artifact 的 sha 是目标的祖先 且 `git diff --quiet <artifact sha> <target sha> -- <WEB_DIST_INPUT_PATHS>` 干净（8 个 web 输入路径，与 workflow 的 paths 过滤对齐）。`sync` 用已登录的 `gh api` 列最近 artifact，挑最新的覆盖项解包进 `runtimeDir/web-dist-cache/<sha>/`（保留最近 3 份）并复制进 release，`meta.webSource=github-dist`；查覆盖项时先扫本地 `web-dist-cache`（GitHub 不可达也能复用）。没有覆盖项不算失败：`sync` 记 `lastSkip.reason="waiting-github-web-dist"` 并保持轮询（不写 `failedSha` 退避、不物化 release），等 GitHub 构建出来即可，避免 18 并发下在本机等 30+ 分钟 vite。旧的真本地构建只在 `runtimeDir/web-build-cache/<cacheKey>` 命中（历史遗留缓存）或显式设 `config.localWebBuild === true` 时才会发生——`web-build-cache` 的 key 覆盖 `facet/web` 除 `public/`、`web/src`、`packages`、`scripts/check-locales.js` 与共享依赖 lock 元数据，纯后端/脚本/文档/`public` 改动直接复用它并把新 release 的 `public/` 覆盖进去。`git fetch` 写入 runtime 私有 ref `refs/facet-runtime/remotes/<branch>` 并在失败时重试，避免与 Tide 等并发 fetch 更新共享 `refs/remotes/origin/main` 时触发 `incorrect old value provided`。

状态面：

- 人看：`http://127.0.0.1:3155/runtime`（独立静态页，展示 active/previous/pending、落后 main、磁盘水位、schema/契约、manager 备份、lastBuild/cache、leases、releases、回滚历史、最近事件，5 秒自动刷新）。
- 智能体读：`GET http://127.0.0.1:3155/api/runtime/status`（与 dashboard 同源 JSON；仅当服务经 `facet-service.mjs` 启动、注入 `FACET_RUNTIME_DIR` 时挂载，普通源码/云端部署 404）。
- 日志：`logs/sync.log`（文本）+ `logs/events.jsonl`（结构化事件，含 `sync_build` / `build_done` / `activate_done` / `rollback` / `sync_skipped` / `manager_updated` 等）。

## 功能预览隔离

功能预览必须使用独立 worktree、独立端口（例如 `PORT=3156`）和独立的临时 `FACET_WEB_DIST`/数据配置，**不得修改 canonical 的 plist，也不得把 3155 的 `current` 指向功能分支**。canonical 3155 永远只跟随 `current -> releases/<sha>`。

## 常用命令

```bash
node ~/.facet/runtime/bin/facet-runtime.mjs status
node ~/.facet/runtime/bin/facet-runtime.mjs status --json
node ~/.facet/runtime/bin/facet-runtime.mjs sync
node ~/.facet/runtime/bin/facet-runtime.mjs sync --force
node ~/.facet/runtime/bin/facet-runtime.mjs activate <sha>
node ~/.facet/runtime/bin/facet-runtime.mjs gc
```