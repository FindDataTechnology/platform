// 委托状设置面 (add-personal-mandate 6.1-6.3)。
//
// 与 DelegationSection 同一片设置区、同一套 token 与 copy 纪律（中文优先、
// 五语言键 parity 由 check:locales 守）。差别是这里编的是「授权」而不是
// 「谁裁决」：每域一个决策模式、额度、有效期、撤销窗口，外加两个独立范围。
//
// 两条不可绕过的约束在 UI 上如实呈现，不做成可选：
//   · 未配置的域只有 advise（不预勾选、不预填额度）；
//   · read_scope 与 disclose_scope 分开勾选——能读不等于能说。
// 写走 PUT /api/fleets/delegation-policy 的 mandate 分支：服务端拒绝未知域名，
// 也拒绝任何把对外发布降级为自动执行的配置，所以这里不提供那些选项。
//
// facetize-settings-surface 4.1：台账换成 kit `DataTable`（撤销走 `rowActions`
// + `ActionItem.confirm`，破坏性动作由 kit 自己二次确认），读失败与载入换成
// kit `ErrorState`/`LoadingState`。**授权矩阵留在原地**：它是常驻内联表单
// （G2：kit 只有模态 FormDialog），而且要同时摆 4 个标量控件 + 2 组各 5 个范围
// 开关——七列表格在 896px 的设置弹窗里只能横向翻滚，等于把「能改」变成「得先
// 横向拖」（G7：kit 没有 toggle-group）。例外记在 notes/section-kit-map.md 4.1，
// 与 4.2 Delegation 同一处理方式；矩阵每个控件的 testid、aria-pressed 与
// 保存语义逐项不变。

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ConfirmDialog,
  DataTable,
  ErrorState,
  LoadingState,
  type DataTableColumn,
} from "@finddatatechnology/facet-components";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import {
  DOMAINS,
  LEVELS,
  MODE_KEY,
  MODES,
  dayToEpoch,
  domainBlock,
  epochToDay,
  ledgerWindow,
  parseLimitInput,
  toggleLevel,
  type DomainBlock,
  type Level,
  type MandateLike,
  type Mode,
} from "./mandate-view";
import { Input } from "@/components/ui/input";

type Mandate = MandateLike;

type LedgerRow = {
  proposal_id: string;
  action_id: string;
  mandate_domain: string | null;
  mandate_mode: string | null;
  disclose_level: string | null;
  reversible_until: number | null;
  revoked_at: string | null;
  created_at: string;
};

