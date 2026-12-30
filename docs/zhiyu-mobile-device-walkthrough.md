# 智语移动端验收：CI 覆盖面矩阵（openspec: add-zhiyu-mobile-clients, 任务 7.2）

> **2026-11-12 改口径（用户裁决）**：这一页原来是「11 项 × 3 端 ＝ 33 行人工截图」。
> 裁决是「要真机测试的部分，改用 GitHub 的测试方案」，所以现在的验收对象变成
> **每一条断言在哪一个 CI 作业里跑**；只有机器确实验不了的，才留着由人做，并且
> 必须点名是哪一半、为什么机器验不了。
>
> 判据：**表里每一格的作业名/文件名都必须真实存在且为绿**。不存在「计划中」的格子——
> 计划中的东西写在最后一节「还剩什么不能机检」里，不混进验收。

## 0. 三条通道各自能跑到哪一步

| 通道 | CI 作业 | 跑什么 | 不能跑什么 |
|---|---|---|---|
| web（手机浏览器同源） | `.github/workflows/ci.yml` → Playwright `fast` | `e2e/zhiyu-room-window.spec.js`、`e2e/zhiyu-unread-badge.spec.js` | 真实手机视口下的触控手感（那是 CSS/渲染，不是逻辑；窄屏另有断点用例） |
| 小程序 | `.github/workflows/miniapp-ci.yml` | lint / typecheck / markdown 单测 / **构建产物闸**（`scripts/verify-miniapp-zhiyu-pages.mjs`） | 真微信客户端里的运行（无头 CI 没有微信；见 §2） |
| Android / iOS App | `.github/workflows/app-e2e.yml` → `android` 与 `ios-nightly` 档（**`workflow_dispatch` 手动挂载**） | 真模拟器：配对 / 双模式 / tabs / 语言 / Work 对话错误态 / 图表 / 智语进房·尾窗·翻页 / 房间附件 / 长录音纪要送话题，同一套 8 条 Maestro flow | 真机触控手感、真 OS 后台回收、真麦克风 |
| 三端共用的逻辑 | `.github/workflows/ci.yml` → `npm run test:unit` | 全部 `scripts/test-zhiyu-*.mjs` / `test-voice-*.mjs` / `test-mobile-handoff.mjs` | 只跑逻辑，不跑像素 |

**为什么 App 档要把房间放在第三个实例**：房间是跨用户对象，内核挂在
`gateway/index.js`（`registerZhiyuRoutes`），`server.js`（cell）里没有
`/api/zhiyu/*`。所以 android 档里 9411/9412 两个 cell mock 都拿不出房间，
`e2e/zhiyu-gateway-mock.mjs` 挂的是**真内核**（尾部/游标/翻页语义就是生产的那套），
只手写了配对的两个端点（`/api/config`、`/api/app/pair`）。

## 1. 11 项逐条：机检跑到哪、还剩什么

