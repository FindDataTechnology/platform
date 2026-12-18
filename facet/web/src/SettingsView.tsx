// SettingsView — the facet settings surface (openspec: facet-settings-surface).
//
// Three panes under `#/settings/<pane>` inside the normal shell, in canonical
// order: device pairing, model provider (BYOK), execution preferences.
//
//   pairing  — the CLI publish bind code. Same contract as the legacy bare
//              page (GET /api/mp/bindcode, POST /api/app/pair): single-use
//              5-minute code from the same pool — the interop contract with
//              壹座's FacetMarketConnectPanel is NOT redefined here (D2).
//   provider — browser-local BYOK (localStorage only), injected into this
//              browser's hosted-session requests. Deliberately NOT synced with
//              the CLI's ~/.facet/provider.json — different lifetimes (D3).
//   prefs    — the ~/.facet/harness.json editor, MOVED here from the fleets
//              board (D4): same GET/POST /api/harness-prefs, one editing
//              implementation; FleetsView keeps only a deep link.
//
// Identity (D5): pairing and prefs act on the viewer's own account, so they
// render login guidance when anonymous and a skeleton while the whoami probe
// is still unanswered — never a configured/connected flash. The provider pane
// is viewable anonymously; saving still needs a session (hosted turns start
// under an identity).

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { QrCode } from "@/components/settings/QrCode";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states-kit";
import { Container, Measure, Rail } from "./Container";
import { clearLocalProvider, maskKey, readLocalProvider, saveLocalProvider } from "./lib/localProvider";

export type SettingsPane = "pairing" | "provider" | "prefs";
export const SETTINGS_PANES: SettingsPane[] = ["pairing", "provider", "prefs"];

/** The account-gated panes' answer when nobody is signed in. No login button
 *  when the deployment cannot log anyone in (same rule as the header). */
function NeedLogin({ loginEnabled }: { loginEnabled: boolean }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      title={t("facetShell.settings.needLogin")}
      action={
        loginEnabled ? (
          <Button
            size="sm"
            onClick={() => {
              window.location.href = `/auth/login?rd=${encodeURIComponent("/#/settings")}`;
            }}
          >
            {t("auth.login")}
          </Button>
        ) : undefined
      }
    />
  );
}

/** Device pairing: mint → show (code + QR + live countdown) → expire → mint.
 *  The expired state REPLACES the code instead of leaving a frozen one — a
 *  stale code cannot redeem, so keeping it on screen would be a lie. */
