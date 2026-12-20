// Trial handoff (complete-creator-loop D2). The supply domain never executes a
// pack: "try it" means "put this pack in a workspace that can run it". Two
// shapes, both already existing machinery:
//
//   • in-domain (the creator is already on 壹座): subscribe + install the same
//     way the market detail dialog does, then the caller opens chat;
//   • cross-domain (the creator is on the facet shell, a different process and
//     a different login): hand off through the same `deployCastPack=` deep link
//     the deploy action uses — 壹座 opens that pack's detail and the shipped
//     install → "打开对话" path takes over.
//
// Pure helpers here so node --test can pin the rules without a DOM.

export type TrialTarget = { ok: true; packId: string } | { ok: false; reason: "unpublished" };

/**
 * Whether a draft can be tried at all.
 *
 * A draft that has never been published has no pack id, and the install path
 * takes ONLY `{packId, version}` — the cell fetches the manifest from the
 * market under the caller's identity (`pack-install-server-side-manifest`).
 * There is therefore nothing to install and nothing to hand off: the honest
 * answer is "publish a version first", not a button that fails.
 */
export function trialTarget(draft: { publishedPackId?: string | null } | null | undefined): TrialTarget {
  const packId = typeof draft?.publishedPackId === "string" ? draft.publishedPackId.trim() : "";
  return packId ? { ok: true, packId } : { ok: false, reason: "unpublished" };
}

/**
 * The cross-domain deep link. `/packs` is what the deploy handoff already uses
 * (it redirects to the merged market surface); `trial=1` marks the intent and
 * `v` pins the cast version — without it the runtime would install the latest
 * published version instead of the one the creator just cast.
 */
export function trialHandoffHref(runOrigin: string, packId: string, version?: number | null): string {
  const base = String(runOrigin || "").replace(/\/+$/, "");
  const qs = new URLSearchParams({ deployCastPack: packId, trial: "1" });
  if (typeof version === "number" && Number.isInteger(version) && version > 0) qs.set("v", String(version));
  return `${base}/packs?${qs.toString()}`;
}

/** What a cross-domain handoff URL asks the runtime domain to do. */
export type CrossDomainTrial = {
  packId: string;
  trial: boolean;
  /** Cast version from `v`; null = install the latest published version. */
  version: number | null;
};

/**
 * Read the handoff out of a query string. Both the deploy and the trial links
 * carry `deployCastPack=`; only the trial link carries `trial=1`, and only a
 * deploy link carries a cast `v`. Returns null when there is no pack to open.
 */
export function parseCrossDomainTrial(input: URLSearchParams | string): CrossDomainTrial | null {
  const params = typeof input === "string" ? new URLSearchParams(input) : input;
  const packId = (params.get("deployCastPack") ?? "").trim();
  if (!packId) return null;
  const raw = Number(params.get("v") ?? "");
  return {
    packId,
    trial: params.get("trial") === "1",
    version: Number.isInteger(raw) && raw > 0 ? raw : null,
  };
}

/** The in-domain detail address that carries the trial intent to the detail page. */
export function trialDetailPath(intent: CrossDomainTrial): string {
  const qs = new URLSearchParams();
  if (intent.trial) qs.set("trial", "1");
  if (intent.version !== null) qs.set("v", String(intent.version));
  const q = qs.toString();
  return `/agents/${encodeURIComponent(intent.packId)}${q ? `?${q}` : ""}`;
}

// The trial record the spec asks to show back as 「已试用 vN」. The install
// itself is server-side; this only remembers that THIS browser performed a
// trial, so the detail page can say so without inventing a server field.
const TRIED_KEY = "fd.trialedPacks";

export function recordTrial(packId: string, version: number): void {
  if (typeof localStorage === "undefined") return;
  try {
    const all = JSON.parse(localStorage.getItem(TRIED_KEY) || "{}") as Record<string, number>;
    all[packId] = version;
    localStorage.setItem(TRIED_KEY, JSON.stringify(all));
  } catch {
    // Private mode / quota: the trial still happened, only the remember-me fails.
  }
}

export function readTrial(packId: string): number | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const all = JSON.parse(localStorage.getItem(TRIED_KEY) || "{}") as Record<string, number>;
    const v = all[packId];
    return typeof v === "number" && v > 0 ? v : null;
  } catch {
    return null;
  }
}

// ── The unified trial handoff (conversational-build-and-trial D3) ──────────
//
// Every "try it" entry reduces to `Try(target, context, firstPrompt)`. The
// destination is ALWAYS the one chat page — `preset`/`domain`/`cluster` select
// the runtime surface, `prompt` prefills, `autosend=1` is the only way a first
// turn sends itself. An unknown target is refused by name, never silently
// dropped onto a bare /chat (that is how entries used to lose their context).

export type TryTarget =
  | { kind: "agent" | "preset" | "pack" | "deployment"; id: string }
  | { kind: "domain"; id: string }
  | { kind: "team"; id: string };

export type TryHandoff =
  | { ok: true; path: string }
  | { ok: false; reason: "unknown-target" | "missing-id" };

/** The unified handoff constructor (conversational-build-and-trial 3.1). */
export type TrialHandoffRequest = {
  target: TryTarget;
  context?: string | null;
  firstPrompt?: string | null;
  autosend?: boolean;
};

export type TrialHandoffResult =
  | {
      ok: true;
      target: TryTarget;
      context: string;
      firstPrompt: string;
      autosend: boolean;
      /** ChatPage deep link built from the four fields above. */
      path: string;
    }
  | { ok: false; reason: "unknown-target" | "missing-id" };

const PRESET_KINDS = new Set(["agent", "preset", "pack", "deployment"]);

/**
 * Build a trial handoff from a single `{target, context, firstPrompt, autosend}`
 * request. An unknown target is rejected by name — never silently dropped onto
 * a bare `/chat`, which used to lose the entry's context. `autosend` defaults
 * to false and is the only way a first turn sends itself.
 */
export function trialHandoff(request: TrialHandoffRequest): TrialHandoffResult {
  const { target, context, firstPrompt, autosend } = request ?? ({} as TrialHandoffRequest);
  if (!target || typeof target !== "object") return { ok: false, reason: "unknown-target" };
  const kind = target.kind as string;
  const id = typeof target.id === "string" ? target.id.trim() : "";
  const param = PRESET_KINDS.has(kind) ? "preset" : kind === "domain" ? "domain" : kind === "team" ? "cluster" : null;
  if (!param) return { ok: false, reason: "unknown-target" };
  if (!id) return { ok: false, reason: "missing-id" };

  const ctx = String(context ?? "").trim();
  const prompt = String(firstPrompt ?? "").trim();
  const auto = autosend === true;
  const qs = new URLSearchParams({ [param]: id });
  if (ctx) qs.set("ctx", ctx);
  if (prompt) qs.set("prompt", prompt);
  if (auto) qs.set("autosend", "1");
  return {
    ok: true,
    target,
    context: ctx,
    firstPrompt: prompt,
    autosend: auto,
    path: `/chat?${qs.toString()}`,
  };
}

/** Positional shim kept for existing callers; delegates to the constructor. */
export function buildTrialHandoff(
  target: TryTarget,
  context?: string | null,
  firstPrompt?: string | null,
  opts: { autosend?: boolean } = {},
): TryHandoff {
  const result = trialHandoff({ target, context, firstPrompt, autosend: opts.autosend });
  return result.ok ? { ok: true, path: result.path } : { ok: false, reason: result.reason };
}
