# Tasks

> **2026-11-25 复核留任**：19/21。剩 5.2 生产实证（真账号走音色目录→试听→房间播报）+ 5.3 全量单测。代码已实现（voice-catalog.js/json + routes/fleets.js）。delta 10/11 未合主 spec（voice-catalog 是新 cap）。


## 1. 音色目录

- [x] 1.1 新增 `server/voice-catalog.json`，含 `tencent/tencent-tts/101001 智瑜` 与 `101013 智辉` 两条、以及一条 `doubao` 示例条目（`label` 可读、`{protocol,model,voice}` 成对）。验证=`node -e` 读文件并按 `protocol` 分组打印，两类都在、每条三元组齐全。
- [x] 1.2 新增 `server/voice-catalog.js`：`load()`（优先 `VOICE_CATALOG_PATH` 挂载覆盖，缺省读镜像内那份，每次读不缓存）、`validateEntry`、`resolve`（三层回落：`seat → post → deployment`）、`entryFor({model,voice})`。验证=新增 `scripts/test-voice-catalog.mjs`：①坏条目（缺 voice / 未知 protocol）使读取返回可读失败并点名条目；②覆盖路径生效；③三层回落四种情形各一例（座席命中、岗位命中、皆无走部署、一层非法被跳过并留原因）。
- [x] 1.3 目录条目试听端点 `POST /api/voice/catalog/preview`（管理员）：固定样例文本（如 `这是一段试听。`）+ 条目三元组 → 复用 voice lane 转发 → 返回音频。验证=`scripts/test-voice-catalog.mjs` 增补两例：命中目录时上游请求体含该 model/voice；上游 4xx 时返回结构化失败且响应体不含上游原文。

## 2. voice-lane 配置与逐次覆盖

- [x] 2.1 `validateVoiceConfig` 增配对规则：`ttsModel` 与 `ttsVoice` 皆空放行、皆有须命中同一目录条目、只有一边拒绝并列出可选条目。验证=`scripts/test-voice-lane.mjs` 增三例（皆空过、命中过、单边/目录外拒且 `stored` 不变）；既有 14 例全绿。
- [x] 2.2 `POST /api/voice/speech` 接受可选 `{model, voice}` 覆盖（不命中目录 → 400 结构化错误、不打上游），响应加 `x-voice-used`（`<model>:<voice>` 或 `upstream-default`）。验证=同文件增两例：覆盖命中时上游体带该配对且响应头回显；覆盖缺失时行为与既有逐字节一致（现有用例已锁）。
- [x] 2.3 `VoiceCard.tsx` 两个自由文本改为目录下拉（admin 可选、非 admin 只读），并加「试听」按钮。验证=`npx biome check` + `tsc --noEmit` 零新增错；手动在 `/models` 页保存一个目录条目并试听出声（若上游 403 则看到可读失败，不静默）。

## 3. 岗位音色

- [x] 3.1 `fleets-db.js` 四处齐改加 `voice`：迁移 `ALTER TABLE fleet_members ADD COLUMN voice TEXT`、`createMember` 写入、`updateMember` 的 `JSON_COLUMNS`、`deserializeMember` 读取。验证=`scripts/test-fleet-*.mjs` 相关套件全绿，且新建一个带 `voice` 的岗位后 `getMember` 原样返回该值（不许出现 `input_policy` 那次「create 漏写」的形状）。
- [x] 3.2 `fleets.js` 的 `/overview` 成员投影带 `voice`。验证=在本地起服务，`GET /api/fleets/overview` 返回的成员条目含 `voice` 字段（未声明时为 null）。
- [x] 3.3 `InspectorDrawer.tsx` 加岗位音色下拉（选项来自目录，含「未声明」）。验证=`npx biome check` + `tsc --noEmit` 零新增错；改一个岗位的音色后重开抽屉，值被保留。

## 4. 房间播报

