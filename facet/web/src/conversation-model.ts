// facet ACP conversation surface — the pure projection behind the transcript.
//
// openspec: facet-acp-conversation-surface 1.1. Input is the shape dsh writes to
// ~/.facet/chat/dsh/sessions/<cwd>/<sid>/session.v4.jsonl: a `{type:"session"}`
// header line, then `{type,seq,time,data}` events from
// @deepseek-ai/dsh-session's SessionEventMap (turn/step lifecycle,
// assistant/message with its compact stream, tool/call + tool/result pairs,
// tool-workflow/* nesting). Output is the block list a view draws without
// re-reading the log; an event type this view does not understand becomes
// kind "unknown" — never a silent drop (spec: unknown events MUST be shown).

export type ConversationBlockKind = "text" | "thinking" | "toolTrail" | "error" | "unknown";

interface BlockBase {
  id: string;
  turn: number;
  step: number;
}

export interface TextBlock extends BlockBase {
  kind: "text";
  role: "user" | "assistant";
  text: string;
}

export interface ThinkingBlock extends BlockBase {
  kind: "thinking";
  text: string;
}

export type ToolStatus = "running" | "ok" | "error";

/** One tool call — or one nested workflow run/member — as a collapsible trail.
 *  Nested subtasks carry parentId = the enclosing trail id, so a renderer can
 *  rebuild the tree without re-reading the log. */
export interface ToolTrailBlock extends BlockBase {
  kind: "toolTrail";
  parentId?: string;
  name: string;
  argsSummary: string;
  status: ToolStatus;
  durationMs?: number;
  resultSummary?: string;
  /** Full raw tool input for the expanded tool-call pane (ACP rich render). */
  rawInputText?: string;
  /** Bounded full tool output; resultSummary stays the compact preview. */
  resultFull?: string;
  diffs?: Array<{ path: string; oldText?: string; newText?: string }>;
  /** Raw arguments accumulated from tool-call-delta chunks (streaming only). */
  argsRaw?: string;
}

export interface ErrorBlock extends BlockBase {
  kind: "error";
  message: string;
}

export interface UnknownBlock extends BlockBase {
  kind: "unknown";
  eventType: string;
  note: string;
}

export type ConversationBlock = TextBlock | ThinkingBlock | ToolTrailBlock | ErrorBlock | UnknownBlock;

/** One persisted event (or the `{type:"session"}` header) as JSONL-decoded. */
export interface SessionEventLike {
  type: string;
  seq?: number;
  time?: number;
  data?: unknown;
}

type Loose = Record<string, unknown>;

function asRecord(value: unknown): Loose {
  return value !== null && typeof value === "object" ? (value as Loose) : {};
}

/** Plain text of a model-facing content array, model-visible blocks only. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((block) => {
      const record = asRecord(block);
      return record.type === "text" ? String(record.text ?? "") : "";
    })
    .filter((text) => text !== "")
    .join("\n");
}

function truncate(text: string, max = 80): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const ARG_KEYS = ["command", "file_path", "path", "prompt", "query", "url", "pattern"];

/** One-line argument summary: the tool's own telling field when present, else
 *  compact JSON — truncated, so a collapsed trail stays one line. */
export function summarizeArgs(raw: unknown): string {
  const text = typeof raw === "string" ? raw : raw === undefined ? "" : JSON.stringify(raw);
  if (text.trim() === "") return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return truncate(text);
  }
  const record = asRecord(parsed);
  for (const key of ARG_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value !== "") return truncate(value);
  }
  return truncate(JSON.stringify(parsed));
}

/** Event types this view handles elsewhere or deliberately does not draw.
 *  Anything outside this set (and the rendered cases) becomes an "unknown"
 *  block — visibility over silence. */