| # | 走查项 | 机检（作业 · 用例） | 机器验的是 | 还剩（仅人工） |
|---|---|---|---|---|
| 1 | 进房 | `ci.yml`·`scripts/test-app-zhiyu-routes.mjs`（expo-router 真 `getRoutes` 解析 tab 树：四个 tab、zhiyu 内嵌栈、push 的 pathname 与解析结果一致）＋ `scripts/test-zhiyu-clients-share-the-machine.mjs`（三屏共用一台状态机）＋ `miniapp-ci.yml`·产物闸（两页发出且**有入口**）＋ android 档·Maestro（真点 tab → 列表 → 进房） | 路由/入口/产物存在性，Android 上真渲染 | 真微信里从抽屉点进列表 |
| 2 | 看流：尾部起播 | `ci.yml`·`e2e/zhiyu-room-window.spec.js`（500 行房间首屏不从头播）＋ `scripts/test-zhiyu-mobile-model.mjs` ＋ android 档·Maestro（**断言「第 60 条消息」在屏、`assertNotVisible`「第 1 条消息」**） | 首屏是尾部窗口（正面 + 反面两个断言），Android 上真滚屏 | iOS 上的首屏时序 |
| 3 | 上滑翻页 | 同上 ＋ android 档·Maestro（点「加载更早」后向上滚到「第 30 条消息」——与尾窗最旧的第 31 条相邻） | 前插相邻窗口、游标不回退 | 真机手势与惯性滚动 |
| 4 | 说话 → 可改再发 | `scripts/test-zhiyu-mobile-model.mjs`·`transcriptIntoDraft`（只进草稿、不自动发送）＋ `test-voice-capture-mobile.mjs`（10 例）＋ `test-voice-adapter-parity.mjs` | 转写只落草稿这一条**电路**对 | 真麦克风 + 真 ASR 的「字对不对」（见 §2，与 voice 6.1 同一条） |
| 5 | 打字发送与失败保留 | `scripts/test-zhiyu-mobile-model.mjs`·`applySendFailed`（失败把原文放回输入框） | 失败态的草稿不丢 | 真弱网/飞行模式下的手感 |
| 6 | 在场状态只读 | `scripts/test-zhiyu-mobile-model.mjs`·`presenceLine` ＋ 源码闸（移动端没有「拉人/改席位」实现） | 只读，且管理面在移动端**不存在** | — |
| 7 | 切后台 5 分钟回来 | `scripts/test-zhiyu-poll-ladder.mjs`（4.3 两条：后台五分钟回来**一次**补齐到 60 条且断言序列恰为 `1..60`（连续、无洞——单发一次增量就会在 25 附近留洞）、持久游标恢复不回放整间房） | 补读连续无洞无重 | 真 OS 生命周期（Android 可能被杀进程后冷启） |
| 8 | 断网 3 分钟再恢复 | `scripts/test-zhiyu-poll-ladder.mjs`（3.2 三分钟断流退避到 3s、恢复不丢不重；ladder 1s→3s 封顶且成功即复位） | 退避序列与恢复补齐 | 真射频/运营商切换 |
| 9 | 传输降级可读 | `scripts/test-zhiyu-mobile-model.mjs`·`syncFailures` / `holdFor` / `connectionNote`（降级前后 rows/cursor/draft 逐字段不变） | 提示出现且不破坏已有状态 | 提示文案在小屏上的换行（CSS 层） |
| 10 | 重交互交给 web | `scripts/test-mobile-handoff.mjs`（12 例：一次性 `zdl_` 链接、二次复用被拒、URL 不带凭据参数） | 权限模型只有一套 | 电脑浏览器里真正落到的面板 |
| 11 | 访客进房 | `scripts/test-zhiyu-guest-mobile.mjs`（4 例：访客读窗与房内逐条相等、可发言、私窗两条传输都不可见、房内管理端点 401） | 访客面是封闭清单 | — |

**防漂移**：App 档的 Maestro 流程本地跑不了（要模拟器），所以它的**契约**由
`scripts/test-zhiyu-device-lane-contract.mjs` 在每次 push 上钉住：种子行数必须
超过 App 的 `tailCount`（否则整间房一页到齐，「加载更早」根本不渲染，第 2/3 项会
在没被走到的情况下"过"）、流程断言的字符串必须等于种子/`tailCount`/`pageSize`
算出来的那两条、点到的每个 testid 与两个语种的 tab 标签必须存在、harness 必须挂
真内核且不许手写房间端点。该闸已用「把种子改成 20」证明能红（3 条失败）。

## 2. 还剩什么不能机检（按名字留着，不混进验收）

1. **真微信客户端**。CI 里没有微信：`miniprogram-ci` 能构建/上传，不能运行。
   产物闸能证明「两页发出去了、有人能导航到它们」，但「在微信的抽屉里点进去，
   标题是不是房间名」只有真微信能答。
2. **iOS 运行时**。`app-e2e.yml` 的 `ios-nightly` 仍是 `workflow_dispatch` 手动档，
   但已回到公开镜像的 arm64 `macos-latest`，并运行与 Android 相同的 8 条 flow /
   29 个视觉 checkpoint（2026-12-27 run 52151804822 起；最新全量 run 见 §4）。
   arm64 池容量紧张时可能排队较久，必要时回退 `macos-26-intel`（workflow 注释有说明）。
3. **语音的听感与转写正确性**。机器能验「分片全成功、归并有序、音频零留存、
   文本只进草稿」；不能验「转出来的字对不对」。这一段没有独立参考稿，拿 ASR
   自己的输出当基准＝自己判自己的卷（同一模型的同一偏差会被判绿）。要做成机检
   只有一条路：人工校订一次存成 `expected.txt`，此后按编辑距离阈值比对——
   那是新任务（`add-voice-capture-lane` 6.1 仍为未完成，正因这一半）。

## 3. 复跑命令

