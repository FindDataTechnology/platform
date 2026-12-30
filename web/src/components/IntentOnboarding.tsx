// IntentOnboarding — the first-run questionnaire panel inside the chat welcome
// state (openspec: intent-onboarding). Renders above the suggested prompts for
// a user whose intent profile is empty and unskipped; the composer stays
// usable throughout (the panel never blocks the chat).
//
// Two phases in one panel: the questionnaire (role cards 1..3 + optional note
// + skip), then — after submitting — the confirmation list of what
// provisioning will install, with one activation. The list is the SERVER's
// plan verbatim: this component never decides what is installable.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Loader2, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OnboardingProfile, OnboardingStage } from "@/hooks/useOnboardingStage";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

interface PlanPack {
  // The deployment's id when the reference resolved; null when it did not
  // (absent, or invisible under admission) — then `name` carries the authored
  // reference and the row renders as unavailable.
  packId: string | null;
  ref?: string;
  name?: string;
  status: "install" | "installed" | "unavailable";
}

interface ProvisionResult {
  packId: string | null;
  ref?: string;
  name?: string;
  status: "installed" | "already-installed" | "unavailable" | "failed";
  version?: number;
  error?: string;
}

interface ProvisionResponse {
  role: string;
  results: ProvisionResult[];
  // The expert step's outcome — four DISTINCT states (add-team-building-first-run
  // 1.5/1.6): `skipped` (no recipe expert), `selected`, `substituted` (this
  // deployment has no such expert; the built-in local agent was selected
  // instead, carrying both ids), `failed` (the switch itself faulted).
  // Collapsing the middle two into "failed" is what made a deployment-shape
  // difference read as a platform fault.
  expert: { status: string; id?: string; requested?: string; selected?: string; reason?: string; error?: string };
  layoutPreset: string | null;
  // The role's first screen (add-role-landing-board): the layout preset plus
  // the landing the resolved layout chain opens on. `landing` can be null when
  // the role declares none and inherits the deployment default.
  landing?: string | null;
  firstScreen?: { layoutPreset: string | null; landing: string | null };
}

interface Plan {
  role: string;
  defaultExpert: string | null;
  prompts: string | null;
  layoutPreset: string | null;
  landing?: string | null;
  packs: PlanPack[];
  degraded: boolean;
}

type Phase = "ask" | "confirm" | "done";

