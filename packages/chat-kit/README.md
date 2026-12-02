# @finddatatechnology/chat-kit

Host-agnostic conversation window primitives: `MessageBubble`, `ComposerShell`, `Composer`, `AssistantTurn`, `UserTurn`, `ToolBlock`, `ChatHeader`, `Welcome`, `StatusLine`. `Composer` and `AssistantTurn` render from an injected `ConversationController` (turns/streaming/status); `UserTurn`, `ToolBlock` and `ChatHeader` render from injected props/slices — none reach for a host store.

Structure and spacing are owned here; each site sets its colors through CSS variables (`--fd-chat-accent`, `--fd-chat-user-bg`, `--fd-chat-assistant-bg`, `--fd-chat-border`, `--fd-chat-surface`, `--fd-chat-radius`, `--fd-chat-font`, `--fd-chat-status-*`). Import `@finddatatechnology/chat-kit/styles.css` once.

No runtime dependencies besides React. Status always renders its label (color never carries meaning alone).
