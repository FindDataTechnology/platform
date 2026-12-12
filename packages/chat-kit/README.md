# @finddatatechnology/chat-kit

Host-agnostic conversation window primitives: `MessageBubble`, `ComposerShell`, `Composer`, `AssistantTurn`, `UserTurn`, `ToolBlock`, `ChatHeader`, `Welcome`, `StatusLine`. `Composer` and `AssistantTurn` render from an injected `ConversationController` (turns/streaming/status); `UserTurn`, `ToolBlock` and `ChatHeader` render from injected props/slices — none reach for a host store.

Outward windows: `<SiteCopilot line lineName origin navigate location />` injects `${origin}/copilot.js` as a one-line mount with no router dependency. `buildWindowSession(input)` validates the injected `WindowSession` envelope (placement/identity/quota/trial/theme), and `Try(target, context, firstPrompt)` builds the one trial-entry value.

Structure and spacing are owned here; each site sets its colors through CSS variables (`--fd-chat-accent`, `--fd-chat-user-bg`, `--fd-chat-assistant-bg`, `--fd-chat-border`, `--fd-chat-surface`, `--fd-chat-radius`, `--fd-chat-font`, `--fd-chat-status-*`). Import `@finddatatechnology/chat-kit/styles.css` once.

No runtime dependencies besides React. Status always renders its label (color never carries meaning alone).

## Publishing

Publishing goes through CI, not a manual `npm publish`: bump `version`, commit, tag `chat-kit-v<version>`, and push the tag to the public snapshot repo (`FindDataTechnology/platform`) — the private source repo cannot run Actions. A manual dispatch of `.github/workflows/chat-kit-publish.yml` dry-runs (`npm pack --dry-run`) unless you enter `publish` in `confirm`.

Auth is npm OIDC trusted publishing (`id-token: write`), so there is no npm token secret. One-time setup: register the trusted publisher `FindDataTechnology/platform` · workflow `chat-kit-publish.yml` on the package's npmjs.com settings.
