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
 * (it redirects to the merged market surface); `trial=1` only marks the intent
 * — the install-and-open-chat behaviour behind it is the shipped one.
 */
export function trialHandoffHref(runOrigin: string, packId: string): string {
  const base = String(runOrigin || "").replace(/\/+$/, "");
  const qs = new URLSearchParams({ deployCastPack: packId, trial: "1" });
  return `${base}/packs?${qs.toString()}`;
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

const PRESET_KINDS = new Set(["agent", "preset", "pack", "deployment"]);

export function buildTrialHandoff(
  target: TryTarget,
  context?: string | null,
  firstPrompt?: string | null,
  opts: { autosend?: boolean } = {},
): TryHandoff {
  if (!target || typeof target !== "object") return { ok: false, reason: "unknown-target" };
  const kind = target.kind as string;
  const id = typeof target.id === "string" ? target.id.trim() : "";
  const param = PRESET_KINDS.has(kind) ? "preset" : kind === "domain" ? "domain" : kind === "team" ? "cluster" : null;
  if (!param) return { ok: false, reason: "unknown-target" };
  if (!id) return { ok: false, reason: "missing-id" };
  const qs = new URLSearchParams({ [param]: id });
  const ctx = String(context ?? "").trim();
  if (ctx) qs.set("ctx", ctx);
  const prompt = String(firstPrompt ?? "").trim();
  if (prompt) qs.set("prompt", prompt);
  if (opts.autosend === true) qs.set("autosend", "1");
  return { ok: true, path: `/chat?${qs.toString()}` };
}
