// Public surface of the shared core. Everything the web app and the
// mini-program client import lives behind this single entry so consumers
// never reach into internal layout.

// Protocol contract (server.js ⇄ client).
export * from "./types/ws";

// Injectable transports.
export { configureHttp, http } from "./api/http";
export type { HttpInit, HttpResponse, HttpTransport } from "./api/http";
export { WsClient } from "./ws/client";
export type { WsStatus, SocketFactory, SocketHandle, WsClientOptions } from "./ws/client";

// Chat state machine + wiring seams (platform UI injects the sink).
export { useChatStore, setChatErrorSink, setStoreExposer } from "./store/chat-store";
export type { ConnStatus, Block, Turn, TurnWithSendAt, AssistantTurnWithSendAt, ChatTurn } from "./store/chat-store";
// Conversation contract (openspec: unify-conversation-surface): the shared
// block/turn model, host context, transport adapters and controller seam.
export { semanticKindOf, renderHostContext, HOST_CONTEXT_PREFIX } from "./conversation/model";
export type { HostContext, SemanticKind, ToolBlock } from "./conversation/model";
export { emptyAssistantTurn, applyTurnEvent, foldTurnEvents, openAssistantTurn } from "./conversation/turn-stream";
export { reduceA2aFrame, a2aTurnBlocks, a2aTurn, textOfFrame, EMPTY_A2A_TURN } from "./conversation/a2a";
export type { A2aFrame, A2aAsk, A2aTurnState } from "./conversation/a2a";
export { createMemoryController } from "./conversation/controller";
export type {
  ConversationController,
  ConversationSnapshot,
  ConversationStatus,
  SendOptions,
  MemoryController,
  MemoryControllerOptions,
} from "./conversation/controller";
// Activity-group derivation for the master collapse (shared by web + MP).
export {
  groupTurnBlocks,
  isGroupOpen,
  groupHasError,
  groupHasPendingAsk,
  groupHasPendingAction,
  groupHasPendingInput,
  isInputRequestBlock,
  inputRequestStateOf,
  isProposeActionBlock,
  proposalStateOf,
} from "./store/activity-groups";
export type { ActivityGroup, AssistantTurn } from "./store/activity-groups";
// Chart-fence contract (capture ⇄ badge correlation, add-artifact-delivery).
export { extractChartFences, canonicalChartHash, chartHashesInText } from "./lib/chart-fence";
export { parseChartOption, safeHref } from "./lib/chat-markdown-safety";
// Tool-call path extraction (preview affordance + turn artifact strip).
export {
  resolveCopilotCard,
  mergeCopilotCard,
  parseCopilotCardsEnv,
  surfaceMountsDock,
  BUILTIN_COPILOT_CARD,
  COPILOT_SURFACES,
} from "./lib/copilot-card";
export type {
  CopilotCard,
  CopilotCardPatch,
  CopilotSurface,
  CopilotShell,
  CopilotTools,
} from "./lib/copilot-card";
export { producedFilePaths } from "./lib/file-tool-paths";
// Nav glyph contract (openspec: nav-glyph-and-rail).
export { NAV_GLYPH_IDS, SHELL_GLYPH_IDS, collapsedRailSeparators } from "./lib/nav-glyphs";
export type { NavGlyphId } from "./lib/nav-glyphs";
export { fileLinkRef, fileRefPath } from "./lib/file-ref";
export type { FileRef } from "./lib/file-ref";
// Scheduled-task store (owns the cron_* events; commands go out via the page's send).
export { useCronStore } from "./store/cron-store";

// Recording state machine shared by web / mini-program / app (openspec:
// add-voice-input-mobile). DOM-free: each client injects a recorder adapter.
export {
  VoiceRecorder,
  composeTranscript,
  VOICE_MAX_UPLOAD_BYTES,
  estimateVoiceBytes,
  voiceFitsUpload,
} from "./voice-recorder";
export type {
  VoicePhase,
  VoiceErrorCode,
  VoiceFailure,
  RecordedTake,
  RecorderAdapter,
  VoiceRecorderOptions,
} from "./voice-recorder";

// Long-recording slicing + retry plan shared by web / mini-program / app
// (openspec: add-voice-capture-lane). DOM-free, like the recorder above.
export {
  CAPTURE_MAX_ATTEMPTS,
  planSlices,
  slicesCoverTotal,
  sliceAction,
  captureProgress,
  pendingSlices,
  captureComplete,
  formatOffset,
  exportCaptureText,
} from "./voice-capture-slices";
export type { CaptureSlice, SliceAction, SliceState, CaptureProgress } from "./voice-capture-slices";

// Zhiyu room cursor state machine shared by web / mini-program / app
// (openspec: add-zhiyu-mobile-clients). DOM-free; the transport is injected.
export { ZhiyuRoomClient, mergeBySeq } from "./zhiyu-room-client";
export type { RoomMessage, RoomTransport, RoomState, ZhiyuRoomClientOptions } from "./zhiyu-room-client";

