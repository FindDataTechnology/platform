// Deployment config the web renders from: what the server/agent can do, and
// what this deployment is called. Fetched once at boot (see main.tsx) so the
// first paint already shows the configured name instead of flashing the
// localized default, and cached for every later read.
//
// Kept free of react/react-i18next imports (the hook lives in
// hooks/useAppConfig.ts) so node --test can drive the store directly —
// scripts/test-app-config-refresh.mjs locks the catalog-changed refresh.
import { parseLoginHero, type LoginHeroConfig } from "./login-hero.ts";

export interface AppConfig {
  // Whether a /api/config read has EVER succeeded this session. The defaults
  // below are placeholders, not facts: `packMarketplace:false` on an unread
  // config means "unknown", never "this deployment has no market". Consumers
  // gate terminal verdicts on configLoaded (distinguish-market-transient).
  configLoaded: boolean;
  documentsEnabled: boolean;
  // Whether `/api/zhiyu/notifications` has a serving backend. False on a
  // single-process deployment without the local zhiyu kernel; older servers
  // omit the field and keep the previous optimistic poll behavior.
  zhiyuEnabled: boolean;
  // Whether the deployment's memory service is configured (memoryEnabled).
  // Absent on an older server ⇒ false; the memory face then stays hidden
  // unless a pack declares it.
  memoryEnabled: boolean;
  // Deployment name for the assistant (branding store → ASSISTANT_NAME); null
  // = use the localized defaults.
  assistantName: string | null;
  // Deployment branding (branding store → env → null). companyName feeds the
  // login copy; brandIconUrl the login card + favicon; loginFooterText the
  // login footer; loginHero the login page hero slots (add-login-hero). Null
  // = current unbranded behavior.
  companyName: string | null;
  brandIconUrl: string | null;
  loginFooterText: string | null;
  loginHero: LoginHeroConfig | null;
  // Pack marketplace surfaces exist only on gateway-fronted deployments
  // (add-pack-marketplace, design D15): false = no pack UI anywhere.
  packMarketplace: boolean;
  // The viewer's business roles (role-system): the resolved assignment the
  // layout chain and onboarding consume. Null = no identity on the request
  // (anonymous read) or an older server without the field.
  roles: { primary: string; secondary: string[] } | null;
  // The server-resolved layout (layout-configuration): per-container ordered
  // visible slugs, plus `landing` (add-role-landing-board) — where this user
  // starts, always `/chat` when nothing declares one. Null = an older server —
  // the web then renders the factory snapshot's full set and lands on /chat,
  // matching the pre-change behavior.
  resolvedLayout: {
    nav: string[];
    settings: string[];
    agentsTabs: string[];
    landing: string;
    // Pack-declared surfaces merged into this layout (pack-declared-builtin-
    // surfaces): the full entries so the client can render labels/testIds for
    // slugs that live in no reserved registry entry. Absent on an older server
    // ⇒ [] ⇒ the reserved registry alone, byte-identical to before.
    declared?: { container: string; slug: string; i18nKey: string; testId: string }[];
  } | null;
  // Voice lane (voice-lane): the deployment switch and TTS container format.
  // Null = an older server without the field (the web then probes
  // /api/voice/status and degrades to "unavailable" on 404).
  voice: { enabled: boolean; ttsFormat: string } | null;
  // Self-hosted meeting (add-ai-native-meeting 3.2): the deployment switch and
  // the LiveKit signalling URL. enabled=false (or absent on an older server) ⇒
  // no meeting entry renders anywhere. The secret never ships here.
  meeting: { enabled: boolean; livekitUrl: string | null } | null;
  // Line boards (add-wire-line-board D8): the deployment switch behind
  // /boards/:line and the app-center "看板" primary action. False = the
  // surfaces do not exist; absent on older servers is read as false.
  lineBoardsEnabled: boolean;
  /** Tide board broker URL (runtime; null = not connected, honest empty state). */
  tideBoardUrl: string | null;
  // Copilot dock kill switch (add-line-boards-and-action-gate 8.3). True unless
  // the server says otherwise; absent on older servers is read as true because
  // the dock predates the lever.
  copilotEnabled: boolean;
  // Composition modes in the assistant picker (simplify-chat-and-agents-ia
  // D1): shipped modes other than `standard` stay off the「与谁对话」selector
  // unless the deployment layout opts in. Absent/older server = hidden.
  compositionModesVisible: boolean;
  // Copilot cards (unify-copilot-workbench 3.3/3.4): the deployment-resolved
  // three-axis config per surface. Absent on older servers ⇒ {} ⇒ the dock
  // falls back to its builtin card, which is byte-identical to pre-change.
  copilotCards: Partial<Record<"chat" | "dock" | "fleets" | "zhiyu" | "wanxing", unknown>>;
}

let config: AppConfig = { configLoaded: false, documentsEnabled: true, zhiyuEnabled: true, memoryEnabled: false, assistantName: null, companyName: null, brandIconUrl: null, loginFooterText: null, loginHero: null, packMarketplace: false, roles: null, resolvedLayout: null, voice: null, meeting: null, lineBoardsEnabled: false, tideBoardUrl: null, copilotEnabled: true, compositionModesVisible: false, copilotCards: {} };
const listeners = new Set<() => void>();

