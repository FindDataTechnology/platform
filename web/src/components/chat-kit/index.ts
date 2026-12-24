// chat-kit — the one presentation layer every AI conversation surface renders
// through (openspec: unify-conversation-surface).
//
// Hosts import from here instead of reaching into individual files. The set is
// the shipped 壹座 chat presentation; later phases decouple the store-bound
// pieces (Composer/ControlStrip/ChatHeader) behind ConversationController so
// facet and 萬星 can consume the same kit.
export { Chat, PendingLane, WakeStrip } from "./Chat";
export { ConversationShell } from "./ConversationShell";
export type { ConversationShellProps, ConversationShellVariant } from "./ConversationShell";
export { ChatHeader } from "./ChatHeader";
export { ChatHeaderKit } from "./ChatHeaderKit";
export { ChatWelcome } from "./ChatWelcome";
export { Welcome, WelcomeSuggestions, WelcomeRecents } from "./Welcome";
export type { WelcomeSuggestion, WelcomeRecent } from "./Welcome";
export { Composer } from "./Composer";
export { ComposerShell } from "./ComposerShell";
export type { ComposerShellProps } from "./ComposerShell";
export { ControlStrip } from "./ControlStrip";
export type { ControlStripController, ControlStripModel } from "./ControlStrip";
export { AssistantTurn } from "./AssistantTurn";
export { AssistantTurnKit } from "./AssistantTurnKit";
export { UserTurn } from "./UserTurn";
export { ToolBlock } from "./ToolBlock";
export { ThinkingBlock } from "./ThinkingBlock";
export { SkillBlock } from "./SkillBlock";
export { ActivityGroup } from "./ActivityGroup";
export { Markdown } from "./Markdown";
export { ChatOutline } from "./ChatOutline";
export { TurnArtifactStrip } from "./TurnArtifactStrip";
export { ActionCard } from "./ActionCard";
export type { ActionProposal, UserFilledArg } from "./ActionCard";
export { QuestionCard } from "./QuestionCard";
export { InputRequestCard, StandaloneInputRequestCard, FieldControl } from "./InputRequestCard";
export { PlanPanel, PlanDock, TodoList } from "./PlanPanel";
// New exports for conversation-multi-agent-ux
export { TurnAttribution, fmtTokens, fmtUsageDetail, type TurnStatus } from "./TurnAttribution";
export { RoleMentionPicker, type RoleMentionPickerProps } from "./RoleMentionPicker";
export { ConversationUsageDetails } from "./ConversationUsageDetails";