// Polling transport + its one reconnect ladder (mini-program and app share it).
export { createPollingTransport, PollDriver, nextPollDelay, POLL_BACKOFF_MS } from "./zhiyu-poll";
export type { PollDriverOptions, PollTransportOptions, PollScheduler } from "./zhiyu-poll";

// Room attachments (openspec: zhiyu-room-attachments-and-voice): ONE upload
// state machine + card model for all four clients. Each client injects a
// picker and a byte transport; none of them may re-implement the transitions.
export {
  applyAttachmentEvent,
  attachmentCardModel,
  attachmentContentPath,
  attachmentPromptRef,
  canSendWithAttachments,
  formatBytes,
  uploadAttachment,
} from "./zhiyu-attachments";
export type {
  AttachmentCardModel,
  AttachmentDraft,
  AttachmentEvent,
  AttachmentStatus,
  CardTone,
  ZhiyuAttachment,
} from "./zhiyu-attachments";

// Where the phone stops and hands over to the web (5.1/5.2), and what a push
// notification is allowed to carry (6.1). Both are data, so the two mobile
// clients cannot each grow their own version of the boundary.
export {
  MOBILE_LOCAL_CAPABILITIES,
  MOBILE_HANDOFF_ACTIONS,
  isHandoffAction,
  handoffActionFor,
  mobileMayDo,
  handoffRequest,
  handoffLinkFrom,
  handoffIsExpired,
} from "./mobile-handoff";

// The phone's primary entries, declared once (openspec: mobile-clients /
// S-mobile-shell-one-nav). Web, miniapp and the native app all render this
// list, so "what is primary on a phone" has exactly one owner.
export * from "./lib/mobile-entries";
// 手机返回落点（S-mobile-shell-one-nav A2）：栈空时回父级、tab 根不画返回。
export {
  MOBILE_BACK_PARENTS,
  MOBILE_BACK_SCHEMA,
  isMobileTabRoot,
  mobileBackHome,
  mobileBackTarget,
  mobileTabRoots,
  normalizeMobileRoute,
  resolveMobileBack,
  type MobileBackClient,
  type MobileBackDecision,
} from "./lib/mobile-back";
// 手机端只读项目列表：两个原生客户端共用同一份归一化与时间格式。
export {
  PROJECTS_ROUTE,
  ProjectsAbsentError,
  fetchProjects,
  isProjectsAbsent,
  normalizeProjects,
  shortProjectTime,
  type ProjectSummary,
} from "./mobile-projects";
// 手机端只读控制面：Tide 轮次与能力目录。两端共用同一份归一化——尤其
// 「stats 缺失 ⇒ 轮次未知，绝不写成 0/12」这条，写错一次在手机上就读成
// 「什么都没在跑」。
export {
  ABILITIES_ROUTE,
  GOAL_LOOPS_ROUTE,
  ControlPlaneAbsentError,
  ControlPlaneUnavailableError,
  abilityVersionLabel,
  fetchAbilities,
  fetchGoalSummaries,
  goalRoundsLabel,
  groupAbilitiesByDomain,
  isControlPlaneAbsent,
  isControlPlaneUnavailable,
  normalizeAbilities,
  normalizeGoalSummaries,
  type AbilitySummary,
  type GoalRounds,
  type GoalSummary,
} from "./mobile-control-plane";
// 时间戳统一入口（第 19 轮）：实例的两种写法都认——ISO 字符串与 epoch 毫秒数。
export { readTimestamp, timestampMs } from "./mobile-time";
// 潮汐看板行视图（第 20 轮）：状态/判定词条 key、时间标签、证据截图，均由内核给。
export {
  TIDE_BOARD_PAGE_SIZE,
  TIDE_BOARD_SCHEMA,
  TIDE_BOARD_STATUSES,
  TIDE_BOARD_VERDICTS,
  appendTideBoardRows,
  normalizeTideBoard,
  normalizeTideBoardPage,
  sortTideBoardRows,
  tideBoardStatusKey,
  tideBoardTimeLabel,
  tideBoardVerdictKey,
  type TideBoardPage,
  type TideBoardRow,
  type TideBoardShot,
  type TideBoardSortKey,
} from "./tide-board";
export {
  FLEET_SILENCE_MS,
  MACHINES_ROUTE,
  fetchFleetNodes,
  fleetMinutesSinceHeartbeat,
  fleetNodeHasAlert,
  fleetNodeStatus,
  normalizeFleetNodes,
  sortFleetNodes,
  type FleetAlert,
  type FleetNode,
  type FleetSilence,
} from "./mobile-fleet";
export {
  PRODUCT_BLUEPRINTS_ROUTE,
  fetchBlueprintReport,
  groupStoriesByBlueprint,
  normalizeBlueprintReport,
  normalizeBlueprintStory,
  type BlueprintDoc,
  type BlueprintReport,
  type BlueprintStory,
  type StoryDigest,
} from "./mobile-blueprints";
// Offline honesty (blueprint S-mobile-offline-honest): connectivity probe,
// timestamped read cache and the FIFO outbox whose 409 is "已被先裁定" rather
// than a failure. Storage is injected so both app clients share one rule set.
export {
  CONNECTIVITY_TIMEOUT_MS,
  MOBILE_OFFLINE_SCHEMA,
  OUTBOX_STORAGE_KEY,
  cacheAgeLabel,
  cacheStorageKey,
  classifyReplayOutcome,
  enqueueOutbox,
  offlineBannerText,
  outboxPending,
  parseOutbox,
  probeConnectivity,
  readCache,
  replayOutbox,
  serializeOutbox,
  writeCache,
  type CachedRead,
  type ConnectivityState,
  type MobileStore,
  type OutboxAction,
  type ProbeFetch,
  type ReplayOutcome,
  type ReplayResult,
} from "./mobile-offline";
// Chat transcript on a phone (blueprint S-mobile-chat-parity): the transcript is
// cached with a timestamp, restored without doubling lines, and a prompt whose
// send never landed stays visible as failed-but-retryable. Pure data; the
// adapter owns storage and transport.
export {
  MOBILE_CHAT_CAP,
  MOBILE_CHAT_SCHEMA,
  MOBILE_CHAT_SCOPE,
  appendLine,
  beginSend,
  linesFromTurns,
  mergeTranscript,
  parseTranscript,
  pendingLines,
  resolveSend,
  restoreNote,
  retryTarget,
  serializeTranscript,
  trimTranscript,
  type ChatLine,
  type ChatLineState,
  type ChatRole,
  type ChatTranscript,
} from "./mobile-chat";
// Shared phone vocabulary (blueprint S-mobile-locale-and-type A1): which keys
// the chrome renders, which locales we actually ship, and — the honest half —
// what a term with no translation must say instead of silently printing the key
// or an English string inside a Chinese screen.
export {
  MOBILE_CHROME_KEYS,
  MOBILE_MISSING_TERM_MARK,
  MOBILE_SHIPPED_LOCALES,
  MOBILE_TERMS_SCHEMA,
  chromeTermKey,
  isShippedLocale,
  missingTermLabel,
  termFallbackLng,
  unshippedLocaleNote,
  type MobileChromeKey,
} from "./mobile-terms";
export { NOTIFICATION_TEMPLATE_KEYS, notificationDeepLink, notificationTemplateParams, templateKeys } from "./notification-deeplink";

