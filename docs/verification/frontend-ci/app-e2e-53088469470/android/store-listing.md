# 上架材料索引（android）

> 由 `e2e/mobile-evidence-index.mjs` 从 CI artifact 生成，勿手改。

- 生成时间：2027-01-01T04:55:32.629Z
- 来源 commit：`dbf5e8776e1389a59e42cc08e37cd2a0085af445`
- CI 运行：https://github.com/FindDataTechnology/platform/actions/runs/53088469470
- 汇总：8 个 flow · 29 张截图 · 8 段录屏

## App Store 审核截图

| flow | 截图 | 标题 | 说明 | 配色 | 语言 | 文件 |
|---|---|---|---|---|---|---|
| pairing | `pairing-01-chat-home` | 未配对冷启动落在本地 Chat | Chat 模式默认首屏无需配对，顶部保留模型键与设置入口。 | light | zh | `pairing/2027-01-01_044748/pairing/takeScreenshot/pairing-01-chat-home.png` |
| pairing | `pairing-02-pairing-screen` | Work 模式的配对入口 | 选择 Work 后展示服务器地址与绑定码配对表单。 | light | zh | `pairing/2027-01-01_044748/pairing/takeScreenshot/pairing-02-pairing-screen.png` |
| pairing | `pairing-03-paired-work` | 绑定后进入 Work 工作台 | 提交绑定码成功后进入已配对的 Work 面，双模式切换可用。 | light | zh | `pairing/2027-01-01_044748/pairing/takeScreenshot/pairing-03-paired-work.png` |
| tabs | `tabs-01-work` | Work 首页 | 已配对工作台首屏，含任务对话入口与顶部操作。 | light | zh | `tabs/2027-01-01_044824/tabs/takeScreenshot/tabs-01-work.png` |
| tabs | `tabs-02-inbox` | 待办 Inbox | 待办页签的可见面与空态/列表容器。 | light | zh | `tabs/2027-01-01_044824/tabs/takeScreenshot/tabs-02-inbox.png` |
| tabs | `tabs-03-scheduled` | 定时任务 | 定时任务页签的可见面。 | light | zh | `tabs/2027-01-01_044824/tabs/takeScreenshot/tabs-03-scheduled.png` |
| tabs | `tabs-04-library` | 资源库 | 资源库页签的可见面。 | light | zh | `tabs/2027-01-01_044824/tabs/takeScreenshot/tabs-04-library.png` |
| tabs | `tabs-05-work-return` | 返回 Work 首页 | 从其他页签切回 Work，导航状态正常。 | light | zh | `tabs/2027-01-01_044824/tabs/takeScreenshot/tabs-05-work-return.png` |
| language-switch | `language-01-settings-zh` | 设置页中文态 | 进入设置页后的中文界面。 | light | zh | `language-switch/2027-01-01_044849/language-switch/takeScreenshot/language-01-settings-zh.png` |
| language-switch | `language-02-settings-en` | 切换 English 即时生效 | 点击 English 后设置页立即变为英文，无需重启。 | light | en | `language-switch/2027-01-01_044849/language-switch/takeScreenshot/language-02-settings-en.png` |
| language-switch | `language-03-settings-zh-restored` | 切回简体中文 | 从英文切回简体中文后界面恢复中文。 | light | zh | `language-switch/2027-01-01_044849/language-switch/takeScreenshot/language-03-settings-zh-restored.png` |
| chat-stream | `chat-01-work-home` | Work 对话输入区 | 已配对的 Work 对话首屏，模型/角色 chip 与输入框可见。 | light | zh | `chat-stream/2027-01-01_044908/chat-stream/takeScreenshot/chat-01-work-home.png` |
| chat-stream | `chat-02-dead-llm-error` | 无 LLM 配置时的错误呈现 | 发送消息后展示服务端错误块，同时输入框仍可用。 | light | zh | `chat-stream/2027-01-01_044908/chat-stream/takeScreenshot/chat-02-dead-llm-error.png` |
| charts | `charts-01-bar` | 柱状图渲染 | 助手返回 echarts 代码围栏后原生 ChartView 渲染柱状图，不落回 fallback。 | light | zh | `charts/2027-01-01_045131/charts/takeScreenshot/charts-01-bar.png` |
| charts | `charts-02-line` | 折线图渲染 | 折线图渲染成功且不落回 fallback。 | light | zh | `charts/2027-01-01_045131/charts/takeScreenshot/charts-02-line.png` |
| charts | `charts-03-pie` | 饼图渲染 | 饼图渲染成功且不落回 fallback。 | light | zh | `charts/2027-01-01_045131/charts/takeScreenshot/charts-03-pie.png` |
| charts | `charts-04-scatter` | 散点图渲染 | 散点图渲染成功且不落回 fallback。 | light | zh | `charts/2027-01-01_045131/charts/takeScreenshot/charts-04-scatter.png` |
| zhiyu | `zhiyu-01-room-list` | 智语房间列表 | 智语页签展示房间列表，种子房间「真机走查房」可见。 | light | zh | `zhiyu/2027-01-01_045243/zhiyu/takeScreenshot/zhiyu-01-room-list.png` |
| zhiyu | `zhiyu-02-room-tail` | 进房尾部起播 | 进入房间先展示最新尾部消息（第 60 条），不是从第 1 条重放。 | light | zh | `zhiyu/2027-01-01_045243/zhiyu/takeScreenshot/zhiyu-02-room-tail.png` |
| zhiyu | `zhiyu-03-load-earlier` | 加载更早形成相邻窗口 | 点击加载更早后向上滚动可见相邻的第 30 条消息。 | light | zh | `zhiyu/2027-01-01_045243/zhiyu/takeScreenshot/zhiyu-03-load-earlier.png` |
| zhiyu-attachment | `attachment-01-file-ready` | 附件上传并进入可读态 | 选择文件后附件卡片完成上传与文本提取，落在 ready 终态。 | light | zh | `zhiyu-attachment/2027-01-01_045339/zhiyu-attachment/takeScreenshot/attachment-01-file-ready.png` |
| zhiyu-attachment | `attachment-02-sent-with-file` | 带附件发送并出现在消息流 | 输入文字并发送后，带附件的消息行出现在房间流中。 | light | zh | `zhiyu-attachment/2027-01-01_045339/zhiyu-attachment/takeScreenshot/attachment-02-sent-with-file.png` |
| capture | `01-capture-entry` | 录音入口可见 | 工作/聊天面出现长录音入口，说明服务端 voice lane 可用。 | light | zh | `capture/2027-01-01_045433/capture/takeScreenshot/01-capture-entry.png` |
| capture | `02-recording` | 录音进行中 | 录音开始后计时器与实时转写区域可见。 | light | zh | `capture/2027-01-01_045433/capture/takeScreenshot/02-recording.png` |
| capture | `03-paused-live-caption` | 暂停态实时字幕 | 暂停切出首片后展示中文实时字幕，顶栏位于安全区内。 | light | zh | `capture/2027-01-01_045433/capture/takeScreenshot/03-paused-live-caption.png` |
| capture | `04-resumed` | 恢复录音 | 再次点击暂停键恢复录音，计时继续。 | light | zh | `capture/2027-01-01_045433/capture/takeScreenshot/04-resumed.png` |
| capture | `05-ai-minutes` | AI 纪要卡片 | 停止录音后生成 AI 纪要，展示标题与分节内容。 | light | zh | `capture/2027-01-01_045433/capture/takeScreenshot/05-ai-minutes.png` |
| capture | `06-topic-selected` | 新建并选中话题 | 从纪要卡片新建话题并选中，送入按钮标注该话题。 | light | zh | `capture/2027-01-01_045433/capture/takeScreenshot/06-topic-selected.png` |
| capture | `07-topic-room` | 送入后打开话题房间 | 发送转写和纪要后进入智语房间，显示话题标题与消息。 | light | zh | `capture/2027-01-01_045433/capture/takeScreenshot/07-topic-room.png` |

