# 智语本地安装形态：单进程内嵌 zhiyu 内核（录音纪要闭环）

> 2026-12-26 定稿。此前「本地安装智语」没有独立安装包，且单机 `server.js` 不挂
> `/api/zhiyu/*`，导致本地录音只能生成纪要、无法送入智语话题。本轮把
> `gateway/zhiyu` 的同一套内核接进 `server.js`：**不另起 gateway 进程、不新造
> 后端、不搬数据**，在本地单机里补齐「录音 → 实时转写 → AI 纪要 → 选/建话题 → 送入」。

## 1. 交付形态（用户拿到的到底是什么）

- **不是独立安装包**。用户本地安装的是「壹座」桌面端 / 本地单进程服务（`npm start`
  或 Electron 启动的 `server.js`）；智语仍是平台里的一个内置 pack（`packs/zhiyu`，
  负责导航入口 `/zhiyu` 与页面路由）。
- **单进程内嵌 zhiyu 内核**：当本机是非云部署（`CLOUD_MODE` 不为真）且配置了智语
  PostgreSQL 连接（`ZHIYU_DATABASE_URL` / `ZHIYU_PG_URI` / `ZHIYU_PG_URL` / 离散
  `ZHIYU_PG_*` 任一）时，`server.js` 启动时自动挂载 `registerZhiyuRoutes`：
  - `/api/zhiyu/topics`（话题列表、新建、详情、消息）
  - `/api/zhiyu/rooms/*`（房间/成员/消息/通知）
  - `/api/zhiyu/capture-ingest/*`（录音消息投递）
  与托管网关 `gateway/zhiyu` 是**同一份内核代码**，不维护第二套实现。
- **录音送话题不再走 HTTP 自叫**：单进程里 `/api/voice/captures/:id/zhiyu-room` 直接
  调用内嵌内核的 `captureIngest` 处理函数（`createCaptureIngestHandler`），不需要
  `GATEWAY_INTERNAL_URL`、`GATEWAY_PORT` 或 `CELL_GATEWAY_SECRET`。托管 gateway +
  cells 拆分部署仍走原来的 HTTP 机器凭据链路，不改行为。
- **身份统一**：本地单机未开鉴权时，录音采集与智语话题共用本机 owner 身份
  `owner@local`，所以「本人录的纪要」可以送入「本人的话题」，不会被 403 拒绝。

## 2. 本机需要配置什么

共享同一个 PostgreSQL 实例（本机 `127.0.0.1:5432`，沿用「单实例 + role/database/schema
逻辑隔离」原则），智语使用独立 role/库/schema：

```sql
-- 只需一次（已有 zhiyu role / 库可跳过）
CREATE ROLE zhiyu LOGIN;
CREATE DATABASE zhiyu OWNER zhiyu;
```

在 `.env`、启动环境变量或 Electron `settings.json`（这些 key 已加入
`lib/settings-keys.js` 的 `SETTING_KEYS`，桌面端会转发给子进程）里配置：

```dotenv
# 必填：智语 PostgreSQL（决定 /api/zhiyu/* 是否挂载）
ZHIYU_DATABASE_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu
ZHIYU_PG_SCHEMA=zhiyu

# 可选：显式关闭本地内嵌（例如本机另跑 gateway 时避免重复挂载）
# ZHIYU_LOCAL_ROUTES=0
```

录音与 AI 纪要（与托管形态共用同一套 voice lane 配置）：

```dotenv
# 语音转写：可用界面里绑定的词元 key，或填部署 key
VOICE_API_KEY=...
# AI 纪要：显式通道
VOICE_MINUTES_BASE_URL=https://<openai-compatible-host>/v1
VOICE_MINUTES_MODEL=<model>
VOICE_MINUTES_API_KEY=sk-...
# 不配 VOICE_MINUTES_* 时回退 judge/LLM lane（LLM_API_KEY / LLM_BASE_URL / DEFAULT_MODEL
# 或界面里配置的模型通道）
```

> 没有配置 `ZHIYU_DATABASE_URL` 时，单机保持旧行为（`/api/zhiyu/*` 不挂载）；
> `ZHIYU_LOCAL_ROUTES=1` 且缺少 PG 配置会在启动日志打印明确警告。

