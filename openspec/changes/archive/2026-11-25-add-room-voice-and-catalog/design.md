# Design

## Context

见 `proposal.md` 的 Why。设计上真正决定形状的四条现状：

1. **两个进程、两套库**：房间活在 gateway（`gateway/zhiyu/*`，gateway 自己的 SQLite），岗位音色活在 cell（`server/routes/fleets-db.js` 的 `fleet_members`）。gateway 读不到 cell 的库——但它已经有一条现成通道：`gateway/fleet-room-bridge.js` 以伪造身份采样 owner 自己 cell 的 `/api/fleets/overview`。
2. **`voice-forward.js` 只做 ASR**：它是 gateway 侧唯一与语音上游对话的文件，刻意只解析部署凭据（不碰任何成员的词元账号——房间音频记到某个成员账上是错的，对 guest 更是不可能）。
3. **上游对不认识的音色静默回落**：`sub2api/backend/internal/lanes/audio_tencent.go:355`（非整数回落 101007）、`audio_doubao.go:95-97`（空即默认）。这是「配了不可信」的根因，也是为什么目录准入必须发生在写入侧。
4. **`im-lanes.json` 是现成的「数据随镜像、部署可挂载覆盖」先例**：`gateway/zhiyu/im-lanes.json` 整个目录挂在 `/etc/im-lanes/`，每次读、不重启。

## Goals / Non-Goals

**Goals**

- 「用哪个声音」成为一次有据可查的选择，且三层（座席/岗位/部署）同源于一份目录。
- 填错当场被拒，而不是发出去以后被上游换成默认音还回 200。
- 房间出声只走部署凭据；改动不出片即可生效（目录可挂载覆盖）。

**Non-Goals**

- 不做视频、不做音色克隆、不接 `speed`（上游不生效）。
- 不新建音色库/表：目录是文件，岗位音色是 `fleet_members` 一列。
- 不让 gateway 直连 cell 的 SQLite。

## Decisions

### D1. 目录是文件，不是表；位置与覆盖方式照抄 `im-lanes.json`

`server/voice-catalog.json` 随镜像发布，读时先看挂载覆盖（`VOICE_CATALOG_PATH`，缺省读镜像内那份），整目录挂载、每次读、不缓存进程级结果。

- **为什么不进库**：音色清单是**部署事实**而不是用户数据；它要能被 GitOps 审阅、能被一次挂载替换，且绝不能出现「仓库里有一份、库里又有一份，两份漂移」——这正是工作区反复踩的坑。
- **为什么不像 `voice` 配置块那样存库**：`voice` 块的 `ttsVoice` 是**这个部署选了哪一个**（用户数据，管理员写、可改），目录是**有哪些可选**（事实，随产物走）。二者职责分离。

条目形状：
```json
{ "protocol": "tencent", "model": "tencent-tts", "voice": "101001", "label": "智瑜（情感女）" }
```
`label` 只用于界面；`protocol/model/voice` 三元组是准入键。**默认条目**是 `tencent/tencent-tts/101001`（依据 `docs/handoff/vaas-voice-optimization-2026-10-27.md` 的实测推荐；豆包那条写的是「先补听再决定」，未验过的先不当默认）。

### D2. 配置块的 `ttsModel`/`ttsVoice` 变成「引用一个条目」，但仍保留「两者皆空 = 上游默认」

复合条件比新造一个 `ttsVoiceKey` 字段小得多，也不动 `validateVoiceConfig` 的既有形状（strings ≤120 已是既有规则）。规则：**两者皆有** ⇒ 必须命中同一目录条目；**两者皆空** ⇒ 上游默认（与今天逐字节等价）；**只有一边** ⇒ 拒绝（这正是今天会静默回落的形状）。

### D3. 逐次覆盖走请求体，回显走响应头

`POST /api/voice/speech` 增可选 `{model, voice}`；响应带 `x-voice-used: <model>:<voice>`（或 `x-voice-used: upstream-default`）。**选响应头而不是改 body 形状**：这个端点返回的是裸音频字节，改 body 形状等于破坏「原样回传上游音频」这条既有契约。

### D4. 三层回落放在 gateway 侧解析，取值只来自 `/overview` 投影

