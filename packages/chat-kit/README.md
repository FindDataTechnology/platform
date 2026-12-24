# @finddatatechnology/chat-kit

Host-agnostic conversation window primitives: `MessageBubble`, `ComposerShell`, `Composer`, `AssistantTurn`, `UserTurn`, `ToolBlock`, `ChatHeader`, `Welcome`, `StatusLine`. `Composer` and `AssistantTurn` render from an injected `ConversationController` (turns/streaming/status); `UserTurn`, `ToolBlock` and `ChatHeader` render from injected props/slices — none reach for a host store.

Outward windows: `<SiteCopilot line lineName origin navigate location />` injects `${origin}/copilot.js` as a one-line mount with no router dependency. `buildWindowSession(input)` validates the injected `WindowSession` envelope (placement/identity/quota/trial/theme), and `Try(target, context, firstPrompt)` builds the one trial-entry value.

Structure and spacing are owned here; each site sets its colors through CSS variables (`--fd-chat-accent`, `--fd-chat-user-bg`, `--fd-chat-assistant-bg`, `--fd-chat-border`, `--fd-chat-surface`, `--fd-chat-radius`, `--fd-chat-font`, `--fd-chat-status-*`). Import `@finddatatechnology/chat-kit/styles.css` once.

No runtime dependencies besides React. Status always renders its label (color never carries meaning alone).

## ChatComposer（`/`、`@`、附件、语音）

`ChatComposer` 是宿主无关的组合输入框：文本输入、`/`/`@` 触发的弹出菜单（同步/异步数据源、键盘导航、IME 安全）、拖拽/粘贴/选择文件附件托盘（上传进度/失败重试/移除；默认不限制文件类型，宿主可通过 `attachments.accept` 收窄）、语音按钮状态机、发送/停止与 ARIA 都收在这一层；数据与副作用由宿主通过 props 注入，组件不读 store、不绑 transport。

```tsx
const attachments = useComposerAttachments({ upload });
<ChatComposer
  value={draft}
  onChange={setDraft}
  onSend={send}
  onStop={stop}
  sending={streaming}
  triggerSources={[
    { trigger: "/", items: commands, maxPerSection: 20 },
    { trigger: "@", maxPerSection: 40, items: async (q, { signal }) => files(q, signal) },
  ]}
  attachments={{ items: attachments.items, onAddFiles: attachments.addFiles, onRemove: attachments.remove, onRetry: attachments.retry }}
  voice={{ ...voiceState, onToggle: toggleVoice }}
  audioRecording={{ ...audioRecordingState, onToggle: toggleAudioRecording }}
  footer={<span>状态行</span>}
/>
```

- `voice`：麦克风录音后交给宿主转写成文本（语音输入）。
- `audioRecording`：独立的录音按钮，宿主把录到的 `Blob` 转成 `File` 交给 `attachments.addFiles`，即可作为音频附件随消息发送；`ComposerVoiceButton` 支持 `testId` / `icon`，宿主可复用同一状态机渲染多种录音入口。

纯函数 `findTriggerToken` / `filterMenuItems` / `scoreMenuQuery` / `applyCompletion` 与 hook `useComposerTriggers` / `useComposerAttachments` 也单独导出，供不渲染完整组件的宿主复用。样式类为 `.fd-chat-composer*`，随 `styles.css` 加载。

## Publishing

Publishing goes through CI, not a manual `npm publish`: bump `version`, commit, tag `chat-kit-v<version>`, and push the tag to the public snapshot repo (`FindDataTechnology/platform`) — the private source repo cannot run Actions. A manual dispatch of `.github/workflows/chat-kit-publish.yml` dry-runs (`npm pack --dry-run`) unless you enter `publish` in `confirm`.

Auth is npm OIDC trusted publishing (`id-token: write`), so there is no npm token secret. One-time setup: register the trusted publisher `FindDataTechnology/platform` · workflow `chat-kit-publish.yml` on the package's npmjs.com settings.
