// Cross-domain ability catalog — browse solutions by what they can do instead
// of by agent-pack bundles. Reads the same /domains.json payload as the domain
// pages and flattens every domain's authored `abilities[]`. Above the legacy
// projection it renders the versioned `/api/abilities` registry (immutable
// versions, contracts and append-only lineage).
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { catalogAbilities, filterCatalogAbilities, hydrateDomainAbilities, packHref, type DomainPayload } from "../../lib/domainsRender";
import { localizeAbilityDescription, localizeAbilityLabel, localizeDomainLabel, localizePackLabel } from "../../lib/localizedContent";
import { useAuthStore } from "../../hooks/useAuth";
import {
  abilityManifestList,
  getVersionedAbility,
  getVersionedAbilityChannelImpact,
  getVersionedAbilityDiff,
  clearVersionedAbilityRollout,
  getVersionedAbilityHealth,
  listVersionedAbilities,
  listVersionedAbilityChannelEvents,
  listVersionedAbilityGrants,
  listVersionedAbilityMounts,
  listVersionedAbilityRelations,
  listVersionedAbilityRollouts,
  refreshVersionedAbilityMounts,
  rollbackVersionedAbilityChannel,
  setVersionedAbilityChannel,
  setVersionedAbilityGrant,
  setVersionedAbilityRollout,
  setVersionLifecycle,
  shortAbilityDigest,
  type VersionedAbilityChannelEvent,
  type VersionedAbilityChannelImpact,
  type VersionedAbilityDetail,
  type VersionedAbilityDiff,
  type VersionedAbilityGrant,
  type VersionedAbilityHealth,
  type VersionedAbilityLifecycleStatus,
  type VersionedAbilityMount,
  type VersionedAbilityMountRefreshResult,
  type VersionedAbilityRelation,
  type VersionedAbilityReplacedBy,
  type VersionedAbilityRollout,
  type VersionedAbilitySummary,
} from "../../lib/abilities-client";

