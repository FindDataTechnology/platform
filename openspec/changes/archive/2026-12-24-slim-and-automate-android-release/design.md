# Design

## Context

- `app-build.yml` 的 `apk` job：`npx expo prebuild --platform android --no-install` → `./gradlew assembleRelease --no-daemon` → 拷 `app-release.apk` 为 `yizuo-<ver>.apk`。无 `-PreactNativeArchitectures`，故为 universal。
- `app-e2e.yml` 的 `apk` job 已用 `-PreactNativeArchitectures=x86_64`（仅模拟器），说明「按 ABI 构建」在本仓 prebuild 流程可行。
- `scripts/mobile-release-sync.mjs`：取 Release 的单个 `.apk`、算 sha256、rsync 到 `/dl/app/<ver>/`、合并写 `app-releases.json`、对清单 URL 做 HEAD 校验。当前 `pickApkAsset` 假定单 APK。
- 下载落点是 cheap3 `/srv/dl/app/`，CI runner→cheap3 直连 SSH 历史上不可达（见桌面 dl-publish 的实锤）；桌面产物走 `hkccr` 镜像轨 + relay 侧 docker pull。

## Goals / Non-Goals

**Goals:**
- 公开产物按 ABI 拆分，单包体积显著下降。
- 清单带 ABI，下载页/查新能按 ABI 选包。
- 版本推进后清单自动前移，手工同步降级为兜底。

**Non-Goals:**
- 不改客户端配对/聊天等业务逻辑。
- 不用 App Bundle(.aab)（走商店分发，与 GitHub Release 直链模型不符）。
- 不在 workflow 里裸放主机 SSH 口令（凭据边界见 D3）。

## Decisions

### D1. ABI 拆分方式：prebuild 的 `splits` 或多次 `-PreactNativeArchitectures`

在 `app/android/app/build.gradle`（prebuild 生成，用 `app.json`/config-plugin 持久化，避免手改生成物丢失）开启 `splits { abi { enable true; reset(); include "armeabi-v7a","arm64-v8a" } }`，或对每个 ABI 跑一次 `./gradlew assembleRelease -PreactNativeArchitectures=<abi>`。首选 `splits`：一次构建出多个带 ABI 后缀的 APK，产物名天然含 ABI。持久化通过 config-plugin（与现有 `app/plugins/allow-http.js` 同模式）写 `build.gradle`，避免 `expo prebuild` 重置。

**备选**：多次 gradle（更慢、产物命名要自己拼）。除非 `splits` 在 RN 0.86 新架构下有已知坑，否则不用。

**落地定案（2026-12-09，实现期；未跑构建，判据是 RN 0.86 源码 + 本仓 e2e 车道的既有用法）**：`splits` 在本仓拿不到「只编译两个正式 ABI」的效果——RN 0.86 的 gradle 插件只在 `splits.abi` 关闭时才把 `reactNativeArchitectures` 写进 `defaultConfig.ndk.abiFilters`（`NdkConfiguratorUtils.kt`：「abiFilters and split ABI are not compatible each other」；该属性也只在这一处被消费）。开了 `splits` 等于把 ABI 选择交回 AGP 的 include 列表，四个 ABI 全编译（e2e 车道 all-ABI 撞磁盘的既有实证）。`abiFilters` 正是本仓 e2e 车道已在跑的那条路（`-PreactNativeArchitectures=x86_64`），故按上面备选落地：每个正式 ABI 跑一次 `./gradlew assembleRelease -PreactNativeArchitectures=<abi>`，产物 `yizuo-<ver>-<abi>.apk`，CI 再从包里反查 `lib/<abi>/` 证明没有混入别的 ABI（不靠「但愿 gradle 参数生效」）。代价是两次 gradle，第二次复用 JS bundle 与缓存，仍比历史 4-ABI 单次构建轻。

### D2. 清单/资产：`abi` 字段 + 多条 calibre

`app-releases.json` 的每个 release 由「一个版本一条」变为「一个版本 × ABI 多条」，每条带 `abi`；或一条 release 带 `artifacts:[{abi,...}]`。选后者（`artifacts` 数组）以保持「一个版本一条」的语义不破（查新读顶层 `version`）。`pickApkAsset` 扩为「按 ABI 选资产」。

### D3. 自动同步：tag 事件 → 同步作业；落点走镜像轨

tag 构建把按 ABI 的 APK 挂到 GitHub Release 后，触发同步：优先复用桌面已证明的 **hkccr 镜像轨**（把 APK 打进 scratch 镜像 → relay 侧 docker pull → cp 到 `/srv/dl/app/`），因为 CI→cheap3 直连历史上不可达。若镜像轨对本 change 过重，则用受限 deploy key + `rsync` 并在 design 记录该选择。无论哪条，写前对每个 URL 做 200 校验，失败不前移。手工 `mobile-release-sync` 保留。

**备选**：把主机凭据放进公开仓 secrets 直连 ssh。否决——公开仓 secrets 与生产 SSH 面是本项目反复拒绝的模式。

**落地定案（2026-12-09，实现期）**：取镜像轨。`app-build.yml` 的 `dl-publish` 档（仅 `app-v<正式版本>`）把「两个 APK + `entry.json`（体积/sha256 已算好）+ `mobile-dl-apply.mjs`」打成 `hkccr.ccs.tencentyun.com/yizuo/android-apk:<ver>` 与移动 tag `:apply`；下载主机侧 `docker pull` 后跑 `node /bundle/apply.mjs --root /srv/dl`——拷包 → 逐 URL 验 200 → 原子替换清单，校验失败清单不动。CI 侧另跑一次镜像内 `--dry-run` 冒烟，确保「镜像里的应用脚本真能跑」。主机侧那条命令需要在 cheap3 上装一次 timer（一次性运维，**尚未装**）才算全自动；装好前清单仍靠手工 `mobile-release-sync.mjs` 前移（兜底路径共用同一个 entry 构造器，不产生第二种形状）。

### D4. 版本单一源不变

版本仍以 `app/app.json` 的 `expo.version` 为唯一源（`add-mobile-distribution` D3 既有决定）；`version:sync` + `test/version-sync.test.mjs` 继续拦住漏改。

## Risks / Trade-offs

- **splits 在 RN 新架构的兼容性**：需实测 `assembleRelease` 出带 ABI 后缀的多包并能装。缓解：先在 CI 跑一次对比，产物名/大小记台账。
- **镜像轨多一跳**：把 APK 打进容器再取出的时间成本。缓解：APK 体积拆分后单包更小，镜像轨更快；且只在 tag（发布）时走，不进每 push。
- **清单 schema 变更**：查新客户端读 `artifacts` 需兼容旧扁平项。缓解：客户端 `app-updates.ts` 同时接受旧 `url` 与新 `artifacts[]`，并在测试里钉住。
- **ABI 选错设备装不了**：下载页需正确标注。缓解：`armeabi-v7a` 保底覆盖旧机，`arm64-v8a` 主导新机；不提供 universal 作为公开主路径但可保留一个兜底包（可选，设计里标注）。
