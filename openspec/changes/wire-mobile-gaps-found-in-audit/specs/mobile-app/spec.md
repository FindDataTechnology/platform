# Spec Delta

## MODIFIED Requirements

### Requirement: The chat tab carries the full chat turn over the WS contract

The app SHALL connect over WebSocket using the same JSON message protocol as the web client (`prompt` in; `user`, `agent_start`, `text`, `thinking`, `tool_start`/`update`/`end`, `skill_use`, `done`, `error` out), reusing the shared core store. Streaming text SHALL render incrementally; a failed turn SHALL surface the error and leave the composer usable. Session history, model and persona selection (with the streaming guard), copy/regenerate actions, the question card, artifact strip, and collapsed secondary-activity groups SHALL behave with mini-program parity. The tab shell SHALL expose 对话 / 待办 / 定时任务 / 资源库 / 智语 as bottom tabs, in that order, with chat as the initial tab after pairing. The 待办 tab SHALL render the owner inbox (openspec: owner-inbox): the 等你 / 在途 segments over the same aggregation endpoint the web surface reads, with each item's approve-consequence text and its available actions; acting on an item calls that lane's existing endpoint, and a partially failing batch reports per-item receipts. The 待办 tab SHALL carry an unread badge derived from the 等你 count (route=owner open items, expired excluded — the same figure the web `nav-inbox-badge` shows), and an instance that does not advertise the inbox capability SHALL render the tab's honest absent state rather than an empty queue.

#### Scenario: a full turn streams

- **WHEN** the user sends a prompt on the chat tab
- **THEN** the assistant's streaming text renders incrementally and the composer is released when the turn completes

#### Scenario: question card gates the composer

- **WHEN** a turn ends with a pending ask
- **THEN** the interactive question card renders and gates the composer until resolved, matching mini-program behavior

#### Scenario: history and selection work as on the mini program

- **WHEN** the user opens history or changes model/persona mid-session
- **THEN** those surfaces behave with mini-program parity, including the streaming guard on selection

#### Scenario: 待办 tab carries the inbox

- **WHEN** a paired user opens the 待办 tab
- **THEN** the 等你 and 在途 segments render over the aggregation endpoint, each item carrying its approve-consequence text and its lane's actions
- **AND** an approval made here writes through that lane's existing endpoint, not a second path

#### Scenario: 待办 badge derives from 等你

- **WHEN** the 等你 segment holds three items
- **THEN** the tab badge shows three, and an expired item does not increment it

#### Scenario: 徽标缺席时不显示假计数

- **WHEN** 当前实例未提供待办聚合端点（旧实例）
- **THEN** 待办 tab 不显示任何徽标数字（不显示 0 冒充「清空」），并渲染该实例暂无待办面的诚实状态

#### Scenario: older instance degrades honestly

- **WHEN** the connected instance does not advertise the inbox capability
- **THEN** the 待办 tab renders the absent state instead of an empty queue, and the rest of the shell is unaffected