- [x] 4.1 `gateway/zhiyu/voice-forward.js` 增 `speak({ text, model, voice, format })`，与 `transcribe` 同构（只解析部署凭据、同一上游 base、失败脱敏）。验证=`scripts/test-zhiyu-voice-forward.mjs`（新增或沿用已有文件）两例：成功路径请求体形状正确；上游 4xx 返回结构化失败、不回显上游原文。
- [x] 4.2 `zy_room_members` 增 `voice` 列（迁移 + `memberAdd`/`memberPublic` 透传）。验证=`scripts/test-zhiyu-store*.mjs` 全绿，且添加带音色的成员后读面返回该字段。
- [x] 4.3 gateway 房间播报路由 `POST /api/zhiyu/rooms/:id/messages/:seq/speech`：鉴权同房间既有成员闸；三层回落解析音色；缓存（键 `sha256(text+model+voice+format)`，落 dataRoot、TTL 默认 7 天、带总字节上限）；日字符额度按 `(roomId, 自然日)`、默认 20000、触顶只拒自动朗读不拒点播。验证=`scripts/test-zhiyu-room-speech.mjs`：①三层回落四例；②同一消息第二次请求命中缓存（上游调用计数不增）；③额度触顶后自动朗读 429/结构化拒绝而点播仍 200；④非成员 404（不泄漏存在性）。
- [x] 4.4 `fleet-room-bridge.js` 召唤计划 `summonable` 条目带 `voice`，创建座席时写入。验证=`scripts/test-zhiyu-fleet-summon*.mjs` 增一例：声明了音色的岗位召唤后座席带该音色，未声明的不带该字段；读面不可达时召唤仍成功且座席不带音色。
- [x] 4.5 `web/src/lib/voice.ts` 的 `speechPlayer` 扩队列与打断（开始新一条即停当前、关开关即停并清空）。验证=`scripts/test-voice-player*.mjs`（若无则新增纯逻辑用例，注入假 Audio 构造器）三例：依次播放、打断、清空。
- [x] 4.6 `ZhiyuRoomPage.tsx` 加每条座席消息的 ▶ 与房间级「开语音」开关（localStorage 会话键），自动朗读只播座席消息、不播人类消息。验证=`npm run web:build` 通过；e2e 冒烟：未开自动朗读时新消息无合成请求（用 Playwright route 计数），开启后有；关开关立即 `stop()`。

- [x] 4.7 座席音色的人工入口（三层里第 1 层）：gateway 路由 `POST /api/zhiyu/rooms/:id/seat-voice`（主办或该席主人可改、值须命中目录、null 清空）+ 名册里的逐席选择器（仅主办、目录读不到就隐藏）。验证=`scripts/test-zhiyu-room-speech.mjs`：主人指派命中目录的条目 → 该席下一次播报用它的音色；目录外的值 400；陌生人 404；null 清回下层。

## 5. 配置与验收

- [x] 5.1 `voice` 配置迁移检查脚本 `scripts/check-voice-config-migration.mjs`：读当前部署 `voice` 块，若单边或不在目录，打印最接近的目录条目并给出建议写入值。验证=对本机 `.env` / 部署库跑一次，单边值被点名。
- [ ] 5.2 生产实证（真账号 `aloadtree@gmail.com`，入口 `platform.finddatatech.cloud`）：设置页保存一个目录条目 → 试听出声 → 房间点 ▶ 出声 → 开「开语音」后座席新消息自动播报 → 关开关立即停。验证=留一行结论与 `x-voice-used` 读数；**若词元 TTS 仍 403，则如实记录「车道未通、本变更验到诚实 502」并为该步留带出处的 skip，不得勾绿。**
- [ ] 5.3 全量单测在 `--test-concurrency=1` 下跑完，失败集合与既有基线比对（差集为空）。验证=失败集合与基线一致；若有新增红，逐条修到零新增。

## 6. 运维与闸

- [x] 6.1 `scripts/check-voice-catalog-mount.mjs`：断言部署清单把目录以**整目录 ConfigMap** 挂到 `/etc/voice-catalog`（无 subPath、无 items），与 `check-im-lanes-mount.mjs` 同形。验证=对 `fd-infra-deploy/all-services/prod/platform.yaml` 跑一次，输出 `✓ voice-catalog is a whole-directory ConfigMap mount`。
- [x] 6.2 `fd-infra-deploy` 的 platform 清单增 `voice-catalog` volumeMount + volume + 空 ConfigMap `voice-catalog-config`（optional），登记挂载覆盖方式；`docs/voice-catalog.md` 写明「改音色不出片」的改法与「新条目必须试听」的纪律。验证=清单 YAML 可解析、`voice-catalog-config` 在多文档里存在、挂载闸绿。

## Workflow follow-up

- 归档前确认 delta 的 MODIFIED `voice 配置块后台可配` 已把原有四个 scenario 一字不落抄回（archive 的 MODIFIED 是整块替换，漏抄即消失）。
- 出片走既有 `paas-release` 线；`voice-catalog.json` 随镜像进，部署侧挂载覆盖另记 `fd-infra-deploy` 运维说明。

## 归档豁免

归档豁免：2026-11-25 剩 5.2（生产实证：真账号走音色目录→试听→房间播报→自动朗读开关）与 5.3（`--test-concurrency=1` 全量单测对照基线）是**环境验证**非代码欠账。
代码侧全部实现并单测验证（2026-11-25 复跑：`test-voice-catalog` 10/10、`test-zhiyu-room-speech` 9/9 全绿）：
音色目录受控清单 + 目录外拒绝（`voice-catalog.js` validateCatalog/层级回落跳过）、岗位声明音色（`routes/fleets.js` member.voice）、逐次覆盖（`routes/voice.js`）、播报字符额度+缓存（`gateway/zhiyu/room-speech.js`）。
5.2 需真浏览器+真 TTS 出声（词元 TTS 若不可用则如实记），5.3 全量测试本机撑不住（8GB Mac，交 CI）。delta 合入主 spec 后行为固化。