// The room SCREEN's state rules, shared by the mini-program and the app (3.3 /
// 3.4): the four interactions a phone supports, and the rule that a transport
// downgrade is a note rather than a reset. Pure — no DOM, no platform SDK.
export {
  initialScreen,
  mergeRows,
  applyIncoming,
  applyOlder,
  beginLoadingOlder,
  applyFailure,
  syncFailures,
  holdFor,
  setDraft,
  setRecording,
  transcriptIntoDraft,
  canSend,
  takeDraft,
  applySent,
  applySendFailed,
  connectionNote,
  presenceLine,
  isRenderableRow,
} from "./zhiyu-mobile-model";
export type { RoomRow, RoomScreenState, PresenceEntry, TransportMode } from "./zhiyu-mobile-model";
export type { NoticeLike } from "./notification-deeplink";

// REST clients.
export * from "./api/bindings-api";
export * from "./api/bots-api";
export * from "./api/channels-api";
export * from "./api/chat-history";
export * from "./api/share-api";
export { httpPublic } from "./api/http";
export * from "./api/documents-api";
export * from "./api/knowledge-api";
export * from "./api/extensions-api";
export * from "./api/llm-api";
export * from "./api/resources-api";
export * from "./api/trace-api";

// The path/href → file-reference rule (web preview drawer + MP file chip).
export * from "./lib/file-ref";

// Owner inbox read model + action dispatch (openspec: owner-inbox). Pure shapes
// and a plain http() dispatcher — shared by web, the Expo app and the mini
// program so the three clients cannot invent three inboxes.
export * from "./inbox";

// Inbox decide semantics (choice precedence, action body, 409/403/404 meaning,
// read-only cards) — one implementation for web, mini program and native.
export * from "./inbox-decide";
export type { InboxChoiceSource, InboxFailure, InboxFailureKind } from "./inbox-decide";

// Candidate evaluation status, one derivation shared by the inbox and the
// tuning page (openspec: honest-skill-eval-status).
export * from "./lib/skill-eval-status";

// Surface registry + layout presets (openspec: layout-configuration).
export * from "./lib/surfaces";

// Business-role enumeration (openspec: role-system) — shared slug contract.
export * from "./lib/roles";

// Onboarding recipes (openspec: intent-onboarding; ADR-0027).
export * from "./lib/recipes";

// Conversation UX pure helpers (conversation-multi-agent-ux): usage formatting,
// @-mention trigger rules, conversation usage aggregation + cost estimate.
export * from "./lib/chat-ux";
