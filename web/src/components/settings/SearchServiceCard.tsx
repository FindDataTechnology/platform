// SearchServiceCard — the search-service card inside Settings → 连接
// (settings-connect-center). Formerly its own settings section
// (add-websearch-settings, extended by add-search-byok); the two zones moved
// verbatim, only the section wrapper became a card:
//
//   1. My search key — every signed-in user: their OWN search-provider key
//      (BYOK). Write-only (presence + 4-char hint), clear = back to the shared
//      pool. A test button shows which credential served the probe.
//   2. Shared search service — admins only: the deployment relay wiring
//      (URL + token, stored→env) and the shared pool's health.
//
// The card is visible to everyone; zone 2 renders only for admins (the
// server gates those endpoints the same way).
//
// facetize-settings-surface 3.2: the two zones keep their inline forms. G1 — the
// kit's `FieldType` has no `password`, so a secret typed into a kit FormDialog
// field would be shown in clear text, which is exactly what "密钥永不回显"
// forbids; G2 — these are persistent page forms, and a modal would change the
// interaction; G10 — "blank = keep the stored value" has no kit primitive. Per
// design D1 the wave records the exception instead of inventing a new
// interaction (notes/section-kit-map.md 3.2). What does move to the kit is the
// read: a failed GET now renders LoadingState/ErrorState with a retry, instead of
// silently painting an empty form that reads as "no key stored".

import { useCallback, useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingState } from "@finddatatechnology/facet-components";
import { useAuthStore } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import {
  fetchWebsearchConfig,
  saveWebsearchConfig,
  fetchUserKey,
  saveUserKey,
  fetchPoolStatus,
  testWebsearchRelay,
  type WebsearchConfig,
  type WebsearchTestResult,
  type WebsearchUserKey,
  type WebsearchPoolStatus,
} from "@/lib/websearch-api";
import { sharedServiceSaveBody, userKeySaveBody } from "./search-service-view";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const inputCls =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none";

function SourceBadge({ source }: { source: "stored" | "env" | null }) {
  const { t } = useTranslation();
  if (!source) return null;
  const label = source === "stored" ? t("settings.websearch.sourceStored") : t("settings.websearch.sourceEnv");
  const cls =
    source === "stored"
      ? "bg-primary/15 text-primary"
      : "bg-secondary text-secondary-foreground";
  return (
    <span data-testid={`websearch-source-${source}`} className={`text-xs px-2 py-0.5 rounded-full ${cls}`}>
      {label}
    </span>
  );
}

const testTone: Record<WebsearchTestResult["state"], string> = {
  ok: "text-success",
  "auth-rejected": "text-destructive",
  "upstream-degraded": "text-warning",
  unreachable: "text-destructive",
  "invalid-url": "text-destructive",
};

// Which credential served the request — the honest three-way disclosure.
function sourceLabel(t: (k: string) => string, source: string | undefined): string | null {
  if (source === "user") return t("settings.websearch.byok.servedUser");
  if (source === "pool") return t("settings.websearch.byok.servedPool");
  if (source === "pool-after-user-failure") return t("settings.websearch.byok.servedFallback");
  return null;
}

