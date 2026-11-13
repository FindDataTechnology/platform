## Context

见 `proposal.md - Why`。约束来自三处：

1. **服务端已经不用改**：`server/routes/voice.js` 是纯转发（multipart `file` + `response_format=json`，
   25MB 上限，凭据按用户绑定 → 部署键回落）。任何一端只要能发一次 multipart，就能用。
2. **三端录音器形状不同但不是三种语义**：web 是事件流 + `Blob`，小程序是 `RecorderManager` 的
   `onStop → tempFilePath`，Expo 是录音文件句柄。**状态机一样，只有「产出物怎么拿到」不一样**——
   所以状态机进 `packages/core`，适配器留在各端。
3. **小程序没有 `fetch`/`Blob`**：上传必须走 `Taro.uploadFile`（`miniapp/src/lib/file-transfer.ts`
   已经在处理同族的三条硬约束：授权头自带、401 静默重登一次、能力不足时隐藏而非点了报错）。
   录音上传照抄这套纪律。

## Goals / Non-Goals

**Goals:**

- 三端一份状态机，行为可测、可对照。
- web 行为逐字节不变（它是既有用户正在用的那条）。
- 失败在本地就被拦下（时长/格式/权限），不打必然失败的网络往返。

**Non-Goals:**

- 不做长音频采集/会议录音（后续 change）。
- 不做说话人分离、声纹、按人路由（后续 change）。
- 不做实时语音对话（流式双向），本期仍是「录完 → 转写 → 填框」。
- 不改服务端任何契约。

## Decisions

### D1 — 状态机进 `packages/core`，适配器留各端

**决定**：`packages/core/src/voice-recorder.ts` 定义 `idle / requesting / recording / transcribing / error`
与事件（`start` / `stop` / `cancel` / `result` / `fail`），对外只暴露一个 hook/类；各端实现
`RecorderAdapter { requestPermission(); start(opts); stop(); cancel(); }`。

**理由**：三端最大的风险是「web 的行为在移动端被悄悄改掉」——如果三份实现，差异只能靠人眼比对。
一份状态机 + 三个薄适配器，差异被压缩到「产出物格式」这一个维度，可以穷举测。

**否决的替代**：每端各写一套（省一次抽象，但 web 的 4 个既有行为要在两处重新验证）。

### D2 — 交互按端惯用，语义按同一套

**决定**：web 保持「点一下开始、再点一下结束」；小程序与 App 用「按住说话、松手结束、上滑取消」。
两端都必须在录音态显示可取消的明确手势与剩余时长。

**理由**：移动端按住说话是肌肉记忆，点击式在手机上别扭；但**状态迁移与副作用必须一致**（不自动发送、
取消零副作用）。所以「怎么触发」按端，「发生了什么」按同一套。

### D3 — 客户端预判：时长 → 体积 → 格式

**决定**：录音时按码率累计估算体积，接近上限即提示并自动停止；录音器不支持的容器直接不提供该档。

**理由**：25MB 上限在 64kbps 的 mp3 下约 53 分钟，实际录音远达不到；真正的失败多是**格式**（某些平台
只能产出 aac/mp4 容器而服务端按扩展名取 mime）与**权限**。预判把这两类失败前移。

### D4 — 上传照抄 `file-transfer.ts` 的三条纪律

**决定**：小程序用 `Taro.uploadFile`，`Authorization` 自带（不走 core 的 HTTP 传输），401 静默重登后
重试一次；上传失败给出可读原因，不自动重试第二次。

**理由**：同族代码已经踩过这三条（见该文件的注释），复制纪律而不是复制代码。

### D5 — 切后台/离开页面：状态不悬挂

**决定**：录音中切后台 → 停止并按「用户取消」处理（不偷偷上传半段音频）；转写中切后台 → 保留请求，
回前台按 `pending` 恢复，超时则落 `error`。

**理由**：小程序在后台可能被系统挂起，「录音中」这个状态在后台没有意义；而转写是服务端在跑，
结果还在路上，丢掉就是白花钱。

## Risks / Trade-offs

- **[三端真机无法进 CI]** 录音器只能在真机验证 → 适配器契约用桩测（可进 CI），真机走查单列一条，
  且走查必须覆盖「拒绝授权」与「切后台」两个负例（这两条在模拟器上最容易被漏）。
- **[`expo-audio` 引入依赖]** Expo SDK 57 下 `expo-audio` 与 `expo-av` 的 API 不同 → 只新增
  `expo-audio`，不引入 `expo-av`；适配器隔离，避免全仓铺开。
- **[web 回归]** 改的是同一份状态机 → 先把 web 现有行为写成回归用例（4 个既有场景），再改结构；
  用例必须先红后绿，避免「重构把 web 改坏而没人发现」。