## 微信审核截图（复用同一批 CI 截图）

| flow | capability | 标题 | 截图数 |
|---|---|---|---|
| pairing | pairing | 未配对冷启动落在本地 Chat | 3 |
| tabs | navigation | Work 首页 | 5 |
| language-switch | i18n | 设置页中文态 | 3 |
| chat-stream | chat | Work 对话输入区 | 2 |
| charts | charts | 柱状图渲染 | 4 |
| zhiyu | zhiyu | 智语房间列表 | 3 |
| zhiyu-attachment | attachments | 附件上传并进入可读态 | 2 |
| capture | capture | 录音入口可见 | 7 |

## 录屏

| flow | 录屏 | 文件 | 配色 | 语言 |
|---|---|---|---|---|
| capture | `capture-walkthrough` | `capture/2027-01-01_045433/capture/startRecording/capture-walkthrough.mp4` | light | zh |
| charts | `charts-walkthrough` | `charts/2027-01-01_045131/charts/startRecording/charts-walkthrough.mp4` | light | zh |
| chat-stream | `chat-stream-walkthrough` | `chat-stream/2027-01-01_044908/chat-stream/startRecording/chat-stream-walkthrough.mp4` | light | zh |
| language-switch | `language-switch-walkthrough` | `language-switch/2027-01-01_044849/language-switch/startRecording/language-switch-walkthrough.mp4` | light | zh |
| pairing | `pairing-walkthrough` | `pairing/2027-01-01_044748/pairing/startRecording/pairing-walkthrough.mp4` | light | zh |
| tabs | `tabs-walkthrough` | `tabs/2027-01-01_044824/tabs/startRecording/tabs-walkthrough.mp4` | light | zh |
| zhiyu-attachment | `zhiyu-attachment-walkthrough` | `zhiyu-attachment/2027-01-01_045339/zhiyu-attachment/startRecording/zhiyu-attachment-walkthrough.mp4` | light | zh |
| zhiyu | `zhiyu-walkthrough` | `zhiyu/2027-01-01_045243/zhiyu/startRecording/zhiyu-walkthrough.mp4` | light | zh |

## 本机不可得 / 未包含（如实标注）

- 本索引只引用 CI artifact 里真实存在的截图与录屏（相对 evidence 根目录的路径 + sha256），不随 git 仓提交二进制。
- App Store 6.7"/6.5" 专用尺寸拼图与商店宣传文案润色：本机/CI 不可得，未编造，需上架前人工补。
- 微信审核材料复用同一批 CI 截图与 e2e/mobile-checkpoints.json 的 title/description 作为描述来源。
- 本机真机状态未采集：全部截图/录屏来自 CI 模拟器运行。
