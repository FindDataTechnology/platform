## MODIFIED Requirements

### Requirement: The server accepts inbound bot messages from configured chat platforms
The server SHALL expose per-bot webhook endpoints (`/api/bots/webhook/:botId/:secret`) for 企业微信 (WeCom self-built app), 飞书 (Feishu custom app), Telegram, 微信公众号 (WeChat official account), 企业微信智能机器人 (WeCom API-mode robot), and Slack (Events API), each authenticating the request via the platform's own verification mechanism (signature check or payload decryption) plus a per-bot secret in the path BEFORE any payload content reaches the agent. Unauthenticated or unverified requests SHALL be rejected with 403 and their content SHALL NOT be logged.

#### Scenario: a server-subscribed platform needs no callback
- **WHEN** a bot type's inbound path is a connection the server opens to the platform
- **THEN** no webhook route is registered for that type
- **AND** its messages still produce turns and its answers still reach the chat

#### Scenario: platform URL verification handshake
- **WHEN** a platform sends its verification request (WeCom echo, Feishu challenge, WeChat echostr, Slack `url_verification`)
- **THEN** the server SHALL reply with the platform-required literal response

#### Scenario: forged request rejected
- **WHEN** a request reaches a bot webhook with an invalid secret, signature, or undecryptable payload
- **THEN** the server SHALL return 403 without processing or logging the content

#### Scenario: inbound message round-trip
- **WHEN** a verified text message arrives from an external chat
- **THEN** the server SHALL run one agent turn on the session bound to that (bot, chat) pair and deliver the assistant's final text back to the originating chat via the platform's send API

### Requirement: Each external chat maps to its own persistent agent session
The server SHALL derive a stable session id per (bot, external chat id) pair, independent of the web chat session, and SHALL resume that conversation across runtime restarts via dsh's session persistence. Concurrent turns from different chats SHALL run in parallel; turns within one chat SHALL be serialized in arrival order.

The chat id SHALL be the platform's own conversation structure, not a normalized cross-platform shape: a WeCom/Feishu/Telegram/WeChat chat uses the platform chat/message key, while Slack SHALL use the thread when the message carries a `thread_ts` (`<channel>:<thread_ts>`) and the bare channel otherwise. Platforms whose conversation unit differs (threaded vs flat) are therefore distinguishable by room without a second routing layer.

#### Scenario: conversation continuity
- **WHEN** the same external chat sends messages across a server or runtime restart
- **THEN** the agent's conversation history for that chat SHALL persist

#### Scenario: web chat unaffected
- **WHEN** a bot turn is streaming
- **THEN** web-chat WebSocket events SHALL reflect only web-session events (no cross-session leakage)

#### Scenario: Slack thread and channel are different chats
- **WHEN** a Slack message arrives in a thread and another arrives at channel level
- **THEN** they SHALL resolve to different chat ids and therefore different sessions
