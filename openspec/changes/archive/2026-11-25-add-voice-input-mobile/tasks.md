> **延后（2026-11-21）**：delta 已于本日合入主 spec voice-lane（此前 main 上缺 delta 却标 skip_specs）。剩 5.1–5.3 需真机走查（微信/iOS/Android 授权、切后台、弱网），非 CI 可覆盖。

## 1. 共用状态机（先钉住 web）

- [x] 1.1 新增 `packages/core/src/voice-recorder.ts`：状态 `idle/requesting/recording/transcribing/error` + 事件 `start/stop/cancel/result/fail` + 取消与超时，验证=单测覆盖全部合法迁移、全部非法迁移被拒（非法迁移不产生副作用）
- [x] 1.2 把 web 现有录音实现改为通过该状态机与 web 适配器驱动，验证=既有 4 个场景（录音插入 / 文件转写 / 不可用无入口 / 失败如实）各一条回归用例全绿，且 `web/src/lib/voice.ts` 的对外行为无 diff（对比改动前后同一请求序列）
- [x] 1.3 `packages/core` 不新增运行时依赖，验证=`packages/core/package.json` 依赖列表零新增

## 2. 小程序适配器与接入

- [x] 2.1 新增 `miniapp/src/lib/recorder.ts`：`RecorderManager` 适配器（请求授权 → start → stop/cancel → 产出于 `onStop`），验证=以桩替身注入录音器，契约测试覆盖 start/stop/cancel/授权拒绝四条路径
- [x] 2.2 上传走 `Taro.uploadFile` + `Authorization` 自带 + 401 静默重登重试一次（照 `miniapp/src/lib/file-transfer.ts` 的既有纪律），验证=401 用例重登后成功、二次失败不再重试且给可读原因
- [x] 2.3 `pages/chat/index` 接入按住说话控件（按住录、松手转写、上滑取消、显示剩余时长），验证=桩环境下四个手势各产生期望状态，取消后零请求
- [x] 2.4 授权被拒后不重复弹系统框、给出「去设置/改用音频文件」的可走路径，验证=拒绝一次后连点三次，系统授权框调用计数为 1

## 3. App 适配器与接入

- [x] 3.1 `app/package.json` 新增 `expo-audio`（不引入 `expo-av`），验证=`app` 构建通过且依赖树中无 `expo-av`
- [x] 3.2 新增 `app/src/lib/recorder.ts`：同上契约的适配器，验证=与小程序共用同一套契约测试断言（同一份用例跑两个适配器）
- [x] 3.3 `app/src/app/(tabs)/index.tsx` 的 composer 接入同一控件，验证=桩环境下状态序列与小程序一致（同一份快照断言）

## 4. 本地预判与降级

- [x] 4.1 时长/体积预判：按码率估算累计体积，接近上限时提示并自动停止，验证=构造超限用例断言零网络请求且给出可读原因
- [x] 4.2 容器不受支持时不提供该档（或直接禁用说话控件、保留文件入口），验证=桩录音器只报 aac 时说话控件隐藏、文件入口仍在
- [x] 4.3 语音不可用（`/api/voice/status` 的 `available=false`）时三端都不渲染入口，验证=三端各一条断言，且不依赖客户端猜测

## 5. 真机走查（不并入 CI）

- [ ] 5.1 微信真机：首次授权、正常录音、取消、拒绝授权后从设置恢复，验证=四项各留一份录屏/截图与一行结论
- [ ] 5.2 iOS/Android 真机：同上四项 + 转写中切后台再回前台，验证=转写结果不丢、控件不悬挂
- [ ] 5.3 弱网：转写 10s 以上仍如实显示 transcribing 并在结果到达后插入，验证=限速条件下走通一条
- [x] 5.4 `openspec validate add-voice-input-mobile --strict` 绿

> **2026-11-21 11:50 登录态实测（不是真机走查，是前置条件）**
> 用 `aloadtree@gmail.com` 登进 platform 后调 `GET /api/voice/status`：
> ```json
> {"available": true, "reason": null, "keySource": "deployment",
>  "config": {"enabled": true, "asrModel": "", "ttsModel": "", "ttsVoice": "", "ttsFormat": "mp3"}}
> ```
> ⇒ **语音服务在生产是可用且已启用的**（`keySource: deployment` 说明凭据来自部署而非用户自填）。
> 5.1–5.3 要验的是三端录音器行为，不是服务可用性；但这条排除了「跑不通是因为服务没开」这一解释——
> 之后若真机上入口不出现，问题必在客户端，不在服务端。

## 归档豁免

归档豁免：2026-11-25 5.1–5.3 需真机（微信/iOS/Android 授权、切后台、弱网限速）与实体设备，非本机可执行。
代码 1.x–4.x 已全部实现且有单测覆盖（共用状态机 + 三端适配器 + 时长/体积预判 + 不可用降级），
delta 已合入主 spec `voice-lane`（openspec validate --strict 绿）。真机走查待有设备时补，不阻塞代码交付。