export function IntentOnboarding({
  stage,
  readyRoles,
  profile,
  onStageChange,
  onActiveChange,
  onProvisioned,
}: {
  stage: OnboardingStage | null;
  readyRoles: string[];
  profile: OnboardingProfile | null;
  onStageChange?: (s: OnboardingStage) => void;
  onActiveChange?: (active: boolean) => void;
  onProvisioned?: () => void;
}) {
  const { t } = useTranslation();
  // `active` gates this component's own visibility across the ask→confirm→done
  // phases. It opens when the stage calls for the questionnaire and closes on
  // skip / close; in-session stage bumps (answers→role_answered, provision→
  // provisioned) keep it open so the confirm/done screens survive them.
  const [active, setActive] = useState(false);
  const [phase, setPhase] = useState<Phase>("ask");
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [expert, setExpert] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ProvisionResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // The server stage decides whether the questionnaire is due. This runs ONCE,
  // when the stage first resolves (not on every later bump): an in-session
  // new→role_answered transition must NOT clobber the confirm screen the submit
  // just opened. A reload landing on `role_answered` (plan not persisted)
  // re-opens the ASK phase pre-filled so the user can re-submit and activate.
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current || stage === null) return;
    // A `new` stage with no recipe-ready role has no questionnaire to show:
    // leave it to the parent (which advances as if skipped) rather than render
    // an empty panel. Wait for the role list instead of locking in early.
    if (stage === "new" && readyRoles.length === 0) return;
    initialized.current = true;
    if (stage === "new" || stage === "role_answered") {
      setActive(true);
      if (stage === "role_answered") {
        setPhase("ask");
        setSelected(profile?.roles ?? []);
        setNote(profile?.note ?? "");
      }
    }
  }, [stage, readyRoles.length, profile]);

  useEffect(() => {
    onActiveChange?.(active);
  }, [active, onActiveChange]);

  // Re-open (settings → 重新选择角色): re-show the panel pre-filled from the
  // stored profile. Nothing is written here — the next submit is the write.
  useEffect(() => {
    const reopen = () => {
      setSelected(profile?.roles ?? []);
      setNote(profile?.note ?? "");
      setPlan(null);
      setPhase("ask");
      setActive(true);
    };
    window.addEventListener("onboarding:reopen", reopen);
    return () => window.removeEventListener("onboarding:reopen", reopen);
  }, [profile]);

  const toggleRole = useCallback((role: string) => {
    setSelected((prev) => {
      if (prev.includes(role)) return prev.filter((r) => r !== role);
      if (prev.length >= 3) return prev;
      return [...prev, role];
    });
  }, []);

  const submitAnswers = useCallback(
    async (payload: { roles?: string[]; note?: string; skipped?: boolean; wantsTeam?: boolean }) => {
      setBusy(true);
      setError("");
      try {
        const res = await fetch("/api/onboarding/answers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
        if (payload.skipped) {
          setActive(false);
          onStageChange?.("provisioned");
          return;
        }
        // The build path has no provisioning plan (add-team-building-first-run
        // 4.3): it records the intent and hands over to the build door, which
        // owns the three-way choice. Showing a "ready to provision" list here
        // would ask the same question twice.
        if (payload.wantsTeam) {
          setActive(false);
          onStageChange?.("provisioned");
          return;
        }
        setPlan(body.plan);
        setPhase("confirm");
        onStageChange?.("role_answered");
      } catch (err) {
        setError(String(err instanceof Error ? err.message : err));
      } finally {
        setBusy(false);
      }
    },
    [onStageChange],
  );

  const activate = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/onboarding/provision", { method: "POST" });
      const body = (await res.json().catch(() => null)) as ProvisionResponse | null;
      if (!res.ok) throw new Error((body as unknown as { error?: string })?.error || `HTTP ${res.status}`);
      // The done screen reports the SERVER's per-item outcome: claiming a
      // ready workspace while every item failed is the lie this replaces.
      setOutcome(body ?? null);
      setExpert(body?.expert?.status === "selected" ? (body.expert.id ?? null) : null);
      setPhase("done");
      onStageChange?.("provisioned");
      onProvisioned?.();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  }, [onProvisioned, onStageChange]);

  if (!active) return null;

  // Items the activation could not deliver (failed or unavailable): surfaced
  // on the done screen so "all set" never covers a partial result.
  const doneIssues = (outcome?.results ?? []).filter((r) => r.status === "failed" || r.status === "unavailable");

  return (
    <section
      className="rounded-lg border border-primary/30 bg-primary/5 p-4"
      data-testid="intent-questionnaire"
    >
      {phase === "ask" && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">{t("onboarding.title")}</h2>
          </div>
          <p className="text-sm text-muted-foreground">{t("onboarding.subtitle")}</p>
          <div className="flex flex-wrap gap-2" data-testid="intent-role-cards">
            {readyRoles.map((role) => {
              const active = selected.includes(role);
              return (
                <Button variant="bare"
                  key={role}
                  type="button"
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => toggleRole(role)}
                  data-testid={`intent-role-${role}`}
                  className={cn(
                    "rounded-md border px-3 py-2 text-left text-sm",
                    active
                      ? "border-primary bg-primary-deep text-primary-foreground"
                      : "border-border bg-background text-foreground hover:border-primary",
                  )}
                >
                  <div className="font-medium">{t(`roles.slug.${role}`)}</div>
                  <div className={cn("text-xs", active ? "text-primary-foreground/80" : "text-muted-foreground")}>
                    {t(`roles.note.${role}`, { defaultValue: "" })}
                  </div>
                </Button>
              );
            })}
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t("onboarding.noteLabel")}</span>
            <Input unstyled
              type="text"
              value={note}
              disabled={busy}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("onboarding.notePlaceholder")}
              data-testid="intent-note"
              className="rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none"
            />
          </label>
          {error ? (
            <p className="text-sm text-destructive" data-testid="intent-error">
              {error}
            </p>
          ) : null}
          {/* The build path (add-team-building-first-run 4.3): an INTENT, not a
              business role. It converges on the build door's three choices
              instead of asking again here — choosing it records the intent,
              hides this panel, and leaves the door in charge. */}
          <div className="flex flex-wrap items-center gap-2" data-testid="intent-build-path">
            <span className="text-xs text-muted-foreground">{t("onboarding.buildPathIntro")}</span>
            <Button variant="bare"
              type="button"
              disabled={busy}
              onClick={() => void submitAnswers({ wantsTeam: true, note })}
              data-testid="intent-wants-team"
              className="rounded-md border border-primary/40 bg-background px-3 py-1.5 text-xs text-foreground hover:border-primary"
            >
              {t("onboarding.buildPathCta")}
            </Button>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="bare"
              type="button"
              disabled={busy || !selected.length}
              onClick={() => void submitAnswers({ roles: selected, note })}
              data-testid="intent-submit"
              className="rounded-md bg-primary-deep px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t("onboarding.submit")}
            </Button>
            <Button variant="bare"
              type="button"
              disabled={busy}
              onClick={() => void submitAnswers({ skipped: true })}
              data-testid="intent-skip"
              className="text-sm text-muted-foreground hover:text-foreground"
            >
              {t("onboarding.skip")}
            </Button>
          </div>
        </div>
      )}

      {phase === "confirm" && plan && (
        <div className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-foreground">
            {t("onboarding.readyTitle", { role: t(`roles.slug.${plan.role}`) })}
          </h2>
          <ul className="flex flex-col gap-1.5" data-testid="intent-plan">
            {plan.packs.map((p) => (
              <li
                key={p.packId ?? p.ref ?? p.name ?? "pack"}
                className="flex items-center gap-2 text-sm text-foreground"
              >
                <Check className="h-3.5 w-3.5 text-primary" />
                {t("onboarding.planPack", { name: p.name ?? p.packId })} {p.status === "installed" ? `· ${t("onboarding.planAlready")}` : ""}
              </li>
            ))}
            {plan.defaultExpert && (
              <li className="flex items-center gap-2 text-sm text-foreground">
                <Check className="h-3.5 w-3.5 text-primary" />
                {t("onboarding.planExpert")}
              </li>
            )}
            {plan.layoutPreset && (
              <li className="flex items-center gap-2 text-sm text-foreground">
                <Check className="h-3.5 w-3.5 text-primary" />
                {t("onboarding.planLayout")}
              </li>
            )}
            {plan.landing && (
              <li className="flex items-center gap-2 text-sm text-foreground" data-testid="intent-plan-landing">
                <Check className="h-3.5 w-3.5 text-primary" />
                {t("onboarding.planLanding")}
              </li>
            )}
          </ul>
          {plan.degraded ? (
            <p className="text-xs text-muted-foreground" data-testid="intent-degraded-note">
              {t("onboarding.degradedNote")}
            </p>
          ) : null}
          {error ? (
            <p className="text-sm text-destructive" data-testid="intent-error">
              {error}
            </p>
          ) : null}
          <div className="flex items-center gap-3">
            <Button variant="bare"
              type="button"
              disabled={busy}
              onClick={() => void activate()}
              data-testid="intent-activate"
              className="rounded-md bg-primary-deep px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t("onboarding.activate")}
            </Button>
          </div>
        </div>
      )}

      {phase === "done" && (
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-foreground">{t("onboarding.doneTitle")}</h2>
          <p className="text-sm text-muted-foreground">
            {expert ? t("onboarding.doneExpert") : t("onboarding.doneGeneric")}
          </p>
          {/* Anything the server could not deliver is named here rather than
              swallowed by the success line above — an item that failed or is
              unavailable on this deployment must not read as "set up". */}
          {doneIssues.length > 0 ? (
            <p className="text-xs text-muted-foreground" data-testid="intent-outcome-issues">
              {t("onboarding.doneIssues", {
                items: doneIssues.map((r) => r.name ?? r.packId ?? r.ref ?? "").filter(Boolean).join(t("common.listSeparator")),
              })}
            </p>
          ) : null}
          {outcome?.expert?.status === "failed" ? (
            <p className="text-xs text-muted-foreground" data-testid="intent-outcome-expert">
              {t("onboarding.doneExpertUnavailable")}
            </p>
          ) : null}
          {outcome?.expert?.status === "substituted" ? (
            // A deployment-shape difference, stated as one: this cell has no
            // such expert, so the built-in assistant was selected. Naming both
            // ids is the point — "expert X isn't here, you got Y" tells the user
            // what to do; "failed" told them the platform was broken.
            <p className="text-xs text-muted-foreground" data-testid="intent-outcome-expert-substituted">
              {t("onboarding.doneExpertSubstituted", {
                requested: outcome.expert.requested ?? "",
                selected: outcome.expert.selected ?? "local",
              })}
            </p>
          ) : null}
          <Button variant="bare"
            type="button"
            onClick={() => {
              setActive(false);
              onStageChange?.("done");
            }}
            data-testid="intent-done"
            className="self-start rounded-md border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            {t("onboarding.doneClose")}
          </Button>
        </div>
      )}
    </section>
  );
}