- **[格式与 mime 错配]** 录音器产出的容器与扩展名不一致会被上游拒 → 客户端按实际容器命名文件，
  不按用户预期命名；错误码 `upstream_malformed` 时给出「换用音频文件入口」的指引。

## Migration Plan

1. 先在 `packages/core` 落下状态机 + 用 web 适配器接管现有实现，跑既有 web 回归用例确认零 diff。
2. 小程序适配器 + 聊天页接入（灰度：入口按 `voice.status` 渲染，未配置即不可见）。
3. App 适配器 + 依赖新增 + 聊天页接入。
4. 真机走查（微信开发者工具 + 真机、iOS/Android 各一台）。
5. 回滚：删入口控件即回到今天；状态机保留无害。

## Open Questions

- 小程序录音的单段时长上限取值（平台能力上限与「一次说话多长算合理」共同决定），运营定；
  spec 只要求「超限时本地拒绝并给可读原因」。
- 移动端是否需要「松手后先给一次确认再转写」（较慢网络下更省流量），留待走查后的产品判断；
  本期按「松手即转写」实现，与 web 一致。

## 附录 A · web 行为基线（任务 1.2 的回归用例清单）

动结构之前先把这 12 条钉成用例；每一条都是今天**实际存在**的行为，不是我希望的行为。
用例必须先在上产代码上跑绿，然后才允许把 web 改接共用状态机。

**插入与状态（`web/src/components/Composer.tsx:128-147`）**

1. 插入语义：转写文本先 `trim`；**空文本是空操作**——不插入、不改状态、不发请求（`:129-130`）。
2. 拼接：已有内容以**单个空格**连接，不覆盖已输入内容，随后 `requestAnimationFrame` 聚焦输入框（`:131-133`）。
3. 成功后回到 `idle`（`:139`）；失败进 `error`，`message` 取 `VoiceError.message`，无则用 i18n
   `composer.voice.failed`，`connect` 原样透传（`:143`）。
4. **凭据型失败会刷新可用性**：`status === 401 || 503` 时调用 `voice.refresh()`（`:146`）。
   —— 这条最容易被重构吞掉，且吞掉后症状是「连上凭据了但入口还在报错」。

**录音（`:153-212`）**

5. `getUserMedia({audio:true})` 失败 → `error` 用 i18n `composer.voice.permissionDenied`，**`connect: null`**
   （权限失败不是凭据问题，不能给「去连接」按钮）（`:157-163`）。
6. 只收集 `ev.data.size > 0` 的块（`:169-171`）。
7. **空录音不发请求**：`onstop` 后 `blob.size === 0` 直接回 `idle`（`:176-179`）。
8. Blob 类型取 `recorder.mimeType || 选中的 mimeType || "audio/webm"`（`:174`）。
9. 停止时若 recorder 已 `inactive` 则只释放轨道（`:194-195`）。
10. **转写中不能开始新录音**：`toggle` 在 `transcribing` 下是空操作（`:197-198`）。
11. 卸载时**丢弃这一take**：先把 `onstop` 置空再 stop，并释放轨道（`:201-213`）——不能因为卸载触发一次上传。

**格式与入口（`web/src/lib/voice.ts`、`:578-590`）**

12. 容器候选顺序固定：`audio/webm;codecs=opus` → `audio/webm` → `audio/mp4`（录 `.m4a`）→
    `audio/ogg;codecs=opus`，全不支持时 mimeType 为 `undefined`、文件名仍为 `recording.webm`
    （`voice.ts:94-108`）。上传字段名固定为 `file`，`credentials: "same-origin"`（`voice.ts:64-69`）。
15. 麦克风与音频文件入口是**两个独立 input**：`composer-audio-input` 带 `accept="audio/*"`，
    永远不进 `composer-file-input` 的文档通路（`:568-590`）。
16. 朗读：单播放器，开始一条会停掉另一条；自动播放被拒 → 该次播放不留残留状态；
    `x-voice-truncated: 1` 表示已截断（`voice.ts:110-169`）。
17. 可用性短路：部署配置 `voice.enabled === false` 时**一次请求都不发**；读不到状态时如实判为不可用
    （`useVoice.ts:49-70`）。

**服务端既有口径（回归时一并对齐）**

18. 超 25MB → `413 too_large`，且**不发起上游请求**（`server/routes/voice.js`）。
19. 停用 → `503 voice_disabled`；无任何凭据 → `503 voice_not_configured`。
20. 用户 key 401 → 绑定标 stale + `401` 带 `connect: {panel: "ciyuan-account"}`；部署 key 401 → `502`
    且**不动任何用户绑定**。

> 若重构后任一条变红：先判断是"web 真的改了"还是"用例写错了"——上产代码上必须先全绿，
> 否则说明用例本身在描述我的想象而不是现状。