const UNRENDERED_EVENT_TYPES = new Set([
  "session",
  "agent/inbox/spliced",
  "request/header",
  "request/context",
  "session/title",
  "system/message",
  "developer/message",
  "llm/retry",
  "llm/retry-started",
  "step/end",
  // A failed/retried attempt commits no surface message; the turn's own error
  // (or the next committed message) is what the reader shows.
  "assistant/attempt",
  "session/end-seed",
]);

/** Project a full session event log into render blocks. Pure: same events in,
 *  same blocks out; no log access, no clock. */
export function sessionEventsToBlocks(events: readonly SessionEventLike[]): ConversationBlock[] {
  const blocks: ConversationBlock[] = [];
  const trails = new Map<string, ToolTrailBlock>();
  const startedAt = new Map<string, number>();
  let turn = 0;
  let step = 0;
  let openCall: ToolTrailBlock | undefined;
  let openMember: ToolTrailBlock | undefined;

  const eventId = (event: SessionEventLike): string => `${event.type}:${event.seq ?? `${turn}:${step}`}`;

  const pushTrail = (
    id: string,
    name: string,
    argsSummary: string,
    event: SessionEventLike,
    atTurn: number,
    atStep: number,
    parentId: string | undefined,
  ): ToolTrailBlock => {
    const block: ToolTrailBlock = { kind: "toolTrail", id, turn: atTurn, step: atStep, name, argsSummary, status: "running" };
    if (parentId !== undefined) block.parentId = parentId;
    if (typeof event.time === "number") startedAt.set(id, event.time);
    trails.set(id, block);
    blocks.push(block);
    return block;
  };

  const settle = (block: ToolTrailBlock, event: SessionEventLike): void => {
    const start = startedAt.get(block.id);
    if (start !== undefined && typeof event.time === "number") block.durationMs = event.time - start;
  };

  for (const event of events) {
    const data = asRecord(event.data);
    switch (event.type) {
      case "turn/start": {
        turn = Number(data.turn) || turn;
        step = 0;
        break;
      }
      case "step/start": {
        turn = Number(data.turn) || turn;
        step = Number(data.step) || step;
        break;
      }
      case "turn/end": {
        const reason = asRecord(data.reason);
        if (reason.kind === "error") {
          const failure = asRecord(reason.error);
          blocks.push({
            kind: "error",
            id: eventId(event),
            turn,
            step,
            message: String(failure.message ?? failure.code ?? "turn failed"),
          });
        }
        break;
      }
      case "user/message": {
        // runtime-context / agent-injected user-role messages are context, not
        // conversation turns; only the human prompt opens a turn.
        if (asRecord(data.source).kind !== "user") break;
        blocks.push({
          kind: "text",
          id: String(data.id ?? eventId(event)),
          turn,
          step,
          role: "user",
          text: textOf(data.content),
        });
        break;
      }
      case "assistant/message": {
        const message = asRecord(data.message);
        const atTurn = Number(data.turn) || turn;
        const atStep = Number(data.step) || step;
        const content = Array.isArray(message.content) ? message.content : [];
        content.forEach((raw, index) => {
          const block = asRecord(raw);
          const id = `${String(message.id ?? `${atTurn}:${atStep}`)}:${index}`;
          if (block.type === "text") {
            blocks.push({ kind: "text", id, turn: atTurn, step: atStep, role: "assistant", text: String(block.text ?? "") });
          } else if (block.type === "reasoning") {
            blocks.push({ kind: "thinking", id, turn: atTurn, step: atStep, text: String(block.text ?? "") });
          } else if (block.type === "tool-call") {
            // The same call also has a tool/call event; one block, not two.
            const callId = String(block.id ?? id);
            const existing = trails.get(`call:${callId}`);
            if (existing) {
              existing.name = String(block.name ?? existing.name);
              existing.argsSummary = summarizeArgs(block.arguments);
              openCall = existing;
            } else {
              openCall = pushTrail(
                `call:${callId}`,
                String(block.name ?? "tool"),
                summarizeArgs(block.arguments),
                event,
                atTurn,
                atStep,
                openMember?.id,
              );
            }
          } else {
            blocks.push({
              kind: "unknown",
              id,
              turn: atTurn,
              step: atStep,
              eventType: `content:${String(block.type ?? "?")}`,
              note: "unsupported assistant content block",
            });
          }
        });
        break;
      }
      case "tool/call": {
        const callId = String(data.callId ?? eventId(event));
        const atTurn = Number(data.turn) || turn;
        const atStep = Number(data.step) || step;
        const existing = trails.get(`call:${callId}`);
        if (existing) {
          existing.name = String(data.name ?? existing.name);
          existing.argsSummary = summarizeArgs(data.arguments);
          // Execution starts here, not at the assistant/message sighting.
          if (typeof event.time === "number") startedAt.set(existing.id, event.time);
          openCall = existing;
        } else {
          openCall = pushTrail(
            `call:${callId}`,
            String(data.name ?? "tool"),
            summarizeArgs(data.arguments),
            event,
            atTurn,
            atStep,
            openMember?.id,
          );
        }
        break;
      }
      case "tool/result": {
        const message = asRecord(data.message);
        const callId = String(message.toolCallId ?? asRecord(message.source).callId ?? "");
        const trail = trails.get(`call:${callId}`);
        if (!trail) {
          blocks.push({
            kind: "unknown",
            id: eventId(event),
            turn,
            step,
            eventType: "tool/result",
            note: "result for a call this view never saw",
          });
          break;
        }
        trail.status = message.isError === true || data.error !== undefined ? "error" : "ok";
        settle(trail, event);
        const summary = textOf(message.content);
        if (summary !== "") trail.resultSummary = truncate(summary, 120);
        if (openCall === trail) openCall = undefined;
        break;
      }
      case "tool-workflow/run-start": {
        const runId = String(data.runId ?? eventId(event));
        pushTrail(`run:${runId}`, `workflow ${String(data.name ?? "")}`.trim(), "", event, turn, step, openCall?.id);
        break;
      }
      case "tool-workflow/agent-start": {
        const runId = String(data.runId ?? "");
        const seq = String(data.seq ?? eventId(event));
        const run = trails.get(`run:${runId}`);
        openMember = pushTrail(
          `member:${runId}:${seq}`,
          String(data.label ?? "agent"),
          "",
          event,
          turn,
          step,
          run?.id,
        );
        break;
      }
      case "tool-workflow/agent-end": {
        const member = trails.get(`member:${String(data.runId ?? "")}:${String(data.seq ?? "")}`);
        if (member) {
          member.status = data.outcome === "completed" ? "ok" : "error";
          settle(member, event);
        }
        openMember = undefined;
        break;
      }
      case "tool-workflow/run-end": {
        const run = trails.get(`run:${String(data.runId ?? "")}`);
        if (run) {
          run.status = data.stopReason === "completed" ? "ok" : "error";
          settle(run, event);
        }
        break;
      }
      default: {
        if (!UNRENDERED_EVENT_TYPES.has(event.type)) {
          blocks.push({
            kind: "unknown",
            id: eventId(event),
            turn,
            step,
            eventType: event.type,
            note: "event type outside this view's vocabulary",
          });
        }
      }
    }
  }
  return blocks;
}

