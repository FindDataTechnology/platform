# Design

## Context

见 `proposal.md`。现状约束：发布道是 cheap-3 上的 RustFS（tailnet `100.64.0.10:9000`），
由 hkccr 上的 `yizuo/desktop-releases:current` OCI 镜像经 cron 拉取落地；官网安装器走
`platform.finddatatech.cloud` 的静态下载面（Caddy + `/srv/dl`），由 `scripts/release-sync.mjs`
在运维机手动 rsync。客户端通道 URL 读 `settings.json` 的 `DESKTOP_UPDATE_URL`，默认值硬编码在
`electron/updater-core.js`。

## Goals / Non-Goals

**Goals**
- 公网客户端能读到发布道并完成查新/下载。
- 预发布不可能进发布道；三向版本漂移可机检。
- 签名就绪 = 自动安装自动启用，不需要人再改代码。
- Intel Mac 拿到 x64 包；升级走差量。

**Non-Goals**
- 不自建公网对象存储/CDN；不引入签名密钥体系（沿用现有证书 secret）。
- 不做灰度/多通道（beta 通道）——lane 仍只有一条正式道。
- 不解决「lane 单份、无法回滚到旧版本」的结构问题（见风险）。

## Decisions

**D1 公开 lane 复用官网静态下载域，不暴露 RustFS。**
发布道由 `release-sync.mjs`（运维机、已有 dl 主机凭据）落地为
`/dl/platform/lane/latest.yml` + `latest-mac.yml` + `latest-linux.yml` + 安装器。
客户端默认通道改为 `https://platform.finddatatech.cloud/dl/platform/lane`。
备选：把 RustFS 加证书暴露公网——需要新证书、鉴权、备份与责任面，收益仅「少一次 rsync」。

**D2 发布门放在发布班（`release.yml`）而不是分发 worker。**
发布班从 tag 推导版本：带预发布标记（含 `-`）→ 硬失败；并从发布道读当前版本要求严格递增。
备选：只在 sync worker 拦——产物已经推到 `:current`，等于晚了一步。

**D3 三向对账引入 `channel.json`（实现期修订：第三边改用 tailnet 兜底道）。**
`release-sync.mjs` 在 rsync 的同时写 `/dl/platform/lane/channel.json`（`{version, released_at, tag}`）。
`desktop-lane-check.sh` 比较：公网 lane ↔ `channel.json` ↔ **tailnet 兜底道**。三边规则：
任一侧带预发布标记 → FAIL；公网 lane 与 channel.json 不等 → FAIL（同一次发布写出的两份）；
兜底道落后于公网 lane → FAIL（兜底用户会被留在旧版），超前 → OK 但记一行
「fallback ahead」（等下次公开发布时收口）。
原设计的第三边是 hkccr 中继镜像，实现时改掉：中继是运输层而非客户端可见面，它自己的
断链已由 `desktop-lane-sync.sh` 的连续失败计数覆盖；真正会让用户读到错版本的是两条 lane
（旧安装包默认读 tailnet，新安装包默认读公网）。备选：让 worker 读 `fd-official-web` 仓的
JSON——worker 上没有该仓，且引入第二次网络依赖。

**D4 架构选择用产物名后缀匹配运行架构。**
更新目标解析改为：按 `process.arch` 在元数据的 files 里找 `-arm64` / `-x64` 后缀的产物；
找不到匹配时进入具名状态（无本机架构包），不退回 `files[0]`。

**D5 签名事实随产物走。**
发布班在构建后写 `resources/build-flags.json`（`{signed: true|false, notarized: ...}`），
主进程从 `process.resourcesPath` 读；macOS 上再用 `codesign --verify` 兜底确认。删除
`process.env.DESKTOP_SIGNED` 这一无人设置的开关。备选：只读 `codesign`——启动多一次子进程，
且 Windows 无对应物；备选：只在 CI 补环境变量——运行时装的是产物，不是 CI 环境。

**D6 差量：自研 yml 生成器补 `blockMapSize`。**
`gen-desktop-latest-yml.mjs` 现有实现显式排除 `.blockmap`。改为：把同名 `.blockmap` 的字节数
写进对应 file 条目的 `blockMapSize`，并把 `.blockmap` 一起放进 lane。NSIS 客户端据此走差分。
备选：改用 electron-builder 自产 yml——其内容依赖 publish 配置，不可控。

## Risks / Trade-offs

- [lane 只有一份 `:current`，回滚要重打 tag] → 保留 dl 域上的历史版本目录；回滚 = 用旧版本产物重建 `:current` 并重跑 sync。写进 RELEASE_CHECKLIST。
- [公网 lane 无鉴权，任何人可读元数据与安装器] → 与安装器公开下载一致，不新增暴露面；完整性由 sha512 保证。
- [三向对账依赖 `channel.json` 先于 lane 更新写入] → 顺序固定为「写 channel.json → 写 lane → 校验」，对账按最终一致判定，漂移窗口以一个 cron 周期计。
- [blockMapSize 依赖 electron-builder 产物稳定] → 生成器对缺失 blockmap 的产物退化为全量（不写该字段），不阻塞发布。
- [签名兜底 `codesign --verify` 在 CI 上无证书时会误判] → 只在产物声明 signed 时才校验，声明与实测不一致时降级并留痕。

## Migration Plan

1. 先在 dl 域铺 lane 路径（复制当前正式版本产物 + 元数据），验证 HTTPS 可读。
2. 客户端默认通道切到新 URL（旧默认地址保留为内部兜底常量）。
3. 切一个正式版本（版本号 bump + tag），让发布班覆盖 `:current`，sync worker 落地，顺便把
   lane 里的 `1.3.29-test` 顶掉。
4. 对账探针改三向并接入日巡；旧「仅 lane↔relay」判定下线。
5. 回滚：客户端通道 URL 可由 `settings.json` 覆盖，必要时指回旧地址。

## Open Questions

- 是否需要保留一条 beta 通道给内部试用（当前用 `-test` 版本手工顶替，已被本变更禁止）？
  这属于发布策略，不改变本次实现；留待产品确认后单独提案。