```bash
# 三端共用的逻辑闸（含上面 1/2/3/4/5/6/7/8/9/10/11 的全部用例）
npm run test:unit                                  # = node --test scripts/test-*.mjs
node --test scripts/test-zhiyu-device-lane-contract.mjs   # 单跑设备档契约

# web 读路径（尾部起播 / 翻页 / 未读角标）
npm run web:build:e2e && npx playwright test --project=fast e2e/zhiyu-room-window.spec.js

# 小程序：页面是否真的发在产物里、是否有入口（~8s）
node scripts/verify-miniapp-zhiyu-pages.mjs

# Android 真模拟器：本机起 harness，再跑流程（真跑要模拟器 / adb）
PORT=9413 MOCK_DATA_DIR=$(mktemp -d) node e2e/zhiyu-gateway-mock.mjs   # 打印绑定码
(cd app && maestro test -e OUTPUT_INSTANCE=http://<host>:9413 -e PAIRING_CODE=<code> .maestro/zhiyu.yaml)

# CI 上：dispatch-only 的 android 档（apk → 模拟器，两档都手动）
gh workflow run app-e2e.yml
```

**App 档的首次绿色 dispatch 才是它的验收**：流程、harness、种子、断言都已就位并
在本地用真实 HTTP 逐窗口核对过（`tail=30` → seq 32..61；`before=32&limit=20` →
seq 12..31；`stream?after=61&wait=0` → 空增量、游标不动），但 Maestro 本身只在
模拟器上跑得起来，所以这一条在第一次 dispatch 绿之前，只能算「已接好、未跑过」
——不要写成「已通过」。

## 4. 视觉证据留存与 checkpoint 机制（AI 可增删改，CI 强制履约）

### 4.1 覆盖范围：不是只有 capture 7 张

`app-e2e.yml` 的 Android / iOS 两条模拟器通道运行**同一套 8 条 Maestro flow**，
每条 flow 都带稳定截图 checkpoint，共 **29 个**，两端各产一份；**8 条 flow 均带
`startRecording` / `stopRecording` 过程录屏**（`<flow>-walkthrough`，
`optional: true`）。每次运行的原始材料写入 artifact（`if: always()`，保留 30 天）：
Android 为 `android-e2e-evidence`（宿主机 `/tmp/app-evidence/`），iOS 为
`ios-e2e-evidence`（`ios-art/evidence/`）。

| flow | capability | checkpoint 数 | 覆盖的用户可见能力 |
|---|---|---:|---|
| `pairing` | pairing | 3 | 未配对 Chat 首屏 → Work 配对表单 → 绑定后 Work 工作台 |
| `tabs` | navigation | 5 | Work / Inbox 待办 / 定时任务 / 资源库 / 返回 Work |
| `language-switch` | i18n | 3 | 设置页中文 → English 即时生效 → 切回简体中文 |
| `chat-stream` | chat | 2 | Work 对话输入区 → dead-LLM 错误呈现（`chat-error`）且输入框仍可用 |
| `charts` | charts | 4 | 柱状图 / 折线图 / 饼图 / 散点图原生 ChartView 渲染（不落 fallback） |
| `zhiyu` | zhiyu | 3 | 房间列表 → 进房尾部起播（第 60 条）→ 加载更早相邻第 30 条 |
| `zhiyu-attachment` | attachments | 2 | 附件上传进入可读 `ready` 态 → 带附件发送出现在消息流 |
| `capture` | capture | 7 | 录音入口 → 录音中 → 暂停字幕 → 恢复 → AI 纪要 → 建/选话题 → 话题房间 |

`capture` 保留历史稳定 id：`01-capture-entry`、`02-recording`、
`03-paused-live-caption`、`04-resumed`、`05-ai-minutes`、`06-topic-selected`、
`07-topic-room`；其他 flow 的 id 以 flow 前缀命名（如 `charts-01-bar`）。完整
清单以 `e2e/mobile-checkpoints.json` 为准，用下面命令可直接查看：

```bash
node e2e/mobile-checkpoints.mjs list
node e2e/mobile-checkpoints.mjs validate
```

### 4.2 单一事实源：`e2e/mobile-checkpoints.json`