## 3. 启动与使用

```bash
npm start
# 或 Electron 桌面端启动；本机单进程默认端口见启动输出
```

启动日志出现下面这一行，说明本地智语已接入：

```
[zhiyu-local] in-process zhiyu kernel enabled (/api/zhiyu/*, schema=zhiyu)
```

用户路径：

1. 打开 `http://127.0.0.1:<PORT>/`，确认已安装「智语」pack 并进入 `/zhiyu`。
2. 点页面操作区「录音纪要」→ 开始录音（浏览器需授权麦克风）→ 分片实时转写。
3. 停止后自动生成 AI 纪要；可编辑 Markdown 或重新生成。
4. 点「送入话题」→ 选择已有话题或新建话题 → 确认送入；成功卡可打开话题 / 再录一段。
5. 话题消息里可见 `录音纪要` 席位发出的 AI 纪要（置顶在前）与转写全文消息。

（「永忆」页既有语音采集入口同样可用。）

## 4. 验证与证据（2026-12-26 本机实测）

- **单进程真实 HTTP 闭环**：
  `ZHIYU_TEST_PG_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu_test node scripts/test-local-zhiyu-e2e.mjs`
  → 真实 `server.js`（无 gateway 进程）+ mock ASR/LLM 上游：
  `LOCAL_ZHIYU_E2E_OK topic=zy_39e31b86816fb5a505 capture=cap_Suo_WlB-mAlYlqZKvRWEqg rows=6 asr=1 llm=1`
  - 验证了：`/api/zhiyu/topics` 200 → 新建话题（owner `owner@local`）→ 创建采集 →
    分片上传触发 ASR → finish → `/minutes` 生成 AI 纪要 → 编辑后的 `minutesMarkdown`
    送入话题 → `/api/zhiyu/rooms/:id/messages` 读到转写 + 编辑纪要 + `recording_minutes`
    标记 → 重复送入幂等（`alreadyInRoom:true`）。
- **浏览器可见面实测**（真实 Chrome 1440×1100，zh-CN，访问本地单进程 `127.0.0.1:3291`，
  运行 `zy_local_probe` schema）：
  入口 `录音纪要` 可见 → 录音/停止 → AI 纪要（含决议/待办）→ 编辑 Markdown →
  话题选择器加载本地真实话题（`TOPIC_ROWS_BEFORE=1`）→ 新建并选中
  `Web 录音纪要实测 1798230781848` → 确认送入成功卡；`PAGE_ERRORS=[]`，
  `WEB_CAPTURE_MINUTES_UI_OK`；新建话题经 `/api/zhiyu/topics` 真实落库到本地 schema
  （`zy_ce973da67501d1bd7a`，owner `owner@local`）。本轮浏览器脚本 `/api/voice/*`
  仍由 Playwright mock（真实 voice 路由由上面的 HTTP E2E 单独覆盖），非真实麦克风录音。
- **回归**：`node --test scripts/test-capture-ingest-minutes.mjs` 3/3；
  `node --test scripts/test-voice-capture-minutes.mjs` 11/11；
  `node scripts/test-voice-capture-minutes-e2e.mjs` 3/3；
  `npx biome check` 改动文件通过。

## 5. 边界（尚未做到 / 不承诺）

- **独立安装包**：仍没有单独打包的「智语安装包」；智语随壹座桌面/单机服务提供。
- **本地有智语后的智能体对话**：本地内嵌内核以 `callAgent: null` 启动，房间/话题
  不派发智能体回合，`startTimers: false` 不跑插件轮询；录音纪要→话题是完整可用的。
  需要智能体参与时仍应使用 gateway + cells 完整拓扑或后续再接线。
- **真实录音质量**：浏览器/接口证据用的是 mock ASR/LLM（转写文本与纪要内容由 stub
  返回），真实麦克风录音、真实 ASR 识别质量、真实模型纪要质量仍需在用户设备上实测；
  这属于外部服务与硬件验收，不是本次单机拓扑补全能证明的。
- **桌面设置转发**：`SETTING_KEYS` 已加入 zhiyu PG 连接键；若通过桌面端
  `settings.json` 配置，需要用户重启桌面端使环境变量生效。