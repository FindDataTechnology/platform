export type ApprovalAnswer = "approved" | "denied";
export type ApprovalState = "pending" | ApprovalAnswer | "expired";

export interface ApprovalRecord {
  id: string;
  title: string;
  detail: string | null;
  state: ApprovalState;
  expiresAt: number | null;
  answeredAt: number | null;
}

export interface ToolCallLike {
  kind: string;
  id?: string;
  name?: string;
  status?: "running" | "done" | "error";
  [key: string]: unknown;
}

export interface ToolGroup {
  kind: "tool-group";
  calls: ToolCallLike[];
  collapsedByDefault: boolean;
  summary: string;
}

export const APPROVAL_STATES: ApprovalState[];

export class ApprovalError extends Error {
  code: string;
  constructor(code: string, message?: string);
}

export function groupToolCalls(parts?: readonly ToolCallLike[]): Array<ToolCallLike | ToolGroup>;
export function toolGroupStatus(group?: { calls?: readonly ToolCallLike[] } | null): "empty" | "error" | "running" | "done";
export function createApproval(input: { id: string; title: string; detail?: string | null; expiresAt?: number | null }): ApprovalRecord;
export function answerApproval(approval: ApprovalRecord, answer: string, now?: number): ApprovalRecord;
export function isTerminal(approval?: ApprovalRecord | null): boolean;