每个 checkpoint 在 catalog 中声明 `id`、`title`、`description`，所属 flow 声明
`capability` / `title`；每个 checkpoint 的 `story` 是**平台映射对象**（当前为
`{"android":"us-mcd-android-cloud","ios":"us-mcd-ios-sim-evidence"}`，对应
`product-blueprints/mobile-cloud-dev.yaml` 的两条移动端证据 story）。
`evidence/index.json` 原样带入该映射，`tide-import-mobile-evidence.mjs` 在单平台
导入时把它写成 bundle 顶层 `storyId`，双平台合并时写入
`verify-evidence-map.json` 的 `storyMapping`（同一 bundle 不能有两个 storyId）。
Maestro YAML 只负责在正确的交互时刻拍照：

```yaml
- takeScreenshot:
    path: charts-02-line
    label: Line chart renders through the native ChartView
```

**AI 新增 / 修改 checkpoint 的标准步骤**（工具会给出确定性的报错，不靠记忆）：

1. 在 `e2e/mobile-checkpoints.json` 对应 flow 的 `checkpoints` 中按执行顺序增改
   条目（`id` 全局唯一，`title` / `description` 必填，`story` 为 `null`、字符串或
   `{android, ios}` 平台映射，三者都合法）。
2. 用 `node e2e/mobile-checkpoints.mjs snippet <id> "<label>"` 生成 YAML 片段，
   放在 `app/.maestro/<flow>.yaml` 中要证明的那个交互断言之后。
3. 本地跑 `node e2e/mobile-checkpoints.mjs validate` 与
   `node --test scripts/test-mobile-checkpoints.mjs`。静态校验保证：每个
   `.maestro/*.yaml` 都已在 catalog 注册；声明顺序与 YAML 中 `takeScreenshot`
   顺序完全一致；没有未声明的截图；id 无重复；元数据完整。
4. 跑 CI 时 `e2e/mobile-evidence-index.mjs` 会把 catalog 与真实产物对账，写入
   `index.json` 的 `checkpointCatalog`（`ok` / `missingFlows` /
   `missingCheckpoints` / `unexpectedCheckpoints` / `duplicateCheckpoints` /
   `validationErrors` / `recordings` / `recordingsOk`）；任一截图不符都会让
   index 以非零码退出，**不会绿着丢图**；缺少某条 flow 的 walkthrough 录屏会写
   `recordingsOk:false` 并告警（导入时 verdict 置 `blocked`，不会冒充完整）。
   静态 `validate` 同时要求每条 flow 有且仅有一个 `<flow>-walkthrough` 的
   `optional: true` 录屏且 `startRecording`/`stopRecording` 成对；两者包在
   `runFlow: when: platform: iOS` 中，Android 不在 Maestro 内录屏（见 4.3）。
5. 新增 flow 时同步在 catalog 注册 flow 并在 Android / iOS workflow 里都加运行
   步骤；`scripts/test-mobile-checkpoints.mjs` 会校验 catalog 与所有 flow 同步、
   每条 flow 至少 1 个 checkpoint、capture 的 7 个历史稳定 id 不变，新增
   checkpoint 不需要改测试里的固定数量。

### 4.3 过程录屏与索引

- 过程录屏：每条 flow 一份 `<flow>/startRecording/<flow>-walkthrough.mp4`；
  Android 与 iOS artifact 各自包含 8 条 flow 的录屏。
  - iOS：Maestro YAML 内 `runFlow when platform: iOS` 包裹
    `startRecording`（`optional: true`）/`stopRecording`，由 Maestro 引擎产出。
  - Android：不能依赖 Maestro 在 guest 内录屏——headless API 30 模拟器的
    `screenrecord` 在停止时会 segfault，run `52392494062` 的 zhiyu flow
    所有功能步骤通过却死在 `stopRecording`。因此 YAML 在 Android 跳过
    Maestro 录屏，改由 `e2e/run-maestro-android.sh` 在模拟器宿主侧用
    `adb emu screenrecord start/stop` 录成 webm，再经 ffmpeg 转成 h264 mp4
    写入该 flow 运行目录的 `startRecording/<flow>-walkthrough.mp4`；
    录制失败会让 Android job 明确失败，而不是产出缺录屏的假绿证据。
- Maestro 自己的 `manifest.json` / `commands.json` / 日志也在同一 bundle 内；
  `evidence/index.json` 由 `e2e/mobile-evidence-index.mjs` 生成，记录 run id、
  commit、catalog 版本、每个 checkpoint 的 `capability` / `title` /
  `description` / `story`、文件字节数与 sha256、以及 `recordings` 对账结果，
  供映射到蓝图故事并对比两次 CI 之间交互证据的变化。
