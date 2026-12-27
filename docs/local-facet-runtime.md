# 本地 FACET 运行时发布机制

本地 canonical FACET（3155 broker、capability-tick、steward、goal-continue 等）不能直接跑在可变的开发 worktree 上。临时在某个功能 worktree 上验收后忘了切回，就会让本机长期停在旧分支；直接对正在被服务读取的目录 `git checkout` + `npm run build` 也可能让服务读到半成品。

## 运行结构

```
~/.facet/runtime/
  config.json              同步配置（repo / remote / 重启服务 / 健康检查）
  state.json               当前版本、上一版本、最近错误、debounce 状态
  current -> releases/<sha> 原子切换的激活符号链接
  releases/<sha>/          每个 main 提交一份干净、不可变的运行版本
  bin/facet-service.mjs    所有 launchd 服务共用的稳定启动器
  bin/facet-runtime.mjs    同步/激活/回滚/清理管理器
  logs/sync.log            同步与激活日志
  sync.lock                单写者锁
```

- `facet-service.mjs <release 内相对入口> [args...]` 每次启动时解析 `current`，注入 `FACET_RELEASE_DIR`、`FACET_BUILD_SHA`、`FACET_BUILD_AT`、`FACET_WEB_ASSET`、`FACET_WEB_DIST`、`FACET_PACKS_DIR`、`FACET_PROFILES_DIR`，再执行目标入口。**launchd 只指向这个稳定脚本，不再指向任何开发 worktree。**
- `facet-runtime.mjs sync` 是唯一会变更 `releases/` 与 `current` 的写者：`fetch origin main → 等 debounce → 建 release worktree → 构建 web dist → 语法检查 → 原子切 current → 重启 launchd 服务 → 轮询 /api/health 校验 buildSha → 失败自动回滚到上一版本`。只保留最近 `keepReleases` 个版本。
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

> 现阶段为了不复制 2.3G 的 root `node_modules`，release 通过符号链接复用共享依赖目录；`/api/health` 与 release metadata 会记录实际构建 SHA 和资产名，确保服务进程身份可验证。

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

`WorkingDirectory` 统一为 `~/.facet/runtime`；数据/数据库/端口类环境变量保留在 plist 中，代码路径类变量不再写死在 plist 里，由 `facet-service.mjs` 按 active release 注入。`.sh` 入口由 wrapper 自动用 `/bin/bash` 执行，JS 入口用 node 执行。`bin/facet-service.mjs` 与 `bin/facet-runtime.mjs` 在每次 release 激活（以及失败回滚）时自动从 active release 的 `scripts/` 原子刷新，不需要手工复制。

Tide 主泵（`cloud.finddata.tide-dispatch`）与辅助 worker（`tide-ci-reader` / `tide-eval` / `tide-eval-replay` / `tide-retro` / `tide-ops-probe` / `tide-pump-heartbeat`）同样通过 wrapper 指向 active release；辅助 worker 保留各自 launchd 触发频率，不放进 `restartLabels`，下一次定时触发自动使用新 release。

`tide-dispatch` 把“代码根目录”和“落地仓库”分开：`tide-launch.sh` 从 `FACET_RELEASE_DIR`（fallback 脚本自身所在树）设 `TIDE_CODE_ROOT`，所有 launcher/子脚本（slot supervisor、sprint supervisor、`tide.mjs`/`tide-run-backlog.mjs`、维护探针）都从 `$TIDE_CODE_ROOT/scripts` 启动，而 `PUMP_WT`（`~/.facet/dispatch/launcher.sh` 约定的 `paas-tide-pump-wt`）继续作为可重置落仓承载 worktree、归档提交与 push；`tide-drive.mjs` / `tide-slot-worker.mjs` 也读取 `TIDE_CODE_ROOT` 作为 lane 代码根。launcher 每拍开始检查 `~/.facet/runtime/current`，发现 release 变化后在该拍边界 `exec` 到新 release 的 `scripts/tide-launch.sh`；sprint supervisor 重启时会按 `sprint-runner.json` reattach 已有 runner，不会重复起 18 槽。`facet-runtime.mjs` 的 prune 会用 `pgrep -f <releaseDir>` 检查仍被长驻进程（例如 detached sprint runner）引用的旧 release，命中则暂缓删除，避免新 release 滚动后把旧 runner 的代码目录删掉。

会向仓库写文件的辅助 worker 也把“代码根目录”和“落地仓库”分开：`tide-ci-reader` 用 `TIDE_CI_READER_REPO` 指向可写的 `paas-tide-ci-reader-wt`（它会在 `openspec/changes/` 下立案并 git commit），并用 `PLATFORM_DATA_DIR` 指到 `paas-tide-ci-reader-wt/data`（否则 `paths.js` 会把可写状态钉到 release 根目录），`tide-ops-probe` 用 `--changes-dir` 指向 `paas-tide-pump-wt/openspec/changes`；代码来自不可变 release，写入仍落在原来的活仓库。`tide-pump-heartbeat` 的 `pump-heartbeat-reader.sh` 在 `FACET_RELEASE_DIR` 下运行探针。

自动同步用独立 LaunchAgent，建议 `StartInterval=60`、`RunAtLoad=true`，执行：

```text
/opt/homebrew/bin/node
/Users/chengsishi/.facet/runtime/bin/facet-runtime.mjs
sync
```

`sync` 内部有 45 秒 debounce（连续提交会合并到下一批）、180 秒最长等待（远端持续高频提交时仍会收敛并构建当前最新提交）与单写者锁；构建失败时 300 秒内不重复重试同一失败提交，可用 `--force` 立即重试。web 前端构建按 `facet/web` / `packages/core` / `scripts/check-locales.js` 树与共享依赖 lock 元数据生成缓存 key（`runtimeDir/web-build-cache/`，保留最近 3 份并复制进 release）：只有前端源码变化的提交才真正跑 `npm run build`，纯后端/脚本/文档提交直接复用缓存 dist，避免 18 并发下每次构建 10+ 分钟导致 runtime 跟不上 main。`git fetch` 写入 runtime 私有 ref `refs/facet-runtime/remotes/<branch>` 并在失败时重试，避免与 Tide 等并发 fetch 更新共享 `refs/remotes/origin/main` 时触发 `incorrect old value provided`。日志在 `~/.facet/runtime/logs/sync.log`。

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