function PairingPane() {
  const { t } = useTranslation();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [code, setCode] = useState("");
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  useEffect(() => {
    return () => {
      alive.current = false;
    };
  }, []);

  const mint = useCallback(async () => {
    setState("loading");
    try {
      // The bare page's JSON branch only answers when html is not acceptable:
      // fetch's default */* would get the HTML redirect page instead.
      const r = await fetch("/api/mp/bindcode", {
        headers: { accept: "application/json" },
        credentials: "same-origin",
      });
      const contentType = r.headers.get("content-type") ?? "";
      if (!r.ok || !contentType.includes("application/json")) throw new Error(`HTTP ${r.status}`);
      const body = (await r.json()) as { code?: string; ttlMs?: number };
      if (!body.code) throw new Error("no code");
      if (!alive.current) return;
      setCode(body.code);
      setExpiresAt(Date.now() + (body.ttlMs ?? 5 * 60 * 1000));
      setNow(Date.now());
      setState("ready");
    } catch {
      if (alive.current) setState("error");
    }
  }, []);

  useEffect(() => {
    void mint();
  }, [mint]);

  useEffect(() => {
    if (state !== "ready") return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [state]);

  const secondsLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : 0;
  const expired = state === "ready" && secondsLeft <= 0;

  if (state === "loading") return <SkeletonList rows={3} />;
  if (state === "error")
    return (
      <ErrorState
        message={t("facetShell.settings.pairing.failed")}
        retryLabel={t("common.retry")}
        onRetry={() => void mint()}
        data-testid="facet-settings-pairing-error"
      />
    );
  if (expired)
    return (
      <EmptyState
        title={t("facetShell.settings.pairing.expired")}
        action={
          <Button size="sm" onClick={() => void mint()} data-testid="facet-settings-pairing-refresh">
            {t("facetShell.settings.pairing.refresh")}
          </Button>
        }
      />
    );

  return (
    <Card title={t("facetShell.settings.panes.pairing")} data-testid="facet-settings-pairing">
      <div className="space-y-4">
        <p className="text-[11px] leading-5 text-muted-foreground">{t("facetShell.settings.pairing.hint")}</p>
        <div className="flex flex-wrap items-center gap-5">
          <span
            className="font-mono text-4xl font-bold tracking-[0.3em] text-foreground"
            data-testid="facet-settings-pairing-code"
          >
            {code}
          </span>
          <QrCode text={code} testId="facet-settings-pairing-qr" />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-muted-foreground" data-testid="facet-settings-pairing-countdown">
            {t("facetShell.settings.pairing.expires", { seconds: secondsLeft })}
          </span>
          <Button size="xs" variant="outline" onClick={() => void mint()} data-testid="facet-settings-pairing-refresh">
            {t("facetShell.settings.pairing.refresh")}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** Browser-local BYOK. The saved key is read back masked; a full key is never
 *  rendered after save. Validation is the session client's own rule, so the
 *  pane cannot store something the session endpoint would refuse. */
/** `signedIn` is undefined while the whoami probe is unanswered: the identity
 *  claims (login note / login button) stay unrendered then — a signed-in viewer
 *  must never see "log in to save" during the probe. */
function ProviderPane({ signedIn, loginEnabled }: { signedIn: boolean | undefined; loginEnabled: boolean }) {
  const { t } = useTranslation();
  const [stored, setStored] = useState(() => readLocalProvider());
  const [draft, setDraft] = useState({ baseUrl: "", apiKey: "", model: "" });
  const [errCode, setErrCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = () => {
    setSaved(false);
    const r = saveLocalProvider(draft);
    if (!r.ok) {
      setErrCode(r.code);
      return;
    }
    setErrCode(null);
    setSaved(true);
    setStored(r.provider);
    // The key field is write-only: a browser-local read-back is always masked.
    setDraft({ baseUrl: "", apiKey: "", model: "" });
  };

  const errorText =
    errCode === "TOOL_KEY_AS_MODEL_KEY"
      ? t("facetShell.settings.provider.wgk")
      : t("facetShell.settings.provider.invalid");

  // The spec's "no pane claims configured/connected before identity is known":
  // the browser-local status could be read, but painting it beside a signed-in
  // viewer's login note was the lie — wait for the probe, like the other panes.
  if (signedIn === undefined) return <SkeletonList rows={3} />;

  return (
    <Card title={t("facetShell.settings.panes.provider")} data-testid="facet-settings-provider">
      <div className="space-y-3">
        <p className="text-[11px] leading-5 text-muted-foreground">{t("facetShell.settings.provider.localNote")}</p>
        <p className="text-[11px] leading-5 text-muted-foreground">{t("facetShell.settings.provider.cliNote")}</p>
        {stored ? (
          <p className="font-mono text-xs text-foreground" data-testid="facet-settings-provider-configured">
            {t("facetShell.settings.provider.configured")} {stored.baseUrl} · {maskKey(stored.apiKey)} · {stored.model}
          </p>
        ) : (
          <EmptyState title={t("facetShell.settings.provider.none")} />
        )}
        <label className="block text-[11px] font-medium text-muted-foreground">
          {t("facetShell.settings.provider.baseUrl")}
          <input
            className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs"
            value={draft.baseUrl}
            placeholder={stored?.baseUrl ?? "https://api.example.com/v1"}
            onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
            data-testid="facet-settings-provider-baseurl"
          />
        </label>
        <label className="block text-[11px] font-medium text-muted-foreground">
          {t("facetShell.settings.provider.apiKey")}
          <input
            type="password"
            autoComplete="off"
            className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs"
            value={draft.apiKey}
            placeholder={stored ? maskKey(stored.apiKey) : "sk-…"}
            onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
            data-testid="facet-settings-provider-apikey"
          />
        </label>
        <label className="block text-[11px] font-medium text-muted-foreground">
          {t("facetShell.settings.provider.model")}
          <input
            className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs"
            value={draft.model}
            placeholder={stored?.model ?? "deepseek-v4-pro"}
            onChange={(e) => setDraft({ ...draft, model: e.target.value })}
            data-testid="facet-settings-provider-model"
          />
        </label>
        {errCode ? (
          <p className="text-xs text-destructive" role="alert" data-testid="facet-settings-provider-error">
            {errorText}
          </p>
        ) : null}
        {saved ? (
          <p className="text-xs text-emerald-600" data-testid="facet-settings-provider-saved">
            {t("facetShell.settings.provider.saved")}
          </p>
        ) : null}
        {signedIn === false ? (
          <p className="text-[11px] leading-5 text-muted-foreground">{t("facetShell.settings.provider.needLogin")}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" disabled={signedIn !== true} onClick={save} data-testid="facet-settings-provider-save">
            {t("facetShell.settings.provider.save")}
          </Button>
          {stored ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                clearLocalProvider();
                setStored(null);
                setSaved(false);
                setErrCode(null);
                setDraft({ baseUrl: "", apiKey: "", model: "" });
              }}
              data-testid="facet-settings-provider-clear"
            >
              {t("facetShell.settings.provider.clear")}
            </Button>
          ) : null}
          {signedIn === false && loginEnabled ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                window.location.href = `/auth/login?rd=${encodeURIComponent("/#/settings/provider")}`;
              }}
            >
              {t("auth.login")}
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

interface HarnessPrefs {
  ok: boolean;
  path: string;
  default: string | null;
  models: Record<string, string>;
  priority: string[];
  limits: { total?: number; perHarness?: Record<string, number> };
  subagents: "max" | "prefer" | "off";
  available: string[];
}

/** The ACP preference card, moved verbatim from FleetsView (D4): same file
 *  (~/.facet/harness.json), same endpoint, same validation — one editor. */
function PrefsPane() {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState<HarnessPrefs | null>(null);
  const [prefsErr, setPrefsErr] = useState<string | null>(null);
  const [prefsSaved, setPrefsSaved] = useState(false);
  const [prefsDraft, setPrefsDraft] = useState({ priority: "", models: "", limitsPer: "", total: "", subagents: "prefer" });

  const prefsToDraft = useCallback(
    (p: HarnessPrefs) => ({
      priority: (p.priority ?? []).join(", "),
      models: Object.entries(p.models ?? {})
        .map(([h, m]) => `${h}: ${m}`)
        .join("\n"),
      limitsPer: Object.entries(p.limits?.perHarness ?? {})
        .map(([h, n]) => `${h}: ${n}`)
        .join("\n"),
      total: p.limits?.total != null ? String(p.limits.total) : "",
      subagents: p.subagents ?? "prefer",
    }),
    [],
  );

  const loadPrefs = useCallback(async () => {
    setPrefsErr(null);
    try {
      const r = await fetch("/api/harness-prefs");
      const body = (await r.json().catch(() => null)) as (HarnessPrefs & { error?: string }) | null;
      if (!r.ok || !body) {
        setPrefsErr(body?.error ?? `HTTP ${r.status}`);
        return;
      }
      setPrefs(body);
      setPrefsDraft(prefsToDraft(body));
    } catch {
      setPrefsErr(t("facetFleets.board.prefsLoadFailed", { error: "network" }));
    }
  }, [t, prefsToDraft]);

  useEffect(() => {
    void loadPrefs();
  }, [loadPrefs]);

  // Parse the draft's "name: value" lines; a malformed line is refused in
  // place, never silently dropped (a lost ceiling is a lost safety bound).
  const savePrefs = async () => {
    setPrefsErr(null);
    setPrefsSaved(false);
    const kv = (text: string, what: string) => {
      const out: Record<string, string> = {};
      for (const line of text
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean)) {
        const i = line.indexOf(":");
        // Locale-neutral: the format hint lives in the localized label above;
        // this string must not carry prose in any single language (spec R1).
        if (i <= 0) throw new Error(`${what}: "${line}"`);
        out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      return out;
    };
    try {
      const models = kv(prefsDraft.models, "models");
      const per = kv(prefsDraft.limitsPer, "limits");
      const body: Record<string, unknown> = {
        priority: prefsDraft.priority
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        models,
        limits: {
          ...(prefsDraft.total.trim() ? { total: Number(prefsDraft.total.trim()) } : {}),
          ...(Object.keys(per).length
            ? { perHarness: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, Number(v)])) }
            : {}),
        },
        subagents: prefsDraft.subagents,
      };
      const r = await fetch("/api/harness-prefs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const resp = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setPrefsErr(t("facetFleets.board.prefsFailed", { error: resp?.error ?? `HTTP ${r.status}` }));
        return;
      }
      setPrefsSaved(true);
      await loadPrefs();
    } catch (e) {
      setPrefsErr(t("facetFleets.board.prefsFailed", { error: String((e as Error)?.message ?? e) }));
    }
  };

  // DESIGN §4: never paint the editable form before the real values load —
  // Save over an empty draft would POST blanks and wipe harness.json bounds.
  if (!prefs) {
    return prefsErr ? (
      <ErrorState
        message={t("facetFleets.board.prefsLoadFailed", { error: prefsErr })}
        retryLabel={t("common.retry")}
        onRetry={() => void loadPrefs()}
        data-testid="facet-settings-prefs-error"
      />
    ) : (
      <SkeletonList rows={2} />
    );
  }

  return (
    <Card title={t("facetShell.settings.panes.prefs")} data-testid="facet-fleet-prefs">
      <div className="space-y-2">
        <p className="text-[11px] text-muted-foreground">{t("facetFleets.board.prefsHint")}</p>
        {prefsErr ? <p className="text-xs text-destructive">{prefsErr}</p> : null}
        {prefsSaved ? <p className="text-xs text-emerald-600">{t("facetFleets.board.prefsSaved")}</p> : null}
        <label className="block text-[11px] font-medium text-muted-foreground">
          {t("facetFleets.board.prefsPriority")}
          <input
            className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs"
            value={prefsDraft.priority}
            placeholder="doubao, claude"
            onChange={(e) => setPrefsDraft({ ...prefsDraft, priority: e.target.value })}
            data-testid="facet-fleet-prefs-priority"
          />
        </label>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <label className="block text-[11px] font-medium text-muted-foreground">
            {t("facetFleets.board.prefsModels")}
            <textarea
              className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs"
              rows={3}
              value={prefsDraft.models}
              placeholder={"doubao: deepseek-v4.1-flash\nclaude: deepseek-flash"}
              onChange={(e) => setPrefsDraft({ ...prefsDraft, models: e.target.value })}
              data-testid="facet-fleet-prefs-models"
            />
          </label>
          <label className="block text-[11px] font-medium text-muted-foreground">
            {t("facetFleets.board.prefsLimits")}
            <div className="mt-1 flex items-center gap-2">
              <span className="font-mono text-xs">{t("facetFleets.board.prefsTotal")}</span>
              <input
                className="block w-20 rounded border border-border bg-background px-2 py-1 font-mono text-xs"
                value={prefsDraft.total}
                placeholder="11"
                onChange={(e) => setPrefsDraft({ ...prefsDraft, total: e.target.value })}
                data-testid="facet-fleet-prefs-total"
              />
            </div>
            <textarea
              className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs"
              rows={2}
              value={prefsDraft.limitsPer}
              placeholder={"doubao: 7\nclaude: 5"}
              onChange={(e) => setPrefsDraft({ ...prefsDraft, limitsPer: e.target.value })}
              data-testid="facet-fleet-prefs-per"
            />
          </label>
        </div>
        <label className="block text-[11px] font-medium text-muted-foreground">
          {t("facetFleets.board.prefsSubagents")}
          <select
            className="mt-1 block w-40 rounded border border-border bg-background px-2 py-1 text-xs"
            value={prefsDraft.subagents}
            onChange={(e) => setPrefsDraft({ ...prefsDraft, subagents: e.target.value })}
            data-testid="facet-fleet-prefs-subagents"
          >
            <option value="max">max</option>
            <option value="prefer">prefer</option>
            <option value="off">off</option>
          </select>
        </label>
        <div className="flex items-center gap-2">
          <Button size="xs" onClick={() => void savePrefs()} data-testid="facet-fleet-prefs-save">
            {t("facetFleets.board.prefsSave")}
          </Button>
          {prefs ? <span className="font-mono text-[10px] text-muted-foreground">{prefs.path}</span> : null}
        </div>
      </div>
    </Card>
  );
}

export function SettingsView({
  pane,
  user,
  loginEnabled,
}: {
  pane: SettingsPane;
  /** undefined = whoami has not answered (paint a skeleton, never the gate's
   *  opposite); null = anonymous; object = signed in. */
  user: { email: string } | null | undefined;
  loginEnabled: boolean;
}) {
  const { t } = useTranslation();
  const goPane = (p: SettingsPane) => {
    window.location.hash = `#/settings/${p}`;
  };
  const gated = user === undefined ? <SkeletonList rows={3} /> : user ? null : <NeedLogin loginEnabled={loginEnabled} />;

  return (
    <div data-testid="facet-settings-view">
      <Container variant="split">
        <Rail className="space-y-4">
          <h1 className="text-lg font-semibold tracking-tight">{t("facetShell.settings.title")}</h1>
          <nav className="flex flex-col gap-1.5" data-testid="facet-settings-nav">
            {SETTINGS_PANES.map((p) => (
              <button
                key={p}
                type="button"
                data-testid={`facet-settings-nav-${p}`}
                aria-current={pane === p ? "page" : undefined}
                onClick={() => goPane(p)}
                className={`rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                  pane === p
                    ? "border-primary text-primary"
                    : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {t(`facetShell.settings.panes.${p}`)}
              </button>
            ))}
          </nav>
        </Rail>
        <Measure className="space-y-4">
          {pane === "pairing" ? gated ?? <PairingPane /> : null}
          {pane === "provider" ? <ProviderPane signedIn={user === undefined ? undefined : Boolean(user)} loginEnabled={loginEnabled} /> : null}
          {pane === "prefs" ? gated ?? <PrefsPane /> : null}
        </Measure>
      </Container>
    </div>
  );
}