function UserKeyZone() {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<WebsearchUserKey | null>(null);
  const [key, setKey] = useState(""); // write-only: empty = leave unchanged
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [testResult, setTestResult] = useState<WebsearchTestResult | null>(null);

  const load = useCallback(() => {
    setLoadError("");
    fetchUserKey()
      .then(setLoaded)
      .catch((e) => setLoadError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(load, [load]);

  const save = async (clearing = false) => {
    setBusy(true);
    setSaveError("");
    setTestResult(null);
    try {
      const next = await saveUserKey(userKeySaveBody(key, clearing));
      setLoaded(next);
      setKey("");
      setStatus("saved");
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "save failed");
      setStatus("error");
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      // Form value rides along for a dry run; nothing persists.
      setTestResult(await testWebsearchRelay({ userKey: key.trim() || undefined }));
    } catch (e) {
      setTestResult({ state: "unreachable", detail: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const served = sourceLabel(t, testResult?.source);

  if (!loaded) {
    return (
      <div className="flex flex-col gap-3" data-testid="websearch-byok">
        {loadError ? (
          <ErrorState
            message={t("state.unavailable.hint")}
            details={loadError}
            onRetry={load}
            labels={{ retry: t("state.unavailable.retry") }}
            testId="websearch-userkey-load-error"
          />
        ) : (
          <LoadingState type="list" rows={2} label={t("state.loading.title")} testId="websearch-userkey-loading" />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="websearch-byok">
      <div>
        <h3 className="text-sm font-medium text-foreground">{t("settings.websearch.byok.title")}</h3>
        <p className="text-xs text-muted-foreground mt-0.5">{t("settings.websearch.byok.subtitle")}</p>
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="flex items-center gap-2 text-xs font-medium text-foreground">
          {t("settings.websearch.byok.keyLabel")}
          {loaded?.hasKey && (
            <span data-testid="websearch-userkey-stored" className="text-xs px-2 py-0.5 rounded-full bg-primary/15 text-primary">
              {t("settings.websearch.byok.storedBadge", { hint: loaded.keyHint ?? "" })}
            </span>
          )}
        </span>
        <Input unstyled
          data-testid="websearch-userkey"
          type="password"
          value={key}
          placeholder={loaded?.hasKey ? t("settings.websearch.byok.keyStoredPlaceholder") : t("settings.websearch.byok.keyPlaceholder")}
          onChange={(e) => {
            setKey(e.target.value);
            setStatus("idle");
            setTestResult(null);
          }}
          className={inputCls}
        />
        <span className="text-xs text-muted-foreground">{t("settings.websearch.byok.keyHint")}</span>
      </label>

      <div className="flex items-center gap-2">
        <Button variant="bare"
          data-testid="websearch-userkey-save"
          onClick={() => save(false)}
          disabled={busy}
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
        >
          {busy ? t("settings.websearch.saving") : t("settings.websearch.save")}
        </Button>
        {loaded?.hasKey && (
          <Button variant="bare"
            data-testid="websearch-userkey-clear"
            onClick={() => save(true)}
            disabled={busy}
            className="rounded-md border border-input px-3 py-1.5 text-sm text-foreground disabled:opacity-50"
          >
            {t("settings.websearch.byok.clear")}
          </Button>
        )}
        <Button variant="bare"
          data-testid="websearch-userkey-test"
          onClick={runTest}
          disabled={busy}
          className="rounded-md border border-input px-3 py-1.5 text-sm text-foreground disabled:opacity-50"
        >
          {busy ? t("settings.websearch.testing") : t("settings.websearch.test")}
        </Button>
        {status === "saved" && (
          <span data-testid="websearch-userkey-saved" className="text-xs text-success">
            {t("settings.websearch.saved")}
          </span>
        )}
      </div>

      {saveError && (
        <p data-testid="websearch-userkey-error" className="text-xs text-destructive">{saveError}</p>
      )}

      {testResult && (
        <p data-testid="websearch-userkey-test-result" className={`text-xs ${testTone[testResult.state]}`}>
          {t(`settings.websearch.testStates.${testResult.state}`)}
          {served ? ` — ${served}` : ""}
          {testResult.detail && !served ? ` — ${testResult.detail}` : ""}
        </p>
      )}

      {!loaded?.hasKey && (
        <p className="text-xs text-muted-foreground">{t("settings.websearch.byok.noKeyHint")}</p>
      )}
    </div>
  );
}

function SharedServiceZone() {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<WebsearchConfig | null>(null);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<WebsearchTestResult | null>(null);
  const [pool, setPool] = useState<WebsearchPoolStatus | null>(null);

  const load = useCallback(() => {
    setLoadError("");
    fetchWebsearchConfig()
      .then((cfg) => {
        setLoaded(cfg);
        setUrl(cfg.url);
      })
      .catch((e) => setLoadError(e instanceof Error ? e.message : String(e)));
    fetchPoolStatus().then(setPool).catch(() => {});
  }, []);

  useEffect(load, [load]);

  const save = async (clearing: "url" | "token" | null = null) => {
    setStatus("saving");
    setSaveError("");
    setTestResult(null);
    try {
      const body = sharedServiceSaveBody({ url, token }, { url: loaded?.url }, clearing);
      const cfg = await saveWebsearchConfig(body);
      setLoaded(cfg);
      setUrl(cfg.url);
      setToken("");
      setStatus("saved");
      fetchPoolStatus().then(setPool).catch(() => {});
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "save failed");
      setStatus("error");
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await testWebsearchRelay({ url: url.trim() || undefined, token: token.trim() || undefined }));
    } catch (e) {
      setTestResult({ state: "unreachable", detail: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="websearch-shared">
      <div>
        <h3 className="text-sm font-medium text-foreground">{t("settings.websearch.shared.title")}</h3>
        <p className="text-xs text-muted-foreground mt-0.5">{t("settings.websearch.shared.subtitle")}</p>
      </div>

      {!loaded ? (
        loadError ? (
          <ErrorState
            message={t("state.unavailable.hint")}
            details={loadError}
            onRetry={load}
            labels={{ retry: t("state.unavailable.retry") }}
            testId="websearch-shared-load-error"
          />
        ) : (
          <LoadingState type="list" rows={2} label={t("state.loading.title")} testId="websearch-shared-loading" />
        )
      ) : (
        <>
      <label className="flex flex-col gap-1.5">
        <span className="flex items-center gap-2 text-xs font-medium text-foreground">
          {t("settings.websearch.urlLabel")}
          <SourceBadge source={loaded?.source.url ?? null} />
        </span>
        <Input unstyled
          data-testid="websearch-url"
          value={url}
          placeholder={t("settings.websearch.urlPlaceholder")}
          onChange={(e) => {
            setUrl(e.target.value);
            setStatus("idle");
            setTestResult(null);
          }}
          className={inputCls}
        />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="flex items-center gap-2 text-xs font-medium text-foreground">
          {t("settings.websearch.tokenLabel")}
          <SourceBadge source={loaded?.source.token ?? null} />
        </span>
        <Input unstyled
          data-testid="websearch-token"
          type="password"
          value={token}
          placeholder={loaded?.hasToken ? t("settings.websearch.tokenStoredPlaceholder", { hint: loaded.tokenHint ?? "" }) : t("settings.websearch.tokenPlaceholder")}
          onChange={(e) => {
            setToken(e.target.value);
            setStatus("idle");
            setTestResult(null);
          }}
          className={inputCls}
        />
        <span className="text-xs text-muted-foreground">{t("settings.websearch.tokenHint")}</span>
      </label>

      <div className="flex items-center gap-2">
        <Button variant="bare"
          data-testid="websearch-save"
          onClick={() => save(null)}
          disabled={status === "saving"}
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
        >
          {status === "saving" ? t("settings.websearch.saving") : t("settings.websearch.save")}
        </Button>
        <Button variant="bare"
          data-testid="websearch-test"
          onClick={runTest}
          disabled={testing}
          className="rounded-md border border-input px-3 py-1.5 text-sm text-foreground disabled:opacity-50"
        >
          {testing ? t("settings.websearch.testing") : t("settings.websearch.test")}
        </Button>
        {loaded?.hasToken && (
          <Button variant="bare"
            data-testid="websearch-token-clear"
            onClick={() => save("token")}
            className="text-xs text-muted-foreground underline hover:text-foreground"
          >
            {t("settings.websearch.clearToken")}
          </Button>
        )}
        {status === "saved" && (
          <span data-testid="websearch-saved" className="text-xs text-success">
            {t("settings.websearch.saved")}
          </span>
        )}
      </div>

      {saveError && <p data-testid="websearch-error" className="text-xs text-destructive">{saveError}</p>}

      {testResult && (
        <p data-testid="websearch-test-result" className={`text-xs ${testTone[testResult.state]}`}>
          {t(`settings.websearch.testStates.${testResult.state}`)}
          {testResult.detail ? ` — ${testResult.detail}` : ""}
        </p>
      )}

      {/* Shared pool health (admin): the difference between "wiring is wrong"
          and "the lane is failing" at a glance. Upstream is the gateway
          websearch lane, the only supply — the direct cold-standby path and
          its per-key cooldown view were retired (retire-search-relay-direct). */}
      {pool?.configured && (
        <div className="rounded-md border border-border bg-secondary/30 px-3 py-2 text-xs" data-testid="websearch-pool">
          <div className="flex items-center gap-2 font-medium text-foreground">
            <Globe className="h-3 w-3" />
            {t("settings.websearch.shared.poolTitle")}
          </div>
          {pool.reachable ? (
            <div className="mt-1 flex flex-col gap-0.5 text-muted-foreground">
              {/* Lane = the platform gateway websearch lane serves this pool;
                  pre-migration relays omit the field and this row hides. */}
              {pool.upstream && (
                <span data-testid="websearch-pool-upstream">
                  {t("settings.websearch.shared.upstreamLane")}
                  {pool.upstream.laneFailures > 0
                    ? ` · ${t("settings.websearch.shared.upstreamLaneErrors", { count: pool.upstream.laneFailures })}`
                    : ""}
                </span>
              )}
              {pool.upstream?.breakerOpen && (
                <span data-testid="websearch-pool-lane-down" className="text-warning">
                  {t("settings.websearch.shared.upstreamLaneDown")}
                </span>
              )}
              <span data-testid="websearch-pool-usage">
                {t("settings.websearch.shared.poolUsage", { day: pool.day, used: pool.overrides?.used ?? 0, fallback: pool.overrides?.fallback ?? 0 })}
              </span>
            </div>
          ) : (
            <p className="mt-1 text-destructive" data-testid="websearch-pool-unreachable">
              {t("settings.websearch.shared.poolUnreachable")}{pool.detail ? ` — ${pool.detail}` : ""}
            </p>
          )}
        </div>
      )}

      <p className="text-xs text-muted-foreground">{t("settings.websearch.scopeHint")}</p>
        </>
      )}
    </div>
  );
}

export function SearchServiceCard({ highlight = false }: { highlight?: boolean }) {
  const { t } = useTranslation();
  const { groups, adminGroups, authenticated } = useAuthStore();
  // Admin check mirrors the server gate: intersection of the user's groups
  // with the deployment's ADMIN_GROUPS; auth off (machine owner) = admin.
  const isAdmin =
    !authenticated ||
    (Array.isArray(groups) && Array.isArray(adminGroups) && groups.some((g) => adminGroups.includes(g)));

  return (
    <div
      data-testid="search-service-card"
      className={cn(
        "rounded-lg border border-border bg-card p-4",
        highlight && "ring-2 ring-primary/60",
      )}
    >
      <div className="mb-3">
        <h2 className="text-sm font-medium text-foreground">{t("settings.connections.cards.search.title")}</h2>
        <p className="text-xs text-muted-foreground mt-0.5">{t("settings.connections.cards.search.subtitle")}</p>
      </div>
      <UserKeyZone />
      {isAdmin && (
        <div className="border-t border-border pt-4 mt-4">
          <SharedServiceZone />
        </div>
      )}
    </div>
  );
}