- 配对码输入的 iOS 稳定性：Maestro iOS `inputText` 会偶发只键入第一个数字
  （run `52398651281` 的 pairing flow 把 `770264` 只输成了 `7`，截图与
  `code-input` 都停在 1 位）。5 条含配对码的 flow（pairing / capture / charts /
  zhiyu / zhiyu-attachment）在 iOS 上改为每个命令输入 1 位
  （`PAIRING_CODE.slice(i, i+1)`），让受控 `TextInput` 在两次按键之间完成状态
  提交；Android 保持单次 `inputText` 不变。该修复在 run `52412703550` 上验证
  成功：iOS `code-input` 完整落在 `958737`，服务端也在 4 秒内写入了绑定。
- Intel runner 的等待窗口：arm64 `macos-latest` 队列在 2026-12-28/29 连续两次
  15 分钟后取消（无 runner 分配），按 workflow 注释切回 `macos-26-intel` 后能
  立即拿到 runner，但模拟器/系统整体慢（每个动作 10–30s，配对绑定后路由切换
  约 2 分钟）。run `52412703550` 的 pairing 失败已不是输入问题，而是 30s 的
  post-bind `extendedWaitUntil` 过短；因此全部 8 条 flow 的显式等待统一提升到
  ≥180s（失败时最多多等一会儿，不影响成功路径），job timeout 240 分钟。
- XCUITest driver 冷启动窗口：run `52428183169`（iOS job `162181333366`）的
  构建 65 分钟后模拟器 boot + install 又花了约 11 分钟，随后 Maestro 在
  `MAESTRO_DRIVER_STARTUP_TIMEOUT=600000`（10 分钟）内仍未等到 XCUITest
  driver 就绪（`iOSDriverTimeoutException`，模拟器桌面和
  `maestro-driver-ios` 应用均已出现，flow 尚未开始）。因此该值提升到
  `1200000`（20 分钟）；上一次 run `52412703550` 的 driver 冷启动约为 3 分 42 秒，
  说明高负载 Intel runner 的冷启动波动很大。随后 run `52441422528`（iOS job
  `162225910160`）即使把窗口提升到 20 分钟，`xcodebuild test-without-building`
  仍始终没有拉起 XCUITest runner（模拟器桌面可见，flow 仍未开始），因此 iOS
  job 从 `macos-26-intel` 切回 arm64 `macos-26`，不再依赖 Intel 模拟器的
  driver 冷启动。
- 队列波动的处置与最终成功取证：`macos-26` 在 run `52453988423` 仍排队约 18 分钟无 runner 被取消后，`app-e2e.yml` 的 `workflow_dispatch` 新增 `ios_runner` 选择（`macos-26` / `macos-latest` / `macos-15` / `macos-15-intel` / `macos-26-intel`），并把它加入 dispatch 的 concurrency group 以便并行探测。run `52457228747`（head `86eb7adb`）以 `ios_runner=macos-latest` 立即拿到 runner，iOS 从 05:34:54Z 跑到 06:20:19Z 成功，双端产物均为 29 checkpoint + 8 录屏且 `checkpointCatalog.ok=true` / `recordingsOk=true`，Tide verify 导入 `verdict=pass`（16 场景 / 58 图 / 16 录屏 / 74 artifacts）。
- 证据性质是 **mixed**：App、server.js、真实 local-zhiyu 内核和 PG 是本地的，
  ASR / AI 纪要上游是 `e2e/capture-upstream-mock.mjs` 的 stub；图表 / 房间 /
  附件 / dead-LLM 使用 `e2e/chaos-llm.js`、`e2e/zhiyu-gateway-mock.mjs` 与既有
  mock 实例。导入后每个 flow 场景的 `note` 会逐条写明真实层与 mock 层，引用时
  必须保留说明。

### 4.4 CI 视觉证据 → Tide verify 导入（`tide-import-mobile-evidence`）

`app-e2e` 的视觉证据通过专门的确定性导入器进入 Tide 现有 managed mapping 链路
（不调用模型，不手写 bundle）：

