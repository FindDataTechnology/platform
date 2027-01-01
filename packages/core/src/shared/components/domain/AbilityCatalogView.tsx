// Cross-domain ability catalog — browse solutions by what they can do instead
// of by agent-pack bundles. Reads the same /domains.json payload as the domain
// pages and flattens every domain's authored `abilities[]`. Above the legacy
// projection it renders the versioned `/api/abilities` registry (immutable
// versions, contracts and append-only lineage).
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { catalogAbilities, filterCatalogAbilities, hydrateDomainAbilities, packHref, type DomainPayload } from "../../lib/domainsRender";
import { localizeAbilityDescription, localizeAbilityLabel, localizeDomainLabel, localizePackLabel } from "../../lib/localizedContent";
import { abilityFormGroups, type AbilityFormKind } from "../../lib/ability-forms";
import { buildAbilityHumanProjection } from "../../lib/ability-presentation";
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
  publishVersionedAbility,
  validateVersionedAbility,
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
  type VersionedAbilityManifest,
} from "../../lib/abilities-client";

function nextPatchVersion(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(version.trim());
  if (!match) return version;
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}${match[4] ?? ""}`;
}

interface PublishI18nRow {
  locale: string;
  name: string;
  description: string;
}

const ABILITY_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ABILITY_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ABILITY_LOCALE_RE = /^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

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
  const [viewMode, setViewMode] = useState<"human" | "builder">(() => {
    if (typeof window !== "undefined" && /(?:^|[#?&])view=builder(?:&|$)/.test(window.location.hash)) return "builder";
    return "human";
  });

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
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishEditingId, setPublishEditingId] = useState("");
  const [publishBaseManifest, setPublishBaseManifest] = useState<VersionedAbilityManifest | null>(null);
  const [publishId, setPublishId] = useState("");
  const [publishVersion, setPublishVersion] = useState("1.0.0");
  const [publishName, setPublishName] = useState("");
  const [publishDescription, setPublishDescription] = useState("");
  const [publishSkill, setPublishSkill] = useState("");
  const [publishChannel, setPublishChannel] = useState("stable");
  const [publishI18nRows, setPublishI18nRows] = useState<PublishI18nRow[]>([]);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishValidationErrors, setPublishValidationErrors] = useState<string[]>([]);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);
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

  const clearPublishForm = () => {
    setPublishEditingId("");
    setPublishBaseManifest(null);
    setPublishId("");
    setPublishVersion("1.0.0");
    setPublishName("");
    setPublishDescription("");
    setPublishSkill("");
    setPublishI18nRows([]);
    setPublishError(null);
    setPublishValidationErrors([]);
    setPublishNotice(null);
  };

  const handlePublishSelect = async (id: string) => {
    setPublishError(null);
    setPublishValidationErrors([]);
    setPublishNotice(null);
    if (!id) {
      clearPublishForm();
      return;
    }
    setPublishEditingId(id);
    setPublishBusy(true);
    try {
      const detail = await getVersionedAbility(id);
      const manifest: VersionedAbilityManifest = detail.manifest ?? {
        id: detail.id,
        name: detail.name,
        description: detail.description,
        version: detail.version,
        i18n: detail.i18n ?? undefined,
      };
      setPublishBaseManifest(manifest);
      setPublishId(typeof manifest.id === "string" ? manifest.id : detail.id);
      const latest = detail.latestVersion || detail.version || (typeof manifest.version === "string" ? manifest.version : "1.0.0");
      setPublishVersion(nextPatchVersion(latest));
      setPublishName(typeof manifest.name === "string" ? manifest.name : detail.name ?? "");
      setPublishDescription(typeof manifest.description === "string" ? manifest.description : detail.description ?? "");
      const firstSkill = Array.isArray(manifest.skills)
        ? manifest.skills.find((entry) => entry && typeof entry === "object" && typeof (entry as { content?: unknown }).content === "string") as { content?: string } | undefined
        : undefined;
      setPublishSkill(firstSkill?.content ?? "");
      const i18n = manifest.i18n && typeof manifest.i18n === "object" ? manifest.i18n : {};
      setPublishI18nRows(
        Object.entries(i18n).map(([locale, raw]) => {
          const block = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
          const name = typeof block.name === "string" ? block.name : typeof block.label === "string" ? block.label : "";
          const description = typeof block.description === "string" ? block.description : "";
          return { locale, name, description };
        }),
      );
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishBusy(false);
    }
  };

  const updatePublishI18nRow = (index: number, patch: Partial<PublishI18nRow>) => {
    setPublishI18nRows((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const buildPublishManifest = (): { manifest: VersionedAbilityManifest; errors: string[] } => {
    const errors: string[] = [];
    const id = publishId.trim();
    const version = publishVersion.trim();
    const name = publishName.trim();
    const description = publishDescription.trim();
    const skillText = publishSkill.trim();
    if (!ABILITY_ID_RE.test(id)) errors.push(zh ? "ID 需为小写字母/数字/._- 组成（1–64 字符）" : "ID must match ^[a-z0-9][a-z0-9._-]{0,63}$");
    if (!ABILITY_SEMVER_RE.test(version)) errors.push(zh ? "版本号需为 semver，例如 1.0.0" : "Version must be semver, e.g. 1.0.0");
    if (!name) errors.push(zh ? "名称不能为空" : "Name is required");
    if (!description) errors.push(zh ? "描述不能为空" : "Description is required");

    const manifest: VersionedAbilityManifest = {
      ...(publishBaseManifest ?? {}),
      schema: typeof publishBaseManifest?.schema === "string" && publishBaseManifest.schema ? publishBaseManifest.schema : "ability/1",
      id,
      version,
      name,
      description,
    };
    delete manifest.i18n;

    const existingSkills = Array.isArray(manifest.skills) ? manifest.skills : [];
    if (skillText) {
      if (existingSkills.length > 0) {
        manifest.skills = existingSkills.map((entry, index) => {
          if (index !== 0) return entry;
          const skill = entry && typeof entry === "object" ? entry as Record<string, unknown> : { name: "main" };
          return { ...skill, name: typeof skill.name === "string" && skill.name.trim() ? skill.name : "main", content: skillText };
        });
      } else {
        manifest.skills = [{ name: "main", content: skillText }];
      }
    }
    const hasSkills = Array.isArray(manifest.skills) && manifest.skills.length > 0;
    const hasMcp = Array.isArray(manifest.mcpServers) && manifest.mcpServers.length > 0;
    if (!hasSkills && !hasMcp) errors.push(zh ? "至少需要一段技能内容或 MCP 声明" : "At least one skill or mcpServers declaration is required");

    const seenLocales = new Map<string, string>();
    const i18n: Record<string, { name?: string; description?: string }> = {};
    publishI18nRows.forEach((row, index) => {
      const locale = row.locale.trim();
      const rowName = row.name.trim();
      const rowDescription = row.description.trim();
      if (!locale && !rowName && !rowDescription) return;
      const label = `i18n row ${index + 1}`;
      if (!locale) {
        errors.push(zh ? `${label}: 需要填写 locale` : `${label}: locale is required`);
        return;
      }
      if (!ABILITY_LOCALE_RE.test(locale)) {
        errors.push(zh ? `${label}: locale '${locale}' 不是合法 BCP-47 标签（如 zh-CN / pt-BR）` : `${label}: '${locale}' is not a valid BCP-47 tag (e.g. zh-CN / pt-BR)`);
        return;
      }
      const canonical = locale.toLowerCase();
      if (seenLocales.has(canonical)) {
        errors.push(zh ? `${label}: locale '${locale}' 与 '${seenLocales.get(canonical)}' 大小写重复` : `${label}: locale '${locale}' duplicates '${seenLocales.get(canonical)}' (case-insensitive)`);
        return;
      }
      seenLocales.set(canonical, locale);
      if (!rowName && !rowDescription) {
        errors.push(zh ? `${label}: 至少填写该语言的名称或描述` : `${label}: provide a localized name or description`);
        return;
      }
      const block: { name?: string; description?: string } = {};
      if (rowName) block.name = rowName;
      if (rowDescription) block.description = rowDescription;
      i18n[locale] = block;
    });
    if (Object.keys(i18n).length > 0) manifest.i18n = i18n;
    return { manifest, errors };
  };

  const handlePublishSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setPublishError(null);
    setPublishValidationErrors([]);
    setPublishNotice(null);
    const { manifest, errors } = buildPublishManifest();
    if (errors.length > 0) {
      setPublishValidationErrors(errors);
      return;
    }
    setPublishBusy(true);
    try {
      const verdict = await validateVersionedAbility(manifest);
      if (!verdict.ok) {
        setPublishValidationErrors(verdict.errors.map((entry) => (entry.entry ? `${entry.entry}: ${entry.error}` : entry.error)));
        return;
      }
      const result = await publishVersionedAbility(manifest, publishChannel);
      setPublishNotice(
        zh
          ? `已${result.unchanged ? "确认（无变化）" : "发布"} ${result.abilityId}@${result.version} → ${result.channel}`
          : `${result.unchanged ? "Unchanged" : "Published"} ${result.abilityId}@${result.version} → ${result.channel}`,
      );
      setPublishBaseManifest(manifest);
      setPublishVersion(nextPatchVersion(result.version));
      setPublishEditingId(result.abilityId);
      reloadRegistry();
      if (expandedId === result.abilityId) loadAbilityDetail(result.abilityId);
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishBusy(false);
    }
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
  const humanCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = registry.map((ability) => {
      if (ability.i18n && Object.keys(ability.i18n).length > 0) return ability;
      const fallback = staticI18nById.get(ability.id);
      return fallback ? { ...ability, i18n: fallback } : ability;
    });
    const rank = (item: VersionedAbilitySummary) => {
      if (item.id === "chat") return 0;
      if (item.id === "meeting") return 1;
      if (item.presentation) return 2;
      return 3;
    };
    list.sort((a, b) => rank(a) - rank(b));
    const byDomain = domainFilter === "all" ? list : list.filter((item) => item.domain === domainFilter);
    if (!q) return byDomain;
    return byDomain.filter((item) => {
      const card = item.presentation
        ? buildAbilityHumanProjection({
            id: item.id,
            name: localizeAbilityLabel(item, locale),
            description: localizeAbilityDescription(item, locale),
            manifest: { presentation: item.presentation },
            locale,
          })
        : null;
      return [
        item.id,
        item.name,
        item.description,
        item.id,
        card?.displayName ?? "",
        card?.tagline ?? "",
        localizeAbilityLabel(item, locale),
        localizeAbilityDescription(item, locale),
      ].join(" ").toLowerCase().includes(q);
    });
  }, [registry, query, staticI18nById, locale, domainFilter]);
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
  const abilityHref = (id: string) =>
    surface === "facet" ? `#/abilities/${encodeURIComponent(id)}` : `/abilities/${encodeURIComponent(id)}`;
  const packLink = (packId?: string) =>
    packId ? packHref(packId, surface) : packHref("", surface);
  const active = (key: string) => (audience === key || (audience === "all" && key === "all") ? true : false);
  const chipCls = (on: boolean) =>
    `inline-flex min-h-11 items-center rounded-full border bg-transparent px-3 py-1 text-xs md:min-h-7 ${on ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`;
  const audienceLabel = (a?: string) =>
    a === "self-service"
      ? t("domainsPage.abilityCatalog.selfService")
      : t("domainsPage.abilityCatalog.professional");
  // 实现形式的种类名走静态键（不用模板串拼键名，语言闸门才能静态核到）。
  const formKindLabel: Record<AbilityFormKind, string> = {
    skill: t("domainsPage.abilityCatalog.forms.skill"),
    toolkit: t("domainsPage.abilityCatalog.forms.toolkit"),
    interface: t("domainsPage.abilityCatalog.forms.interface"),
    action: t("domainsPage.abilityCatalog.forms.action"),
  };
  const formCountsText = (ability: Parameters<typeof abilityFormGroups>[0]): string =>
    abilityFormGroups(ability, locale)
      .map((group) => `${formKindLabel[group.kind]} ×${group.items.length}`)
      .join(" · ");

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
    permissions: t("domainsPage.abilityCatalog.versioned.permissions"),
  };
  const contractOrder = ["usage", "inputs", "input", "outputs", "output", "boundary", "permissions", "verifiers"];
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
  const surfaceLabel = (key: string) => {
    if (key === "contract") return t("domainsPage.abilityCatalog.versioned.surfaceContract");
    if (key === "toolkit") return t("domainsPage.abilityCatalog.versioned.surfaceToolkit");
    if (key === "components") return t("domainsPage.abilityCatalog.versioned.surfaceComponents");
    if (key === "dashboards") return t("domainsPage.abilityCatalog.versioned.surfaceDashboards");
    return key;
  };
  const manifestKitEntries = (key: "toolkit" | "components" | "dashboards") => {
    const list = detail?.manifest?.[key];
    if (!Array.isArray(list)) return [] as Array<Record<string, unknown>>;
    return list.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry));
  };
  const manifestToolkitEntries = manifestKitEntries("toolkit");
  const manifestComponentEntries = manifestKitEntries("components");
  const manifestDashboardEntries = manifestKitEntries("dashboards");
  const manifestHostMount =
    detail?.manifest?.host_mount && typeof detail.manifest.host_mount === "object" && !Array.isArray(detail.manifest.host_mount)
      ? (detail.manifest.host_mount as Record<string, unknown>)
      : null;
  const kitEntryName = (entry: Record<string, unknown>) => String(entry.name ?? entry.id ?? "").trim() || String(entry.id ?? "");
  const kitSurfaceNames: Record<string, string[]> = {
    contract: contractEntries.map((entry) => entry.label),
    toolkit: manifestToolkitEntries.map(kitEntryName),
    components: manifestComponentEntries.map(kitEntryName),
    dashboards: manifestDashboardEntries.map(kitEntryName),
  };
  const surfaceCountOf = (ability: VersionedAbilitySummary, key: string) => {
    if (key === "contract") return ability.surfaceCounts?.contract ?? 1;
    if (key === "toolkit") return ability.surfaceCounts?.toolkit ?? 0;
    if (key === "components") return ability.surfaceCounts?.components ?? 0;
    if (key === "dashboards") return ability.surfaceCounts?.dashboards ?? 0;
    return 0;
  };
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
    <div
      className="space-y-8"
      data-testid="ability-catalog"
      data-page-state={err || registryError ? "error" : !data || (registryLoading && registry.length === 0) ? "loading" : "ready"}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 max-md:pl-14">
        <a href={backHref} className="inline-flex min-h-11 items-center text-[0.8rem] text-muted-foreground no-underline hover:text-foreground md:min-h-0 md:text-xs">
          ← {t("domainsPage.abilityCatalog.back")}
        </a>
        <a
          href={surface === "facet" ? "#/abilities/board" : "/abilities/board"}
          className="inline-flex min-h-11 items-center text-[0.8rem] text-primary no-underline hover:underline md:min-h-0 md:text-xs"
          data-testid="ability-catalog-board-link"
        >
          {zh ? "能力建设看板 →" : "Ability portfolio board →"}
        </a>
      </div>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">{t("domainsPage.abilityCatalog.title")}</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.subtitle")}</p>
        </div>
        <div
          role="tablist"
          aria-label={t("domainsPage.abilityCatalog.human.modeLabel")}
          data-testid="ability-view-switch"
          className="inline-flex rounded-full border border-border bg-muted/30 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "human"}
            data-testid="ability-view-human"
            onClick={() => setViewMode("human")}
            className={`min-h-11 rounded-full px-3 text-xs transition-colors md:min-h-8 ${
              viewMode === "human" ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t("domainsPage.abilityCatalog.human.humanTab")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "builder"}
            data-testid="ability-view-builder"
            onClick={() => setViewMode("builder")}
            className={`min-h-11 rounded-full px-3 text-xs transition-colors md:min-h-8 ${
              viewMode === "builder" ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t("domainsPage.abilityCatalog.human.builderTab")}
          </button>
        </div>
      </header>

      {viewMode === "human" ? (
        <section className="space-y-4" data-testid="ability-catalog-human">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold tracking-tight">{t("domainsPage.abilityCatalog.human.humanTitle")}</h2>
            <p className="max-w-3xl text-xs leading-5 text-muted-foreground">
              {t("domainsPage.abilityCatalog.human.humanSubtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("domainsPage.abilityCatalog.searchPlaceholder")}
              aria-label={t("domainsPage.abilityCatalog.searchPlaceholder")}
              data-testid="ability-human-search"
              className="h-11 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary md:h-9 md:w-72"
            />
            <select
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value)}
              aria-label={zh ? "按领域筛选能力" : "Filter abilities by domain"}
              data-testid="ability-human-domain-filter"
              className="h-11 rounded-md border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary md:h-9 md:text-xs"
            >
              <option value="all">{zh ? `全部领域（${domainOptions.length}）` : `All domains (${domainOptions.length})`}</option>
              {domainOptions.map((o) => (
                <option key={o.id} value={o.id}>{o.label} ({o.count})</option>
              ))}
            </select>
            {!registryLoading && !registryError ? (
              <span className="text-xs text-muted-foreground" data-testid="versioned-ability-count">
                {t("domainsPage.abilityCatalog.versioned.count", { count: humanCards.length })}
              </span>
            ) : null}
          </div>
          {registryError ? (
            <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive" data-testid="versioned-ability-error">
              {t("domainsPage.abilityCatalog.versioned.error")}
            </p>
          ) : registryLoading && registry.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.detail.loading")}</p>
          ) : humanCards.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="ability-catalog-empty">
              {t("domainsPage.abilityCatalog.empty")}
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-4 md:grid-cols-2" data-testid="ability-catalog-list">
              {humanCards.map((item) => {
                const counts = item.surfaceCounts;
                const card = item.presentation
                  ? buildAbilityHumanProjection({
                      id: item.id,
                      name: localizeAbilityLabel(item, locale),
                      description: localizeAbilityDescription(item, locale),
                      manifest: { presentation: item.presentation },
                      locale,
                    })
                  : null;
                const cardTitle = card?.displayName || localizeAbilityLabel(item, locale);
                const cardBlurb = card?.tagline || localizeAbilityDescription(item, locale) || "—";
                const chips: string[] = [];
                if (item.id === "chat" || item.id === "meeting" || (counts?.components ?? 0) > 0 || (counts?.dashboards ?? 0) > 0) {
                  chips.push(t("domainsPage.abilityCatalog.human.curatedTag"));
                }
                if (counts?.toolkit) chips.push(`${surfaceLabel("toolkit")} ×${counts.toolkit}`);
                if (counts?.components) chips.push(`${surfaceLabel("components")} ×${counts.components}`);
                if (counts?.dashboards) chips.push(`${surfaceLabel("dashboards")} ×${counts.dashboards}`);
                return (
                  <li
                    key={item.id}
                    data-testid="ability-catalog-item"
                    data-ability-id={item.id}
                    className="flex flex-col rounded-xl border border-border bg-background p-4 transition-colors hover:border-primary/40"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold leading-6 text-foreground">{cardTitle}</h3>
                      {chips.map((chip) => (
                        <span key={chip} className="rounded-full border border-border px-2 py-0.5 text-[0.68rem] text-muted-foreground">
                          {chip}
                        </span>
                      ))}
                    </div>
                    <p className="mt-1.5 line-clamp-3 flex-1 text-sm leading-6 text-muted-foreground">
                      {cardBlurb}
                    </p>
                    <div className="mt-3 flex items-center justify-end gap-2">
                      <a
                        href={abilityHref(item.id)}
                        data-testid="ability-catalog-explain"
                        className="inline-flex min-h-11 items-center whitespace-nowrap text-sm font-medium text-primary no-underline hover:underline md:min-h-0 md:text-xs"
                      >
                        {t("domainsPage.abilityCatalog.human.cardUse")} →
                      </a>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <>
      <section className="space-y-3" data-testid="versioned-ability-registry">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">{t("domainsPage.abilityCatalog.versioned.title")}</h2>
            <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {!registryLoading && !registryError ? (
              <span className="text-xs text-muted-foreground" data-testid="versioned-ability-count">
                {t("domainsPage.abilityCatalog.versioned.count", { count: registry.length })}
              </span>
            ) : null}
            {canManage ? (
              <button
                type="button"
                data-testid="ability-publish-toggle"
                className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:border-primary/60 hover:text-primary"
                onClick={() => {
                  setPublishOpen((open) => !open);
                  setPublishError(null);
                  setPublishValidationErrors([]);
                  setPublishNotice(null);
                }}
              >
                {publishOpen ? (zh ? "收起发布面板" : "Close publish panel") : zh ? "发布 / 编辑多语言 Ability" : "Publish / edit localized ability"}
              </button>
            ) : null}
          </div>
        </div>

        {canManage && publishOpen ? (
          <form
            onSubmit={handlePublishSubmit}
            className="space-y-4 rounded-lg border border-border bg-muted/20 p-4"
            data-testid="ability-publish-panel"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">{zh ? "发布 / 编辑 Ability 多语言" : "Publish / edit ability localization"}</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {zh
                    ? "支持任意 BCP-47 locale（如 zh-CN、pt-BR、ar），保存前会校验 manifest 与 i18n。"
                    : "Any BCP-47 locale is accepted (e.g. zh-CN, pt-BR, ar). The manifest and i18n are validated before publishing."}
                </p>
              </div>
              <button
                type="button"
                className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                onClick={clearPublishForm}
              >
                {zh ? "清空新建" : "New form"}
              </button>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-foreground">{zh ? "选择已有 Ability 编辑，或新建" : "Edit an existing ability, or create new"}</span>
              <select
                data-testid="ability-publish-select"
                className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                value={publishEditingId}
                onChange={(e) => { void handlePublishSelect(e.target.value); }}
                disabled={publishBusy}
              >
                <option value="">{zh ? "新建 Ability" : "New ability"}</option>
                {registry.map((ability) => (
                  <option key={ability.id} value={ability.id}>
                    {ability.id} ({ability.latestVersion})
                  </option>
                ))}
              </select>
            </label>

            <div className="grid gap-3 md:grid-cols-3">
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">ID</span>
                <input
                  data-testid="ability-publish-id"
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                  value={publishId}
                  onChange={(e) => setPublishId(e.target.value)}
                  placeholder="legal-research-v2"
                  disabled={publishBusy}
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">{zh ? "版本（semver）" : "Version (semver)"}</span>
                <input
                  data-testid="ability-publish-version"
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                  value={publishVersion}
                  onChange={(e) => setPublishVersion(e.target.value)}
                  placeholder="1.0.0"
                  disabled={publishBusy}
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">{zh ? "发布渠道" : "Channel"}</span>
                <input
                  data-testid="ability-publish-channel"
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                  value={publishChannel}
                  onChange={(e) => setPublishChannel(e.target.value)}
                  placeholder="stable"
                  disabled={publishBusy}
                />
              </label>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">{zh ? "默认名称（base）" : "Base name"}</span>
                <input
                  data-testid="ability-publish-name"
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                  value={publishName}
                  onChange={(e) => setPublishName(e.target.value)}
                  disabled={publishBusy}
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">{zh ? "默认描述（base）" : "Base description"}</span>
                <input
                  data-testid="ability-publish-description"
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                  value={publishDescription}
                  onChange={(e) => setPublishDescription(e.target.value)}
                  disabled={publishBusy}
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-foreground">{zh ? "技能指令（首个 skill 的 content）" : "Skill instruction (first skill content)"}</span>
              <textarea
                data-testid="ability-publish-skill"
                className="min-h-20 w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground"
                value={publishSkill}
                onChange={(e) => setPublishSkill(e.target.value)}
                disabled={publishBusy}
              />
            </label>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">{zh ? "多语言覆盖（i18n）" : "Localization overrides (i18n)"}</span>
                <button
                  type="button"
                  data-testid="ability-publish-add-i18n"
                  className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground hover:border-primary/60 hover:text-primary"
                  onClick={() => setPublishI18nRows((rows) => [...rows, { locale: "", name: "", description: "" }])}
                  disabled={publishBusy}
                >
                  {zh ? "+ 添加语言" : "+ Add locale"}
                </button>
              </div>
              {publishI18nRows.length === 0 ? (
                <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
                  {zh ? "暂无语言覆盖。无覆盖时展示默认名称与描述。" : "No locale overrides yet. Base fields are shown when no override applies."}
                </p>
              ) : (
                <div className="space-y-2" data-testid="ability-publish-i18n-rows">
                  {publishI18nRows.map((row, index) => (
                    <div key={`i18n-row-${row.locale}-${row.name}-${row.description}`} className="grid gap-2 md:grid-cols-[9rem_minmax(0,1fr)_minmax(0,1fr)_auto]">
                      <input
                        data-testid={`ability-publish-i18n-locale-${index}`}
                        aria-label="locale"
                        className="rounded-md border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        value={row.locale}
                        onChange={(e) => updatePublishI18nRow(index, { locale: e.target.value })}
                        placeholder="zh-CN / pt-BR"
                        disabled={publishBusy}
                      />
                      <input
                        data-testid={`ability-publish-i18n-name-${index}`}
                        aria-label="localized name"
                        className="rounded-md border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        value={row.name}
                        onChange={(e) => updatePublishI18nRow(index, { name: e.target.value })}
                        placeholder={zh ? "本地化名称" : "Localized name"}
                        disabled={publishBusy}
                      />
                      <input
                        data-testid={`ability-publish-i18n-description-${index}`}
                        aria-label="localized description"
                        className="rounded-md border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        value={row.description}
                        onChange={(e) => updatePublishI18nRow(index, { description: e.target.value })}
                        placeholder={zh ? "本地化描述（可选）" : "Localized description (optional)"}
                        disabled={publishBusy}
                      />
                      <button
                        type="button"
                        data-testid={`ability-publish-i18n-remove-${index}`}
                        className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-destructive"
                        onClick={() => setPublishI18nRows((rows) => rows.filter((_, i) => i !== index))}
                        disabled={publishBusy}
                      >
                        {zh ? "删除" : "Remove"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {publishValidationErrors.length > 0 ? (
              <ul className="space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive" data-testid="ability-publish-validation-errors">
                {publishValidationErrors.map((msg) => (
                  <li key={msg}>{msg}</li>
                ))}
              </ul>
            ) : null}
            {publishError ? (
              <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive" data-testid="ability-publish-error">
                {publishError}
              </p>
            ) : null}
            {publishNotice ? (
              <p className="rounded-md border border-primary/40 bg-primary/5 p-3 text-xs text-foreground" data-testid="ability-publish-notice">
                {publishNotice}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                data-testid="ability-publish-submit"
                className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                disabled={publishBusy}
              >
                {publishBusy ? (zh ? "校验 / 发布中…" : "Validating / publishing…") : zh ? "校验并发布" : "Validate and publish"}
              </button>
            </div>
          </form>
        ) : null}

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
                      {ability.surfaces?.length ? (
                        <div
                          className="mt-2 flex flex-wrap items-center gap-1.5"
                          data-testid={`versioned-ability-surfaces-${ability.id}`}
                        >
                          <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                            {t("domainsPage.abilityCatalog.versioned.surfacesLabel")}
                          </span>
                          {ability.surfaces.map((surfaceKey) => {
                            const count = surfaceCountOf(ability, surfaceKey);
                            return (
                              <span
                                key={surfaceKey}
                                className="rounded-full border border-border bg-background px-1.5 py-0.5 text-[0.66rem] text-foreground/80"
                                data-testid={`versioned-ability-surface-${ability.id}-${surfaceKey}`}
                              >
                                {surfaceLabel(surfaceKey)}
                                {count > 1 ? ` ×${count}` : ""}
                              </span>
                            );
                          })}
                        </div>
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
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleAbility(ability.id)}
                        aria-expanded={expanded}
                        className="rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:min-h-11"
                        data-testid={`versioned-ability-expand-${ability.id}`}
                      >
                        {expanded
                          ? t("domainsPage.abilityCatalog.versioned.collapse")
                          : t("domainsPage.abilityCatalog.versioned.inspect")}
                      </button>
                      <a
                        href={abilityHref(ability.id)}
                        className="text-[0.68rem] text-primary no-underline hover:underline"
                        data-testid={`versioned-ability-open-${ability.id}`}
                      >
                        {t("domainsPage.abilityCatalog.versioned.openDetail")} →
                      </a>
                    </div>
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

                          <div className="space-y-2" data-testid="versioned-ability-kit">
                            <div className="text-xs font-medium text-foreground">
                              {t("domainsPage.abilityCatalog.versioned.surfacesTitle")}
                            </div>
                            <div className="grid gap-2 text-[0.78rem] sm:grid-cols-2 xl:grid-cols-4">
                              {(["contract", "toolkit", "components", "dashboards"] as const).map((surfaceKey) => {
                                const names = kitSurfaceNames[surfaceKey] ?? [];
                                const count = surfaceKey === "contract" ? (contractEntries.length > 0 ? 1 : 0) : names.length;
                                return (
                                  <div
                                    key={surfaceKey}
                                    className={`rounded-md border border-border bg-background p-2.5 ${count === 0 ? "opacity-60" : ""}`}
                                    data-testid={`versioned-ability-kit-${surfaceKey}`}
                                  >
                                    <div className="font-medium text-muted-foreground">
                                      {surfaceLabel(surfaceKey)} ({count})
                                    </div>
                                    <div className="mt-1 break-words text-foreground">
                                      {names.length > 0 ? names.join(" · ") : "—"}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                            {manifestHostMount ? (
                              <div className="text-[0.72rem] text-muted-foreground" data-testid="versioned-ability-host-mount">
                                <span className="font-medium">{t("domainsPage.abilityCatalog.versioned.hostMount")}</span>{" "}
                                <span className="font-mono">
                                  {Object.entries(manifestHostMount).map(([key, value]) => `${key}=${String(value)}`).join(" · ")}
                                </span>
                              </div>
                            ) : null}
                          </div>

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

        {/* 能力是主语，形式是定语：规模先报能力/领域/提供包，「实现形式」退到右侧次要位。 */}
        <section
          className="flex flex-wrap items-baseline gap-x-5 gap-y-1 border-y border-border py-2 text-xs text-muted-foreground"
          data-testid="ability-catalog-summary"
        >
          <span className="text-foreground" data-testid="ability-catalog-summary-abilities">
            {t("domainsPage.abilityCatalog.summaryAbilities", { count: all.length })}
          </span>
          <span data-testid="ability-catalog-summary-domains">{t("domainsPage.abilityCatalog.summaryDomains", { count: domainsCount })}</span>
          <span data-testid="ability-catalog-summary-packs">{t("domainsPage.abilityCatalog.summaryPacks", { count: packsCount })}</span>
          <span className="ml-auto" data-testid="ability-catalog-summary-forms">
            {t("domainsPage.abilityCatalog.forms.title")} · {t("domainsPage.abilityCatalog.summarySkills", { count: skillsCount })} · {t("domainsPage.abilityCatalog.summaryToolkits", { count: toolkitsCount })}
          </span>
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
            className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary max-md:min-h-11 max-md:text-base"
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
            className="h-8 w-64 rounded-md border border-border bg-background px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary max-md:min-h-11 max-md:text-base"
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
                    className="ml-auto inline-flex min-h-11 items-center text-[0.8rem] text-muted-foreground no-underline hover:text-primary hover:underline md:min-h-0 md:text-xs"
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
                      className="inline-flex min-h-11 items-center font-mono text-[0.78rem] text-primary no-underline hover:underline md:min-h-0 md:text-[0.7rem]"
                    >
                      {localizePackLabel(a, locale) || t("domainsPage.detail.abilities.pack")} ↗
                    </a>
                  </div>
                ) : null}
                <div className="mt-2 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  {abilityFormGroups(a, locale).length ? (
                    <details className="min-w-0 flex-1" data-testid="ability-card-forms">
                      <summary className="cursor-pointer text-xs text-muted-foreground max-md:py-3.5" data-testid="ability-card-forms-summary">
                        <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em]">{t("domainsPage.abilityCatalog.forms.title")}</span>{" "}
                        {formCountsText(a)}
                      </summary>
                      <p className="mt-1 text-[0.72rem] leading-5 text-muted-foreground">{t("domainsPage.abilityCatalog.forms.note")}</p>
                      {abilityFormGroups(a, locale).map((group) => (
                        <div key={group.kind} className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid={`ability-card-forms-${group.kind}`}>
                          <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{formKindLabel[group.kind]}</span>
                          {group.items.map((item) => (
                            <span key={item} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{item}</span>
                          ))}
                        </div>
                      ))}
                    </details>
                  ) : (
                    <span className="text-xs text-muted-foreground" data-testid="ability-card-forms-none">{t("domainsPage.abilityCatalog.forms.none")}</span>
                  )}
                  <a
                    href={abilityHref(a.id)}
                    data-testid="ability-catalog-explain"
                    className="inline-flex min-h-11 items-center whitespace-nowrap text-[0.8rem] text-primary no-underline hover:underline md:min-h-0 md:text-xs"
                  >
                    {t("domainsPage.abilityCatalog.explainLink")} →
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
        </>
      )}
    </div>
  );
}