function emit(next: AppConfig) {
  config = next;
  for (const l of listeners) l();
}

export function subscribeAppConfig(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAppConfig(): AppConfig {
  return config;
}

// Boot fetch. Never rejects and never blocks for long: an unreachable server (or
// a slow one) leaves the defaults in place, because a missing name must not cost
// the app its first paint.
//
// A failed/timed-out read is NOT a fact about the deployment. We keep the
// defaults (configLoaded stays false) and, in a browser, retry a few times with
// backoff so a cold-start >timeout heals itself instead of pinning the session
// to "unconfigured" (distinguish-market-transient-from-unconnected).
const RETRY_DELAYS_MS = [2000, 4000, 8000];
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;

function scheduleConfigRetry() {
  if (config.configLoaded) return;
  if (typeof window === "undefined") return; // node tests / SSR: no timers
  if (retryAttempt >= RETRY_DELAYS_MS.length) return;
  if (retryTimer) return;
  const delay = RETRY_DELAYS_MS[retryAttempt++];
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void loadAppConfig();
  }, delay);
}

export async function loadAppConfig(
  timeoutMs = 1500,
  // A user-initiated retry starts the backoff chain over; the automatic
  // self-heal continuation must not (it would never exhaust).
  { resetBackoff = false }: { resetBackoff?: boolean } = {},
): Promise<AppConfig> {
  if (resetBackoff) retryAttempt = 0;
  try {
    const res = await fetch("/api/config", { signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined });
    const body = await res.json();
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    const roles = body?.roles;
    const slugList = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : null);
    const layout = body?.resolvedLayout;
    retryAttempt = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    emit({
      configLoaded: true,
      documentsEnabled: body?.documentsEnabled ?? true,
      zhiyuEnabled: body?.zhiyuEnabled !== false,
      memoryEnabled: body?.memoryEnabled === true,
      assistantName: str(body?.assistantName),
      companyName: str(body?.companyName),
      brandIconUrl: str(body?.brandIconUrl),
      loginFooterText: str(body?.loginFooterText),
      loginHero: parseLoginHero(body?.loginHero),
      packMarketplace: body?.packMarketplace === true,
      roles:
        roles && typeof roles.primary === "string"
          ? { primary: roles.primary, secondary: Array.isArray(roles.secondary) ? roles.secondary.filter((s: unknown) => typeof s === "string") : [] }
          : null,
      resolvedLayout:
        layout && typeof layout === "object"
          ? {
              nav: slugList(layout.nav) ?? [],
              settings: slugList(layout.settings) ?? [],
              agentsTabs: slugList(layout.agentsTabs) ?? [],
              // An older server omits it; `/chat` is the factory landing, so a
              // missing field lands exactly where it does today.
              landing: typeof layout.landing === "string" && layout.landing.startsWith("/") ? layout.landing : "/chat",
              declared: Array.isArray(layout.declared)
                ? layout.declared
                    .filter((d: unknown): d is Record<string, unknown> => !!d && typeof d === "object")
                    .map((d: Record<string, unknown>) => ({
                      container: String(d.container ?? "nav"),
                      slug: String(d.slug ?? ""),
                      i18nKey: String(d.i18nKey ?? `nav.${d.slug}`),
                      testId: String(d.testId ?? `nav-${d.slug}`),
                    }))
                    .filter((d: { slug: string }) => d.slug)
                : [],
            }
          : null,
      voice:
        body?.voice && typeof body.voice === "object"
          ? { enabled: body.voice.enabled !== false, ttsFormat: str(body.voice.ttsFormat) ?? "mp3" }
          : null,
      meeting:
        body?.meeting && typeof body.meeting === "object"
          ? { enabled: body.meeting.enabled === true, livekitUrl: str(body.meeting.livekitUrl) ?? null }
          : null,
      lineBoardsEnabled: body?.lineBoardsEnabled === true,
      // Runtime-injected tide board base (TIDE_BOARD_URL on the server); null
      // when unset — TideBoardPage renders its honest "not configured" state.
      tideBoardUrl: str(body?.tideBoardUrl),
      copilotEnabled: body?.copilotEnabled !== false,
      compositionModesVisible: body?.compositionModesVisible === true,
      copilotCards:
        body?.copilotCards && typeof body.copilotCards === "object" ? body.copilotCards : {},
    });
  } catch {
    /* keep whatever we already had (defaults = unknown, or a prior success);
       schedule a self-heal retry when this is still the unread state */
    scheduleConfigRetry();
  }
  return config;
}

// `catalog_changed` means some client's installed-pack set changed (install,
// uninstall or import, in any tab). The layout — including pack-declared
// surfaces — is derived per request from `installed_packs`, so the cached copy
// is stale and must be refetched; nav entries and route gates read it. A failed
// refetch keeps the previous layout (loadAppConfig swallows the error).
export function refreshAppConfig(): Promise<AppConfig> {
  return loadAppConfig();
}
