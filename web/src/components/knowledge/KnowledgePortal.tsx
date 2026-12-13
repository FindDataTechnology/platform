// Knowledge Portal — the human face over the review queue, corrections and
// access entries (openspec: promote-knowledge-to-product 7.1 / 7.2).
//
// Every endpoint here already exists server-side (fd-knowledge `review/*` and
// `feeds/*`); this surface only presents them. Two rules from the feed spec
// shape the UI rather than the wiring:
//   · A feed key is shown ONCE, on create/rotate. The create response is the
//     only place it appears, so the panel holds it in local state and never
//     re-fetches it.
//   · Widening `min_trust` below the default is a warning, not a silent
//     setting — the form states it inline before the entry is created.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  acceptReview,
  createKnowledgeFeed,
  deleteKnowledgeFeed,
  ignoreReview,
  listKnowledgeFeeds,
  listKnowledgePages,
  listReviewQueue,
  rotateKnowledgeFeed,
  setKnowledgeFeedDisabled,
  updateKnowledgePage,
  type KnowledgeFeed,
  type KnowledgePage,
  type ReviewProposal,
  type TrustTier,
} from "@platform/core";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states-kit";
import { showToast } from "@/components/ui/toast";
import { feedKeyVisible } from "@/lib/knowledge-portal";

const TRUST_TIERS: TrustTier[] = ["unverified", "machine-confirmed", "human-reviewed"];

export function KnowledgePortal() {
  const { t } = useTranslation();
  return (
    <div className="mt-6 space-y-8" data-testid="knowledge-portal">
      <p className="text-sm text-muted-foreground">{t("knowledge.portal.portalIntro")}</p>
      <ReviewQueue t={t} />
      <Corrections t={t} />
      <Feeds t={t} />
    </div>
  );
}

type T = ReturnType<typeof useTranslation>["t"];

