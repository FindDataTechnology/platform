# Spec Delta

## MODIFIED Requirements

### Requirement: Assistant content renders markdown and charts with defined degradation

Assistant messages SHALL render markdown (headings, lists, code with monospace blocks, tables as scrollable content, and links) via a RN renderer over the shared parsing conventions. Markdown links SHALL be handled: a link whose target resolves to a file inside the agent workspace SHALL render as a file chip (the same `FileChip` affordance the artifact strip uses), and any other link SHALL render as a tappable affordance that copies the URL to the clipboard (a native app does not open arbitrary external links inline) — the same contract as the mini program. Chart-option parsing SHALL use the shared core parser rather than a client-local copy. Chart fences SHALL render in a controlled WebView hosting echarts fed the option JSON; a render failure or unsupported fence SHALL degrade to the raw code block — the same contract as the other clients. Rendering SHALL be light-theme only in v1.

#### Scenario: chart fence renders and degrades

- **WHEN** an assistant message carries a chart fence
- **THEN** the chart renders interactively in the embedded echarts view, and a failing render falls back to the raw code block

#### Scenario: markdown parity

- **WHEN** an assistant message carries headings, a list, and a code block
- **THEN** all three render distinctly with monospace code blocks

#### Scenario: 工作区文件链接渲染为 file chip

- **WHEN** an assistant message contains a markdown link whose target resolves to a file inside the agent workspace
- **THEN** the link renders as a file chip with the same preview/save affordance the artifact strip uses, not as literal markdown text

#### Scenario: 外部链接可点且复制

- **WHEN** an assistant message contains a markdown link to an external URL
- **THEN** it renders as a tappable affordance that copies the URL (link text not shown as raw `[text](url)`), matching the mini program's copy-to-clipboard behavior

#### Scenario: 流式/非法链接不炸

- **WHEN** an assistant message is still streaming a link or carries malformed link syntax
- **THEN** the partial content renders as text without crashing, and the completion re-render settles the link
