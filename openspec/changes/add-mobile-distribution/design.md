# Design

## Context

见 `proposal.md`。现状：`app-build.yml` 在每次落 main 时出未签名「release」APK（debug
keystore）并只留 workflow artifact；签名/正式包走 EAS（`eas build --profile release`），
EAS 产物按口径挂 GitHub Releases；官网下载页目前只有桌面平台；apm 版本在
`app/app.json`（`expo.version`，运行时 `Constants.expoConfig.version` 读的就是它）与
`app/package.json`（`version: 1.0.0`）两处且不一致。

## Goals / Non-Goals

**Goals**
- Android 有一条不需要任何账号的公开获取路径，且用户能知道有没有新版本。
- 版本号只有一个事实源，官网/客户端/产物不再对不上。

**Non-Goals**
- 不做应用商店上架（Google Play / App Store）。
- 不做 OTA（`expo-updates`）与静默安装。
- 不解决 iOS 分发（阻塞在付费开发者账号）。

## Decisions

**D1 复用同一个官网静态下载域，移动端独立清单。**
产物落 `/dl/app/<version>/<file>.apk`；清单落 `/dl/app/app-releases.json`（`schema` +
`releases[]`，字段含 version/released_at/filename/size/sha256/url/prerelease）。与桌面快照
同族但不共用文件——两者的平台与字段集不同，共用会逼出一堆可选字段。
备选：把移动端塞进桌面 `desktop-releases.json`——官网校验器的平台白名单会被撑坏。

**D2 发布接力复用运维机的 `release-sync` 路径，不新开 CI→主机的秘密通道。**
新增 `scripts/mobile-release-sync.mjs`：从指定 GitHub Release 取 APK → 算 sha256 → rsync 到
dl 域版本目录 → 合并写清单（同版本替换 = 可重跑）→ 校验清单。与桌面发布同一把运维凭据、
同一节拍。备选：CI 直传 dl 主机——要在 GitHub 上放 SSH 私钥，且失败语义更难查。

**D3 版本单一来源 = `app/app.json` 的 `expo.version`。**
`app/package.json` 的 version 由脚本同步；加一条单测断言两者相等（防止再次漂移）。
发布流程 bump 版本 → 构建 → 产物名带版本 → 清单写同一版本。

**D4 查新只给链接，不自装。**
Android 侧载要用户确认「未知来源」；应用内只展示版本号与打开浏览器。备选：下载后用
FileProvider 调起安装器——多一套权限与一条失败路径，收益仅是省一次点击。

**D5 iOS 结构性缺席。**
官网下载区的 iOS 条目只在清单里存在 iOS 产物时渲染；当前清单不含 iOS，因此不渲染。
文档写明前提（Apple Developer Program）与可选路径（TestFlight / App Store / 自编译）。

## Risks / Trade-offs

- [debug keystore 签出的「release」APK 不适合长期分发] → 本变更只把现有 APK 路径打通；正式签名（自有 keystore 或 EAS）作为发布前置在任务里单列，未就绪时清单标 `prerelease` 或不出清单。
- [侧载 APK 的更新要靠用户手动点] → 查新入口 + 版本号可见是当前能做到的最大诚意；OTA 另案。
- [清单与产物可能不同步] → `mobile-release-sync` 先写产物再写清单，并对清单里的 url 做一次 HEAD 校验。
- [版本号手改回潮] → D3 的相等断言进单测，红了就是有人绕过流程。

## Migration Plan

1. 先跑一次 `mobile-release-sync` 把当前正式 APK 与清单铺到 dl 域，人工验证下载与校验和。
2. 官网下载页加 Android 条目（跨仓，随下一次站点发布）。
3. App 设置页查新随下个 APK 版本生效（旧版本没有该入口属预期）。
4. 回滚：清单删除该版本即可；已下载的 APK 不受影响。
