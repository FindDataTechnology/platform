// ControlDeck.tsx — the zhiyu room's owner control surface (split out of
// ZhiyuRoomPage, openspec: split-zhiyu-room-monolith). One settings dialog now
// holds room settings + website embed/link + fleet subscriptions/summon + room
// memory. All data/handlers are owned by the page and passed in; this file is
// presentation + the calls it makes through the passed `act`/`jcall`.
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";

export interface WidgetStatus {
  enabled: boolean;
  publicOpen: boolean;
  token: { fingerprint: string; allowlist: string[]; createdAt: number; revoked: boolean } | null;
  linkToken: { fingerprint: string; createdAt: number } | null;
}
export interface FleetSub { id: string; fleetId: string; fleetName: string }
export interface SummonPlan { fleetId: string; fleetName: string; summonable: { ref: string; title?: string }[]; cockpitOnly: string[] }
export interface RoomMemoryEntry {
  path: string;
  title: string;
  layer?: string;
  ts?: string;
  metadata?: { lane?: string; harness?: string } | null;
}
type SummonResult = { ref: string; ok: boolean; error?: string; admitted?: boolean; already?: boolean }[] | null;

export function ControlDeck({
  open,
  onOpenChange,
  roomId,
  navigate,
  isOwner,
  active,
  jcall,
  act,
  load,
  setError,
  capForm,
  setCapForm,
  budgetForm,
  setBudgetForm,
  billingModeForm,
  setBillingModeForm,
  sessionScopeForm,
  setSessionScopeForm,
  endOpen,
  setEndOpen,
  widgetStatus,
  widgetDomainInput,
  setWidgetDomainInput,
  widgetBusy,
  widgetEnable,
  widgetAction,
  widgetIssued,
  shareUrl,
  copyText,
  widgetNote,
  fleetSubs,
  fleetIdDraft,
  setFleetIdDraft,
  summonPlan,
  setSummonPlan,
  summonResult,
  setSummonResult,
  reloadFleetSubs,
  memOpen,
  setMemOpen,
  memLoading,
  memOff,
  memEntries,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roomId: string;
  navigate: (path: string) => void;
  isOwner: boolean;
  active: boolean;
  jcall: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  act: (path: string, body?: unknown) => Promise<void>;
  load: () => Promise<void>;
  setError: (e: string) => void;
  capForm: string;
  setCapForm: (v: string) => void;
  budgetForm: string;
  setBudgetForm: (v: string) => void;
  billingModeForm: "billed" | "showcase";
  setBillingModeForm: (v: "billed" | "showcase") => void;
  sessionScopeForm: "shared" | "per-sender";
  setSessionScopeForm: (v: "shared" | "per-sender") => void;
  endOpen: boolean;
  setEndOpen: (v: boolean) => void;
  widgetStatus: WidgetStatus | null;
  widgetDomainInput: string;
  setWidgetDomainInput: (v: string) => void;
  widgetBusy: boolean;
  widgetEnable: () => Promise<void>;
  widgetAction: (action: "patch" | "rotate-secret" | "revoke" | "share-link" | "share-link/revoke") => Promise<void>;
  widgetIssued: { token: string; siteSecret: string; snippet: string } | null;
  shareUrl: string | null;
  copyText: (text: string, note: string) => Promise<void>;
  widgetNote: string | null;
  fleetSubs: FleetSub[] | null;
  fleetIdDraft: string;
  setFleetIdDraft: (v: string) => void;
  summonPlan: SummonPlan | null;
  setSummonPlan: (v: SummonPlan | null) => void;
  summonResult: SummonResult;
  setSummonResult: (v: SummonResult) => void;
  reloadFleetSubs: () => Promise<void>;
  memOpen: boolean;
  setMemOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  memLoading: boolean;
  memOff: boolean;
  memEntries: RoomMemoryEntry[] | null;
}) {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("zhiyu.settings.title")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t("zhiyu.settings.cap")}</Label>
              <Input type="number" min={1} max={20} value={capForm} onChange={(e) => setCapForm(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>{t("zhiyu.settings.budget")}</Label>
              <Input type="number" min={1} value={budgetForm} onChange={(e) => setBudgetForm(e.target.value)} placeholder={t("zhiyu.settings.budgetPlaceholder")} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>{t("zhiyu.settings.billingMode")}</Label>
            <Select unstyled
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              value={billingModeForm}
              onChange={(e) => setBillingModeForm(e.target.value as "billed" | "showcase")}
              data-testid="zhiyu-settings-billing-mode"
            >
              <option value="billed">{t("zhiyu.settings.billingModeBilled")}</option>
              <option value="showcase">{t("zhiyu.settings.billingModeShowcase")}</option>
            </Select>
            <p className="text-xs text-muted-foreground">{t("zhiyu.settings.billingModeHint")}</p>
          </div>
          {/* Who shares the agent's memory (zhiyu-room-session-scope). */}
          <div className="space-y-1.5">
            <Label>{t("zhiyu.settings.sessionScope")}</Label>
            <Select unstyled
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              value={sessionScopeForm}
              onChange={(e) => setSessionScopeForm(e.target.value as "shared" | "per-sender")}
              data-testid="zhiyu-settings-session-scope"
            >
              <option value="shared">{t("zhiyu.settings.sessionScopeShared")}</option>
              <option value="per-sender">{t("zhiyu.settings.sessionScopePerSender")}</option>
            </Select>
            <p className="text-xs text-muted-foreground">{t("zhiyu.settings.sessionScopeHint")}</p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() =>
                void (async () => {
                  try {
                    await jcall("PATCH", `/api/zhiyu/rooms/${roomId}`, {
                      ...(capForm.trim() ? { replyCap: Number(capForm) } : { replyCap: null }),
                      ...(budgetForm.trim() ? { dailyBudgetTurns: Number(budgetForm) } : { dailyBudgetTurns: null }),
                      ...(billingModeForm ? { billingMode: billingModeForm } : {}),
                      sessionScope: sessionScopeForm,
                    });
                    await load();
                  } catch (err) {
                    setError((err as Error).message);
                  }
                })()
              }
              data-testid="zhiyu-settings-save"
            >
              {t("zhiyu.settings.save")}
            </Button>
            <Button variant="destructive" onClick={() => setEndOpen(true)}>
              {t("zhiyu.settings.end")}
            </Button>
            <ConfirmDialog
              open={endOpen}
              onOpenChange={setEndOpen}
              title={t("zhiyu.settings.end")}
              description={t("zhiyu.settings.endConfirm")}
              confirmLabel={t("zhiyu.settings.end")}
              cancelLabel={t("common.cancel")}
              variant="danger"
              onConfirm={() => {
                void (async () => {
                  await act(`/api/zhiyu/rooms/${roomId}/end`);
                  navigate("/zhiyu");
                })();
              }}
            />
          </div>

          {/* Website embed (add-zhiyu-website-embed). Owner-only surface. */}
          <div className="border-t pt-4">
            <h3 className="mb-2 text-sm font-medium">{t("zhiyu.widget.title")}</h3>
            {widgetStatus && !widgetStatus.publicOpen && (
              <p className="mb-2 rounded-md bg-muted px-2.5 py-1.5 text-xs text-muted-foreground">{t("zhiyu.widget.publicClosed")}</p>
            )}
            <p className="mb-2 text-xs text-muted-foreground">
              {widgetStatus?.enabled
                ? t("zhiyu.widget.statusOn", { fp: widgetStatus.token?.fingerprint ?? "" })
                : t("zhiyu.widget.statusOff")}
            </p>
            <div className="space-y-2">
              <Label className="text-xs">{t("zhiyu.widget.allowlist")}</Label>
              <Textarea
                value={widgetDomainInput}
                onChange={(e) => setWidgetDomainInput(e.target.value)}
                placeholder={"shop.example.com\n*.partner.com"}
                className="min-h-[64px] text-xs"
              />
              <div className="flex flex-wrap gap-2">
                {!widgetStatus?.enabled ? (
                  <Button size="sm" disabled={widgetBusy} onClick={() => void widgetEnable()} data-testid="zy-widget-enable">
                    {t("zhiyu.widget.enable")}
                  </Button>
                ) : (
                  <>
                    <Button size="sm" variant="outline" disabled={widgetBusy} onClick={() => void widgetAction("patch")}>
                      {t("zhiyu.widget.saveAllowlist")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => void copyText(`<script src="${location.origin}/zhiyu/widget.js" data-room="${widgetIssued?.token ?? ""}" async></script>`, t("zhiyu.widget.copiedSnippet"))}>
                      {t("zhiyu.widget.copySnippet")}
                    </Button>
                    <Button size="sm" variant="outline" disabled={widgetBusy} onClick={() => void widgetAction("rotate-secret")}>
                      {t("zhiyu.widget.rotate")}
                    </Button>
                    <Button size="sm" variant="destructive" disabled={widgetBusy} onClick={() => void widgetAction("revoke")}>
                      {t("zhiyu.widget.revoke")}
                    </Button>
                  </>
                )}
              </div>
              {widgetIssued?.token && (
                <div className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs text-warning">
                  <div className="font-medium">{t("zhiyu.widget.onceOnly")}</div>
                  <code className="mt-1 block break-all">{widgetIssued.snippet}</code>
                  <code className="mt-1 block break-all">site-secret: {widgetIssued.siteSecret}</code>
                </div>
              )}
              <p className="text-xs text-muted-foreground" data-testid="zy-link-status">
                {widgetStatus?.linkToken
                  ? t("zhiyu.widget.linkStatusOn", {
                      fp: widgetStatus.linkToken.fingerprint,
                      at: new Date(widgetStatus.linkToken.createdAt).toLocaleString(),
                    })
                  : t("zhiyu.widget.linkStatusNone")}
              </p>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={widgetBusy} onClick={() => void widgetAction("share-link")}>
                  {t("zhiyu.widget.makeLink")}
                </Button>
                {shareUrl && (
                  <Button variant="bare" type="button" className="truncate text-xs text-primary hover:underline" onClick={() => void copyText(shareUrl, t("zhiyu.widget.copiedLink"))}>
                    {shareUrl}
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">{t("zhiyu.widget.linkSecretHint")}</p>
              {widgetNote && <p className="text-xs text-muted-foreground">{widgetNote}</p>}
              <p className="border-t pt-3 text-xs text-muted-foreground">
                {t("zhiyu.widget.legacyDeskBefore")}{" "}
                <a className="text-primary hover:underline" href="/external/crm-desk/sso">{t("zhiyu.widget.legacyDeskLink")}</a>
                {t("zhiyu.widget.legacyDeskAfter")}
              </p>
            </div>
          </div>

          {/* Fleet bridge (add-zhiyu-team-memory 刀B). */}
          {isOwner && active && (
            <div className="mt-4 border-t pt-3" data-testid="zy-fleet-bridge">
              <h3 className="mb-1.5 text-xs font-medium">{t("zhiyu.fleet.title")}</h3>
              <ul className="space-y-1" data-testid="zy-fleet-subs">
                {(fleetSubs ?? []).map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs">
                    <span className="min-w-0 truncate">{s.fleetName}</span>
                    <Button variant="bare"
                      type="button"
                      className="inline-action shrink-0 text-destructive"
                      onClick={async () => {
                        await jcall("DELETE", `/api/zhiyu/rooms/${roomId}/fleet-subscriptions/${s.id}`);
                        await reloadFleetSubs();
                      }}
                      data-testid={`zy-fleet-unsub-${s.id}`}
                    >
                      {t("zhiyu.fleet.unsubscribe")}
                    </Button>
                  </li>
                ))}
                {(fleetSubs ?? []).length === 0 && <li className="text-xs text-muted-foreground">{t("zhiyu.fleet.none")}</li>}
              </ul>
              <div className="mt-2">
                <Input unstyled
                  className="h-7 w-full rounded-md border border-border bg-background px-2 text-xs"
                  placeholder={t("zhiyu.fleet.fleetIdPlaceholder")}
                  value={fleetIdDraft}
                  onChange={(e) => setFleetIdDraft(e.target.value)}
                  data-testid="zy-fleet-id-input"
                />
                <div className="mt-1 flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 flex-1 px-2 text-xs"
                    onClick={async () => {
                      setSummonPlan(null);
                      const r = await jcall<{ plan: SummonPlan }>("POST", `/api/zhiyu/rooms/${roomId}/fleet-summon`, { fleetId: fleetIdDraft, dryRun: true });
                      setSummonPlan(r.plan);
                    }}
                    data-testid="zy-fleet-preview"
                  >
                    {t("zhiyu.fleet.preview")}
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 flex-1 px-2 text-xs"
                    disabled={!summonPlan || !summonPlan.summonable.length}
                    onClick={async () => {
                      const r = await jcall<{ results: { ref: string; ok: boolean; error?: string; admitted?: boolean; already?: boolean }[] }>("POST", `/api/zhiyu/rooms/${roomId}/fleet-summon`, { fleetId: fleetIdDraft });
                      setSummonResult(r.results);
                      setFleetIdDraft("");
                      await reloadFleetSubs();
                      await load();
                    }}
                    data-testid="zy-fleet-summon"
                  >
                    {t("zhiyu.fleet.summon")}
                  </Button>
                </div>
                {summonPlan && (
                  <div className="mt-1.5 space-y-0.5 text-xs text-muted-foreground" data-testid="zy-fleet-plan">
                    {summonPlan.summonable.map((m) => (
                      <div key={m.ref}>✓ {m.title ?? m.ref}</div>
                    ))}
                    {summonPlan.cockpitOnly.map((title) => (
                      <div key={title} className="text-warning">• {t("zhiyu.fleet.cockpitOnly", { title })}</div>
                    ))}
                  </div>
                )}
                {summonResult && (
                  <div className="mt-1.5 space-y-0.5 text-xs" data-testid="zy-fleet-summon-result">
                    {summonResult.map((r) => {
                      const status = [
                        r.admitted
                          ? t("zhiyu.fleet.admitted")
                          : r.already
                            ? t("zhiyu.fleet.alreadySeated")
                            : r.ok
                              ? t("zhiyu.fleet.pendingAccept")
                              : "",
                        r.error ?? "",
                      ]
                        .filter(Boolean)
                        .join(t("common.listSeparator"));
                      return (
                        <div key={r.ref} className={r.ok ? "text-primary" : "text-destructive"}>
                          {r.ok ? "✓" : "✗"}{" "}
                          {status ? t("common.labelValue", { label: r.ref, value: status }) : r.ref}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Room memory (add-memory-visible-ux). Owner-gated zero-render. */}
          {isOwner && (
            <div className="mt-4 border-t pt-3" data-testid="zy-room-memory">
              <Button variant="bare"
                type="button"
                className="flex w-full items-center justify-between text-left text-xs font-medium"
                onClick={() => setMemOpen((v) => !v)}
                data-testid="zy-room-memory-toggle"
              >
                {t("zhiyu.room.memory.title")}
                <span className="text-muted-foreground">{memOpen ? "−" : "+"}</span>
              </Button>
              {memOpen && (
                <div className="mt-1.5" data-testid="zy-room-memory-body">
                  {memLoading && <p className="text-xs text-muted-foreground">…</p>}
                  {!memLoading && memOff && (
                    <p className="text-xs text-muted-foreground">{t("zhiyu.room.memory.off")}</p>
                  )}
                  {!memLoading && !memOff && memEntries != null && memEntries.length === 0 && (
                    <p className="text-xs text-muted-foreground">{t("zhiyu.room.memory.empty")}</p>
                  )}
                  {!memLoading && !memOff && memEntries != null && memEntries.length > 0 && (
                    <ul className="space-y-1">
                      {memEntries.map((e) => (
                        <li key={e.path} className="rounded-md border px-2 py-1 text-xs" data-testid="zy-room-memory-entry">
                          <div className="flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate font-medium">{e.title}</span>
                            <span className="shrink-0 text-muted-foreground">{String(e.ts ?? "").slice(0, 10)}</span>
                          </div>
                          {e.metadata?.lane === "zhiyu" && (
                            <span className="mt-0.5 inline-block rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">
                              {t("zhiyu.room.memory.turnBadge")}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