export function AbilityCatalogView({
  surface,
  backHref,
}: {
  surface: "app" | "facet";
  backHref: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const zh = locale.toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [audience, setAudience] = useState("all");
  const [domainFilter, setDomainFilter] = useState("all");
  const [query, setQuery] = useState("");

  const [registry, setRegistry] = useState<VersionedAbilitySummary[]>([]);
  const [registryLoading, setRegistryLoading] = useState(true);
  const [registryError, setRegistryError] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<VersionedAbilityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [relations, setRelations] = useState<VersionedAbilityRelation[]>([]);
  const [relationsLoading, setRelationsLoading] = useState(false);
  const [relationsError, setRelationsError] = useState(false);
  const [channelEvents, setChannelEvents] = useState<VersionedAbilityChannelEvent[]>([]);
  const [channelEventsError, setChannelEventsError] = useState(false);
  const [mounts, setMounts] = useState<VersionedAbilityMount[]>([]);
  const [mountsError, setMountsError] = useState(false);
  const [stableDraft, setStableDraft] = useState("");
  const [channelReason, setChannelReason] = useState("");
  const [channelBusy, setChannelBusy] = useState(false);
  const [channelActionError, setChannelActionError] = useState<string | null>(null);
  const [channelConfirmNeeded, setChannelConfirmNeeded] = useState<{ abilityId: string; channel: string; version: string } | null>(null);
  const [channelName, setChannelName] = useState("");
  const [channelVersion, setChannelVersion] = useState("");
  const [rollouts, setRollouts] = useState<VersionedAbilityRollout[]>([]);
  const [rolloutChannel, setRolloutChannel] = useState("stable");
  const [rolloutVersion, setRolloutVersion] = useState("");
  const [rolloutBaseline, setRolloutBaseline] = useState("");
  const [rolloutPercentage, setRolloutPercentage] = useState("10");
  const [rolloutBusy, setRolloutBusy] = useState(false);
  const [rolloutError, setRolloutError] = useState<string | null>(null);
  const [mountRefreshBusy, setMountRefreshBusy] = useState(false);
  const [mountRefreshSummary, setMountRefreshSummary] = useState<VersionedAbilityMountRefreshResult | null>(null);
  const [mountRefreshError, setMountRefreshError] = useState<string | null>(null);
  const [grants, setGrants] = useState<VersionedAbilityGrant[]>([]);
  const [grantsError, setGrantsError] = useState(false);
  const [grantScopeType, setGrantScopeType] = useState<"agent" | "pack">("agent");
  const [grantScopeId, setGrantScopeId] = useState("");
  const [grantPermissions, setGrantPermissions] = useState("");
  const [grantBusy, setGrantBusy] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [lifecycleStatusDraft, setLifecycleStatusDraft] = useState<"deprecated" | "archived" | "retired">("deprecated");
  const [lifecycleReplacedByDraft, setLifecycleReplacedByDraft] = useState("");
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const [diffFrom, setDiffFrom] = useState("");
  const [diffTo, setDiffTo] = useState("");
  const [diffData, setDiffData] = useState<VersionedAbilityDiff | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [impactData, setImpactData] = useState<{ impact: VersionedAbilityChannelImpact; diff: VersionedAbilityDiff | null } | null>(null);
  const [impactBusy, setImpactBusy] = useState(false);
  const [impactError, setImpactError] = useState<string | null>(null);
  const [healthData, setHealthData] = useState<VersionedAbilityHealth | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  const detailSeqRef = useRef(0);
  const healthSeqRef = useRef(0);
  const auth = useAuthStore();
  const canManage = Boolean(
    auth.authenticated
      && (auth.isAdmin || (auth.groups ?? []).some((g) => ["creators", "platform", "admin"].includes(String(g).toLowerCase()))),
  );

  useEffect(() => {
    let alive = true;
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (alive) setData(hydrateDomainAbilities(d as DomainPayload)); })
      .catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    setRegistryLoading(true);
    listVersionedAbilities()
      .then((abilities) => { if (alive) { setRegistry(abilities); setRegistryError(false); } })
      .catch(() => { if (alive) setRegistryError(true); })
      .finally(() => { if (alive) setRegistryLoading(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const id = expandedId;
    if (!id || !diffFrom || !diffTo || diffFrom === diffTo) {
      setDiffData(null);
      setDiffError(null);
      setDiffBusy(false);
      return;
    }
    let alive = true;
    setDiffBusy(true);
    setDiffError(null);
    setDiffData(null);
    getVersionedAbilityDiff(id, diffFrom, diffTo)
      .then((diff) => { if (alive) setDiffData(diff); })
      .catch((err) => { if (alive) setDiffError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (alive) setDiffBusy(false); });
    return () => { alive = false; };
  }, [expandedId, diffFrom, diffTo]);

  const loadAbilityDetail = async (id: string, version?: string) => {
    const seq = ++detailSeqRef.current;
    setDetailLoading(true);
    setDetailError(false);
    try {
      const next = await getVersionedAbility(id, version);
      if (seq === detailSeqRef.current) {
        setDetail(next);
        setStableDraft(next.stableVersion ?? next.version ?? "");
        setLifecycleReplacedByDraft("");
        setLifecycleReason("");
        setLifecycleError(null);
        const previousVersion = next.versions.find((entry) => entry.version !== next.version)?.version ?? "";
        setDiffTo(next.version ?? "");
        setDiffFrom(previousVersion);
        setImpactData(null);
        setImpactError(null);
      }
    } catch {
      if (seq === detailSeqRef.current) { setDetail(null); setDetailError(true); }
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false);
    }
  };

  const loadAbilityHealth = (id: string) => {
    const seq = ++healthSeqRef.current;
    setHealthLoading(true);
    setHealthError(null);
    getVersionedAbilityHealth(id)
      .then((next) => { if (seq === healthSeqRef.current) setHealthData(next); })
      .catch((err) => {
        if (seq === healthSeqRef.current) {
          setHealthData(null);
          setHealthError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => { if (seq === healthSeqRef.current) setHealthLoading(false); });
  };

  const loadAbilityRollouts = (id: string) => {
    setRolloutError(null);
    listVersionedAbilityRollouts(id)
      .then((rows) => setRollouts(rows))
      .catch((err) => setRolloutError(err instanceof Error ? err.message : String(err)));
  };

  const reloadRegistry = () => {
    listVersionedAbilities()
      .then((abilities) => { setRegistry(abilities); setRegistryError(false); })
      .catch(() => setRegistryError(true));
  };

  const reloadChannelEvents = (id: string) => {
    setChannelEventsError(false);
    listVersionedAbilityChannelEvents(id)
      .then((rows) => setChannelEvents(rows))
      .catch(() => setChannelEventsError(true));
  };

  const toggleAbility = (id: string) => {
    if (expandedId === id) {
      detailSeqRef.current += 1;
      healthSeqRef.current += 1;
      setExpandedId(null);
      setDetail(null);
      setDetailError(false);
      setDetailLoading(false);
      setRelations([]);
      setChannelEvents([]);
      setMounts([]);
      setMountRefreshSummary(null);
      setMountRefreshError(null);
      setGrants([]);
      setGrantsError(false);
      setGrantScopeId("");
      setGrantPermissions("");
      setGrantError(null);
      setChannelActionError(null);
      setChannelConfirmNeeded(null);
      setRollouts([]);
      setRolloutChannel("stable");
      setRolloutVersion("");
      setRolloutBaseline("");
      setRolloutPercentage("10");
      setRolloutError(null);
      setStableDraft("");
      setChannelReason("");
      setChannelName("");
      setChannelVersion("");
      setLifecycleReplacedByDraft("");
      setLifecycleReason("");
      setLifecycleStatusDraft("deprecated");
      setLifecycleError(null);
      setDiffFrom("");
      setDiffTo("");
      setDiffData(null);
      setDiffError(null);
      setDiffBusy(false);
      setImpactData(null);
      setImpactError(null);
      setImpactBusy(false);
      setHealthData(null);
      setHealthLoading(false);
      setHealthError(null);
      return;
    }
    setExpandedId(id);
    setDetail(null);
    setRelations([]);
    setRelationsError(false);
    setRelationsLoading(true);
    setChannelEvents([]);
    setChannelEventsError(false);
    setMounts([]);
    setMountsError(false);
    setMountRefreshSummary(null);
    setMountRefreshError(null);
    setGrants([]);
    setGrantsError(false);
    setGrantScopeId("");
    setGrantPermissions("");
    setGrantError(null);
    setChannelActionError(null);
    setChannelConfirmNeeded(null);
    setRollouts([]);
    setRolloutChannel("stable");
    setRolloutVersion("");
    setRolloutBaseline("");
    setRolloutPercentage("10");
    setRolloutError(null);
    setChannelReason("");
    setChannelName("");
    setChannelVersion("");
    setStableDraft("");
    setLifecycleReplacedByDraft("");
    setLifecycleReason("");
    setLifecycleStatusDraft("deprecated");
    setLifecycleError(null);
    setDiffFrom("");
    setDiffTo("");
    setDiffData(null);
    setDiffError(null);
    setDiffBusy(false);
    setImpactData(null);
    setImpactError(null);
    setImpactBusy(false);
    setHealthData(null);
    setHealthLoading(false);
    setHealthError(null);
    void loadAbilityDetail(id);
    loadAbilityHealth(id);
    loadAbilityRollouts(id);
    listVersionedAbilityGrants()
      .then((rows) => { setGrants(rows); setGrantsError(false); })
      .catch(() => setGrantsError(true));
    listVersionedAbilityRelations(id)
      .then((rows) => setRelations(rows))
      .catch(() => setRelationsError(true))
      .finally(() => setRelationsLoading(false));
    reloadChannelEvents(id);
    listVersionedAbilityMounts(id)
      .then((rows) => setMounts(rows))
      .catch(() => setMountsError(true));
  };

  const applyChannelMove = async (abilityId: string, channel: string, version: string, confirm: boolean) => {
    const targetChannel = channel.trim().toLowerCase();
    if (!targetChannel || !version || channelBusy) return;
    setChannelBusy(true);
    setChannelActionError(null);
    setChannelConfirmNeeded(null);
    try {
      const updated = await setVersionedAbilityChannel(abilityId, targetChannel, version, channelReason, { gate: true, confirm });
      setDetail(updated);
      setStableDraft(updated.stableVersion ?? updated.version ?? "");
      if (targetChannel === "stable") setChannelReason("");
      else {
        setChannelName("");
        setChannelVersion("");
      }
      setImpactData(null);
      setImpactError(null);
      reloadRegistry();
      reloadChannelEvents(abilityId);
      loadAbilityHealth(abilityId);
      loadAbilityRollouts(abilityId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setChannelActionError(message);
      if (!confirm && (message.toLowerCase().includes("confirm") || message.toLowerCase().includes("confirmation"))) {
        setChannelConfirmNeeded({ abilityId, channel: targetChannel, version });
      }
    } finally {
      setChannelBusy(false);
    }
  };

  const moveStableChannel = async (abilityId: string, version: string) => {
    if (!version || channelBusy) return;
    await applyChannelMove(abilityId, "stable", version, false);
  };

  const moveChannel = async (abilityId: string, channel: string, version: string) => {
    if (!version || channelBusy) return;
    await applyChannelMove(abilityId, channel, version, false);
  };

  const confirmChannelMove = async () => {
    if (!channelConfirmNeeded || channelBusy) return;
    await applyChannelMove(channelConfirmNeeded.abilityId, channelConfirmNeeded.channel, channelConfirmNeeded.version, true);
  };

  const rollbackStableChannel = async (abilityId: string) => {
    if (channelBusy) return;
    setChannelBusy(true);
    setChannelActionError(null);
    try {
      const updated = await rollbackVersionedAbilityChannel(abilityId, "stable", { reason: "ui rollback" });
      setDetail(updated);
      setStableDraft(updated.stableVersion ?? updated.version ?? "");
      setImpactData(null);
      setImpactError(null);
      reloadRegistry();
      reloadChannelEvents(abilityId);
      loadAbilityHealth(abilityId);
      loadAbilityRollouts(abilityId);
    } catch (err) {
      setChannelActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setChannelBusy(false);
    }
  };

  const applyRollout = async (abilityId: string) => {
    if (rolloutBusy) return;
    const percentage = Number(rolloutPercentage);
    if (!rolloutVersion || !Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
      setRolloutError(t("domainsPage.abilityCatalog.versioned.rolloutInvalid"));
      return;
    }
    setRolloutBusy(true);
    setRolloutError(null);
    try {
      await setVersionedAbilityRollout(
        abilityId,
        rolloutChannel.trim() || "stable",
        rolloutVersion,
        percentage,
        rolloutBaseline.trim() || undefined,
      );
      loadAbilityRollouts(abilityId);
    } catch (err) {
      setRolloutError(err instanceof Error ? err.message : String(err));
    } finally {
      setRolloutBusy(false);
    }
  };

  const clearRollout = async (abilityId: string) => {
    if (rolloutBusy) return;
    setRolloutBusy(true);
    setRolloutError(null);
    try {
      await clearVersionedAbilityRollout(abilityId, rolloutChannel.trim() || "stable");
      loadAbilityRollouts(abilityId);
    } catch (err) {
      setRolloutError(err instanceof Error ? err.message : String(err));
    } finally {
      setRolloutBusy(false);
    }
  };

  const previewImpact = async (abilityId: string, channel: string, version: string) => {
    const targetChannel = channel.trim().toLowerCase();
    if (!targetChannel || !version || impactBusy) return;
    setImpactBusy(true);
    setImpactError(null);
    try {
      const result = await getVersionedAbilityChannelImpact(abilityId, targetChannel, version);
      setImpactData(result);
    } catch (err) {
      setImpactData(null);
      setImpactError(err instanceof Error ? err.message : String(err));
    } finally {
      setImpactBusy(false);
    }
  };

  const refreshMounts = async (abilityId: string, dryRun: boolean) => {
    if (mountRefreshBusy) return;
    setMountRefreshBusy(true);
    setMountRefreshError(null);
    try {
      const summary = await refreshVersionedAbilityMounts({ abilityId, dryRun });
      setMountRefreshSummary(summary);
      if (!dryRun) {
        const rows = await listVersionedAbilityMounts(abilityId);
        setMounts(rows);
        loadAbilityHealth(abilityId);
      }
    } catch (err) {
      setMountRefreshError(err instanceof Error ? err.message : String(err));
    } finally {
      setMountRefreshBusy(false);
    }
  };

  const saveGrant = async () => {
    const scopeId = grantScopeId.trim();
    const permissions = grantPermissions.split(/[\n,]+/).map((item) => item.trim()).filter(Boolean);
    if (!scopeId || grantBusy) return;
    setGrantBusy(true);
    setGrantError(null);
    try {
      const saved = await setVersionedAbilityGrant({
        ...(grantScopeType === "agent" ? { agentId: scopeId } : { packId: scopeId }),
        permissions,
      });
      setGrants((prev) => {
        const rest = prev.filter((item) => !(item.scopeType === saved.scopeType && item.scopeId === saved.scopeId));
        return [...rest, saved].sort((a, b) => a.scopeType.localeCompare(b.scopeType) || a.scopeId.localeCompare(b.scopeId));
      });
      setGrantScopeId("");
      setGrantPermissions("");
    } catch (err) {
      setGrantError(err instanceof Error ? err.message : String(err));
    } finally {
      setGrantBusy(false);
    }
  };

  const applyVersionLifecycle = async (abilityId: string, version: string) => {
    if (!version || lifecycleBusy) return;
    setLifecycleBusy(true);
    setLifecycleError(null);
    try {
      const result = await setVersionLifecycle(abilityId, version, {
        status: lifecycleStatusDraft,
        replacedBy: lifecycleReplacedByDraft ? { abilityId, version: lifecycleReplacedByDraft } : null,
        reason: lifecycleReason,
      });
      if (result.ability) {
        setDetail(result.ability);
        setStableDraft(result.ability.stableVersion ?? result.ability.version ?? "");
      }
      setLifecycleReplacedByDraft("");
      setLifecycleReason("");
      reloadRegistry();
      loadAbilityHealth(abilityId);
      listVersionedAbilityRelations(abilityId)
        .then((rows) => setRelations(rows))
        .catch(() => setRelationsError(true));
    } catch (err) {
      setLifecycleError(err instanceof Error ? err.message : String(err));
    } finally {
      setLifecycleBusy(false);
    }
  };

  const formatDate = (value?: string | null) => {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleDateString(zh ? "zh-CN" : "en-US", { year: "numeric", month: "2-digit", day: "2-digit" });
  };

  const all = useMemo(() => catalogAbilities(data?.domains), [data]);
  const staticI18nById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof all[number]["i18n"]>>();
    for (const a of all) if (a.i18n) map.set(a.id, a.i18n);
    return map;
  }, [all]);
  const withStaticI18n = (ability: VersionedAbilitySummary): VersionedAbilitySummary => {
    if (ability.i18n && Object.keys(ability.i18n).length > 0) return ability;
    const fallback = staticI18nById.get(ability.id);
    return fallback ? { ...ability, i18n: fallback } : ability;
  };
  const filtered = useMemo(() => filterCatalogAbilities(all, { q: query, audience, domainId: domainFilter }), [all, query, audience, domainFilter]);
  const domainOptions = useMemo(() => {
    const seen = new Map<string, { id: string; label: string; count: number }>();
    for (const a of all) {
      const cur = seen.get(a.domainId);
      const label = localizeDomainLabel({ label: a.domainLabel, label_en: a.domainLabel_en, label_i18n: a.domainLabel_i18n }, locale) || a.domainId;
      if (cur) cur.count += 1;
      else seen.set(a.domainId, { id: a.domainId, label, count: 1 });
    }
    return Array.from(seen.values());
  }, [all, locale]);
  const domainHref = (id: string) =>
    surface === "facet" ? `#/domains/${encodeURIComponent(id)}` : `/domains/${encodeURIComponent(id)}`;
  const packLink = (packId?: string) =>
    packId ? packHref(packId, surface) : packHref("", surface);
  const active = (key: string) => (audience === key || (audience === "all" && key === "all") ? true : false);
  const chipCls = (on: boolean) =>
    `inline-flex min-h-7 items-center rounded-full border bg-transparent px-3 py-1 text-xs ${on ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`;
  const audienceLabel = (a?: string) =>
    a === "self-service"
      ? t("domainsPage.abilityCatalog.selfService")
      : t("domainsPage.abilityCatalog.professional");

  const relationLabel = (relation: string) => {
    switch (relation) {
      case "split": return t("domainsPage.abilityCatalog.versioned.relationSplit");
      case "merge": return t("domainsPage.abilityCatalog.versioned.relationMerge");
      case "rename": return t("domainsPage.abilityCatalog.versioned.relationRename");
      case "replace": return t("domainsPage.abilityCatalog.versioned.relationReplace");
      case "deprecate": return t("domainsPage.abilityCatalog.versioned.relationDeprecate");
      case "archive": return t("domainsPage.abilityCatalog.versioned.relationArchive");
      case "retire": return t("domainsPage.abilityCatalog.versioned.relationRetire");
      default: return relation;
    }
  };

  const lifecycleLabel = (status?: VersionedAbilityLifecycleStatus | string | null) => {
    switch (status) {
      case "deprecated": return t("domainsPage.abilityCatalog.versioned.lifecycleDeprecated");
      case "archived": return t("domainsPage.abilityCatalog.versioned.lifecycleArchived");
      case "retired": return t("domainsPage.abilityCatalog.versioned.lifecycleRetired");
      case "active": return t("domainsPage.abilityCatalog.versioned.lifecycleActive");
      default: return status ?? "";
    }
  };

  const replacedByLabel = (replacedBy?: VersionedAbilityReplacedBy | string | null) => {
    if (!replacedBy) return "";
    if (typeof replacedBy === "string") return replacedBy;
    return `${replacedBy.abilityId}@${replacedBy.version}`;
  };

  if (err) {
    return <p className="text-sm text-muted-foreground">{t("facetDomains.errorLoad")}</p>;
  }
  if (!data) {
    return <p className="text-sm text-muted-foreground">{t("domainsPage.detail.loading")}</p>;
  }

  const skillsCount = all.reduce((n, a) => n + (a.skills?.length ?? 0), 0);
  const toolkitsCount = all.reduce((n, a) => n + (a.toolkits?.length ?? 0), 0);
  const packsCount = new Set(all.map((a) => a.packId).filter(Boolean)).size;
  const domainsCount = new Set(all.map((a) => a.domainId)).size;

  const contractFieldLabels: Record<string, string> = {
    usage: t("domainsPage.abilityCatalog.versioned.contractUsage"),
    inputs: t("domainsPage.abilityCatalog.versioned.contractInputs"),
    input: t("domainsPage.abilityCatalog.versioned.contractInputs"),
    outputs: t("domainsPage.abilityCatalog.versioned.contractOutputs"),
    output: t("domainsPage.abilityCatalog.versioned.contractOutputs"),
    verifiers: t("domainsPage.abilityCatalog.versioned.contractVerifiers"),
    boundary: t("domainsPage.abilityCatalog.versioned.contractBoundary"),
  };
  const contractOrder = ["usage", "inputs", "input", "outputs", "output", "verifiers", "boundary"];
  const contractEntries = (() => {
    const contract = detail?.manifest?.contract;
    if (!contract || typeof contract !== "object" || Array.isArray(contract)) return [];
    return Object.entries(contract as Record<string, unknown>)
      .map(([key, value]) => ({ key, label: contractFieldLabels[key] ?? key, values: abilityManifestList(value) }))
      .filter((entry) => entry.values.length > 0)
      .sort((a, b) => {
        const ai = contractOrder.indexOf(a.key);
        const bi = contractOrder.indexOf(b.key);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.key.localeCompare(b.key);
      });
  })();
  const manifestSkills = abilityManifestList(detail?.manifest?.skills);
  const manifestMcp = abilityManifestList(
    detail?.manifest?.mcpServers ?? (detail?.manifest as { mcp_servers?: unknown } | null)?.mcp_servers,
  );
  const manifestPermissions = abilityManifestList(detail?.manifest?.permissions);
  const formatDiffValue = (value: unknown) => {
    if (value === null || value === undefined) return "—";
    if (typeof value === "string") return value.length > 90 ? `${value.slice(0, 90)}…` : value;
    try {
      const text = JSON.stringify(value);
      return text.length > 110 ? `${text.slice(0, 110)}…` : text;
    } catch {
      return String(value);
    }
  };

  return (
    <div className="space-y-8" data-testid="ability-catalog">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <a href={backHref} className="text-xs text-muted-foreground no-underline hover:text-foreground">
          ← {t("domainsPage.abilityCatalog.back")}
        </a>
        <a
          href={surface === "facet" ? "#/abilities/board" : "/abilities/board"}
          className="text-xs text-primary no-underline hover:underline"
          data-testid="ability-catalog-board-link"
        >
          {zh ? "能力建设看板 →" : "Ability portfolio board →"}
        </a>
      </div>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t("domainsPage.abilityCatalog.title")}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.subtitle")}</p>
      </header>


      <section className="space-y-3" data-testid="versioned-ability-registry">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">{t("domainsPage.abilityCatalog.versioned.title")}</h2>
            <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.subtitle")}</p>
          </div>
          {!registryLoading && !registryError ? (
            <span className="text-xs text-muted-foreground" data-testid="versioned-ability-count">
              {t("domainsPage.abilityCatalog.versioned.count", { count: registry.length })}
            </span>
          ) : null}
        </div>

        {registryError ? (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="versioned-ability-error">
            {t("domainsPage.abilityCatalog.versioned.error")}
          </p>
        ) : registryLoading ? (
          <p className="text-sm text-muted-foreground">{t("domainsPage.detail.loading")}</p>
        ) : registry.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground" data-testid="versioned-ability-empty">
            {t("domainsPage.abilityCatalog.versioned.empty")}
          </p>
        ) : (
          <ul className="space-y-3" data-testid="versioned-ability-list">
            {registry.map((ability) => {
              const expanded = expandedId === ability.id;
              const displayAbility = withStaticI18n(ability);
              return (
                <li
                  key={ability.id}
                  className="rounded-lg border border-border"
                  data-testid="versioned-ability-item"
                  data-ability-id={ability.id}
                >
                  <div className="flex flex-wrap items-start gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">{localizeAbilityLabel(displayAbility, locale)}</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{ability.id}</code>
                        {ability.domain ? (
                          <span className="rounded border border-border px-1.5 py-0.5 text-[0.68rem] text-muted-foreground">{ability.domain}</span>
                        ) : null}
                        {ability.deprecated ? (
                          <span className="rounded border border-destructive/40 px-1.5 py-0.5 text-[0.68rem] text-destructive">
                            {t("domainsPage.abilityCatalog.versioned.deprecated")}
                          </span>
                        ) : null}
                      </div>
                      {localizeAbilityDescription(displayAbility, locale) ? (
                        <p className="mt-1 text-[0.86rem] leading-6 text-muted-foreground">{localizeAbilityDescription(displayAbility, locale)}</p>
                      ) : null}
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[0.68rem] text-muted-foreground">
                        <span>
                          {t("domainsPage.abilityCatalog.versioned.stable")}{" "}
                          {ability.stableVersion ? `v${ability.stableVersion}` : "—"}
                        </span>
                        <span>
                          {t("domainsPage.abilityCatalog.versioned.latest")} v{ability.latestVersion}
                        </span>
                        <span title={ability.digest}>
                          {t("domainsPage.abilityCatalog.versioned.digest")} {shortAbilityDigest(ability.digest)}
                        </span>
                        <span>
                          {t("domainsPage.abilityCatalog.versioned.updated")} {formatDate(ability.updatedAt)}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleAbility(ability.id)}
                      aria-expanded={expanded}
                      className="shrink-0 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      data-testid={`versioned-ability-expand-${ability.id}`}
                    >
                      {expanded
                        ? t("domainsPage.abilityCatalog.versioned.collapse")
                        : t("domainsPage.abilityCatalog.versioned.inspect")}
                    </button>
                  </div>

                  {expanded ? (
                    <div className="space-y-4 border-t border-border bg-muted/20 p-4" data-testid={`versioned-ability-detail-${ability.id}`}>
                      {detailError ? (
                        <p className="text-sm text-destructive">{t("domainsPage.abilityCatalog.versioned.detailError")}</p>
                      ) : detailLoading && !detail ? (
                        <p className="text-sm text-muted-foreground">{t("domainsPage.detail.loading")}</p>
                      ) : detail ? (
                        <>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-medium text-foreground">{t("domainsPage.abilityCatalog.versioned.versions")}</span>
                            {detail.versions.map((entry) => (
                              <span key={entry.version} className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void loadAbilityDetail(ability.id, entry.version)}
                                  aria-pressed={detail.version === entry.version}
                                  className={`inline-flex min-h-7 items-center rounded border px-1.5 py-1 font-mono text-[0.68rem] transition-colors ${
                                    detail.version === entry.version
                                      ? "border-primary/50 bg-primary/10 text-foreground"
                                      : "border-border text-muted-foreground hover:text-foreground"
                                  }`}
                                  title={entry.digest}
                                  data-testid={`versioned-ability-version-${ability.id}-${entry.version}`}
                                >
                                  v{entry.version}
                                </button>
                                {entry.lifecycle && entry.lifecycle !== "active" ? (
                                  <span
                                    className="rounded border border-destructive/40 px-1 py-0.5 text-[0.62rem] text-destructive"
                                    data-testid={`versioned-ability-lifecycle-badge-${ability.id}-${entry.version}`}
                                  >
                                    {lifecycleLabel(entry.lifecycle)}
                                  </span>
                                ) : null}
                              </span>
                            ))}
                            {detailLoading ? <span className="text-muted-foreground">…</span> : null}
                            <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground" title={detail.digest}>
                              {t("domainsPage.abilityCatalog.versioned.digest")} {shortAbilityDigest(detail.digest, 16)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.7rem] text-muted-foreground">
                            <span>
                              {t("domainsPage.abilityCatalog.versioned.publishedAt")} {formatDate(detail.publishedAt)}
                            </span>
                            {detail.publishedBy ? (
                              <span>
                                {t("domainsPage.abilityCatalog.versioned.publishedBy")} {detail.publishedBy}
                              </span>
                            ) : null}
                            {detail.lifecycle ? (
                              <span
                                className={detail.lifecycle === "active" ? "rounded bg-background px-1.5 py-0.5" : "rounded border border-destructive/40 px-1.5 py-0.5 text-destructive"}
                                data-testid={`versioned-ability-current-lifecycle-${ability.id}`}
                              >
                                {lifecycleLabel(detail.lifecycle)}
                              </span>
                            ) : null}
                            {detail.replacedBy ? (
                              <span className="font-mono" data-testid={`versioned-ability-replaced-by-${ability.id}`}>
                                {t("domainsPage.abilityCatalog.versioned.lifecycleReplacedBy")} {replacedByLabel(detail.replacedBy)}
                              </span>
                            ) : null}
                            {Object.entries(detail.channels ?? {}).map(([channel, version]) => (
                              <span key={channel} className="rounded bg-background px-1.5 py-0.5 font-mono">
                                {channel} → v{version}
                              </span>
                            ))}
                          </div>

                          <div className="space-y-2 rounded-md border border-border bg-background p-2.5 text-xs" data-testid={`versioned-ability-diff-${ability.id}`}>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.diffTitle")}
                              </span>
                              <select
                                value={diffFrom}
                                onChange={(e) => { setDiffFrom(e.target.value); setDiffData(null); }}
                                className="h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                                aria-label={t("domainsPage.abilityCatalog.versioned.diffFrom")}
                                data-testid={`versioned-ability-diff-from-${ability.id}`}
                              >
                                <option value="">{t("domainsPage.abilityCatalog.versioned.diffFrom")}</option>
                                {detail.versions.map((entry) => (
                                  <option key={entry.version} value={entry.version}>v{entry.version}</option>
                                ))}
                              </select>
                              <span className="text-muted-foreground">→</span>
                              <select
                                value={diffTo}
                                onChange={(e) => { setDiffTo(e.target.value); setDiffData(null); }}
                                className="h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                                aria-label={t("domainsPage.abilityCatalog.versioned.diffTo")}
                                data-testid={`versioned-ability-diff-to-${ability.id}`}
                              >
                                <option value="">{t("domainsPage.abilityCatalog.versioned.diffTo")}</option>
                                {detail.versions.map((entry) => (
                                  <option key={entry.version} value={entry.version}>v{entry.version}</option>
                                ))}
                              </select>
                              {diffBusy ? <span className="text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.diffLoading")}</span> : null}
                              {diffError ? <span className="text-destructive" data-testid="versioned-ability-diff-error">{diffError}</span> : null}
                            </div>
                            {!diffBusy && !diffError && diffData && diffData.fromVersion === diffFrom && diffData.toVersion === diffTo ? (
                              <div className="space-y-1.5 text-[0.74rem]" data-testid={`versioned-ability-diff-body-${ability.id}`}>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono">
                                    {t("domainsPage.abilityCatalog.versioned.diffBump")}: {diffData.bump}
                                  </span>
                                  {diffData.breaking.declared ? (
                                    <span className="rounded border border-destructive/40 px-1.5 py-0.5 text-destructive">
                                      {t("domainsPage.abilityCatalog.versioned.diffBreakingDeclared")}
                                    </span>
                                  ) : null}
                                  {diffData.breaking.notes ? (
                                    <span className="text-muted-foreground">{diffData.breaking.notes}</span>
                                  ) : null}
                                  {!diffData.changed && diffData.metadata.changedFields.length === 0 ? (
                                    <span className="text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.diffEmpty")}</span>
                                  ) : null}
                                </div>
                                {diffData.contract.fields.length > 0 ? (
                                  <div>
                                    <span className="font-medium text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.diffContract")}: </span>
                                    <span className="text-foreground">
                                      {diffData.contract.fields
                                        .map((field) => `${contractFieldLabels[field.field] ?? field.field}: ${formatDiffValue(field.from)} → ${formatDiffValue(field.to)}`)
                                        .join(" · ")}
                                    </span>
                                  </div>
                                ) : null}
                                {diffData.skills.added.length + diffData.skills.removed.length + diffData.skills.changed.length > 0 ? (
                                  <div>
                                    <span className="font-medium text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.diffSkills")}: </span>
                                    <span className="text-foreground">
                                      {[
                                        diffData.skills.added.length ? `${t("domainsPage.abilityCatalog.versioned.diffAdded")} ${diffData.skills.added.join(", ")}` : "",
                                        diffData.skills.removed.length ? `${t("domainsPage.abilityCatalog.versioned.diffRemoved")} ${diffData.skills.removed.join(", ")}` : "",
                                        diffData.skills.changed.length ? `${t("domainsPage.abilityCatalog.versioned.diffChanged")} ${diffData.skills.changed.join(", ")}` : "",
                                      ].filter(Boolean).join(" · ")}
                                    </span>
                                  </div>
                                ) : null}
                                {diffData.mcpServers.added.length + diffData.mcpServers.removed.length + diffData.mcpServers.changed.length > 0 ? (
                                  <div>
                                    <span className="font-medium text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.diffMcp")}: </span>
                                    <span className="text-foreground">
                                      {[
                                        diffData.mcpServers.added.length ? `${t("domainsPage.abilityCatalog.versioned.diffAdded")} ${diffData.mcpServers.added.map((item) => item.registryName).join(", ")}` : "",
                                        diffData.mcpServers.removed.length ? `${t("domainsPage.abilityCatalog.versioned.diffRemoved")} ${diffData.mcpServers.removed.map((item) => item.registryName).join(", ")}` : "",
                                        diffData.mcpServers.changed.length ? `${t("domainsPage.abilityCatalog.versioned.diffChanged")} ${diffData.mcpServers.changed.map((item) => item.registryName).join(", ")}` : "",
                                      ].filter(Boolean).join(" · ")}
                                    </span>
                                  </div>
                                ) : null}
                                {diffData.permissions.added.length + diffData.permissions.removed.length > 0 ? (
                                  <div>
                                    <span className="font-medium text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.diffPermissions")}: </span>
                                    <span className="text-foreground">
                                      {[
                                        diffData.permissions.added.length ? `${t("domainsPage.abilityCatalog.versioned.diffAdded")} ${diffData.permissions.added.join(", ")}` : "",
                                        diffData.permissions.removed.length ? `${t("domainsPage.abilityCatalog.versioned.diffRemoved")} ${diffData.permissions.removed.join(", ")}` : "",
                                      ].filter(Boolean).join(" · ")}
                                    </span>
                                  </div>
                                ) : null}
                                {diffData.metadata.changedFields.length > 0 ? (
                                  <div>
                                    <span className="font-medium text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.diffMetadata")}: </span>
                                    <span className="text-foreground">{diffData.metadata.changedFields.join(", ")}</span>
                                  </div>
                                ) : null}
                                {diffData.warnings.length > 0 ? (
                                  <div className="text-muted-foreground" data-testid={`versioned-ability-diff-warnings-${ability.id}`}>
                                    <span className="font-medium">{t("domainsPage.abilityCatalog.versioned.diffWarnings")}: </span>
                                    {diffData.warnings.map((warning) => warning.message).join(" · ")}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>

                          <div className="space-y-2 rounded-md border border-border bg-background p-2.5 text-xs" data-testid={`versioned-ability-health-${ability.id}`}>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="font-medium text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.healthTitle")}
                              </span>
                              {healthData ? (
                                <span className="text-[0.68rem] text-muted-foreground">
                                  {t("domainsPage.abilityCatalog.versioned.healthHint", { days: healthData.windowDays })}
                                </span>
                              ) : null}
                              {healthLoading ? (
                                <span className="text-[0.68rem] text-muted-foreground">
                                  {t("domainsPage.abilityCatalog.versioned.healthLoading")}
                                </span>
                              ) : null}
                            </div>
                            {healthError ? (
                              <p className="text-xs text-destructive" data-testid="versioned-ability-health-error">
                                {t("domainsPage.abilityCatalog.versioned.healthError")}: {healthError}
                              </p>
                            ) : healthData ? (
                              <>
                                <div className="flex flex-wrap items-center gap-1.5 text-[0.72rem]" data-testid={`versioned-ability-health-summary-${ability.id}`}>
                                  <span className="rounded bg-muted px-1.5 py-0.5">
                                    {t("domainsPage.abilityCatalog.versioned.healthMounts")}: {healthData.mounts.total}
                                  </span>
                                  <span className="rounded bg-muted px-1.5 py-0.5">
                                    {t("domainsPage.abilityCatalog.versioned.healthExecutions")}: {healthData.executions.total}
                                  </span>
                                  <span className="rounded bg-muted px-1.5 py-0.5">
                                    {t("domainsPage.abilityCatalog.versioned.healthContract")}:{" "}
                                    {healthData.contract.events > 0
                                      ? `${healthData.contract.ok}/${healthData.contract.events} (${Math.round((healthData.contract.okRate ?? 0) * 1000) / 10}%)`
                                      : "—"}
                                  </span>
                                </div>
                                {healthData.mounts.stale > 0 || healthData.contract.blocked > 0 ? (
                                  <p
                                    className="text-[0.72rem] text-warning"
                                    data-testid={`versioned-ability-health-warnings-${ability.id}`}
                                  >
                                    {[
                                      healthData.mounts.stale > 0
                                        ? t("domainsPage.abilityCatalog.versioned.healthStaleWarn", { count: healthData.mounts.stale })
                                        : "",
                                      healthData.contract.blocked > 0
                                        ? t("domainsPage.abilityCatalog.versioned.healthBlockedWarn", { count: healthData.contract.blocked })
                                        : "",
                                    ].filter(Boolean).join(" · ")}
                                  </p>
                                ) : null}
                                <ul className="space-y-1">
                                  {healthData.versions.map((entry) => (
                                    <li
                                      key={entry.version}
                                      className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[0.72rem]"
                                      data-testid={`versioned-ability-health-version-${ability.id}`}
                                      data-version={entry.version}
                                    >
                                      <code className="font-mono text-foreground">v{entry.version}</code>
                                      {entry.lifecycle && entry.lifecycle !== "active" ? (
                                        <span className="rounded border border-destructive/40 px-1.5 py-0.5 text-[0.65rem] text-destructive">
                                          {lifecycleLabel(entry.lifecycle)}
                                        </span>
                                      ) : null}
                                      {(entry.channels ?? []).map((channel) => (
                                        <span key={channel} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.65rem] text-muted-foreground">
                                          {channel}
                                        </span>
                                      ))}
                                      <span className="text-muted-foreground">
                                        {t("domainsPage.abilityCatalog.versioned.healthMounts")} {entry.mounts.total}
                                        {" ("}{t("domainsPage.abilityCatalog.versioned.mountResident")} {entry.mounts.resident}
                                        {" / "}{t("domainsPage.abilityCatalog.versioned.mountSpawn")} {entry.mounts.spawn}{")"}
                                      </span>
                                      <span className="text-muted-foreground">
                                        {t("domainsPage.abilityCatalog.versioned.healthExecutions")} {entry.executions.total}
                                        {" · "}{t("domainsPage.abilityCatalog.versioned.healthWindow")} {entry.executions.window}
                                      </span>
                                      <span className="text-muted-foreground">
                                        {t("domainsPage.abilityCatalog.versioned.healthContract")}{" "}
                                        {entry.contract && entry.contract.events > 0 ? `${entry.contract.ok}/${entry.contract.events}` : "—"}
                                      </span>
                                      {entry.outcomes && entry.outcomes.withOutcome > 0 ? (
                                        <span className="text-muted-foreground" data-testid={`versioned-ability-outcomes-${ability.id}-${entry.version}`}>
                                          {t("domainsPage.abilityCatalog.versioned.healthOutcomes")}{" "}
                                          {entry.outcomes.successRate != null ? `${Math.round(entry.outcomes.successRate * 1000) / 10}%` : "—"}
                                          {" · "}{entry.outcomes.withOutcome}/{entry.outcomes.total}
                                          {entry.outcomes.tokens.avg != null ? ` · ${t("domainsPage.abilityCatalog.versioned.outcomeTokens")} ${entry.outcomes.tokens.avg}` : ""}
                                          {entry.outcomes.costUsd.avg != null ? ` · ${t("domainsPage.abilityCatalog.versioned.outcomeCost")} ${entry.outcomes.costUsd.avg}` : ""}
                                        </span>
                                      ) : null}
                                      <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground">
                                        {t("domainsPage.abilityCatalog.versioned.healthLastActive")} {formatDate(entry.executions.lastAt)}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                                {healthData.contract.events > 0 ? (
                                  <div className="text-[0.68rem] text-muted-foreground" data-testid={`versioned-ability-health-contract-${ability.id}`}>
                                    {t("domainsPage.abilityCatalog.versioned.healthContractSummary", {
                                      ok: healthData.contract.ok,
                                      events: healthData.contract.events,
                                      days: healthData.windowDays,
                                      window: healthData.contract.window,
                                    })}
                                    {Object.keys(healthData.contract.byCode ?? {}).length > 0
                                      ? ` · ${t("domainsPage.abilityCatalog.versioned.healthViolations")}: ${Object.entries(healthData.contract.byCode).map(([code, count]) => `${code}×${count}`).join(" · ")}`
                                      : ""}
                                  </div>
                                ) : null}
                                {healthData.contract.unattributed > 0 ? (
                                  <div
                                    className="text-[0.68rem] text-muted-foreground"
                                    data-testid={`versioned-ability-health-unattributed-${ability.id}`}
                                  >
                                    {t("domainsPage.abilityCatalog.versioned.healthUnattributed", { count: healthData.contract.unattributed })}
                                  </div>
                                ) : null}
                              </>
                            ) : null}
                          </div>

                          {canManage ? (
                            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-background p-2.5 text-xs" data-testid={`versioned-ability-channel-manager-${ability.id}`}>
                              <span className="font-medium text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.channelManage")}
                              </span>
                              <select
                                value={stableDraft}
                                onChange={(e) => { setStableDraft(e.target.value); setImpactData(null); setImpactError(null); }}
                                className="h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                                aria-label={t("domainsPage.abilityCatalog.versioned.channelManage")}
                                data-testid={`versioned-ability-stable-select-${ability.id}`}
                              >
                                {detail.versions
                                  .filter((entry) => !entry.version.includes("-"))
                                  .map((entry) => (
                                    <option key={entry.version} value={entry.version}>v{entry.version}</option>
                                  ))}
                              </select>
                              <input
                                value={channelReason}
                                onChange={(e) => setChannelReason(e.target.value)}
                                placeholder={t("domainsPage.abilityCatalog.versioned.channelReasonPlaceholder")}
                                className="h-7 min-w-40 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground"
                                data-testid={`versioned-ability-channel-reason-${ability.id}`}
                              />
                              <button
                                type="button"
                                disabled={channelBusy || impactBusy || !stableDraft || stableDraft === detail.stableVersion}
                                onClick={() => void previewImpact(ability.id, "stable", stableDraft)}
                                className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                data-testid={`versioned-ability-preview-stable-${ability.id}`}
                              >
                                {t("domainsPage.abilityCatalog.versioned.impactPreviewAction")}
                              </button>
                              <button
                                type="button"
                                disabled={channelBusy || !stableDraft || stableDraft === detail.stableVersion}
                                onClick={() => void moveStableChannel(ability.id, stableDraft)}
                                className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                data-testid={`versioned-ability-move-stable-${ability.id}`}
                              >
                                {t("domainsPage.abilityCatalog.versioned.channelManageAction")}
                              </button>
                              <button
                                type="button"
                                disabled={channelBusy || !detail.stableVersion}
                                onClick={() => void rollbackStableChannel(ability.id)}
                                className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                data-testid={`versioned-ability-rollback-stable-${ability.id}`}
                              >
                                {t("domainsPage.abilityCatalog.versioned.rollbackAction")}
                              </button>
                              {channelActionError ? (
                                <span className="w-full text-destructive" data-testid="versioned-ability-channel-error">{channelActionError}</span>
                              ) : null}
                              {channelConfirmNeeded && channelConfirmNeeded.abilityId === ability.id ? (
                                <div className="flex w-full flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 p-2" data-testid={`versioned-ability-confirm-promotion-${ability.id}`}>
                                  <span className="text-warning">{t("domainsPage.abilityCatalog.versioned.confirmPromotionHint")}</span>
                                  <button
                                    type="button"
                                    disabled={channelBusy}
                                    onClick={() => void confirmChannelMove()}
                                    className="h-7 rounded-md border border-warning/50 px-2.5 text-xs text-foreground transition-colors hover:bg-warning/10 disabled:cursor-not-allowed disabled:opacity-50"
                                    data-testid={`versioned-ability-confirm-promotion-action-${ability.id}`}
                                  >
                                    {t("domainsPage.abilityCatalog.versioned.confirmPromotion")}
                                  </button>
                                </div>
                              ) : null}
                              <div className="flex w-full flex-wrap items-center gap-2 border-t border-border pt-2" data-testid={`versioned-ability-custom-channel-${ability.id}`}>
                                <input
                                  value={channelName}
                                  onChange={(e) => { setChannelName(e.target.value); setImpactData(null); setImpactError(null); }}
                                  placeholder={t("domainsPage.abilityCatalog.versioned.channelNamePlaceholder")}
                                  className="h-7 w-32 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground"
                                  data-testid={`versioned-ability-channel-name-${ability.id}`}
                                />
                                <select
                                  value={channelVersion}
                                  onChange={(e) => { setChannelVersion(e.target.value); setImpactData(null); setImpactError(null); }}
                                  className="h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                                  aria-label={t("domainsPage.abilityCatalog.versioned.channelVersion")}
                                  data-testid={`versioned-ability-channel-version-${ability.id}`}
                                >
                                  <option value="">v…</option>
                                  {detail.versions
                                    .filter((entry) => !entry.version.includes("-"))
                                    .map((entry) => (
                                      <option key={entry.version} value={entry.version}>v{entry.version}</option>
                                    ))}
                                </select>
                                <button
                                  type="button"
                                  disabled={channelBusy || impactBusy || !channelName.trim() || !channelVersion}
                                  onClick={() => void previewImpact(ability.id, channelName, channelVersion)}
                                  className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                  data-testid={`versioned-ability-preview-channel-${ability.id}`}
                                >
                                  {t("domainsPage.abilityCatalog.versioned.impactPreviewAction")}
                                </button>
                                <button
                                  type="button"
                                  disabled={channelBusy || !channelName.trim() || !channelVersion}
                                  onClick={() => void moveChannel(ability.id, channelName, channelVersion)}
                                  className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                  data-testid={`versioned-ability-move-channel-${ability.id}`}
                                >
                                  {t("domainsPage.abilityCatalog.versioned.channelMoveAction")}
                                </button>
                              </div>
                              <div className="flex w-full flex-wrap items-center gap-2 border-t border-border pt-2" data-testid={`versioned-ability-rollout-manager-${ability.id}`}>
                                <span className="font-medium text-foreground">{t("domainsPage.abilityCatalog.versioned.rolloutTitle")}</span>
                                <input
                                  value={rolloutChannel}
                                  onChange={(e) => setRolloutChannel(e.target.value)}
                                  placeholder="stable"
                                  aria-label={t("domainsPage.abilityCatalog.versioned.rolloutChannel")}
                                  className="h-7 w-24 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                                />
                                <select
                                  value={rolloutVersion}
                                  onChange={(e) => setRolloutVersion(e.target.value)}
                                  aria-label={t("domainsPage.abilityCatalog.versioned.rolloutVersion")}
                                  className="h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                                >
                                  <option value="">v…</option>
                                  {detail.versions
                                    .filter((entry) => !entry.version.includes("-"))
                                    .map((entry) => (
                                      <option key={entry.version} value={entry.version}>v{entry.version}</option>
                                    ))}
                                </select>
                                <select
                                  value={rolloutBaseline}
                                  onChange={(e) => setRolloutBaseline(e.target.value)}
                                  aria-label={t("domainsPage.abilityCatalog.versioned.rolloutBaseline")}
                                  className="h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                                >
                                  <option value="">{t("domainsPage.abilityCatalog.versioned.rolloutBaseline")}…</option>
                                  {detail.versions
                                    .filter((entry) => !entry.version.includes("-"))
                                    .map((entry) => (
                                      <option key={entry.version} value={entry.version}>v{entry.version}</option>
                                    ))}
                                </select>
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  value={rolloutPercentage}
                                  onChange={(e) => setRolloutPercentage(e.target.value)}
                                  aria-label={t("domainsPage.abilityCatalog.versioned.rolloutPercentage")}
                                  className="h-7 w-16 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                                />
                                <button
                                  type="button"
                                  disabled={rolloutBusy || !rolloutVersion}
                                  onClick={() => void applyRollout(ability.id)}
                                  className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {t("domainsPage.abilityCatalog.versioned.rolloutSet")}
                                </button>
                                <button
                                  type="button"
                                  disabled={rolloutBusy}
                                  onClick={() => void clearRollout(ability.id)}
                                  className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {t("domainsPage.abilityCatalog.versioned.rolloutClear")}
                                </button>
                                {rolloutError ? <span className="w-full text-destructive">{rolloutError}</span> : null}
                                <div className="w-full space-y-0.5 text-[0.7rem] text-muted-foreground">
                                  {rollouts.length > 0 ? rollouts.map((rollout) => (
                                    <div key={`${rollout.channel}-${rollout.version}`} className="font-mono">
                                      {rollout.channel}: {rollout.percentage}% → v{rollout.version}（{rollout.baselineVersion}）
                                    </div>
                                  )) : <span>{t("domainsPage.abilityCatalog.versioned.rolloutEmpty")}</span>}
                                </div>
                              </div>
                            </div>
                          ) : null}

                          {impactError ? (
                            <p className="text-xs text-destructive" data-testid="versioned-ability-impact-error">{impactError}</p>
                          ) : null}
                          {impactData && impactData.impact.abilityId === ability.id ? (
                            <div className="space-y-1.5 rounded-md border border-border bg-background p-2.5 text-xs" data-testid={`versioned-ability-impact-${ability.id}`}>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-foreground">{t("domainsPage.abilityCatalog.versioned.impactTitle")}</span>
                                <span className="rounded bg-muted px-1.5 py-0.5 font-mono">
                                  {impactData.impact.channel} → v{impactData.impact.toVersion}
                                </span>
                                <span className="font-mono text-muted-foreground">
                                  {impactData.impact.fromVersion ? `v${impactData.impact.fromVersion}` : "—"} → v{impactData.impact.toVersion}
                                </span>
                              </div>
                              <div className="text-[0.74rem] text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.impactSummary")}: {impactData.impact.mounts.totalConsumers}
                                {" · "}{t("domainsPage.abilityCatalog.versioned.impactAffected")} {impactData.impact.mounts.affectedCount}
                                {" · "}{t("domainsPage.abilityCatalog.versioned.impactUnchanged")} {impactData.impact.mounts.unchangedCount}
                                {" · "}{t("domainsPage.abilityCatalog.versioned.impactBlocked")} {impactData.impact.mounts.blockedCount}
                              </div>
                              {impactData.impact.mounts.totalConsumers === 0 ? (
                                <p className="text-[0.74rem] text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.impactNoConsumers")}</p>
                              ) : null}
                              {impactData.impact.mounts.blockedCount > 0 ? (
                                <p className="text-[0.74rem] text-destructive">{t("domainsPage.abilityCatalog.versioned.impactBlockedWarn")}</p>
                              ) : null}
                              {impactData.impact.mounts.affected.length > 0 ? (
                                <div className="space-y-0.5 text-[0.72rem]">
                                  <div className="font-medium text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.impactAffectedMounts")}</div>
                                  {impactData.impact.mounts.affected.map((entry) => (
                                    <div key={entry.mountId} className="font-mono text-foreground">
                                      {entry.mountId}{entry.agentId ? ` · ${entry.agentId}` : ""} · {entry.mode} · v{entry.before.version ?? "—"} → v{entry.after?.version ?? "—"}
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                              {impactData.impact.mounts.blocked.length > 0 ? (
                                <div className="space-y-0.5 text-[0.72rem]">
                                  <div className="font-medium text-destructive">{t("domainsPage.abilityCatalog.versioned.impactBlockedMounts")}</div>
                                  {impactData.impact.mounts.blocked.map((entry) => (
                                    <div key={entry.mountId} className="font-mono text-destructive">
                                      {entry.mountId}{entry.agentId ? ` · ${entry.agentId}` : ""} · {entry.mode} · {(entry.errors ?? []).map((error) => error.error ?? error.abilityId ?? "error").join("; ")}
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                              {impactData.diff && impactData.diff.warnings.length > 0 ? (
                                <div className="text-[0.72rem] text-muted-foreground">
                                  {t("domainsPage.abilityCatalog.versioned.diffWarnings")}: {impactData.diff.warnings.map((warning) => warning.message).join(" · ")}
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          {canManage ? (
                            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-background p-2.5 text-xs" data-testid={`versioned-ability-lifecycle-manager-${ability.id}`}>
                              <span className="font-medium text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.lifecycleManage")}
                              </span>
                              <select
                                value={lifecycleStatusDraft}
                                onChange={(e) => setLifecycleStatusDraft(e.target.value as "deprecated" | "archived" | "retired")}
                                className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                                aria-label={t("domainsPage.abilityCatalog.versioned.lifecycleManage")}
                                data-testid={`versioned-ability-lifecycle-status-${ability.id}`}
                              >
                                <option value="deprecated">{lifecycleLabel("deprecated")}</option>
                                <option value="archived">{lifecycleLabel("archived")}</option>
                                <option value="retired">{lifecycleLabel("retired")}</option>
                              </select>
                              <select
                                value={lifecycleReplacedByDraft}
                                onChange={(e) => setLifecycleReplacedByDraft(e.target.value)}
                                className="h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                                aria-label={t("domainsPage.abilityCatalog.versioned.lifecycleReplacedBy")}
                                data-testid={`versioned-ability-lifecycle-replaced-by-${ability.id}`}
                              >
                                <option value="">{t("domainsPage.abilityCatalog.versioned.lifecycleReplacedByNone")}</option>
                                {detail.versions
                                  .filter((entry) => entry.version !== detail.version)
                                  .map((entry) => (
                                    <option key={entry.version} value={entry.version}>{`${ability.id}@${entry.version}`}</option>
                                  ))}
                              </select>
                              <input
                                value={lifecycleReason}
                                onChange={(e) => setLifecycleReason(e.target.value)}
                                placeholder={t("domainsPage.abilityCatalog.versioned.lifecycleReasonPlaceholder")}
                                className="h-7 min-w-40 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground"
                                data-testid={`versioned-ability-lifecycle-reason-${ability.id}`}
                              />
                              <button
                                type="button"
                                disabled={lifecycleBusy}
                                onClick={() => void applyVersionLifecycle(ability.id, detail.version)}
                                className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                data-testid={`versioned-ability-lifecycle-apply-${ability.id}`}
                              >
                                {t("domainsPage.abilityCatalog.versioned.lifecycleAction")}
                              </button>
                              {lifecycleError ? (
                                <span className="w-full text-destructive" data-testid="versioned-ability-lifecycle-error">{lifecycleError}</span>
                              ) : null}
                            </div>
                          ) : null}

                          {contractEntries.length > 0 ? (
                            <div className="space-y-1.5" data-testid="versioned-ability-contract">
                              <div className="text-xs font-medium text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.contract")}
                              </div>
                              <dl className="space-y-1 text-[0.8rem] leading-6">
                                {contractEntries.map((entry) => (
                                  <div key={entry.key} className="flex flex-wrap gap-x-2">
                                    <dt className="shrink-0 font-medium text-muted-foreground">{entry.label}</dt>
                                    <dd className="min-w-0 flex-1 text-foreground">{entry.values.join(" · ")}</dd>
                                  </div>
                                ))}
                              </dl>
                            </div>
                          ) : null}

                          <div className="grid grid-cols-1 gap-2 text-[0.78rem] md:grid-cols-3" data-testid="versioned-ability-parts">
                            <div className="rounded-md border border-border bg-background p-2.5">
                              <div className="font-medium text-muted-foreground">
                                {t("domainsPage.abilityCatalog.versioned.skills")} ({manifestSkills.length})
                              </div>
                              <div className="mt-1 break-words text-foreground">
                                {manifestSkills.length > 0 ? manifestSkills.join(" · ") : "—"}
                              </div>
                            </div>
                            <div className="rounded-md border border-border bg-background p-2.5">
                              <div className="font-medium text-muted-foreground">
                                {t("domainsPage.abilityCatalog.versioned.mcp")} ({manifestMcp.length})
                              </div>
                              <div className="mt-1 break-words text-foreground">
                                {manifestMcp.length > 0 ? manifestMcp.join(" · ") : "—"}
                              </div>
                            </div>
                            <div className="rounded-md border border-border bg-background p-2.5">
                              <div className="font-medium text-muted-foreground">
                                {t("domainsPage.abilityCatalog.versioned.permissions")} ({manifestPermissions.length})
                              </div>
                              <div className="mt-1 break-words text-foreground">
                                {manifestPermissions.length > 0 ? manifestPermissions.join(" · ") : "—"}
                              </div>
                            </div>
                          </div>

                          <div className="space-y-1.5" data-testid={`versioned-ability-channel-history-${ability.id}`}>
                            <div className="text-xs font-medium text-foreground">
                              {t("domainsPage.abilityCatalog.versioned.channelHistory")}
                            </div>
                            {channelEventsError ? (
                              <p className="text-xs text-destructive">{t("domainsPage.abilityCatalog.versioned.channelHistoryError")}</p>
                            ) : channelEvents.length === 0 ? (
                              <p className="text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.channelHistoryEmpty")}</p>
                            ) : (
                              <ul className="space-y-1">
                                {channelEvents.slice(0, 10).map((event) => (
                                  <li
                                    key={event.id}
                                    className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[0.72rem]"
                                    data-testid="versioned-ability-channel-event"
                                  >
                                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground">{event.channel}</span>
                                    <code className="font-mono text-foreground">
                                      {event.fromVersion ? `v${event.fromVersion} → ` : ""}v{event.toVersion}
                                    </code>
                                    {event.actor ? <span className="text-muted-foreground">{event.actor}</span> : null}
                                    {event.reason ? <span className="text-muted-foreground">— {event.reason}</span> : null}
                                    <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground">{formatDate(event.at)}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>

                          <div className="space-y-1.5" data-testid={`versioned-ability-mounts-${ability.id}`}>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="text-xs font-medium text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.mounts")}
                              </span>
                              <span className="text-[0.68rem] text-muted-foreground">
                                {t("domainsPage.abilityCatalog.versioned.mountsHint")}
                              </span>
                              {canManage ? (
                                <span className="ml-auto flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={mountRefreshBusy}
                                    onClick={() => void refreshMounts(ability.id, true)}
                                    className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[0.68rem] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                                    data-testid={`versioned-ability-refresh-mounts-dry-run-${ability.id}`}
                                  >
                                    {t("domainsPage.abilityCatalog.versioned.mountsRefreshDryRun")}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={mountRefreshBusy}
                                    onClick={() => void refreshMounts(ability.id, false)}
                                    className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[0.68rem] text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                                    data-testid={`versioned-ability-refresh-mounts-${ability.id}`}
                                  >
                                    {t("domainsPage.abilityCatalog.versioned.mountsRefresh")}
                                  </button>
                                </span>
                              ) : null}
                            </div>
                            {mountRefreshError ? (
                              <p className="text-xs text-destructive" data-testid="versioned-ability-mount-refresh-error">{mountRefreshError}</p>
                            ) : null}
                            {mountRefreshSummary ? (
                              <p className="text-[0.68rem] text-muted-foreground" data-testid="versioned-ability-mount-refresh-summary">
                                {t("domainsPage.abilityCatalog.versioned.mountsRefreshSummary", {
                                  total: mountRefreshSummary.total,
                                  changed: mountRefreshSummary.changed,
                                  unchanged: mountRefreshSummary.unchanged,
                                  retained: mountRefreshSummary.retained,
                                  failed: mountRefreshSummary.failed.length,
                                })}
                              </p>
                            ) : null}
                            {mountsError ? (
                              <p className="text-xs text-destructive">{t("domainsPage.abilityCatalog.versioned.mountsError")}</p>
                            ) : mounts.length === 0 ? (
                              <p className="text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.mountsEmpty")}</p>
                            ) : (
                              <ul className="space-y-1">
                                {mounts.slice(0, 8).map((mount) => {
                                  const pinned = mount.abilities.find((a) => a.id === ability.id);
                                  return (
                                    <li
                                      key={mount.mountId}
                                      className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[0.72rem]"
                                      data-testid="versioned-ability-mount"
                                    >
                                      <code className="font-mono text-foreground">
                                        {mount.agentId || t("domainsPage.abilityCatalog.versioned.mountAnonymous")}
                                      </code>
                                      <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
                                        {mount.mode === "resident"
                                          ? t("domainsPage.abilityCatalog.versioned.mountResident")
                                          : t("domainsPage.abilityCatalog.versioned.mountSpawn")}
                                      </span>
                                      {pinned ? (
                                        <span className="font-mono text-foreground">v{pinned.version}</span>
                                      ) : null}
                                      {mount.stale ? (
                                        <span
                                          className="rounded bg-warning/15 px-1.5 py-0.5 text-[0.65rem] text-warning"
                                          title={(mount.staleAbilities ?? []).map((item) => t("domainsPage.abilityCatalog.versioned.mountStaleDetail", { mounted: item.mountedVersion, stable: item.currentStableVersion })).join("; ")}
                                          data-testid="versioned-ability-mount-stale"
                                        >
                                          {t("domainsPage.abilityCatalog.versioned.mountStale")}
                                        </span>
                                      ) : null}
                                      <span className="text-muted-foreground" title={mount.digest}>
                                        {shortAbilityDigest(mount.digest)}
                                      </span>
                                      <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground">
                                        {formatDate(mount.lastRefreshedAt || mount.updatedAt)}
                                      </span>
                                    </li>
                                  );
                                })}
                                {mounts.length > 8 ? (
                                  <li className="text-[0.68rem] text-muted-foreground">
                                    +{mounts.length - 8}
                                  </li>
                                ) : null}
                              </ul>
                            )}
                          </div>

                          <div className="space-y-1.5" data-testid={`versioned-ability-grants-${ability.id}`}>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="text-xs font-medium text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.grants")}
                              </span>
                              <span className="text-[0.68rem] text-muted-foreground">
                                {t("domainsPage.abilityCatalog.versioned.grantsHint")}
                              </span>
                            </div>
                            {grantsError ? (
                              <p className="text-xs text-destructive">{t("domainsPage.abilityCatalog.versioned.grantsError")}</p>
                            ) : grants.length === 0 ? (
                              <p className="text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.grantsEmpty")}</p>
                            ) : (
                              <ul className="space-y-1">
                                {grants.map((grant) => (
                                  <li
                                    key={`${grant.scopeType}:${grant.scopeId}`}
                                    className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[0.72rem]"
                                    data-testid="versioned-ability-grant"
                                  >
                                    <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
                                      {grant.scopeType === "agent"
                                        ? t("domainsPage.abilityCatalog.versioned.grantScopeAgent")
                                        : t("domainsPage.abilityCatalog.versioned.grantScopePack")}
                                    </span>
                                    <code className="font-mono text-foreground">{grant.scopeId}</code>
                                    <span className="break-all text-muted-foreground">
                                      {grant.permissions.length > 0 ? grant.permissions.join(" · ") : "—"}
                                    </span>
                                    <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground">
                                      {formatDate(grant.updatedAt)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                            {canManage ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <select
                                  value={grantScopeType}
                                  onChange={(e) => setGrantScopeType(e.target.value === "pack" ? "pack" : "agent")}
                                  className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                                  aria-label={t("domainsPage.abilityCatalog.versioned.grantScopeType")}
                                  data-testid={`versioned-ability-grant-scope-type-${ability.id}`}
                                >
                                  <option value="agent">{t("domainsPage.abilityCatalog.versioned.grantScopeAgent")}</option>
                                  <option value="pack">{t("domainsPage.abilityCatalog.versioned.grantScopePack")}</option>
                                </select>
                                <input
                                  value={grantScopeId}
                                  onChange={(e) => setGrantScopeId(e.target.value)}
                                  placeholder={t("domainsPage.abilityCatalog.versioned.grantScopeIdPlaceholder")}
                                  className="h-7 w-44 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground"
                                  data-testid={`versioned-ability-grant-scope-id-${ability.id}`}
                                />
                                <input
                                  value={grantPermissions}
                                  onChange={(e) => setGrantPermissions(e.target.value)}
                                  placeholder={t("domainsPage.abilityCatalog.versioned.grantPermissionsPlaceholder")}
                                  className="h-7 min-w-48 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground"
                                  data-testid={`versioned-ability-grant-permissions-${ability.id}`}
                                />
                                <button
                                  type="button"
                                  disabled={grantBusy || !grantScopeId.trim()}
                                  onClick={() => void saveGrant()}
                                  className="h-7 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                                  data-testid={`versioned-ability-grant-save-${ability.id}`}
                                >
                                  {grantBusy
                                    ? t("domainsPage.abilityCatalog.versioned.grantSaving")
                                    : t("domainsPage.abilityCatalog.versioned.grantSave")}
                                </button>
                              </div>
                            ) : null}
                            {grantError ? (
                              <p className="text-xs text-destructive" data-testid="versioned-ability-grant-error">{grantError}</p>
                            ) : null}
                          </div>
                        </>
                      ) : null}

                      <div className="space-y-1.5" data-testid={`versioned-ability-lineage-${ability.id}`}>
                        <div className="text-xs font-medium text-foreground">
                          {t("domainsPage.abilityCatalog.versioned.lineage")}
                        </div>
                        {relationsError ? (
                          <p className="text-xs text-destructive">{t("domainsPage.abilityCatalog.versioned.lineageError")}</p>
                        ) : relationsLoading ? (
                          <p className="text-xs text-muted-foreground">{t("domainsPage.detail.loading")}</p>
                        ) : relations.length === 0 ? (
                          <p className="text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.lineageEmpty")}</p>
                        ) : (
                          <ul className="space-y-1">
                            {relations.map((relation) => (
                              <li
                                key={relation.id}
                                className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[0.72rem]"
                                data-testid="versioned-ability-relation"
                              >
                                <code className="font-mono text-foreground">
                                  {relation.from.abilityId}@{relation.from.version}
                                </code>
                                <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
                                  {relationLabel(relation.relation)}
                                </span>
                                <code className="font-mono text-foreground">
                                  {relation.to
                                    ? `${relation.to.abilityId}@${relation.to.version}`
                                    : t("domainsPage.abilityCatalog.versioned.noSuccessor")}
                                </code>
                                {relation.reason ? (
                                  <span className="text-muted-foreground">— {relation.reason}</span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-4" data-testid="legacy-ability-catalog">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{t("domainsPage.abilityCatalog.legacyTitle")}</h2>
          <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.legacySubtitle")}</p>
        </div>

        <section
          className="flex flex-wrap items-baseline gap-x-5 gap-y-1 border-y border-border py-2 text-xs text-muted-foreground"
          data-testid="ability-catalog-summary"
        >
          <span>{t("domainsPage.abilityCatalog.summaryAbilities", { count: all.length })}</span>
          <span>{t("domainsPage.abilityCatalog.summarySkills", { count: skillsCount })}</span>
          <span>{t("domainsPage.abilityCatalog.summaryToolkits", { count: toolkitsCount })}</span>
          <span>{t("domainsPage.abilityCatalog.summaryPacks", { count: packsCount })}</span>
          <span>{t("domainsPage.abilityCatalog.summaryDomains", { count: domainsCount })}</span>
        </section>

        <div className="flex flex-wrap items-center gap-2" data-testid="ability-catalog-filter">
          <button type="button" onClick={() => setAudience("all")} aria-pressed={active("all")} className={chipCls(active("all"))}>
            {t("domainsPage.abilityCatalog.all")}
          </button>
          <button type="button" onClick={() => setAudience("professional")} aria-pressed={active("professional")} className={chipCls(active("professional"))}>
            {t("domainsPage.abilityCatalog.professional")}
          </button>
          <button type="button" onClick={() => setAudience("self-service")} aria-pressed={active("self-service")} className={chipCls(active("self-service"))}>
            {t("domainsPage.abilityCatalog.selfService")}
          </button>
          <select
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value)}
            aria-label={zh ? "按方案筛选 Ability" : "Filter Abilities by solution"}
            data-testid="ability-catalog-domain-filter"
            className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="all">{zh ? `全部方案（${domainOptions.length}）` : `All solutions (${domainOptions.length})`}</option>
            {domainOptions.map((o) => (
              <option key={o.id} value={o.id}>{o.label} ({o.count})</option>
            ))}
          </select>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("domainsPage.abilityCatalog.searchPlaceholder")}
            className="h-8 w-64 rounded-md border border-border bg-background px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            aria-label={t("domainsPage.abilityCatalog.searchPlaceholder")}
          />
        </div>

        {filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="ability-catalog-empty">
            {t("domainsPage.abilityCatalog.empty")}
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="ability-catalog-list">
            {filtered.map((a) => (
              <li
                key={`${a.domainId}:${a.id}`}
                data-testid="ability-catalog-item"
                data-ability-id={a.id}
                data-domain-id={a.domainId}
                className="rounded-lg border border-border p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-foreground">{localizeAbilityLabel(a, locale)}</span>
                  <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                    {audienceLabel(a.audience)}
                  </span>
                  <a
                    href={domainHref(a.domainId)}
                    className="ml-auto text-xs text-muted-foreground no-underline hover:text-primary hover:underline"
                  >
                    {localizeDomainLabel({ label: a.domainLabel, label_en: a.domainLabel_en, label_i18n: a.domainLabel_i18n }, locale)} →
                  </a>
                </div>
                {localizeAbilityDescription(a, locale) ? (
                  <p className="mt-1 text-[0.86rem] leading-6 text-muted-foreground">{localizeAbilityDescription(a, locale)}</p>
                ) : null}
                {a.packId || a.pack ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em]">{t("domainsPage.abilityCatalog.providedBy")}</span>
                    <a
                      href={packLink(a.packId)}
                      className="font-mono text-[0.7rem] text-primary no-underline hover:underline"
                    >
                      {localizePackLabel(a, locale) || t("domainsPage.detail.abilities.pack")} ↗
                    </a>
                  </div>
                ) : null}
                {a.skills?.length ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.skills")}</span>
                    {a.skills.map((s) => (
                      <span key={s} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{s}</span>
                    ))}
                  </div>
                ) : null}
                {a.toolkits?.length ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.toolkits")}</span>
                    {a.toolkits.map((tk) => (
                      <span key={tk} className="rounded border border-border px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{tk}</span>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