```bash
# 拉取成功 run 的 Android + iOS 两个 artifact 并导入（默认 --platform both）
node scripts/tide-import-mobile-evidence.mjs \
  --repo FindDataTechnology/platform --run-id <run-id> \
  --change <change-id> --workspace <worktree>

# 只导入单平台
node scripts/tide-import-mobile-evidence.mjs \
  --repo FindDataTechnology/platform --run-id <run-id> \
  --change <change-id> --platform ios --workspace <worktree>

# 离线/测试：直接读取已解压的 evidence 目录
node scripts/tide-import-mobile-evidence.mjs \
  --dir /tmp/app-evidence --platform android \
  --change <change-id> --workspace <worktree> --expected-commit <sha>
```

导入器执行的校验与产物：

1. **Run 门禁**：GitHub run 必须 `completed` + `success`，workflow 必须是
   `app-e2e`，`headSha` 必须匹配 `--expected-commit`（默认 worktree `HEAD`），
   artifact 不得过期或缺失。
2. **字节/索引门禁**：递归找到唯一的 `mobile-e2e-evidence-index/1`，要求
   `checkpointCatalog.ok=true`，逐一核对 29 张截图与 8 段录屏的路径、bytes、
   sha256（index 内与 `files[]` 清单一致）；任何篡改或缺失直接拒绝。
3. **raw 落盘**：只复制已验证的截图/录屏到
   `.tide/evidence-raw/<change>/github-<run-id>-mobile-<platforms>/files/mobile/...`，
   写 `ci-evidence-raw-import/1` 清单（含 run、commit、artifact、sha256）。
4. **canonical mapping**：写
   `openspec/changes/<change>/notes/verify-evidence-map.json`
   （`verify-evidence-map/1`）：Android 8 个场景 + iOS 8 个场景（`android-<flow>` /
   `ios-<flow>`），每个场景附该 flow 全部 checkpoint 截图（`kind: screenshot`）与
   walkthrough 录屏（`kind: video`），共 74 个 artifact；全量
   `evidenceMode: mixed` 并逐 flow 写 `note`；`visibility: internal`、
   `customerView.visible: false`；单平台写顶层 `storyId`，双平台写 `storyMapping`
   并在 bundle 省略顶层 storyId。catalog 顶层 `acceptanceByStory` 声明的验收场景
   （当前 Android/iOS 均为 `A1`）会自动写成每个场景的 `acceptance`
   （`["us-mcd-android-cloud.A1"]` / `["us-mcd-ios-sim-evidence.A1"]`），
   因此导入的 CI 截图/录屏在 gate 通过后会直接进入对应故事的 verify 证据。
5. **mapped bundle**：调用既有 `mapRawEvidenceToBundle`，生成
   `openspec/changes/<change>/notes/verify-evidence/{bundle.json, summary.md,
   import-receipt.json, raw-import-receipt.json, mapping-spec.json,
   mapping-resolution.json}`，`environment.ci` 固定 provider=github、
   repository、runId；`verifyEvidenceProvenance` 返回 `mapped-from-raw`。
6. **诚实阻断**：任何一条 flow 缺录屏，对应场景 `result=blocked`、整体
   `verdict=blocked`，并在输出 `recordingMissing` 列出缺口，不覆盖成 pass；
   同 commit 的 29 张截图仍完整入包供排查。
7. **冲突策略**：已有 raw 目录、canonical mapping 或 gate bundle 时默认拒绝；
   只有显式 `--replace` 才覆盖。`--evidence-root`（默认
   `$FACET_EVIDENCE_DIR`）会额外安装一份到 FACET 看板证据目录。

测试：`node --test scripts/test-mobile-checkpoints.mjs`
（13 项：catalog/录制对账/index 元数据）与
`node --test scripts/test-mobile-evidence-import.mjs`（6 项：单平台、双平台、
缺录屏 blocked、篡改/commit 不符拒绝、CLI `--dir`、GitHub API 模拟全链路）。

**真实 artifact 探针（2026-12-29）**：对成功 run `52342982578`（commit
`3bb6890ee529e96424028c9f3e400e592f27401f`，旧 CI 版本仅 capture 有录屏）的
`android-e2e-evidence` 解压目录执行上述 `--dir` 导入：返回 `ok=true`、
`verdict=blocked`、8 个场景、30 个 artifact（29 screenshot + 1 video），
`recordingMissing` 准确列出缺录屏的 7 条 flow（pairing / tabs /
language-switch / chat-stream / charts / zhiyu / zhiyu-attachment）。这证明
旧证据不会冒充完整通过，且新 catalog 的平台 story 映射与新录屏要等新 workflow
run 产出后才会让 verdict 变 `pass`。