- 座席音色：`zy_room_members` 增一列（与 `display/alias` 同级，房间自己决定）。
- 岗位音色：cell 侧 `fleet_members.voice`（JSON 列，照 `input_policy` 四处齐改：建表迁移 → `createMember` → `updateMember` 的 `JSON_COLUMNS` → `deserializeMember`），由 `memberView` 带进 `/api/fleets/overview` 的成员投影。
- gateway 解析顺序：座席列 → overview 投影里的岗位值 → 部署块。**任一层的值不在目录里 ⇒ 跳过该层 + 留可读原因**，绝不使播报失败（这一条是硬约束：目录会随上游变，旧声明必然过期）。
- **「部署块」在 gateway 与 cell 里不是同一份，这条必须写明**：cell 的 `resolveVoiceConfig` 读「存库 → `VOICE_CONFIG` env → 默认」，管理员在设置页保存的值落库；但房间活在 gateway 进程里，gateway **读不到 cell 的库**。gateway 的 `voiceForward.config()` 只读 `VOICE_CONFIG` env（`gateway/zhiyu/voice-forward.js:32`），而生产清单里没有这个 env（`fd-infra-deploy/.../platform.yaml` 无 `VOICE_CONFIG`）。所以房间侧的「部署默认」实际落到**目录的 default 条目**（`tencent/tencent-tts/101001`），而不是管理员在 cell 设置页存的那个音色。这不是缺陷而是两进程的边界；要让房间默认跟随管理员选择，得把 `voice` 块经 `VOICE_CONFIG` env 或一条跨进程读面同步过去——列为 Open Question，不阻塞本期。

### D5. 召唤时把岗位音色写进座席列，而不是每次播报都去查岗位

`fleet-room-bridge` 的召唤计划已经采样了 overview；在 `summonable` 条目上多带一个 `voice`，创建座席时写入 `zy_room_members.voice`。读面不可达时不带该字段，席位照常创建。这样播报路径是纯本地的（gateway 一次 DB 读），不需要 TTS 在时延上再等一次跨进程调用。

### D6. 缓存与额度的键与作用域

- 缓存键 `sha256(text + model + voice + format)`；**进程内 + 落盘**（gateway 的 dataRoot 下），带 TTL（默认 7 天）与总字节上限。缓存的是**成品音频**，不是凭据。
- 字符额度按 `(roomId, 自然日)` 计，默认 20000 字符/日，可在目录同级配置里覆盖。触顶后**只停自动朗读**，点播照旧。
- **为什么不按成员计**：房间是共享的，音频也是共享的；按成员计会让"让张三先点"变成一种额度套利。

### D7. 客户端：一个播放器 + 一个会话级开关

复用 `web/src/lib/voice.ts` 现有 `speechPlayer` 单例（它已经实现「开始一条即停另一条」），扩两点：**队列**（自动朗读依次播放）与**可打断**（点 ▶ / 关开关 / 开始录音都 `stop()`）。自动朗读开关持久化在 localStorage 的**会话键**上（不是账号级）：这是一次浏览器手势的延续，不是账号偏好。

## Risks / Trade-offs

- **[词元 TTS 车道仍不通（`ciyuan-audio-lane-wiring.md` 2026-10-27 记全 403）]** → 出声侧会诚实 502。这是**上游事实**，不是本变更能修的；目录与配置准入、缓存、额度、UI 都能先落并各自验收，唯「真出声」一条要等车道通。
- **[既有部署的 `voice` 配置只填了单边，升级后被烧写拒绝]** → 迁移期读侧宽松（只填一边仍按上游默认运行），写侧严格；迁移计划给一条把旧值映射到目录条目的检查脚本。
- **[目录录了已下线音色（文档明记 `101007` 将出列表）]** → 试听是唯一诚实的判据；目录条目必须带一条试听验收，新条目未试听不得进默认位。
- **[缓存命中但音色其实被上游回落过]** → 缓存键含请求的 `(model, voice)`，不含上游实际用的；所以一旦某条目录条目被上游静默回落，缓存会**固化错误的音频**。缓解：试听验收放在目录变更时做，且 `x-voice-used` 回显请求值——两者配合下，错误在试听时暴露，而不是在缓存里发酵。
- **[自动朗读在热闹房间烧字符]** → 日额度是硬闸，且默认关闭；开自动朗读的房间必须显式开启。

## Migration Plan

1. 先落目录与读侧（配置块、speech 覆盖、试听），保持旧单边值可运行。
2. 用检查脚本打印「当前 `voice` 配置 → 最接近的目录条目」，管理员确认后写入成对值。
3. 岗位音色列上线（默认 NULL = 未声明），`InspectorDrawer` 加下拉。
4. 房间播报开关与 UI；召唤带音色。
5. 回滚：目录与配置都向后兼容（空值 = 上游默认）；`zy_room_members.voice`、`fleet_members.voice` 两列可留空，旧镜像忽略它们。

## Open Questions

- 词元侧 TTS 分组的最终公开模型名与可用音色清单，仍以词元管理侧回告为准（`docs/handoff/ciyuan-audio-lane-wiring.md` 未回填）。这只影响目录**初始条目**，不影响本设计。
- 房间侧的「部署默认音色」要不要跟随 cell 设置页的保存值（见 D4 末段）。现状是它落目录 default 条目；要跟随，需把 `voice` 块经 `VOICE_CONFIG` env 下发或开一条 gateway→cell 读面。本期不做，留给运维按需要决定。
