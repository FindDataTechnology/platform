# live-stage-safety-zone Specification

## Purpose

直播安全区预设由 `stage-present` 档案声明，切换只改运行态并驱动页面热重排；任意预设下关键内容都在安全矩形内。

## ADDED Requirements

### Requirement: 切换预设只写运行态并热重排页面

`live-stage/server/server.mjs` MUST 把代码树 `ability/stage-present/profiles.json` 当默认值、把当前预设与自定义四边覆盖
持久化到 `LIVE_STAGE_ROOT/layout.json`，并 MUST NOT 改写代码树 `profiles.json`；`/ability/stage-present/profiles.json`
MUST 返回合并后的有效档案。`runtime.js` MUST 轮询该档案并更新 `--safe-*` 与画布等比缩放，MUST NOT reload 页面；
`director.mjs` 的 `layout` 分支 MUST 只调用 `/api/layout`，MUST NOT 调用 OBS 方法。

#### Scenario: A1 douyin-phone → douyin-pc

- **WHEN** `POST /api/layout` 传 `{preset:"douyin-pc"}`
- **THEN** 接口返回新安全区 110/170/40/40，运行态 `layout.json` 生效、代码树不改；页面下一轮轮询即重排且不重载

### Requirement: 任一预设下关键块都在安全矩形内

`pages/stage.html` 在 1080×1920 画布下，标题 `.brandrow`/`h1`、正文 `.sub`、字幕块 `.panel`/`.q`/`.a` 与 `.bar`
MUST 全部落在 `--safe-*` 定义的安全矩形内；`.safe > .canvas` MUST 按 `min(1, safeW/992, safeH/1090)` 等比缩放。

#### Scenario: A2 四个 live 预设逐一切换

- **WHEN** 依次切 `douyin-phone` / `douyin-phone-tall` / `douyin-pc` / `full` 并量取各块 boundingRect
- **THEN** 所有关键块均在安全矩形内（0 越界），画布 scale 等于理论值