export interface StreamScope {
  turn: number;
  step: number;
}

/** Merge one model stream chunk into the block list in place: deltas append to
 *  the block they belong to (same turn/step/block index), so a view re-reads
 *  the same objects instead of rebuilding the transcript on every chunk.
 *  Block growth is bounded by distinct blocks, never by chunk count. */
export function mergeStreamChunk(
  blocks: ConversationBlock[],
  chunk: unknown,
  scope: StreamScope = { turn: 0, step: 0 },
): ConversationBlock[] {
  const record = asRecord(chunk);
  const index = Number(record.index) || 0;
  const textId = `stream:${scope.turn}:${scope.step}:${index}`;
  const find = (id: string, kind: ConversationBlockKind): ConversationBlock | undefined =>
    blocks.find((block) => block.id === id && block.kind === kind);

  switch (record.type) {
    case "text-delta": {
      let block = find(textId, "text") as TextBlock | undefined;
      if (!block) {
        block = { kind: "text", id: textId, turn: scope.turn, step: scope.step, role: "assistant", text: "" };
        blocks.push(block);
      }
      block.text += String(record.text ?? "");
      break;
    }
    case "reasoning-delta": {
      const id = `${textId}:thinking`;
      let block = find(id, "thinking") as ThinkingBlock | undefined;
      if (!block) {
        block = { kind: "thinking", id, turn: scope.turn, step: scope.step, text: "" };
        blocks.push(block);
      }
      block.text += String(record.text ?? "");
      break;
    }
    case "tool-call-delta": {
      const id = `stream-call:${String(record.id ?? textId)}`;
      let block = find(id, "toolTrail") as ToolTrailBlock | undefined;
      if (!block) {
        block = {
          kind: "toolTrail",
          id,
          turn: scope.turn,
          step: scope.step,
          name: String(record.name ?? "tool"),
          argsSummary: "",
          status: "running",
          argsRaw: "",
        };
        blocks.push(block);
      }
      if (typeof record.name === "string" && record.name !== "") block.name = record.name;
      block.argsRaw = `${block.argsRaw ?? ""}${String(record.argumentsDelta ?? "")}`;
      block.argsSummary = summarizeArgs(block.argsRaw);
      break;
    }
    case "block-end": {
      const block = asRecord(record.block);
      if (block.type === "text") {
        const target = find(textId, "text") as TextBlock | undefined;
        if (target) target.text = String(block.text ?? target.text);
      } else if (block.type === "reasoning") {
        const target = find(`${textId}:thinking`, "thinking") as ThinkingBlock | undefined;
        if (target) target.text = String(block.text ?? target.text);
      } else if (block.type === "tool-call") {
        const id = `stream-call:${String(block.id ?? textId)}`;
        const target = find(id, "toolTrail") as ToolTrailBlock | undefined;
        if (target) {
          target.name = String(block.name ?? target.name);
          target.argsRaw = String(block.arguments ?? target.argsRaw ?? "");
          target.argsSummary = summarizeArgs(target.argsRaw);
        } else {
          blocks.push({
            kind: "toolTrail",
            id,
            turn: scope.turn,
            step: scope.step,
            name: String(block.name ?? "tool"),
            argsSummary: summarizeArgs(block.arguments),
            status: "running",
          });
        }
      }
      break;
    }
    case "finish": {
      const reason = asRecord(record.reason);
      if (reason.kind === "error" || reason.kind === "aborted") {
        const failure = asRecord(reason.failure);
        blocks.push({
          kind: "error",
          id: `stream:${scope.turn}:${scope.step}:finish`,
          turn: scope.turn,
          step: scope.step,
          message: String(failure.message ?? reason.kind),
        });
      }
      break;
    }
    case "block-start": {
      // An unsupported block type is surfaced (not silently skipped); its
      // deltas carry no shape this view can draw, so only the marker is emitted.
      if (record.blockType !== "text" && record.blockType !== "reasoning" && record.blockType !== "tool-call") {
        blocks.push({
          kind: "unknown",
          id: `${textId}:block`,
          turn: scope.turn,
          step: scope.step,
          eventType: `stream:block:${String(record.blockType ?? "?")}`,
          note: "unsupported streamed block type",
        });
      }
      break;
    }
    case "usage":
      // Token accounting, not conversation.
      break;
    default: {
      if (typeof record.type === "string") {
        blocks.push({
          kind: "unknown",
          id: `stream:${scope.turn}:${scope.step}:${String(record.type)}`,
          turn: scope.turn,
          step: scope.step,
          eventType: `stream:${record.type}`,
          note: "stream chunk type outside this view's vocabulary",
        });
      }
    }
  }
  return blocks;
}
