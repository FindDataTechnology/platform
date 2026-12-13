// WindowSession — the envelope a host injects into every outward window
// (unify-outward-conversation-windows, conversation-window spec).
//
// The window never infers identity or quota: unknown identity is anonymous,
// unavailable quota stays explicitly `unavailable` (never a fake zero), and
// trial eligibility must be stated by the host. Theme is semantic
// `--fd-chat-*` tokens only; dark mode is decided by `colorScheme`, never by a
// URL parameter or a component switch.

export type WindowPlacement = "inline" | "embedded" | "launcher" | "page";
export type WindowIdentityKind = "anonymous" | "tenant" | "user" | "service";
export type WindowQuotaSource = "anonymous-trial" | "tenant-pool" | "user-own" | "unavailable";
export type WindowColorScheme = "light" | "dark" | "system";

export interface WindowTheme {
  /** Semantic token values, e.g. `{ "--fd-chat-accent": "#3366ff" }`. */
  tokens: Readonly<Record<string, string>>;
  colorScheme?: WindowColorScheme;
}

export interface WindowHostBar {
  label: string;
  href?: string;
}

export interface WindowSession {
  placement: WindowPlacement;
  identityKind: WindowIdentityKind;
  quotaSource: WindowQuotaSource;
  trialEligible: boolean;
  theme: WindowTheme;
  hostBar?: WindowHostBar;
}

export interface WindowSessionInput {
  placement: WindowPlacement;
  identityKind?: WindowIdentityKind;
  quotaSource?: WindowQuotaSource;
  trialEligible?: boolean;
  theme?: { tokens?: Record<string, string>; colorScheme?: WindowColorScheme };
  hostBar?: WindowHostBar;
}

const PLACEMENTS: readonly WindowPlacement[] = ["inline", "embedded", "launcher", "page"];
const IDENTITIES: readonly WindowIdentityKind[] = ["anonymous", "tenant", "user", "service"];
const QUOTA_SOURCES: readonly WindowQuotaSource[] = [
  "anonymous-trial",
  "tenant-pool",
  "user-own",
  "unavailable",
];
const COLOR_SCHEMES: readonly WindowColorScheme[] = ["light", "dark", "system"];
const TOKEN = /^--fd-chat-[a-z0-9-]+$/;

function oneOf<T extends string>(field: string, value: unknown, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new TypeError(`WindowSession: ${field} must be one of ${allowed.join(" | ")}`);
  }
  return value as T;
}

/**
 * Validated builder. Unknown identity becomes `anonymous` and missing quota
 * `unavailable`; an explicitly invalid value throws instead of silently
 * degrading. Theme tokens must be semantic `--fd-chat-*` names.
 */
export function buildWindowSession(input: WindowSessionInput): WindowSession {
  if (!input || typeof input !== "object") {
    throw new TypeError("WindowSession: input is required");
  }
  const tokens: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.theme?.tokens ?? {})) {
    if (!TOKEN.test(name)) throw new TypeError(`WindowSession: invalid theme token ${name}`);
    if (typeof value !== "string") throw new TypeError(`WindowSession: theme token ${name} must be a string`);
    tokens[name] = value;
  }
  const theme: WindowTheme = { tokens };
  if (input.theme?.colorScheme !== undefined) {
    theme.colorScheme = oneOf("theme.colorScheme", input.theme.colorScheme, COLOR_SCHEMES);
  }
  const session: WindowSession = {
    placement: oneOf("placement", input.placement, PLACEMENTS),
    identityKind:
      input.identityKind === undefined ? "anonymous" : oneOf("identityKind", input.identityKind, IDENTITIES),
    quotaSource:
      input.quotaSource === undefined ? "unavailable" : oneOf("quotaSource", input.quotaSource, QUOTA_SOURCES),
    trialEligible: input.trialEligible === true,
    theme,
  };
  if (input.hostBar !== undefined) {
    if (!input.hostBar || typeof input.hostBar.label !== "string" || !input.hostBar.label.trim()) {
      throw new TypeError("WindowSession: hostBar.label is required");
    }
    session.hostBar = { label: input.hostBar.label };
    if (input.hostBar.href !== undefined) session.hostBar.href = String(input.hostBar.href);
  }
  return session;
}