function ReviewQueue({ t }: { t: T }) {
  const [proposals, setProposals] = useState<ReviewProposal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setProposals(await listReviewQueue());
    } catch (err) {
      setError((err as Error).message);
      setProposals(null);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (id: string, fn: () => Promise<void>, ok: string) => {
    setBusy(id);
    try {
      await fn();
      showToast({ severity: "success", title: ok });
      await load();
    } catch (err) {
      showToast({ severity: "error", title: `${t("knowledge.portal.reviewFailed")}: ${(err as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  // The spec says cooldown/hit signals must earn their place (5.4); the reason
  // string the server already composed is the honest summary — render it rather
  // than re-deriving rank reasons in the UI.
  const reasonText = (p: ReviewProposal) => p.reason || t("knowledge.portal.reviewReasonUnverified");

  return (
    <section data-testid="knowledge-review">
      <h2 className="mb-3 text-base font-semibold">{t("knowledge.portal.reviewTitle")}</h2>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : proposals === null ? (
        <SkeletonList rows={3} />
      ) : proposals.length === 0 ? (
        <EmptyState title={t("knowledge.portal.reviewEmpty")} />
      ) : (
        <ul className="space-y-2">
          {proposals.map((p) => (
            <li
              key={p.conceptId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card p-3"
              data-testid="knowledge-review-item"
              data-concept-id={p.conceptId}
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{p.title || p.conceptId}</div>
                <div className="text-xs text-muted-foreground">
                  <span data-testid="knowledge-review-trust">{p.trust}</span>
                  {" · "}
                  <span data-testid="knowledge-review-reason">{reasonText(p)}</span>
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy === p.conceptId}
                  data-testid="knowledge-review-accept"
                  onClick={() => void act(p.conceptId, () => acceptReview(p.conceptId), t("knowledge.portal.reviewAccepted"))}
                >
                  {t("knowledge.portal.reviewAccept")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy === p.conceptId}
                  data-testid="knowledge-review-ignore"
                  onClick={() => void act(p.conceptId, () => ignoreReview(p.conceptId), t("knowledge.portal.reviewIgnored"))}
                >
                  {t("knowledge.portal.reviewIgnore")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Corrections({ t }: { t: T }) {
  const [pages, setPages] = useState<KnowledgePage[]>([]);
  const [pick, setPick] = useState("");
  const [supersededBy, setSupersededBy] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void listKnowledgePages().then(setPages).catch(() => setPages([]));
  }, []);

  const current = useMemo(() => pages.find((p) => p.id === pick) ?? null, [pages, pick]);
  // Seed the replacement field from the page's current value so "clear" is an
  // explicit empty string, not a silent overwrite of an existing correction.
  useEffect(() => {
    setSupersededBy(current?.supersededBy ?? "");
  }, [current]);

  const save = async () => {
    if (!current) return;
    setBusy(true);
    try {
      await updateKnowledgePage(current.id, { superseded_by: supersededBy.trim() });
      showToast({ severity: "success", title: t("knowledge.portal.correctSaved") });
      const fresh = await listKnowledgePages();
      setPages(fresh);
    } catch (err) {
      showToast({ severity: "error", title: `${t("knowledge.portal.correctFailed")}: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-testid="knowledge-corrections">
      <h2 className="mb-3 text-base font-semibold">{t("knowledge.portal.correctTitle")}</h2>
      <Card>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="correction-page">{t("knowledge.portal.correctPick")}</Label>
            <Select
              id="correction-page"
              value={pick}
              onChange={(e) => setPick(e.target.value)}
              data-testid="knowledge-correct-pick"
            >
              <option value="">{t("knowledge.portal.correctPickPlaceholder")}</option>
              {pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title || p.id}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="correction-replacement">{t("knowledge.portal.correctSupersededBy")}</Label>
            <Input
              id="correction-replacement"
              value={supersededBy}
              onChange={(e) => setSupersededBy(e.target.value)}
              data-testid="knowledge-correct-superseded-by"
            />
            <p className="mt-1 text-xs text-muted-foreground">{t("knowledge.portal.correctSupersededByHint")}</p>
          </div>
        </div>
        <Button
          className="mt-4"
          size="sm"
          disabled={!current || busy}
          data-testid="knowledge-correct-save"
          onClick={() => void save()}
        >
          {t("knowledge.portal.correctSave")}
        </Button>
      </Card>
    </section>
  );
}

function Feeds({ t }: { t: T }) {
  const [feeds, setFeeds] = useState<KnowledgeFeed[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<{ id: string; key: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [minTrust, setMinTrust] = useState<TrustTier>("human-reviewed");

  const load = useCallback(async () => {
    setError(null);
    try {
      setFeeds(await listKnowledgeFeeds());
    } catch (err) {
      setError((err as Error).message);
      setFeeds(null);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    const trimmed = label.trim();
    if (!trimmed) return;
    setBusy("create");
    try {
      // The feed id is derived from the label plus a stamp: ids are never
      // reused, and a human label alone could collide.
      const id = `feed-${Date.now().toString(36)}`;
      const feed = await createKnowledgeFeed({ id, label: trimmed, slice: { min_trust: minTrust } });
      setNewKey({ id: feed.id, key: feed.key ?? "" });
      showToast({ severity: "success", title: t("knowledge.portal.feedsCreated") });
      setLabel("");
      setMinTrust("human-reviewed");
      setCreating(false);
      await load();
    } catch (err) {
      showToast({ severity: "error", title: `${t("knowledge.portal.feedsLoadFailed")}: ${(err as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const rotate = async (id: string) => {
    setBusy(id);
    try {
      const out = await rotateKnowledgeFeed(id);
      setNewKey({ id: out.newFeed.id, key: out.newFeed.key ?? "" });
      showToast({ severity: "success", title: t("knowledge.portal.feedsRotated") });
      await load();
    } catch (err) {
      showToast({ severity: "error", title: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (feed: KnowledgeFeed) => {
    setBusy(feed.id);
    try {
      await setKnowledgeFeedDisabled(feed.id, !feed.disabledAt);
      await load();
    } catch (err) {
      showToast({ severity: "error", title: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!pendingDelete) return;
    const id = pendingDelete;
    setBusy(id);
    try {
      await deleteKnowledgeFeed(id);
      showToast({ severity: "success", title: t("knowledge.portal.feedsDeleted") });
      setPendingDelete(null);
      await load();
    } catch (err) {
      showToast({ severity: "error", title: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section data-testid="knowledge-feeds">
      <h2 className="mb-3 text-base font-semibold">{t("knowledge.portal.feedsTitle")}</h2>

      <Card
        title={t("knowledge.portal.feedsCreate")}
        actions={
          <Button size="sm" variant="outline" data-testid="knowledge-feed-create-open" onClick={() => setCreating((v) => !v)}>
            {t("knowledge.portal.feedsCreate")}
          </Button>
        }
      >
        {creating && (
          <div className="grid gap-4 sm:grid-cols-2" data-testid="knowledge-feed-create-form">
            <div>
              <Label htmlFor="feed-label">{t("knowledge.portal.feedsLabel")}</Label>
              <Input
                id="feed-label"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("knowledge.portal.feedsLabelPlaceholder")}
                data-testid="knowledge-feed-label"
              />
            </div>
            <div>
              <Label htmlFor="feed-min-trust">{t("knowledge.portal.feedsMinTrust")}</Label>
              <Select
                id="feed-min-trust"
                value={minTrust}
                onChange={(e) => setMinTrust(e.target.value as TrustTier)}
                data-testid="knowledge-feed-min-trust"
              >
                {TRUST_TIERS.map((tier) => (
                  <option key={tier} value={tier}>{tier}</option>
                ))}
              </Select>
            </div>
            {/* Widening below the default is a warning, not a silent toggle. */}
            {minTrust !== "human-reviewed" && (
              <p className="text-xs text-warning sm:col-span-2" data-testid="knowledge-feed-widen-warning">
                {t("knowledge.portal.feedsWidenWarning")}
              </p>
            )}
            <div className="sm:col-span-2">
              <Button
                size="sm"
                disabled={!label.trim() || busy === "create"}
                data-testid="knowledge-feed-create-submit"
                onClick={() => void create()}
              >
                {t("knowledge.portal.feedsCreateSubmit")}
              </Button>
            </div>
          </div>
        )}

        {/* The key appears only here, and only once. */}
        {newKey && feedKeyVisible({ id: newKey.id }, newKey) && (
          <div className="mt-4 rounded-md border border-warning/40 bg-warning/10 p-3" data-testid="knowledge-feed-key">
            <p className="text-xs font-medium text-warning">{t("knowledge.portal.feedsKeyOnlyOnce")}</p>
            <code className="mt-2 block break-all rounded bg-muted px-2 py-1 font-mono text-xs" data-testid="knowledge-feed-key-value">
              {newKey.key}
            </code>
            <Button
              size="xs"
              variant="outline"
              className="mt-2"
              data-testid="knowledge-feed-key-copy"
              onClick={() => {
                void navigator.clipboard?.writeText(newKey.key);
              }}
            >
              {t("knowledge.portal.feedsCopyKey")}
            </Button>
          </div>
        )}
      </Card>

      <div className="mt-4">
        {error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : feeds === null ? (
          <SkeletonList rows={2} />
        ) : feeds.length === 0 ? (
          <EmptyState title={t("knowledge.portal.feedsEmpty")} />
        ) : (
          <ul className="space-y-2">
            {feeds.map((f) => (
              <li
                key={f.id}
                className="rounded-md border border-border bg-card p-3"
                data-testid="knowledge-feed-item"
                data-feed-id={f.id}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">
                      {f.label}
                      {f.disabledAt && (
                        <span className="ml-2 rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground" data-testid="knowledge-feed-disabled-badge">
                          {t("knowledge.portal.feedsDisabledBadge")}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t("knowledge.portal.feedsReads", { count: f.readCount })}
                      {" · "}
                      <span data-testid="knowledge-feed-slice-hash">{f.sliceHash.slice(0, 10)}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button size="xs" variant="outline" disabled={busy === f.id} data-testid="knowledge-feed-rotate" onClick={() => void rotate(f.id)}>
                      {t("knowledge.portal.feedsRotate")}
                    </Button>
                    <Button size="xs" variant="ghost" disabled={busy === f.id} data-testid="knowledge-feed-toggle" onClick={() => void toggle(f)}>
                      {f.disabledAt ? t("knowledge.portal.feedsEnable") : t("knowledge.portal.feedsDisable")}
                    </Button>
                    <Button size="xs" variant="ghost" disabled={busy === f.id} data-testid="knowledge-feed-delete" onClick={() => setPendingDelete(f.id)}>
                      {t("knowledge.portal.feedsDelete")}
                    </Button>
                  </div>
                </div>
                {/* Declared · Source · Effective — the spec's three-column view.
                    Source is the bundle owner; effective is the slice in force. */}
                <dl className="mt-2 grid grid-cols-3 gap-2 text-xs" data-testid="knowledge-feed-columns">
                  <div>
                    <dt className="text-muted-foreground">{t("knowledge.portal.feedsColDeclared")}</dt>
                    <dd className="font-mono">{String(f.slice.min_trust ?? "human-reviewed")}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("knowledge.portal.feedsColSource")}</dt>
                    <dd className="font-mono">{f.ownerScope}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("knowledge.portal.feedsColEffective")}</dt>
                    <dd className="font-mono">{f.disabledAt ? t("knowledge.portal.feedsDisabled") : String(f.slice.min_trust ?? "human-reviewed")}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => { if (!open) setPendingDelete(null); }}
        title={t("knowledge.portal.feedsDelete")}
        description={t("knowledge.portal.feedsConfirmDelete")}
        confirmLabel={t("knowledge.portal.feedsDelete")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onConfirm={() => void remove()}
      />
    </section>
  );
}