export function MandateSection() {
  const { t, i18n } = useTranslation();
  const [mandate, setMandate] = useState<Mandate | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revokeTarget, setRevokeTarget] = useState<LedgerRow | null>(null);
  const [revoking, setRevoking] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [policyRes, ledgerRes] = await Promise.all([
        fetch("/api/fleets/delegation-policy"),
        fetch("/api/actions/mandate/ledger?limit=20"),
      ]);
      const policyBody = await policyRes.json().catch(() => ({}));
      if (!policyRes.ok) throw new Error(policyBody.error ?? `read ${policyRes.status}`);
      setMandate(policyBody.mandate ?? { version: 2, domains: {} });

      const ledgerBody = await ledgerRes.json().catch(() => ({}));
      setLedger(Array.isArray(ledgerBody.rows) ? ledgerBody.rows : []);
      setError(null);
    } catch (e) {
      setLoadError(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const blockFor = (domain: string): DomainBlock => domainBlock(mandate, domain);

  const patchDomain = (domain: string, part: Partial<DomainBlock>) => {
    if (!mandate) return;
    setMandate({
      ...mandate,
      domains: { ...mandate.domains, [domain]: { ...blockFor(domain), ...part } },
    });
  };

  const toggleScope = (domain: string, field: "readScope" | "discloseScope", level: Level) => {
    patchDomain(domain, {
      [field]: toggleLevel(blockFor(domain)[field], level),
    } as Partial<DomainBlock>);
  };

  const save = async () => {
    if (!mandate) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/fleets/delegation-policy", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "cell", mandate }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? `write ${r.status}`);
      setMandate(body.mandate ?? mandate);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (proposalId: string) => {
    setError(null);
    try {
      const r = await fetch(`/api/actions/${proposalId}/revoke`, { method: "POST" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? `revoke ${r.status}`);
      await load();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  };

  if (!mandate) {
    return (
      <div className="flex flex-col gap-4 p-4 md:p-6" data-testid="mandate-section">
        {loading ? (
          <LoadingState type="list" rows={3} label={t("state.loading.title")} testId="mandate-loading" />
        ) : (
          <ErrorState
            message={t("state.unavailable.hint")}
            details={loadError ?? undefined}
            onRetry={() => void load()}
            labels={{ retry: t("state.unavailable.retry") }}
            testId="mandate-error"
          />
        )}
      </div>
    );
  }

  const configured = DOMAINS.filter((d) => Boolean(mandate.domains[d]));

  const ledgerWindowText = (row: LedgerRow) => {
    const state = ledgerWindow(row);
    return state === "revoked"
      ? t("settings.mandate.ledgerRevoked")
      : state === "reversible"
        ? `${t("settings.mandate.ledgerReversible")} ${new Date(row.reversible_until as number).toLocaleTimeString(i18n.language || undefined)}`
        : t("settings.mandate.ledgerIrreversible");
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await revoke(revokeTarget.proposal_id);
      setRevokeTarget(null);
    } finally {
      setRevoking(false);
    }
  };

  const ledgerColumns: DataTableColumn<LedgerRow>[] = [
    {
      key: "action",
      header: "",
      mono: true,
      render: (row) => (
        <span className="text-xs text-muted-foreground" data-testid={`mandate-ledger-row-${row.proposal_id}`}>
          {row.action_id}
        </span>
      ),
    },
    { key: "domain", header: t("settings.mandate.ledgerDomain"), width: 110, render: (row) => <span className="text-xs">{row.mandate_domain ?? "—"}</span> },
    {
      key: "mode",
      header: t("settings.mandate.ledgerMode"),
      width: 100,
      render: (row) => <span className="text-xs text-muted-foreground">{row.mandate_mode ?? "—"}</span>,
    },
    {
      key: "window",
      header: "",
      width: 190,
      render: (row) => (
        <span className="text-xs text-muted-foreground">{ledgerWindowText(row)}</span>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6 p-4 md:p-6" data-testid="mandate-section">
      <p className="text-sm text-muted-foreground">{t("settings.mandate.hint")}</p>
      {error ? <p className="text-sm text-destructive" data-testid="mandate-write-error">{error}</p> : null}

      <div className="flex flex-col gap-4">
        {DOMAINS.map((domain) => {
          const block = blockFor(domain);
          const isConfigured = configured.includes(domain);
          return (
            <section
              key={domain}
              className="rounded-lg border border-border bg-card p-4"
              data-testid={`mandate-domain-${domain}`}
              data-configured={isConfigured || undefined}
            >
              <header className="mb-3 flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-semibold">{t(`settings.mandate.domain.${domain}`)}</h3>
                {!isConfigured ? (
                  <span className="text-xs text-muted-foreground">{t("settings.mandate.modeAdvise")}</span>
                ) : null}
              </header>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">{t("settings.mandate.mode")}</span>
                  <Select
                    data-testid={`mandate-mode-${domain}`}
                    value={block.mode}
                    onChange={(e) => patchDomain(domain, { mode: e.target.value as Mode })}
                  >
                    {MODES.map((mode) => (
                      <option key={mode} value={mode}>{t(`settings.mandate.${MODE_KEY[mode]}`)}</option>
                    ))}
                  </Select>
                </label>

                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">{t("settings.mandate.quota")}</span>
                  <Input unstyled
                    type="number"
                    min={0}
                    data-testid={`mandate-quota-${domain}`}
                    className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                    value={block.limits.count ?? ""}
                    placeholder="—"
                    onChange={(e) =>
                      patchDomain(domain, {
                        limits: { ...block.limits, count: parseLimitInput(e.target.value) },
                      })
                    }
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">{t("settings.mandate.expiry")}</span>
                  <Input unstyled
                    type="date"
                    data-testid={`mandate-expiry-${domain}`}
                    className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                    value={epochToDay(block.expiresAt)}
                    onChange={(e) => patchDomain(domain, { expiresAt: dayToEpoch(e.target.value) })}
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">{t("settings.mandate.revokeWindow")}</span>
                  <Input unstyled
                    type="number"
                    min={0}
                    data-testid={`mandate-revoke-${domain}`}
                    className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                    value={block.revokeWindowMinutes ?? ""}
                    placeholder="—"
                    onChange={(e) =>
                      patchDomain(domain, { revokeWindowMinutes: parseLimitInput(e.target.value) })
                    }
                  />
                </label>
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {(["readScope", "discloseScope"] as const).map((field) => (
                  <fieldset key={field} className="flex flex-wrap items-center gap-2">
                    <legend className="mb-1 text-xs text-muted-foreground">
                      {t(`settings.mandate.${field}`)}
                    </legend>
                    {LEVELS.map((level) => {
                      const on = block[field].includes(level);
                      return (
                        <Button variant="bare"
                          key={level}
                          type="button"
                          aria-pressed={on}
                          data-testid={`mandate-${field}-${domain}-${level}`}
                          onClick={() => toggleScope(domain, field, level)}
                          className={
                            on
                              ? "inline-flex min-h-7 items-center rounded-full border border-primary bg-primary px-2.5 py-1 text-xs text-primary-foreground"
                              : "inline-flex min-h-7 items-center rounded-full border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
                          }
                        >
                          {t(`settings.mandate.level.${level}`)}
                        </Button>
                      );
                    })}
                  </fieldset>
                ))}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">{t("settings.mandate.scopeHint")}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("settings.mandate.noDowngrade")}</p>
            </section>
          );
        })}
      </div>

      <div className="flex items-center gap-3">
        <Button type="button" data-testid="mandate-save" disabled={busy} onClick={() => void save()}>
          {t("settings.mandate.save")}
        </Button>
        {saved ? (
          <span className="text-sm text-muted-foreground" data-testid="mandate-saved">
            {t("settings.mandate.saved")}
          </span>
        ) : null}
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("settings.mandate.ledger")}</h3>
        {ledger.length === 0 ? (
          <div
            className="rounded-lg border border-border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
            data-testid="mandate-ledger-empty"
          >
            {t("settings.mandate.ledgerEmpty")}
          </div>
        ) : (
          <>
            {/* Under 640px the fixed-width ledger table (440px + revoke cell)
                would only be readable by horizontal dragging; cards keep the
                window state and the same revoke confirmation reachable. */}
            <div className="space-y-2 sm:hidden" data-testid="mandate-ledger-mobile-list">
              {ledger.map((row) => {
                const state = ledgerWindow(row);
                return (
                  <div
                    key={row.proposal_id}
                    className="space-y-2 rounded-lg border border-border bg-card p-3"
                    data-testid={`mandate-ledger-mobile-card-${row.proposal_id}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 break-all font-mono text-xs text-foreground">
                        {row.action_id}
                      </span>
                      {state === "reversible" ? (
                        <Button variant="bare"
                          type="button"
                          className="shrink-0 rounded-md border border-destructive/40 px-2 py-1 text-xs text-destructive hover:bg-destructive/10"
                          onClick={() => setRevokeTarget(row)}
                          data-testid={`mandate-ledger-mobile-revoke-${row.proposal_id}`}
                        >
                          {t("settings.mandate.revoke")}
                        </Button>
                      ) : null}
                    </div>
                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                      <dt className="text-muted-foreground">{t("settings.mandate.ledgerDomain")}</dt>
                      <dd>{row.mandate_domain ?? "—"}</dd>
                      <dt className="text-muted-foreground">{t("settings.mandate.ledgerMode")}</dt>
                      <dd className="text-muted-foreground">{row.mandate_mode ?? "—"}</dd>
                    </dl>
                    <p className="text-xs text-muted-foreground">{ledgerWindowText(row)}</p>
                  </div>
                );
              })}
            </div>
            <div className="hidden sm:block">
              <DataTable
                columns={ledgerColumns}
                data={ledger}
                rowKey={(row) => row.proposal_id}
                emptyState={{ title: t("settings.mandate.ledgerEmpty") }}
                rowActions={[
                  {
                    label: t("settings.mandate.revoke"),
                    variant: "destructive",
                    confirm: true,
                    hidden: (row) => ledgerWindow(row) !== "reversible",
                    onClick: (row) => void revoke(row.proposal_id),
                  },
                ]}
                testId="mandate-ledger"
              />
            </div>
            <ConfirmDialog
              open={revokeTarget !== null}
              title={t("settings.mandate.revoke")}
              description={t("settings.mandate.ledgerRevokeHint")}
              confirmLabel={t("settings.mandate.revoke")}
              cancelLabel={t("common.cancel")}
              variant="destructive"
              onConfirm={confirmRevoke}
              onCancel={() => { if (!revoking) setRevokeTarget(null); }}
              testId="mandate-revoke-confirm"
            />
          </>
        )}
      </section>
    </div>
  );
}
