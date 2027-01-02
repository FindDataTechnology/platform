# Design: `@platform/web` (workbench)

The visual truth for this package is [`../DESIGN.md`](../DESIGN.md) ("The Night Workbench") — colors, type, spacing, and the one-lamp doctrine live there. This file pins the **conversation presentation contract** that the web package owns; it must not drift from the kit.

## Conversation presentation

All AI conversation surfaces in this package — `/chat`, the in-page copilot dock, 智语 rooms/embeds, and the FACET smoke — render through **one** kit: `web/src/components/chat-kit/` (the in-tree source that publishes `packages/chat-kit/`). Its signature components are `Composer`, `AssistantTurn`, `UserTurn`, `MessageBubble`, `ActivityGroup`, `ToolBlock`, `InputRequestCard`, `Welcome`, and `Markdown`.

- A page or host MUST NOT hand-write a second bubble, composer, ask card, or Markdown renderer. `scripts/check-chat-kit-single-source.mjs` (folded into `design-lint`) treats one as new debt; the one accounted exception is the knowledge editor's `react-markdown` import.
- The kit imports no store singleton. Hosts bind stores through injected controllers/hooks (for example `hooks/useControlStripController.ts`); this is what lets FACET and 万星 consume the same components.

## Tokens and theming

The kit takes color from semantic tokens only: `--color-chat-accent`, `--color-chat-user-bubble`, `--color-chat-user-bubble-foreground`, `--color-chat-activity-surface`, `--color-chat-tool-{running,done,error}`. They are authored as `light-dark(<light>, <dark>)` pairs in `web/src/styles/globals.css`.

- **Injection, not forks.** A host changes brand color by overriding token VALUES; kit components carry no hardcoded color and no host-specific theme branch.
- **One dark mechanism.** `color-scheme` resolves the `light-dark()` pair (OS preference by default, one explicit `data-theme` on `<html>` if a switcher is offered). No URL parameter (`?mode=dark`), per-component toggle, or second dark palette is legal.
- `scripts/test-palette-contrast.mjs` gates every pair at WCAG AA in both halves; run it after touching a token.
