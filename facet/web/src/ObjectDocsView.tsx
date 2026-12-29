// Object documents — the live human face of the versioned object-template
// mechanism. Not a one-off report: templates and instances are read from the
// object store on every request, pinned by id@version + tree digest, with
// change logs and mode document plans visible alongside their content.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { lt, ltFmt } from "./local-i18n";
import { Container, Measure, Rail } from "./Container";

type TemplateRef = { id: string; version: string; digest: string };
type Integrity = {
  ok: boolean;
  errors: { code?: string; message: string; path?: string }[];
  warnings: { code?: string; message: string; path?: string }[];
  checks?: string[];
};
type DocStats = {
  capabilities?: number;
  capabilityStatuses?: Record<string, number>;
  capabilitiesWithSkills?: number;
  capabilitySkillBindings?: number;
  capabilityToolkitBindings?: number;
  boundSkills?: string[];
  boundToolkits?: string[];
  profiles?: number;
  evidence?: number;
  evidenceStatuses?: Record<string, number>;
  gaps?: number;
  nextSteps?: number;
  decisions?: number;
};
type ObjectTemplate = {
  id: string;
  version: string;
  digest: string;
  objectType: string;
  kind: string;
  title: string;
  description?: string;
  status: string;
  latest: boolean;
  fileCount: number | null;
  replacedBy?: TemplateRef | null;
  checks?: string[];
  views?: { id: string; title: string; renderer: string }[];
  integrity?: Integrity;
};
type ModePlanCoverageDoc = {
  id: string;
  title?: string;
  kind?: string;
  required?: boolean;
  status?: string;
  summary?: { domains: number; ok: number; missing: number; invalid: number; templateMismatch: number };
  missingDomains?: string[];
};
type RuntimeIssue = { code?: string; path?: string; message?: string };
type RuntimeRemediation = {
  action: string;
  reason?: string;
  target?: { id: string; version: string } | null;
  codes?: string[];
  fields?: RuntimeIssue[];
};
type RuntimeSummary = {
  total: number;
  present: number;
  missing: number;
  invalid: number;
  pending: number;
  unverified: number;
  notApplicable: number;
  unknown: number;
  required: number;
  requiredPresent: number;
  requiredMissing: number;
  requiredClosedByCanceled?: number;
  autoDrafted: number;
  autoDraftVerifyPassed: number;
  autoDraftVerifyFailed: number;
  autoDraftVerifyPending: number;
  templateDrift: number;
  templateDeprecated: number;
  actionable: number;
  pendingActive?: number;
  pendingStalled?: number;
  pendingByPacketStatus?: Record<string, number>;
  notApplicableByPacketStatus?: Record<string, number>;
  remediationCounts: Record<string, number>;
};
type RuntimeModeSummary = RuntimeSummary & { mode: string; runs: number; packets: number };
type RuntimeWorkstreamSummary = RuntimeSummary & {
  workstreamId: string | null;
  workstreamName: string | null;
  mode: string | null;
  runs: number;
  packets: number;
};
type RuntimeTemplateSummary = RuntimeSummary & {
  ref: string;
  templateId: string | null;
  templateVersion: string | null;
  templateDigest?: string | null;
  modes: string[];
  runs: number;
};
type RuntimeActionable = {
  sprintId: string | null;
  workstreamId: string | null;
  workstreamName: string | null;
  mode: string | null;
  packetId: string | null;
  packetTitle: string | null;
  packetStatus: string | null;
  documentId: string | null;
  title: string | null;
  stage: string | null;
  scope: string;
  required: boolean;
  status: string;
  template: string | null;
  path: string | null;
  remediation: RuntimeRemediation;
  objectIssues: RuntimeIssue[];
  templateDrift: { kind?: string; template?: string; expected?: string; actual?: string } | null;
  templateDeprecation: { kind?: string; template?: string; replacedBy?: { id?: string; version?: string } | null } | null;
};
type RuntimeDocuments = {
  schema: string | null;
  error?: string;
  generatedAt: number | null;
  count?: { workstreams?: number; runs?: number; packets?: number; documents?: number } | null;
  summary: RuntimeSummary | null;
  byMode: Record<string, RuntimeModeSummary>;
  byWorkstream?: Record<string, RuntimeWorkstreamSummary>;
  byTemplate: Record<string, RuntimeTemplateSummary>;
  actionables: RuntimeActionable[];
  actionableTotal: number;
};
function sprintLedgerUrl(filters: {
  mode?: string | null;
  status?: string | null;
  action?: string | null;
  template?: string | null;
  workstream?: string | null;
  sprintId?: string | null;
  packetId?: string | null;
}) {
  const params = new URLSearchParams();
  const map: [keyof typeof filters, string][] = [
    ["mode", "docMode"],
    ["status", "docStatus"],
    ["action", "docAction"],
    ["template", "docTemplate"],
    ["workstream", "docWorkstream"],
    ["sprintId", "docSprint"],
    ["packetId", "docPacket"],
  ];
  for (const [key, param] of map) {
    const value = filters[key];
    if (value) params.set(param, String(value));
  }
  const qs = params.toString();
  return `/sprint${qs ? `?${qs}` : ""}#workstreamDocumentLedger`;
}

type ModePlan = {
  id: string;
  file: string;
  description: string;
  documents: {
    id: string;
    stage: string;
    required: boolean;
    when: string;
    template: TemplateRef;
    templateRef: string;
    title: string;
    objectType: string;
    kind: string;
  }[];
  coverage?: {
    ok: boolean;
    summary: { domains: number; requiredDocuments: number; ok: number; missing: number; invalid: number; templateMismatch: number };
    documents: ModePlanCoverageDoc[];
  };
  runtime?: RuntimeModeSummary | null;
  integrity: { ok: boolean; errors: { code?: string; message: string }[] };
};
type SkillReadinessServer = {
  server: string;
  status: "ready" | "partial" | "missing";
  packs: { packId: string; packName: string }[];
  fullSurface: boolean;
  allowedToolCount: number | null;
  requiredTools: string[];
  missingTools: string[];
  verification: "verified" | "full_surface" | "unmapped" | "no_tools_allowed" | "missing";
};
type SkillReadiness = {
  skillId: string;
  status: "none" | "ready" | "partial" | "missing";
  servers: SkillReadinessServer[];
  missingServers: string[];
  missingTools: { server: string; tool: string }[];
};
type SkillRuntimeSummary = {
  installedPacks: number;
  installedPackNames: string[];
  skills: number;
  ready: number;
  partial: number;
  missing: number;
  none: number;
  requiredServers: number;
  installedServers: number;
  missingServers: number;
  missingServerList: string[];
  note?: string;
};
type SkillReadinessCounts = {
  bound: number;
  ready: number;
  partial: number;
  missing: number;
  none: number;
  unverified: number;
};
type SkillCoverageTriageEntry = {
  capabilityId: string;
  capabilitySummary?: string;
  status?: string | null;
  kind: string;
  reason: string;
};
type SkillCoverage = {
  capabilities: number;
  bound: number;
  unbound: number;
  unboundByKind: Record<string, number>;
  unregistered: number;
  triageEntries: SkillCoverageTriageEntry[];
};
type SkillCoverageLibrary = {
  present: boolean;
  schema: string | null;
  generatedAt: string | null;
  error?: string | null;
  consistent: boolean;
  summary: {
    solutions: number;
    capabilities: number;
    bound: number;
    unbound: number;
    unregistered: number;
    triageKinds: Record<string, number>;
  };
};
type ObjectDocSummary = {
  id: string;
  ref?: string;
  slug?: string;
  title: string;
  version: string | null;
  status: string;
  owner: string | null;
  objectType: string | null;
  kind: string | null;
  domain: string | null;
  domainLabel: string | null;
  domainLabelEn: string | null;
  pack: string | null;
  template: TemplateRef | null;
  templateState: { status: string; latest: boolean; replacedBy?: TemplateRef | null } | null;
  mode: { id: string; stage?: string } | null;
  summary: string;
  stats: DocStats;
  skillDependencies?: { mcpServers: string[]; mcpTools: string[]; missingSkills: number };
  skillReadiness?: SkillReadinessCounts;
  skillCoverage?: SkillCoverage | null;
  integrity: Integrity;
  changelogCount: number;
};
type LibraryPayload = {
  ok: boolean;
  schema: string;
  generatedAt: string;
  store: { source: string };
  counts: {
    templates: number;
    activeTemplates: number;
    instances: number;
    invalidInstances: number;
    byKind: Record<string, number>;
    capabilityDocuments: number;
    domainCapabilityDocuments: number;
    pilotCapabilityDocuments: number;
    capabilityAtoms: number;
    capabilityAtomStatuses: Record<string, number>;
    capabilitiesWithSkills?: number;
    capabilitySkillBindings?: number;
    capabilityToolkitBindings?: number;
    uniqueBoundSkills?: number;
    uniqueBoundToolkits?: number;
    domainCapabilityAtoms: number;
    domainCapabilityAtomStatuses: Record<string, number>;
    profiles: number;
    domainProfiles: number;
    evidence: number;
    domainEvidence: number;
    gaps: number;
    domainGaps: number;
    documentPlanModes?: number;
    uncoveredDomains?: number;
    skillCatalogSkills?: number;
    skillCatalogToolkits?: number;
    skillCatalogWithMcpServers?: number;
    skillCatalogUniqueMcpServers?: number;
    skillCatalogWithMcpTools?: number;
    skillCatalogUniqueMcpTools?: number;
    skillCatalogMcpToolRefs?: number;
    skillRuntimeInstalledPacks?: number;
    skillRuntimeReady?: number;
    skillRuntimePartial?: number;
    skillRuntimeMissing?: number;
    skillRuntimeNone?: number;
    skillRuntimeMissingServers?: number;
    skillCoverageSolutions?: number;
    skillCoverageCapabilities?: number;
    skillCoverageBound?: number;
    skillCoverageUnbound?: number;
    skillCoverageUnregistered?: number;
    runtimeDocumentRuns?: number;
    runtimeDocuments?: number;
    runtimeDocumentPresent?: number;
    runtimeDocumentRequiredMissing?: number;
    runtimeDocumentInvalid?: number;
    runtimeDocumentDrift?: number;
    runtimeDocumentDeprecated?: number;
    runtimeDocumentActionable?: number;
  };
  skillCatalog?: {
    schema: string;
    generatedAt?: string | null;
    skills: number;
    toolkits: number;
    withMcpServers: number;
    uniqueMcpServers?: number;
    withMcpTools?: number;
    uniqueMcpTools?: number;
    mcpToolRefs?: number;
  } | null;
  skillRuntime?: SkillRuntimeSummary | null;
  skillCoverage?: SkillCoverageLibrary | null;
  documentCoverage?: { modeId: string; domains: number; requiredDocuments: number; ok: number; missing: number; invalid: number; templateMismatch: number; allCovered: boolean }[];
  templates: ObjectTemplate[];
  modes: ModePlan[];
  instances: ObjectDocSummary[];
  runtimeDocuments?: RuntimeDocuments | null;
};
type CapabilityBlock = { id: string; summary: string; status: string; roles?: string[]; skills?: string[]; toolkits?: string[] };
type ProfileBlock = {
  role: string;
  required: string[];
  optional: string[];
  permissions?: string[];
  budget: { maxTokens: number; maxOptional?: number };
};
type EvidenceBlock = { claim: string; source?: string; status: string };
type DecisionBlock = { decision: string; consequence?: string };
type Blocks = {
  summary?: string;
  capabilities?: CapabilityBlock[];
  profiles?: ProfileBlock[];
  evidence?: EvidenceBlock[];
  gaps?: string[];
  next_steps?: string[];
  decisions?: DecisionBlock[];
};
type TemplateDetail = {
  id: string;
  version: string;
  digest: string;
  kind: string;
  title: string;
  description?: string;
  status: string;
  latest: boolean;
  replacedBy?: TemplateRef | null;
  checks?: string[];
  views?: { id: string; title: string; renderer: string }[];
  blocksSchema?: unknown;
  prompt?: string | null;
  error?: { code?: string; message: string };
};
type ObjectDocDetail = ObjectDocSummary & {
  blocks: Blocks;
  refs: { id?: string; path: string }[];
  changelog: { version?: string; change?: string; date?: string }[];
  migrations?: unknown[];
  templateDetail: TemplateDetail | null;
};
type SkillDetail = {
  id: string;
  name: string;
  description: string;
  sources: string[];
  mcpServers: string[];
  mcpTools: string[];
  mcpToolsByServer?: Record<string, string[]>;
  packId?: string;
  packName?: string;
  missing?: boolean;
};
type DetailPayload = {
  ok: boolean;
  schema: string;
  generatedAt: string;
  store: { source: string };
  skillCatalog?: LibraryPayload["skillCatalog"];
  skillDetails?: Record<string, SkillDetail>;
  skillReadiness?: Record<string, SkillReadiness>;
  skillReadinessSummary?: SkillReadinessCounts;
  document: ObjectDocDetail;
};

const KIND_LABELS: Record<string, string> = {
  "capability-solution": "能力方案",
  "architecture-spec": "架构规格",
  "module-spec": "模块规格",
  "change-summary": "变更摘要",
};
const CAP_STATUS: Record<string, string> = { declared: "已声明", prototype: "试点", planned: "规划中" };
const EVIDENCE_STATUS: Record<string, string> = { verified: "已验证", "source-reviewed": "来源审阅", unverified: "未验证" };
const DOC_STATUS: Record<string, string> = { draft: "草稿", review: "待评审", approved: "已批准", archived: "已归档" };
const TEMPLATE_STATUS: Record<string, string> = { active: "活跃", deprecated: "已废弃" };
const TRIAGE_KIND_LABELS: Record<string, string> = {
  "platform-property": "平台属性",
  "external-service": "外部服务",
  "skill-gap": "技能缺口",
  planned: "规划中",
  unregistered: "未登记分诊",
};

function triageKindLabel(kind: string | null | undefined) {
  return lt(TRIAGE_KIND_LABELS[kind || "unregistered"] || kind || "unregistered");
}

function formatTriageKinds(kinds: Record<string, number> | undefined) {
  const order = ["platform-property", "external-service", "skill-gap", "planned", "unregistered"];
  const parts: string[] = [];
  for (const kind of order) {
    if (kinds?.[kind]) parts.push(`${triageKindLabel(kind)} ${kinds[kind]}`);
  }
  return parts.join(" · ");
}

function useZh() {
  const { i18n } = useTranslation();
  return String(i18n.resolvedLanguage || i18n.language || "zh").toLowerCase().startsWith("zh");
}

function kindLabel(kind: string | null) {
  if (!kind) return lt("对象");
  return lt(KIND_LABELS[kind] || kind);
}

function statusLabel(kind: string, value: string) {
  const table = kind === "capability" ? CAP_STATUS : kind === "evidence" ? EVIDENCE_STATUS : kind === "template" ? TEMPLATE_STATUS : DOC_STATUS;
  return lt(table[value] || value);
}

function statusTone(value: string) {
  if (value === "approved" || value === "declared" || value === "verified" || value === "active") return "border-primary/45 text-primary";
  if (value === "prototype" || value === "review" || value === "source-reviewed" || value === "draft") return "border-warning/55 text-warning";
  if (value === "planned" || value === "archived" || value === "deprecated") return "border-border text-muted-foreground";
  return "border-border text-muted-foreground";
}

function Pill({ children, tone = "border-border text-muted-foreground" }: { children: ReactNode; tone?: string }) {
  return <span className={`inline-flex max-w-full items-center truncate rounded-full border px-2 py-0.5 text-[0.7rem] leading-4 ${tone}`}>{children}</span>;
}

function shortDigest(digest?: string | null) {
  if (!digest) return "—";
  const hash = digest.startsWith("sha256:") ? digest.slice(7) : digest;
  return `${hash.slice(0, 10)}…`;
}

function docDomainLabel(doc: { domain?: string | null; domainLabel?: string | null; domainLabelEn?: string | null }, zh: boolean) {
  if (!doc.domain) return null;
  return zh ? doc.domainLabel || doc.domain : doc.domainLabelEn || doc.domainLabel || doc.domain;
}

function docTemplateText(doc: ObjectDocSummary) {
  if (!doc.template) return "—";
  return `${doc.template.id}@${doc.template.version}`;
}

function docRef(doc: ObjectDocSummary) {
  return doc.ref || doc.id;
}

function docHref(doc: ObjectDocSummary) {
  return `#/objects/${encodeURIComponent(docRef(doc))}`;
}

function stripPrefix(value: string) {
  const i = value.indexOf(":");
  return i >= 0 ? value.slice(i + 1) : value;
}

function Metric({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="rounded-lg border border-border bg-background/60 px-3 py-2">
      <div className="font-mono text-lg font-semibold leading-6 tracking-tight">{value}</div>
      <div className="mt-0.5 text-[0.7rem] text-muted-foreground">{label}</div>
    </div>
  );
}

function DocumentCard({ doc, zh }: { doc: ObjectDocSummary; zh: boolean }) {
  const domain = docDomainLabel(doc, zh);
  const stats = doc.stats || {};
  const isCapability = doc.kind === "capability-solution";
  const declared = stats.capabilityStatuses?.declared ?? 0;
  const planned = stats.capabilityStatuses?.planned ?? 0;
  const prototype = stats.capabilityStatuses?.prototype ?? 0;
  return (
    <li className="min-w-0" data-testid={`object-card-${doc.id}`}>
      <a
        href={docHref(doc)}
        className="group flex h-full min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 text-inherit no-underline transition-colors hover:border-primary/50 hover:bg-muted/20"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {domain ? <Pill tone="border-primary/35 text-primary">{domain}</Pill> : <Pill>{lt("试点")}</Pill>}
          {!isCapability ? <Pill>{kindLabel(doc.kind)}</Pill> : null}
          <Pill tone={statusTone(doc.status)}>{statusLabel("doc", doc.status)}</Pill>
          {!doc.integrity.ok ? <Pill tone="border-destructive/50 text-destructive">{lt("校验异常")}</Pill> : null}
        </div>
        <div className="min-w-0">
          <h2 className="text-base font-semibold leading-6 tracking-tight group-hover:text-primary">{doc.title}</h2>
          <p className="mt-1.5 line-clamp-3 text-sm leading-6 text-muted-foreground">{doc.summary || lt("暂无摘要")}</p>
        </div>
        {isCapability ? (
          <div className="flex flex-wrap gap-1.5 text-[0.72rem]">
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono">{stats.capabilities ?? 0} {lt("能力")}</span>
            <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-primary">{declared} {lt("已声明")}</span>
            {prototype ? <span className="rounded-md bg-warning/10 px-1.5 py-0.5 font-mono text-warning">{prototype} {lt("试点")}</span> : null}
            {planned ? <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-muted-foreground">{planned} {lt("规划中")}</span> : null}
            {(stats.capabilitySkillBindings ?? 0) > 0 ? (
              <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-primary" title={`${stats.capabilitiesWithSkills ?? 0}/${stats.capabilities ?? 0} ${lt("个能力已绑定")}`}>
                {stats.capabilitySkillBindings} {lt("技能绑定")}
              </span>
            ) : null}
            {doc.skillCoverage ? (
              <span
                className={`rounded-md px-1.5 py-0.5 font-mono ${doc.skillCoverage.unbound > 0 || doc.skillCoverage.unregistered > 0 ? "bg-warning/10 text-warning" : "bg-primary/10 text-primary"}`}
                title={doc.skillCoverage.unbound > 0 ? formatTriageKinds(doc.skillCoverage.unboundByKind) : lt("全部能力已绑定技能")}
              >
                {lt("技能覆盖")} {doc.skillCoverage.bound}/{doc.skillCoverage.capabilities}
                {doc.skillCoverage.unbound > 0 ? ` · ${doc.skillCoverage.unbound} ${lt("未绑定已分诊")}` : ""}
              </span>
            ) : null}
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono">{stats.profiles ?? 0} {lt("岗位")}</span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono">{stats.gaps ?? 0} {lt("缺口")}</span>
          </div>
        ) : null}
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3 text-[0.72rem] text-muted-foreground">
          <span className="min-w-0 truncate font-mono" title={doc.template?.digest}>
            {docTemplateText(doc)} · {shortDigest(doc.template?.digest)}
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 font-mono">
            {doc.version ? `v${doc.version}` : ""}
            <span className="text-primary transition-transform group-hover:translate-x-0.5" aria-hidden>→</span>
          </span>
        </div>
      </a>
    </li>
  );
}

export function ObjectDocsView() {
  const zh = useZh();
  const [data, setData] = useState<LibraryPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const initialParams = (typeof window !== "undefined" ? window.location.hash.split("?")[1] || "" : "");
  const [hashQuery, setHashQuery] = useState(initialParams);
  const initialQuery = useMemo(() => new URLSearchParams(initialParams), [initialParams]);
  const [domainFilter, setDomainFilter] = useState(initialQuery.get("domain") || "");
  const [kindFilter, setKindFilter] = useState(initialQuery.get("kind") || "all");
  const [runtimeActionFilter, setRuntimeActionFilter] = useState("all");
  const [runtimeModeFilter, setRuntimeModeFilter] = useState("all");

  useEffect(() => {
    const onHash = () => setHashQuery(window.location.hash.split("?")[1] || "");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(hashQuery);
    setDomainFilter(params.get("domain") || "");
    setKindFilter(params.get("kind") || "all");
  }, [hashQuery]);

  useEffect(() => {
    void reload;
    const ctrl = new AbortController();
    setError(null);
    fetch("/api/object-documents", { signal: ctrl.signal })
      .then(async (r) => {
        const payload = await r.json().catch(() => null);
        if (!r.ok || !payload?.ok) {
          throw new Error(payload?.detail || payload?.error || `HTTP ${r.status}`);
        }
        return payload as LibraryPayload;
      })
      .then((payload) => setData(payload))
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(String(err?.message || err));
      });
    return () => ctrl.abort();
  }, [reload]);

  const counts = data?.counts;
  const kindOptions = useMemo(() => {
    const byKind = counts?.byKind || {};
    return [
      { id: "all", label: `${lt("全部对象")} ${counts?.instances ?? 0}` },
      ...Object.entries(byKind).map(([kind, n]) => ({ id: kind, label: `${kindLabel(kind)} ${n}` })),
    ];
  }, [counts]);

  const filtered = useMemo(() => {
    const list = data?.instances ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((doc) => {
      if (kindFilter !== "all" && doc.kind !== kindFilter) return false;
      if (domainFilter && doc.domain !== domainFilter) return false;
      if (!q) return true;
      return [doc.id, doc.title, doc.summary, doc.domain, doc.domainLabel, doc.kind, doc.pack]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [data, kindFilter, domainFilter, query]);
  const runtime = data?.runtimeDocuments?.summary ? data.runtimeDocuments : null;
  const runtimeTemplates = useMemo(() => (
    runtime
      ? Object.values(runtime.byTemplate || {}).sort((a, b) => (
          (Number(b.actionable) || 0) - (Number(a.actionable) || 0)
          || (Number(b.invalid) || 0) - (Number(a.invalid) || 0)
          || String(a.ref).localeCompare(String(b.ref))
        ))
      : []
  ), [runtime]);
  const runtimeWorkstreams = useMemo(() => (
    runtime
      ? Object.values(runtime.byWorkstream || {}).sort((a, b) => (
          (Number(b.actionable) || 0) - (Number(a.actionable) || 0)
          || (Number(b.invalid) || 0) - (Number(a.invalid) || 0)
          || String(a.workstreamName || a.workstreamId || "").localeCompare(String(b.workstreamName || b.workstreamId || ""))
        ))
      : []
  ), [runtime]);
  const runtimeActions = useMemo(() => (
    Object.keys(runtime?.summary?.remediationCounts || {}).sort((a, b) => (
      (Number(runtime?.summary?.remediationCounts?.[b]) || 0) - (Number(runtime?.summary?.remediationCounts?.[a]) || 0)
      || a.localeCompare(b)
    ))
  ), [runtime]);
  const runtimeModes = useMemo(() => (
    Array.from(new Set((runtime?.actionables || []).map((a) => a.mode).filter((m): m is string => Boolean(m)))).sort()
  ), [runtime]);
  const filteredActionables = useMemo(() => (
    (runtime?.actionables || []).filter((a) => (
      (runtimeActionFilter === "all" || a.remediation?.action === runtimeActionFilter)
      && (runtimeModeFilter === "all" || a.mode === runtimeModeFilter)
    ))
  ), [runtime, runtimeActionFilter, runtimeModeFilter]);

  if (error && !data) {
    return (
      <Container className="space-y-4">
        <header className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">{lt("方案对象")}</h1>
        </header>
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm" role="alert">
          <div className="font-medium">{lt("对象库暂时不可用")}</div>
          <p className="mt-1 text-muted-foreground">{error}</p>
          <button type="button" onClick={() => setReload((n) => n + 1)} className="mt-3 rounded-md border border-border px-3 py-1.5 text-xs hover:border-primary/50">
            {lt("重试")}
          </button>
        </div>
      </Container>
    );
  }

  if (!data || !counts) {
    return (
      <Container className="space-y-4" aria-busy="true">
        <div className="h-8 w-44 animate-pulse rounded bg-muted" />
        <div className="h-4 w-full max-w-3xl animate-pulse rounded bg-muted" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-20 animate-pulse rounded-lg bg-muted" />)}
        </div>
        <div className="h-24 animate-pulse rounded-xl bg-muted" />
      </Container>
    );
  }

  const domainSeen = new Set((data.instances || []).map((d) => d.domain).filter(Boolean));
  const domainName = filtered[0] && docDomainLabel(filtered[0], zh);

  return (
    <Container className="space-y-8">
      <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex items-center gap-2 text-[0.68rem] font-semibold uppercase tracking-[0.18em] text-primary">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-primary" />
            {lt("OBJECT TEMPLATE · 可迭代对象")}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{lt("方案对象")}</h1>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
            {lt("不是一次性文档：每个方案都是一个可寻址、可版本化、可校验的对象实例，固定引用模板版本与摘要；模板或实例更新后，这里实时反映最新版本与变更记录。")}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 text-xs">
          <a href="#/domains" className="text-primary no-underline hover:underline">{lt("领域方案")} →</a>
          <a href="#/abilities" className="text-primary no-underline hover:underline">{lt("能力目录")} →</a>
        </div>
      </header>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="object-doc-stats">
        <Metric value={counts.domainCapabilityDocuments} label={lt("领域能力方案")} />
        <Metric value={counts.domainCapabilityAtoms} label={lt("领域能力原子")} />
        <Metric value={counts.templates} label={`${lt("模板版本")} · ${counts.instances} ${lt("对象实例")}`} />
        <Metric
          value={counts.invalidInstances === 0 ? `${counts.instances}/${counts.instances}` : `${counts.instances - counts.invalidInstances}/${counts.instances}`}
          label={lt("实例校验通过")}
        />
        <div className="col-span-2 flex flex-wrap items-center gap-1.5 md:col-span-4" data-testid="object-skill-summary">
          <Pill>{lt("技能目录")} {counts.skillCatalogSkills ?? 0} skills · {counts.skillCatalogToolkits ?? 0} toolkits</Pill>
          <Pill tone="border-primary/35 text-primary">
            {lt("能力技能绑定")} {counts.capabilitySkillBindings ?? 0}（{counts.capabilitiesWithSkills ?? 0}/{counts.capabilityAtoms ?? 0} {lt("能力")} · {counts.uniqueBoundSkills ?? 0} {lt("个技能")}）
          </Pill>
          {data.skillCoverage ? (
            <Pill
              tone={
                !data.skillCoverage.consistent || data.skillCoverage.summary.unregistered > 0
                  ? "border-destructive/50 text-destructive"
                  : data.skillCoverage.summary.unbound > 0
                    ? "border-warning/55 text-warning"
                    : "border-primary/35 text-primary"
              }
            >
              {lt("领域能力技能覆盖")} {data.skillCoverage.summary.bound}/{data.skillCoverage.summary.capabilities}
              {data.skillCoverage.summary.unbound > 0
                ? ` · ${data.skillCoverage.summary.unbound} ${lt("未绑定已分诊")}（${formatTriageKinds(data.skillCoverage.summary.triageKinds)}）`
                : ` · ${lt("全部已绑定")}`}
              {!data.skillCoverage.present ? ` · ${lt("覆盖快照缺失")}` : !data.skillCoverage.consistent ? ` · ${lt("覆盖快照与实例不一致")}` : ""}
              {data.skillCoverage.summary.unregistered > 0 ? ` · ${data.skillCoverage.summary.unregistered} ${lt("未登记分诊")}` : ""}
            </Pill>
          ) : null}
          {(counts.skillCatalogWithMcpServers ?? 0) > 0 ? (
            <Pill tone="border-warning/55 text-warning">
              {ltFmt("技能 MCP 依赖：{{0}} 技能 → {{1}} servers · {{2}} 技能 → {{3}} tool refs（{{4}} unique）", [
                counts.skillCatalogWithMcpServers ?? 0,
                counts.skillCatalogUniqueMcpServers ?? 0,
                counts.skillCatalogWithMcpTools ?? 0,
                counts.skillCatalogMcpToolRefs ?? 0,
                counts.skillCatalogUniqueMcpTools ?? 0,
              ])}
            </Pill>
          ) : null}
          {data.skillRuntime ? (
            <Pill
              tone={
                data.skillRuntime.missing > 0
                  ? "border-destructive/50 text-destructive"
                  : data.skillRuntime.partial > 0
                    ? "border-warning/55 text-warning"
                    : "border-primary/35 text-primary"
              }
            >
              {data.skillRuntime.installedPacks === 0
                ? ltFmt("运行态 MCP 就绪：0/{{0}}（未检测到已安装 pack；依赖技能均缺少声明 server）", [data.skillRuntime.skills - data.skillRuntime.none])
                : ltFmt("运行态 MCP 就绪：{{0}} 就绪 · {{1}} 受限 · {{2}} 缺 server（已装 {{3}} pack / {{4}} server）", [
                    data.skillRuntime.ready,
                    data.skillRuntime.partial,
                    data.skillRuntime.missing,
                    data.skillRuntime.installedPacks,
                    data.skillRuntime.installedServers,
                  ])}
            </Pill>
          ) : null}
          {runtime ? (
            <Pill
              tone={
                (runtime.summary?.invalid || 0) > 0 || (runtime.summary?.templateDeprecated || 0) > 0
                  ? "border-destructive/50 text-destructive"
                  : (runtime.summary?.actionable || 0) > 0
                    ? "border-warning/55 text-warning"
                    : "border-primary/35 text-primary"
              }
            >
              <span data-testid="runtime-doc-summary">
                {ltFmt("运行态文档产出：{{0}}/{{1}} 已产出 · 必选缺失 {{2}} · 待处理 {{3}} · 模板漂移 {{4}} · 模板弃用 {{5}}", [
                  runtime.summary?.present ?? 0,
                  runtime.summary?.total ?? 0,
                  runtime.summary?.requiredMissing ?? 0,
                  runtime.summary?.actionable ?? 0,
                  runtime.summary?.templateDrift ?? 0,
                  runtime.summary?.templateDeprecated ?? 0,
                ])}
              </span>
            </Pill>
          ) : null}
        </div>
      </section>

      <section className="grid gap-3 rounded-xl border border-border bg-muted/20 p-4 md:grid-cols-2 lg:grid-cols-4" data-testid="object-mechanism">
        <div className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/40 bg-primary/10 font-mono text-[0.7rem] text-primary">1</span>
          <div className="min-w-0">
            <div className="text-sm font-medium">{lt("Mode 声明文档计划")}</div>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{lt("Tide mode 声明阶段需要哪些文档与模板，固定到 id@version + digest。")}</p>
          </div>
        </div>
        <div className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/40 bg-primary/10 font-mono text-[0.7rem] text-primary">2</span>
          <div className="min-w-0">
            <div className="text-sm font-medium">{lt("模板是不可变对象")}</div>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{lt("模板包按版本与摘要发布；修改只能发新版本，旧实例继续可复现。")}</p>
          </div>
        </div>
        <div className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/40 bg-primary/10 font-mono text-[0.7rem] text-primary">3</span>
          <div className="min-w-0">
            <div className="text-sm font-medium">{lt("实例记录迭代")}</div>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{lt("内容真源是 instance.json 的 blocks；changelog、模板升级与迁移都留在对象上。")}</p>
          </div>
        </div>
        <div className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/40 bg-primary/10 font-mono text-[0.7rem] text-primary">4</span>
          <div className="min-w-0">
            <div className="text-sm font-medium">{lt("模板驱动生成与门禁")}</div>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{lt("文档计划 + 模板 prompt/schema/checks 驱动生成；能力 skills/toolkits 必须解析到技能目录（未知技能 fail-closed），校验失败带错误重试，合规才入库；新领域缺文档或模板漂移会被覆盖门禁阻断。")}</p>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap items-center gap-1.5" data-testid="object-kind-filter">
            {kindOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setKindFilter(opt.id)}
                aria-pressed={kindFilter === opt.id}
                className={`inline-flex min-h-7 items-center rounded-full border px-2.5 py-1 text-xs transition-colors ${
                  kindFilter === opt.id ? "border-primary/50 bg-primary/5 text-foreground" : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {domainFilter ? (
              <button
                type="button"
                onClick={() => { setDomainFilter(""); window.history.replaceState(null, "", "#/objects"); }}
                className="inline-flex min-h-7 items-center gap-1 rounded-full border border-primary/40 bg-primary/5 px-2.5 py-1 text-xs text-primary"
                title={lt("清除领域筛选")}
              >
                {domainName || domainFilter} <span aria-hidden>×</span>
              </button>
            ) : null}
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={lt("搜索方案、领域、能力…")}
              aria-label={lt("搜索方案、领域、能力…")}
              className="h-8 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus:border-primary/60 sm:w-56"
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            {lt("没有匹配的方案对象")}
            {domainSeen.size ? <div className="mt-2 text-xs">{lt("试试清除筛选或搜索其他关键词。")}</div> : null}
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="object-doc-list">
            {filtered.map((doc) => <DocumentCard key={doc.slug || docRef(doc)} doc={doc} zh={zh} />)}
          </ul>
        )}
      </section>

      <section className="grid gap-5 border-t border-border pt-6 lg:grid-cols-2" data-testid="object-mechanism-registry">
        <div className="min-w-0 space-y-3">
          <div>
            <h2 className="text-base font-semibold">{lt("预制模板与版本")}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{lt("同一模板版本不可原地修改；升级模板会生成新版本并可通过 replacedBy 指向新版本。")}</p>
          </div>
          <ul className="space-y-2">
            {data.templates.map((t) => (
              <li key={`${t.id}@${t.version}`} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium">{t.title}</span>
                  <Pill tone={statusTone(t.status)}>{statusLabel("template", t.status)}</Pill>
                  {t.latest ? <Pill tone="border-primary/35 text-primary">{lt("最新可用")}</Pill> : null}
                  {!t.integrity?.ok ? <Pill tone="border-destructive/50 text-destructive">{lt("校验异常")}</Pill> : null}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[0.72rem] text-muted-foreground">
                  <span>{t.id}@{t.version}</span>
                  <span title={t.digest}>sha256:{shortDigest(t.digest).replace("…", "")}</span>
                  {typeof t.fileCount === "number" ? <span>{t.fileCount} {lt("文件")}</span> : null}
                </div>
                {t.description ? <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{t.description}</p> : null}
                {t.replacedBy ? (
                  <p className="mt-1 text-[0.72rem] text-muted-foreground">
                    {lt("已由")} <span className="font-mono">{t.replacedBy.id}@{t.replacedBy.version}</span> {lt("替代")}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
        <div className="min-w-0 space-y-3">
          <div>
            <h2 className="text-base font-semibold">{lt("Mode 文档计划")}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{lt("模式决定在哪个阶段产出什么文档；每份文档都固定到一个具体的模板版本与摘要。")}</p>
          </div>
          <ul className="space-y-2">
            {data.modes.map((m) => (
              <li key={m.id} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-medium">{m.id}</span>
                  <Pill>{m.documents.length} {lt("文档")}</Pill>
                  {!m.integrity.ok ? <Pill tone="border-destructive/50 text-destructive">{lt("计划异常")}</Pill> : null}
                </div>
                {m.description ? <p className="mt-1 text-xs leading-5 text-muted-foreground">{m.description}</p> : null}
                {m.runtime ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid={`mode-runtime-${m.id}`}>
                    <Pill tone="border-primary/35 text-primary">
                      {ltFmt("运行态 {{0}} Run · {{1}} 包 · 文档 {{2}}/{{3}}", [m.runtime.runs, m.runtime.packets, m.runtime.present, m.runtime.total])}
                    </Pill>
                    {(m.runtime.requiredMissing || 0) > 0 ? <Pill tone="border-destructive/50 text-destructive">{lt("必选缺失")} {m.runtime.requiredMissing}</Pill> : null}
                    {(m.runtime.invalid || 0) > 0 ? <Pill tone="border-destructive/50 text-destructive">{lt("校验异常")} {m.runtime.invalid}</Pill> : null}
                    {(m.runtime.templateDrift || 0) > 0 ? <Pill tone="border-warning/55 text-warning">{lt("模板漂移")} {m.runtime.templateDrift}</Pill> : null}
                    {(m.runtime.templateDeprecated || 0) > 0 ? <Pill tone="border-warning/55 text-warning">{lt("模板弃用")} {m.runtime.templateDeprecated}</Pill> : null}
                    {(m.runtime.actionable || 0) > 0 ? <Pill>{lt("待处理")} {m.runtime.actionable}</Pill> : null}
                    <a href={sprintLedgerUrl({ mode: m.id })} className="text-[0.7rem] text-primary no-underline hover:underline">{lt("在台账筛选")} →</a>
                  </div>
                ) : null}
                {m.coverage ? (
                  <div className="mt-2 space-y-1.5" data-testid={`mode-coverage-${m.id}`}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Pill tone={m.coverage.ok ? "border-primary/45 text-primary" : "border-destructive/50 text-destructive"}>
                        {lt("领域覆盖")} {m.coverage.summary.ok}/{m.coverage.summary.domains}
                      </Pill>
                      {m.coverage.summary.missing > 0 ? (
                        <Pill tone="border-destructive/50 text-destructive">{lt("缺文档")} {m.coverage.summary.missing}</Pill>
                      ) : null}
                      {m.coverage.summary.invalid > 0 ? (
                        <Pill tone="border-destructive/50 text-destructive">{lt("校验异常")} {m.coverage.summary.invalid}</Pill>
                      ) : null}
                      {m.coverage.summary.templateMismatch > 0 ? (
                        <Pill tone="border-warning/55 text-warning">{lt("模板漂移")} {m.coverage.summary.templateMismatch}</Pill>
                      ) : null}
                    </div>
                    {m.coverage.ok ? (
                      <p className="text-[0.72rem] leading-5 text-muted-foreground">
                        {lt("每个目录领域都有固定模板摘要的合规文档；新领域会先在此显示缺失，补齐后自动通过。")}
                      </p>
                    ) : (
                      <p className="break-words text-[0.72rem] leading-5 text-destructive">
                        {lt("待补齐领域")}：
                        {m.coverage.documents
                          .flatMap((d) => (d.missingDomains || []).map((domainId) => `${domainId}(${d.id})`))
                          .join("、") || lt("存在校验异常或模板漂移的领域")}
                      </p>
                    )}
                  </div>
                ) : null}
                <ul className="mt-2 space-y-1.5">
                  {m.documents.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.72rem]">
                      <span className="font-medium">{d.title}</span>
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono">{d.stage}</span>
                      <span className="rounded border border-border px-1.5 py-0.5 text-muted-foreground">{d.required ? lt("必选") : lt("可选")}</span>
                      <span className="min-w-0 truncate font-mono text-muted-foreground" title={`${d.template.id}@${d.template.version} ${d.template.digest}`}>
                        {d.template.id}@{d.template.version}
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {runtime ? (
        <section className="space-y-4 border-t border-border pt-6" data-testid="runtime-document-ledger">
          <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
            <div>
              <h2 className="text-base font-semibold">{lt("运行态文档产出")}</h2>
              <p className="mt-0.5 max-w-3xl text-xs leading-5 text-muted-foreground">
                {lt("汇总各 Workstream / Run / Packet 实际产出的模式文档：模板 pin、自动起草、验证回执、模板漂移/弃用与可执行的处置建议。数据与 /sprint 的文档台账同源。")}
              </p>
            </div>
            <a href="/sprint" className="shrink-0 text-xs text-primary no-underline hover:underline">{lt("在 Sprint 看板查看完整台账")} →</a>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Pill tone="border-primary/35 text-primary">
              {ltFmt("Run {{0}} · Packet {{1}} · 文档 {{2}}", [
                data.counts.runtimeDocumentRuns ?? 0,
                runtime.count?.packets ?? 0,
                runtime.summary?.total ?? 0,
              ])}
            </Pill>
            <Pill>{lt("已产出")} {runtime.summary?.present ?? 0}</Pill>
            <Pill tone={(runtime.summary?.requiredMissing || 0) > 0 ? "border-destructive/50 text-destructive" : undefined}>
              {lt("必选缺失")} {runtime.summary?.requiredMissing ?? 0}
            </Pill>
            <Pill tone={(runtime.summary?.requiredClosedByCanceled || 0) > 0 ? "border-warning/55 text-warning" : undefined}>
              {lt("取消包关闭必选")} {runtime.summary?.requiredClosedByCanceled ?? 0}
            </Pill>
            <Pill>{lt("自动起草")} {runtime.summary?.autoDrafted ?? 0}</Pill>
            <Pill tone={(runtime.summary?.pendingStalled || 0) > 0 ? "border-warning/55 text-warning" : undefined}>
              {lt("pending 进行中/停滞")} {runtime.summary?.pendingActive ?? 0}/{runtime.summary?.pendingStalled ?? 0}
            </Pill>
            <Pill>{lt("verify 通过/失败/待定")} {runtime.summary?.autoDraftVerifyPassed ?? 0}/{runtime.summary?.autoDraftVerifyFailed ?? 0}/{runtime.summary?.autoDraftVerifyPending ?? 0}</Pill>
            <Pill tone={(runtime.summary?.templateDrift || 0) > 0 ? "border-warning/55 text-warning" : undefined}>
              {lt("模板漂移")} {runtime.summary?.templateDrift ?? 0}
            </Pill>
            <Pill tone={(runtime.summary?.templateDeprecated || 0) > 0 ? "border-warning/55 text-warning" : undefined}>
              {lt("模板弃用")} {runtime.summary?.templateDeprecated ?? 0}
            </Pill>
            {Object.entries(runtime.summary?.remediationCounts || {}).map(([action, count]) => (
              <Pill key={action} tone={action === "fix_document" || action === "migrate_instance" ? "border-warning/55 text-warning" : undefined}>
                <span className="font-mono">{action}</span> {count}
              </Pill>
            ))}
          </div>
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold">{lt("按模板汇总")}</h3>
              {runtimeTemplates.length === 0 ? (
                <p className="text-xs text-muted-foreground">{lt("暂无运行态文档产出")}</p>
              ) : (
                <ul className="space-y-2">
                  {runtimeTemplates.map((t) => (
                    <li key={t.ref} className="rounded-lg border border-border p-2.5 text-[0.72rem]" data-testid={`runtime-template-${t.ref}`}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-medium">{t.ref}</span>
                        {t.modes?.length ? <span className="text-muted-foreground">{t.modes.join(" · ")}</span> : null}
                        <Pill>{t.present}/{t.total}</Pill>
                        {(t.requiredMissing || 0) > 0 ? <Pill tone="border-destructive/50 text-destructive">{lt("必选缺失")} {t.requiredMissing}</Pill> : null}
                        {(t.templateDrift || 0) > 0 ? <Pill tone="border-warning/55 text-warning">{lt("漂移")} {t.templateDrift}</Pill> : null}
                        {(t.templateDeprecated || 0) > 0 ? <Pill tone="border-warning/55 text-warning">{lt("弃用")} {t.templateDeprecated}</Pill> : null}
                        {(t.actionable || 0) > 0 ? <Pill>{lt("待处理")} {t.actionable}</Pill> : null}
                      </div>
                      <div className="mt-1 text-muted-foreground">
                        {ltFmt("Run {{0}} · 已产出 {{1}} · 自动起草 {{2}} · verify 通过/失败/待定 {{3}}/{{4}}/{{5}}", [
                          t.runs,
                          t.present,
                          t.autoDrafted,
                          t.autoDraftVerifyPassed,
                          t.autoDraftVerifyFailed,
                          t.autoDraftVerifyPending,
                        ])}
                        {" · "}
                        <a href={sprintLedgerUrl({ template: t.ref })} className="text-primary no-underline hover:underline">{lt("下钻模板台账")} →</a>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold">{lt("按 Workstream 汇总")}</h3>
              {runtimeWorkstreams.length === 0 ? (
                <p className="text-xs text-muted-foreground">{lt("暂无按 Workstream 汇总的运行态文档")}</p>
              ) : (
                <ul className="space-y-2">
                  {runtimeWorkstreams.map((w) => {
                    const key = w.workstreamId || "(standalone)";
                    return (
                      <li key={key} className="rounded-lg border border-border p-2.5 text-[0.72rem]" data-testid={`runtime-workstream-${key}`}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{w.workstreamName || w.workstreamId || lt("独立运行")}</span>
                          {w.workstreamId && w.workstreamName ? <span className="font-mono text-muted-foreground">{w.workstreamId}</span> : null}
                          {w.mode ? <span className="font-mono text-muted-foreground">{w.mode}</span> : null}
                          <Pill>{w.present}/{w.total}</Pill>
                          {(w.requiredMissing || 0) > 0 ? <Pill tone="border-destructive/50 text-destructive">{lt("必选缺失")} {w.requiredMissing}</Pill> : null}
                          {(w.invalid || 0) > 0 ? <Pill tone="border-destructive/50 text-destructive">{lt("校验异常")} {w.invalid}</Pill> : null}
                          {(w.templateDrift || 0) > 0 ? <Pill tone="border-warning/55 text-warning">{lt("漂移")} {w.templateDrift}</Pill> : null}
                          {(w.templateDeprecated || 0) > 0 ? <Pill tone="border-warning/55 text-warning">{lt("弃用")} {w.templateDeprecated}</Pill> : null}
                          {(w.actionable || 0) > 0 ? <Pill>{lt("待处理")} {w.actionable}</Pill> : null}
                        </div>
                        <div className="mt-1 text-muted-foreground">
                          {ltFmt("Run {{0}} · Packet {{1}} · 已产出 {{2}} · 自动起草 {{3}} · verify 通过/失败/待定 {{4}}/{{5}}/{{6}}", [
                            w.runs,
                            w.packets,
                            w.present,
                            w.autoDrafted,
                            w.autoDraftVerifyPassed,
                            w.autoDraftVerifyFailed,
                            w.autoDraftVerifyPending,
                          ])}
                          {" · "}
                          <a href={sprintLedgerUrl({ workstream: w.workstreamId, mode: w.mode })} className="text-primary no-underline hover:underline">{lt("在台账筛选")} →</a>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div className="flex flex-wrap items-end gap-2">
                <h3 className="text-sm font-semibold">{lt("待处理文档")}</h3>
                <label className="text-[0.7rem] text-muted-foreground">
                  {lt("处置")}
                  <select
                    value={runtimeActionFilter}
                    onChange={(e) => setRuntimeActionFilter(e.target.value)}
                    className="ml-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-[0.72rem] text-foreground"
                    data-testid="runtime-action-filter"
                  >
                    <option value="all">{lt("全部处置")}</option>
                    {runtimeActions.map((action) => (
                      <option key={action} value={action}>{action} ({runtime.summary?.remediationCounts?.[action] ?? 0})</option>
                    ))}
                  </select>
                </label>
                <label className="text-[0.7rem] text-muted-foreground">
                  {lt("模式")}
                  <select
                    value={runtimeModeFilter}
                    onChange={(e) => setRuntimeModeFilter(e.target.value)}
                    className="ml-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-[0.72rem] text-foreground"
                    data-testid="runtime-mode-filter"
                  >
                    <option value="all">{lt("全部模式")}</option>
                    {runtimeModes.map((mode) => <option key={mode} value={mode}>{mode}</option>)}
                  </select>
                </label>
              </div>
              <span className="text-[0.72rem] text-muted-foreground">
                {ltFmt("共 {{0}} 条，已加载 {{1}} 条，当前筛选 {{2}} 条，显示前 {{3}} 条", [
                  runtime.actionableTotal ?? 0,
                  runtime.actionables?.length ?? 0,
                  filteredActionables.length,
                  Math.min(filteredActionables.length, 12),
                ])}
              </span>
            </div>
            {filteredActionables.length === 0 ? (
              <p className="text-xs text-muted-foreground">{lt("当前筛选下没有待处理的文档")}</p>
            ) : (
              <ul className="grid gap-2 md:grid-cols-2">
                {filteredActionables.slice(0, 12).map((a) => (
                  <li key={`${a.sprintId}-${a.packetId}-${a.documentId}-${a.status}-${a.path || ""}`} className="rounded-lg border border-border p-2.5 text-[0.72rem]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Pill tone={a.status === "invalid" ? "border-destructive/50 text-destructive" : undefined}>{a.status}</Pill>
                      <span className="font-medium">{a.title || a.documentId}</span>
                      {a.template ? <span className="min-w-0 truncate font-mono text-muted-foreground" title={a.template}>{a.template}</span> : null}
                      <Pill tone="border-primary/35 text-primary"><span className="font-mono">{a.remediation?.action}</span></Pill>
                    </div>
                    <div className="mt-1 break-words text-muted-foreground">
                      {a.workstreamName || a.workstreamId ? <span>{a.workstreamName || a.workstreamId} · </span> : null}
                      <span className="font-mono">{a.sprintId}</span> / <span className="font-mono">{a.packetId}</span>
                      {a.mode ? ` · ${a.mode}` : ""}
                      {a.packetStatus ? <span className="font-mono"> · {lt("包")} {a.packetStatus}</span> : null}
                      {a.remediation?.reason ? ` · ${a.remediation.reason}` : ""}
                    </div>
                    {(a.remediation?.fields || []).length > 0 ? (
                      <ul className="mt-1 space-y-0.5 text-destructive">
                        {(a.remediation?.fields || []).slice(0, 3).map((f) => (
                          <li key={`${f.code}-${f.path || ""}-${f.message || ""}`} className="break-words font-mono">{f.path || f.code}{f.message ? ` · ${f.message}` : ""}</li>
                        ))}
                      </ul>
                    ) : null}
                    {a.path ? <div className="mt-1 break-all font-mono text-[0.68rem] text-muted-foreground">{a.path}</div> : null}
                    <div className="mt-1">
                      <a
                        href={sprintLedgerUrl({
                          mode: a.mode,
                          status: a.status,
                          action: a.remediation?.action,
                          sprintId: a.sprintId,
                          packetId: a.packetId,
                        })}
                        className="text-primary no-underline hover:underline"
                      >
                        {lt("在 /sprint 定位")} →
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {(runtime.actionableTotal ?? 0) > (runtime.actionables?.length ?? 0) ? (
              <p className="text-[0.72rem] text-muted-foreground">
                {ltFmt("对象库仅加载前 {{0}} 条待处理文档，完整台账请到 /sprint 过滤查看。", [runtime.actionables?.length ?? 0])}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}
    </Container>
  );
}

function CopyDigest({ digest }: { digest: string }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(digest);
      setState("ok");
    } catch {
      setState("fail");
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1500);
  };
  return (
    <button
      type="button"
      onClick={copy}
      title={digest}
      className="inline-flex min-h-7 shrink-0 items-center rounded-md border border-border px-2 py-1 text-[0.7rem] text-muted-foreground hover:border-primary/50 hover:text-foreground"
    >
      {state === "ok" ? lt("已复制") : state === "fail" ? lt("复制失败") : lt("复制摘要")}
    </button>
  );
}

function SectionHeading({ id, kicker, title, count }: { id: string; kicker?: string; title: string; count?: number }) {
  return (
    <div id={id} className="scroll-mt-6">
      {kicker ? <div className="text-[0.65rem] font-semibold uppercase tracking-[0.16em] text-primary">{kicker}</div> : null}
      <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {typeof count === "number" ? <span className="font-mono text-xs text-muted-foreground">{count}</span> : null}
      </div>
    </div>
  );
}

export function ObjectDocDetailView({ id }: { id: string }) {
  const zh = useZh();
  const [data, setData] = useState<DetailPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    void reload;
    const ctrl = new AbortController();
    setData(null);
    setError(null);
    fetch(`/api/object-documents/${encodeURIComponent(id)}`, { signal: ctrl.signal })
      .then(async (r) => {
        const payload = await r.json().catch(() => null);
        if (!r.ok || !payload?.ok) throw new Error(payload?.detail || payload?.error || `HTTP ${r.status}`);
        return payload as DetailPayload;
      })
      .then(setData)
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(String(err?.message || err));
      });
    return () => ctrl.abort();
  }, [id, reload]);

  if (error) {
    return (
      <Container className="space-y-4">
        <a href="#/objects" className="text-sm text-primary no-underline hover:underline">← {lt("全部方案对象")}</a>
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm" role="alert">
          <div className="font-medium">{lt("无法加载方案对象")}</div>
          <p className="mt-1 text-muted-foreground">{error}</p>
          <button type="button" onClick={() => setReload((n) => n + 1)} className="mt-3 rounded-md border border-border px-3 py-1.5 text-xs hover:border-primary/50">{lt("重试")}</button>
        </div>
      </Container>
    );
  }
  if (!data) {
    return (
      <Container className="space-y-4" aria-busy="true">
        <div className="h-4 w-28 animate-pulse rounded bg-muted" />
        <div className="h-9 w-2/3 animate-pulse rounded bg-muted" />
        <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <div className="h-64 animate-pulse rounded-xl bg-muted" />
          <div className="space-y-3">
            <div className="h-24 animate-pulse rounded-xl bg-muted" />
            <div className="h-40 animate-pulse rounded-xl bg-muted" />
          </div>
        </div>
      </Container>
    );
  }

  const doc = data.document;
  const blocks = doc.blocks || {};
  const caps = blocks.capabilities || [];
  const capabilitySkillBindings = caps.reduce((n, cap) => n + (Array.isArray(cap.skills) ? cap.skills.length : 0), 0);
  const capabilitiesWithSkills = caps.filter((cap) => Array.isArray(cap.skills) && cap.skills.length > 0).length;
  const skillDetails = data.skillDetails || {};
  const skillCoverage = doc.skillCoverage || null;
  const triageByCapability = new Map((skillCoverage?.triageEntries || []).map((entry) => [entry.capabilityId, entry]));
  const skillIds = Array.from(new Set<string>([
    ...(doc.stats?.boundSkills || []),
    ...caps.flatMap((cap) => (Array.isArray(cap.skills) ? cap.skills : [])),
  ]));
  const skillRows: SkillDetail[] = skillIds.map((sid) => skillDetails[sid] || {
    id: sid, name: sid, description: "", sources: [], mcpServers: [], mcpTools: [],
  });
  const skillMcpServers = Array.from(new Set(skillRows.flatMap((sk) => sk.mcpServers))).sort();
  const skillMcpToolRefs = skillRows.reduce((n, sk) => n + sk.mcpTools.length, 0);
  const readinessMap = data.skillReadiness || {};
  const readinessSummary = data.skillReadinessSummary;
  const readinessAssessed = readinessSummary
    ? readinessSummary.ready + readinessSummary.partial + readinessSummary.missing
    : 0;
  const profiles = blocks.profiles || [];
  const evidence = blocks.evidence || [];
  const gaps = blocks.gaps || [];
  const nextSteps = blocks.next_steps || [];
  const decisions = blocks.decisions || [];
  const refs = doc.refs || [];
  const changelog = doc.changelog || [];
  const td = doc.templateDetail || null;
  const domain = docDomainLabel(doc, zh);
  const sections = [
    caps.length ? { id: "obj-capabilities", label: `${lt("能力原子")} ${caps.length}` } : null,
    skillRows.length ? { id: "obj-skills", label: `${lt("技能与 MCP 依赖")} ${skillRows.length}` } : null,
    profiles.length ? { id: "obj-profiles", label: `${lt("岗位档案")} ${profiles.length}` } : null,
    evidence.length ? { id: "obj-evidence", label: `${lt("证据")} ${evidence.length}` } : null,
    gaps.length ? { id: "obj-gaps", label: `${lt("缺口")} ${gaps.length}` } : null,
    nextSteps.length ? { id: "obj-next", label: `${lt("下一步")} ${nextSteps.length}` } : null,
    decisions.length ? { id: "obj-decisions", label: `${lt("关键决策")} ${decisions.length}` } : null,
    refs.length ? { id: "obj-refs", label: `${lt("来源")} ${refs.length}` } : null,
    { id: "obj-history", label: lt("版本与迭代") },
  ].filter(Boolean) as { id: string; label: string }[];

  const scrollTo = (sectionId: string) => {
    document.getElementById(sectionId)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const isCapability = doc.kind === "capability-solution";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <a href="#/objects" className="text-primary no-underline hover:underline">← {lt("全部方案对象")}</a>
        {domain ? <a href={`#/domains/${encodeURIComponent(doc.domain || "")}`} className="text-muted-foreground no-underline hover:text-primary hover:underline">{lt("查看领域方案")} →</a> : null}
      </div>

      <header className="space-y-4 border-b border-border pb-5">
        <div className="flex flex-wrap items-center gap-1.5">
          {domain ? <Pill tone="border-primary/35 text-primary">{domain}</Pill> : <Pill>{lt("试点")}</Pill>}
          <Pill>{kindLabel(doc.kind)}</Pill>
          <Pill tone={statusTone(doc.status)}>{statusLabel("doc", doc.status)}</Pill>
          {doc.integrity.ok ? (
            <Pill tone="border-primary/45 text-primary">{lt("校验通过")} · {(doc.integrity.checks || []).length || 1} {lt("项")}</Pill>
          ) : (
            <Pill tone="border-destructive/50 text-destructive">{lt("校验异常")} · {doc.integrity.errors.length}</Pill>
          )}
          {doc.templateState?.status === "deprecated" ? <Pill tone="border-warning/55 text-warning">{lt("模板版本已废弃")}</Pill> : null}
        </div>
        <div className="max-w-4xl space-y-2">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight md:text-[1.7rem]">{doc.title}</h1>
          {blocks.summary || doc.summary ? <p className="text-[0.95rem] leading-7 text-muted-foreground">{blocks.summary || doc.summary}</p> : null}
        </div>
        <div className="grid gap-2 text-xs sm:grid-cols-2 xl:grid-cols-4">
          <div className="min-w-0 rounded-lg border border-border bg-background/60 px-3 py-2">
            <div className="text-[0.68rem] text-muted-foreground">{lt("对象 ID")}</div>
            <div className="mt-0.5 truncate font-mono text-foreground" title={doc.id}>{doc.id}</div>
          </div>
          <div className="min-w-0 rounded-lg border border-border bg-background/60 px-3 py-2">
            <div className="text-[0.68rem] text-muted-foreground">{lt("对象版本")}</div>
            <div className="mt-0.5 flex items-center gap-2 font-mono text-foreground">
              <span>{doc.version ? `v${doc.version}` : "—"}</span>
              {doc.owner ? <span className="truncate text-[0.7rem] text-muted-foreground">{doc.owner}</span> : null}
            </div>
          </div>
          <div className="min-w-0 rounded-lg border border-border bg-background/60 px-3 py-2">
            <div className="text-[0.68rem] text-muted-foreground">{lt("固定模板")}</div>
            <div className="mt-0.5 truncate font-mono text-foreground" title={`${doc.template?.id}@${doc.template?.version} ${doc.template?.digest}`}>
              {docTemplateText(doc)}
            </div>
          </div>
          <div className="min-w-0 rounded-lg border border-border bg-background/60 px-3 py-2">
            <div className="text-[0.68rem] text-muted-foreground">{lt("生成模式 / 阶段")}</div>
            <div className="mt-0.5 truncate font-mono text-foreground">
              {doc.mode?.id || "—"}{doc.mode?.stage ? ` · ${doc.mode.stage}` : ""}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[0.72rem]">
          <span className="text-muted-foreground">{lt("模板摘要")}</span>
          <code className="min-w-0 break-all font-mono text-[0.7rem] text-foreground">{doc.template?.digest || "—"}</code>
          {doc.template?.digest ? <CopyDigest digest={doc.template.digest} /> : null}
          <span className="ml-auto text-muted-foreground">{lt("实时读取自")} <span className="font-mono">{data.store.source}</span></span>
        </div>
      </header>

      {doc.integrity.errors.length || doc.integrity.warnings.length ? (
        <section className="rounded-xl border border-warning/50 bg-warning/5 p-3 text-xs" role="status">
          {doc.integrity.errors.map((e) => (
            <p key={`${e.code || "e"}-${e.path || ""}-${e.message}`} className="text-destructive">{[e.code, e.message].filter(Boolean).join(" · ")}</p>
          ))}
          {doc.integrity.warnings.map((w) => (
            <p key={`${w.code || "w"}-${w.path || ""}-${w.message}`} className="text-warning">{[w.code, w.message].filter(Boolean).join(" · ")}</p>
          ))}
        </section>
      ) : null}

      <Container variant="split" className="max-w-none">
        <Rail>
          <nav aria-label={lt("方案对象目录")} className="space-y-1 rounded-xl border border-border bg-background/50 p-3 lg:sticky lg:top-4">
            <div className="px-2 pb-1 text-[0.65rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{lt("本页目录")}</div>
            {sections.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => scrollTo(s.id)}
                className="block w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                {s.label}
              </button>
            ))}
            {isCapability ? (
              <div className="mt-3 grid grid-cols-2 gap-1.5 border-t border-border pt-3 text-[0.7rem]">
                <div className="rounded-md bg-muted/60 px-2 py-1.5"><span className="font-mono text-foreground">{caps.length}</span> <span className="text-muted-foreground">{lt("能力")}</span></div>
                <div className="rounded-md bg-muted/60 px-2 py-1.5"><span className="font-mono text-foreground">{profiles.length}</span> <span className="text-muted-foreground">{lt("岗位")}</span></div>
                <div className="rounded-md bg-muted/60 px-2 py-1.5"><span className="font-mono text-foreground">{evidence.length}</span> <span className="text-muted-foreground">{lt("证据")}</span></div>
                <div className="rounded-md bg-muted/60 px-2 py-1.5"><span className="font-mono text-foreground">{gaps.length}</span> <span className="text-muted-foreground">{lt("缺口")}</span></div>
                <div className="col-span-2 rounded-md bg-muted/60 px-2 py-1.5">
                  <span className="font-mono text-foreground">{capabilitySkillBindings}</span>{" "}
                  <span className="text-muted-foreground">{lt("技能绑定")} · {capabilitiesWithSkills}/{caps.length} {lt("个能力已绑定")}</span>
                </div>
                {skillCoverage ? (
                  <div className="col-span-2 rounded-md bg-muted/60 px-2 py-1.5" data-testid="object-detail-skill-coverage">
                    <span className="font-mono text-foreground">{skillCoverage.bound}/{skillCoverage.capabilities}</span>{" "}
                    <span className="text-muted-foreground">{lt("技能覆盖")} · {skillCoverage.unbound} {lt("未绑定")}</span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </nav>
        </Rail>

        <Measure className="max-w-none space-y-8">
          {caps.length ? (
            <section className="space-y-3">
              <SectionHeading id="obj-capabilities" kicker="CAPABILITIES" title={lt("能力原子")} count={caps.length} />
              {skillCoverage ? (
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[0.72rem]" data-testid="object-capability-coverage">
                  <span className="text-muted-foreground">{lt("技能覆盖")}</span>
                  <span className="font-mono text-foreground">{skillCoverage.bound}/{skillCoverage.capabilities}</span>
                  {skillCoverage.unbound > 0 ? (
                    <>
                      <span>·</span>
                      <span className="text-warning">{lt("未绑定")} <span className="font-mono">{skillCoverage.unbound}</span></span>
                      <span>·</span>
                      <span className="text-muted-foreground">{formatTriageKinds(skillCoverage.unboundByKind)}</span>
                    </>
                  ) : (
                    <>
                      <span>·</span>
                      <span className="text-primary">{lt("全部能力已绑定技能")}</span>
                    </>
                  )}
                  {skillCoverage.unregistered > 0 ? (
                    <>
                      <span>·</span>
                      <span className="text-destructive">{ltFmt("{{0}} 个能力未登记分诊（快照缺失或陈旧）", [skillCoverage.unregistered])}</span>
                    </>
                  ) : null}
                </div>
              ) : null}
              <ul className="space-y-2">
                {caps.map((cap) => {
                  const hasBindings = Boolean((cap.skills && cap.skills.length) || (cap.toolkits && cap.toolkits.length));
                  const triage = !hasBindings ? triageByCapability.get(cap.id) : null;
                  return (
                  <li key={cap.id} className="rounded-lg border border-border bg-card p-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.72rem]">{cap.id}</code>
                      <Pill tone={statusTone(cap.status)}>{statusLabel("capability", cap.status)}</Pill>
                      {cap.roles?.length ? <span className="text-[0.7rem] text-muted-foreground">{cap.roles.length} {lt("个岗位引用")}</span> : null}
                    </div>
                    <p className="mt-2 text-sm leading-6">{cap.summary}</p>
                    {!hasBindings && skillCoverage ? (
                      <div className="mt-2 flex flex-wrap items-start gap-1.5" data-testid={`object-capability-triage-${cap.id}`}>
                        <Pill tone={!triage || triage.kind === "unregistered" ? "border-destructive/50 text-destructive" : "border-warning/55 text-warning"}>
                          {lt("未绑定技能")} · {triageKindLabel(triage?.kind || "unregistered")}
                        </Pill>
                        {triage?.reason ? (
                          <span className="max-w-full text-xs leading-5 text-muted-foreground">{triage.reason}</span>
                        ) : (
                          <span className="text-xs leading-5 text-destructive">{lt("技能覆盖快照缺少该能力的分诊记录")}</span>
                        )}
                      </div>
                    ) : null}
                    {cap.skills?.length ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-[0.68rem] font-medium text-muted-foreground">{lt("技能绑定")}</span>
                        {cap.skills.map((sk) => <code key={sk} title={skillDetails[sk]?.description || sk} className="rounded border border-primary/25 bg-primary/5 px-1.5 py-0.5 font-mono text-[0.68rem] text-primary">{sk}</code>)}
                      </div>
                    ) : null}
                    {cap.toolkits?.length ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-[0.68rem] font-medium text-muted-foreground">{lt("工具包")}</span>
                        {cap.toolkits.map((tk) => <code key={tk} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem]">{tk}</code>)}
                      </div>
                    ) : null}
                    {cap.roles?.length ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {cap.roles.map((r) => <Pill key={r}>{r}</Pill>)}
                      </div>
                    ) : null}
                  </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {skillRows.length ? (
            <section className="space-y-3">
              <SectionHeading id="obj-skills" kicker="SKILLS & MCP" title={lt("技能与 MCP 依赖")} count={skillRows.length} />
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[0.72rem] text-muted-foreground">
                <span>{lt("本方案绑定技能")} <span className="font-mono text-foreground">{skillRows.length}</span></span>
                <span>·</span>
                <span>{lt("声明 MCP server")} <span className="font-mono text-foreground">{skillMcpServers.length}</span></span>
                <span>·</span>
                <span>{lt("MCP tool 引用")} <span className="font-mono text-foreground">{skillMcpToolRefs}</span></span>
                {readinessSummary ? (
                  <>
                    <span>·</span>
                    <span>{lt("运行态 MCP 就绪")} <span className="font-mono text-foreground">{readinessSummary.ready}/{readinessAssessed}</span></span>
                    {readinessSummary.partial > 0 ? <><span>·</span><span className="text-warning">{ltFmt("{{0}} 个受限", [readinessSummary.partial])}</span></> : null}
                    {readinessSummary.missing > 0 ? <><span>·</span><span className="text-destructive">{ltFmt("{{0}} 个缺 server", [readinessSummary.missing])}</span></> : null}
                    {readinessSummary.none > 0 ? <><span>·</span><span>{ltFmt("{{0}} 个无 MCP 依赖", [readinessSummary.none])}</span></> : null}
                  </>
                ) : null}
                {data.skillCatalog?.generatedAt ? <span className="ml-auto">{lt("目录生成于")} <span className="font-mono">{data.skillCatalog.generatedAt}</span></span> : null}
                {readinessSummary ? (
                  <p className="w-full text-[0.68rem] leading-4 text-muted-foreground">
                    {lt("运行态就绪仅校验已安装 pack 与 FACET 第一方内置 MCP 的 mcpServers / allowTools 声明层，不探测上游连通性与凭据。")}
                  </p>
                ) : null}
              </div>
              <ul className="space-y-2">
                {skillRows.map((sk) => {
                  const rd = readinessMap[sk.id];
                  const serverRows = new Map((rd?.servers || []).map((s) => [s.server, s]));
                  const trouble = (rd?.servers || []).filter((s) => s.status !== "ready");
                  const missingServerRows = trouble.filter((s) => s.verification === "missing");
                  const noToolsRows = trouble.filter((s) => s.verification === "no_tools_allowed");
                  const missingToolRows = trouble.filter((s) => s.verification === "missing_tools");
                  const groupedTools = Object.entries(sk.mcpToolsByServer || {});
                  const readyServerRows = (rd?.servers || []).filter((s) => s.status === "ready");
                  const firstPartyReady = readyServerRows.length > 0 && readyServerRows.every((s) => s.verification === "full_surface" && (s.packs || []).some((p) => p.packId === "facet-builtin"));
                  const readyPackNames = Array.from(new Set(readyServerRows.flatMap((s) => (s.packs || []).map((p) => p.packName)).filter(Boolean)));
                  return (
                    <li key={sk.id} className="rounded-lg border border-border bg-card p-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded border border-primary/25 bg-primary/5 px-1.5 py-0.5 font-mono text-[0.72rem] text-primary">{sk.id}</code>
                        {sk.packName ? <Pill>{sk.packName}</Pill> : null}
                        {sk.missing ? <Pill tone="border-destructive/50 text-destructive">{lt("目录中未找到该技能")}</Pill> : null}
                        {rd ? (
                          <Pill
                            tone={
                              rd.status === "ready"
                                ? "border-primary/40 text-primary"
                                : rd.status === "partial"
                                  ? "border-warning/60 text-warning"
                                  : rd.status === "missing"
                                    ? "border-destructive/50 text-destructive"
                                    : ""
                            }
                          >
                            {rd.status === "ready"
                              ? firstPartyReady ? lt("第一方内置就绪") : lt("MCP 依赖就绪")
                              : rd.status === "partial"
                                ? lt("MCP 部分受限")
                                : rd.status === "missing"
                                  ? lt("MCP 缺少 server")
                                  : lt("无外部 MCP 依赖")}
                          </Pill>
                        ) : null}
                      </div>
                      {sk.description ? (
                        <p className="mt-2 text-sm leading-6">{sk.description}</p>
                      ) : !sk.missing ? (
                        <p className="mt-2 text-xs text-muted-foreground">{lt("技能目录未提供描述")}</p>
                      ) : null}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-[0.68rem] font-medium text-muted-foreground">{lt("MCP server")}</span>
                        {sk.mcpServers.length ? sk.mcpServers.map((server) => {
                          const sr = serverRows.get(server);
                          const chipTone = sr?.status === "missing"
                            ? "border-destructive/50 bg-destructive/5 text-destructive"
                            : sr?.status === "partial"
                              ? "border-warning/60 bg-warning/10 text-warning"
                              : sr?.status === "ready"
                                ? "border-primary/35 bg-primary/5 text-primary"
                                : "border-warning/40 bg-warning/5 text-warning";
                          return (
                            <code key={server} className={`rounded border px-1.5 py-0.5 font-mono text-[0.68rem] ${chipTone}`}>{server}</code>
                          );
                        }) : <span className="text-[0.68rem] text-muted-foreground">{lt("无外部 MCP 依赖")}</span>}
                      </div>
                      {trouble.length ? (
                        <div className="mt-2 flex flex-col gap-1 text-[0.68rem] leading-4">
                          {missingServerRows.length ? (
                            <div className="text-destructive">
                              {lt("缺少已安装 pack 提供的 MCP server")}：<span className="font-mono">{missingServerRows.map((sr) => sr.server).join("、")}</span>
                            </div>
                          ) : null}
                          {noToolsRows.length ? (
                            <div className="text-warning">
                              {lt("已安装 pack 的 allowTools 为空")}：<span className="font-mono">{noToolsRows.map((sr) => sr.server).join("、")}</span>
                            </div>
                          ) : null}
                          {missingToolRows.map((sr) => (
                            <div key={sr.server} className="text-warning">
                              <span className="font-mono">{sr.server}</span>
                              {" · "}
                              {ltFmt("已安装 pack 缺少 {{0}} 个 tool：{{1}}", [sr.missingTools.length, sr.missingTools.join("、")])}
                            </div>
                          ))}
                        </div>
                      ) : null}
                      {rd?.status === "ready" ? (
                        <div className="mt-2 text-[0.68rem] leading-4 text-primary/80">
                          {firstPartyReady
                            ? lt("由 FACET 第一方内置提供（facet chat / facet work 会话自动注入，无需安装 pack）")
                            : readyPackNames.length
                              ? ltFmt("由 {{0}} 在声明层覆盖该技能的 MCP server 与 tool 依赖", [readyPackNames.join("、")])
                              : lt("已安装 pack 在声明层覆盖该技能的 MCP server 与 tool 依赖")}
                        </div>
                      ) : null}
                      {sk.mcpTools.length ? (
                        <details className="mt-2 text-[0.7rem]">
                          <summary className="cursor-pointer text-muted-foreground">
                            {lt("MCP tool 引用")} <span className="font-mono text-foreground">{sk.mcpTools.length}</span>
                          </summary>
                          {groupedTools.length ? (
                            <div className="mt-1.5 space-y-1.5">
                              {groupedTools.map(([server, tools]) => (
                                <div key={server} className="flex flex-wrap items-center gap-1.5">
                                  <code className="rounded border border-warning/40 bg-warning/5 px-1.5 py-0.5 font-mono text-[0.66rem] text-warning">{server}</code>
                                  {tools.map((tool) => <code key={`${server}:${tool}`} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.66rem]">{tool}</code>)}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {sk.mcpTools.map((tool) => <code key={tool} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.66rem]">{tool}</code>)}
                            </div>
                          )}
                        </details>
                      ) : null}
                      {sk.sources.length ? (
                        <div className="mt-2 break-all text-[0.66rem] leading-4 text-muted-foreground">
                          {lt("来源")}：{sk.sources.join(" · ")}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {profiles.length ? (
            <section className="space-y-3">
              <SectionHeading id="obj-profiles" kicker="ROLE PROFILES" title={lt("岗位能力档案")} count={profiles.length} />
              <div className="grid gap-3 md:grid-cols-2">
                {profiles.map((p) => (
                  <article key={p.role} className="rounded-lg border border-border bg-card p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <code className="font-mono text-xs font-medium">{p.role}</code>
                      <span className="font-mono text-[0.68rem] text-muted-foreground">
                        {p.budget?.maxTokens ?? "—"} tokens{p.budget?.maxOptional ? ` · +${p.budget.maxOptional} ${lt("可选")}` : ""}
                      </span>
                    </div>
                    <div className="mt-3 space-y-2 text-xs">
                      <div>
                        <div className="mb-1 text-[0.68rem] font-medium text-muted-foreground">{lt("必选")} <span className="font-mono">({p.required?.length ?? 0})</span></div>
                        <div className="flex flex-wrap gap-1.5">
                          {(p.required || []).length ? p.required.map((c) => <Pill key={c} tone="border-primary/35 text-primary"><span title={c}>{stripPrefix(c)}</span></Pill>) : <span className="text-muted-foreground">—</span>}
                        </div>
                      </div>
                      {(p.optional || []).length ? (
                        <div>
                          <div className="mb-1 text-[0.68rem] font-medium text-muted-foreground">{lt("可选")} <span className="font-mono">({p.optional.length})</span></div>
                          <div className="flex flex-wrap gap-1.5">
                            {p.optional.map((c) => <Pill key={c}><span title={c}>{stripPrefix(c)}</span></Pill>)}
                          </div>
                        </div>
                      ) : null}
                      {(p.permissions || []).length ? (
                        <div>
                          <div className="mb-1 text-[0.68rem] font-medium text-muted-foreground">{lt("权限申请")}</div>
                          <div className="flex flex-wrap gap-1.5">
                            {(p.permissions || []).map((perm) => <code key={perm} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem]">{perm}</code>)}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ) : null}

          {evidence.length ? (
            <section className="space-y-3">
              <SectionHeading id="obj-evidence" kicker="EVIDENCE" title={lt("证据与验证")} count={evidence.length} />
              <ul className="space-y-2">
                {evidence.map((e) => (
                  <li key={`${e.claim}-${e.status}-${e.source || ""}`} className="rounded-lg border border-border bg-card p-3.5">
                    <div className="flex flex-wrap items-start gap-2">
                      <Pill tone={statusTone(e.status)}>{statusLabel("evidence", e.status)}</Pill>
                      <p className="min-w-0 flex-1 text-sm leading-6">{e.claim}</p>
                    </div>
                    {e.source ? <p className="mt-2 break-all font-mono text-[0.7rem] text-muted-foreground">{e.source}</p> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="grid gap-5 lg:grid-cols-2">
            {gaps.length ? (
              <section className="space-y-3">
                <SectionHeading id="obj-gaps" kicker="GAPS" title={lt("已知缺口")} count={gaps.length} />
                <ol className="space-y-2">
                  {gaps.map((g, i) => (
                    <li key={g} className="flex gap-2.5 rounded-lg border border-warning/35 bg-warning/[0.04] p-3 text-sm leading-6">
                      <span className="shrink-0 font-mono text-xs text-warning">{String(i + 1).padStart(2, "0")}</span>
                      <span>{g}</span>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
            {nextSteps.length ? (
              <section className="space-y-3">
                <SectionHeading id="obj-next" kicker="NEXT" title={lt("下一步")} count={nextSteps.length} />
                <ul className="space-y-2">
                  {nextSteps.map((s) => (
                    <li key={s} className="flex gap-2.5 rounded-lg border border-border bg-card p-3 text-sm leading-6">
                      <span aria-hidden className="mt-0.5 shrink-0 text-primary">□</span>
                      <span>{s}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>

          {decisions.length ? (
            <section className="space-y-3">
              <SectionHeading id="obj-decisions" kicker="DECISIONS" title={lt("关键决策")} count={decisions.length} />
              <div className="space-y-2">
                {decisions.map((d) => (
                  <article key={d.decision} className="rounded-lg border border-border bg-card p-3.5">
                    <p className="text-sm font-medium leading-6">{d.decision}</p>
                    {d.consequence ? <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{lt("影响")}：{d.consequence}</p> : null}
                  </article>
                ))}
              </div>
            </section>
          ) : null}

          {refs.length ? (
            <section className="space-y-3">
              <SectionHeading id="obj-refs" kicker="PROVENANCE" title={lt("来源引用")} count={refs.length} />
              <details className="rounded-xl border border-border bg-card p-3.5">
                <summary className="cursor-pointer text-sm font-medium">{lt("展开来源文件")} <span className="font-mono text-xs text-muted-foreground">({refs.length})</span></summary>
                <ul className="mt-3 space-y-1.5">
                  {refs.map((r) => (
                    <li key={`${r.id || ""}-${r.path}`} className="flex flex-wrap gap-x-2 text-xs">
                      {r.id ? <span className="font-mono text-muted-foreground">{r.id}</span> : null}
                      <span className="break-all font-mono">{r.path}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[0.7rem] text-muted-foreground">{lt("来源路径指向规划素材仓库中的原始 pack 文件，用于追溯事实来源。")}</p>
              </details>
            </section>
          ) : null}

          <section className="space-y-3">
            <SectionHeading id="obj-history" kicker="EVOLUTION" title={lt("版本与迭代")} />
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-lg border border-border bg-card p-3.5">
                <div className="text-xs font-medium text-muted-foreground">{lt("模板版本")}</div>
                <div className="mt-1.5 font-mono text-sm">{docTemplateText(doc)}</div>
                {td && !td.error ? (
                  <>
                    <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{td.description}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Pill tone={statusTone(td.status)}>{statusLabel("template", td.status)}</Pill>
                      {td.latest ? <Pill tone="border-primary/35 text-primary">{lt("最新可用")}</Pill> : null}
                      {(td.checks || []).map((c) => <Pill key={c} tone="border-border font-mono">{c}</Pill>)}
                    </div>
                    {td.replacedBy ? (
                      <p className="mt-2 text-xs text-warning">
                        {lt("模板已升级到")} <span className="font-mono">{td.replacedBy.id}@{td.replacedBy.version}</span>；{lt("实例仍固定旧摘要，可显式升级后再生成新版本。")}
                      </p>
                    ) : null}
                  </>
                ) : td?.error ? <p className="mt-2 text-xs text-destructive">{td.error.code} · {td.error.message}</p> : null}
                {td?.prompt ? (
                  <details className="mt-3 border-t border-border pt-2">
                    <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">{lt("查看模板生成提示词")}</summary>
                    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-2.5 text-[0.7rem] leading-5">{td.prompt}</pre>
                  </details>
                ) : null}
              </div>
              <div className="rounded-lg border border-border bg-card p-3.5">
                <div className="text-xs font-medium text-muted-foreground">{lt("迭代记录")} <span className="font-mono">({changelog.length})</span></div>
                {changelog.length ? (
                  <ol className="mt-2 space-y-2.5 border-l border-border pl-3">
                    {changelog.map((c) => (
                      <li key={`${c.version || ""}-${c.date || ""}-${c.change || ""}`} className="relative text-xs leading-5">
                        <span aria-hidden className="absolute -left-[1.05rem] top-1.5 h-1.5 w-1.5 rounded-full bg-primary" />
                        <div className="flex flex-wrap gap-2 font-mono text-[0.7rem] text-muted-foreground">
                          {c.version ? <span>v{c.version}</span> : null}
                          {c.date ? <span>{c.date}</span> : null}
                        </div>
                        <p className="mt-0.5">{c.change || "—"}</p>
                      </li>
                    ))}
                  </ol>
                ) : <p className="mt-2 text-xs text-muted-foreground">—</p>}
              </div>
            </div>
            <details className="rounded-xl border border-border bg-card p-3.5">
              <summary className="cursor-pointer text-sm font-medium">{lt("查看机读 blocks JSON")}</summary>
              <pre className="mt-3 max-h-[28rem] overflow-auto rounded-md bg-muted/40 p-3 text-[0.7rem] leading-5">{JSON.stringify(blocks, null, 2)}</pre>
            </details>
          </section>
        </Measure>
      </Container>
    </div>
  );
}

/** Small cross-link plate rendered on #/domains/<id>: shows the domain's
 *  capability-solution object(s) as versioned, iterable documents. */
export function DomainObjectLinks({ domainId }: { domainId: string }) {
  const [docs, setDocs] = useState<ObjectDocSummary[] | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/object-documents")
      .then((r) => (r.ok ? r.json() : null))
      .then((payload: LibraryPayload | null) => {
        if (!alive || !payload?.ok) return;
        setDocs((payload.instances || []).filter((d) => d.kind === "capability-solution" && d.domain === domainId));
      })
      .catch(() => { /* the domain page must stay usable when the object store is absent */ });
    return () => { alive = false; };
  }, [domainId]);
  if (!docs || docs.length === 0) return null;
  return (
    <section className="mt-8 border-t border-border pt-5" data-testid="domain-object-links">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[1.02rem] font-semibold">{lt("能力方案对象")}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{lt("这些方案以可版本化对象存储：固定模板摘要、记录 changelog 与缺口，可随迭代更新。")}</p>
        </div>
        <a href={`#/objects?domain=${encodeURIComponent(domainId)}`} className="text-xs text-primary no-underline hover:underline">{lt("在方案对象库查看")} →</a>
      </div>
      <ul className="mt-3 grid gap-3 md:grid-cols-2">
        {docs.map((doc) => (
          <li key={doc.id}>
            <a href={docHref(doc)} className="flex h-full flex-col gap-2 rounded-lg border border-border p-3.5 text-inherit no-underline transition-colors hover:border-primary/50 hover:bg-muted/20">
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill tone={statusTone(doc.status)}>{statusLabel("doc", doc.status)}</Pill>
                <span className="font-mono text-[0.68rem] text-muted-foreground">{docTemplateText(doc)}</span>
              </div>
              <span className="text-sm font-semibold leading-5">{doc.title}</span>
              <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">{doc.summary}</span>
              <span className="mt-auto flex flex-wrap gap-1.5 pt-1 text-[0.7rem] text-muted-foreground">
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono">{doc.stats?.capabilities ?? 0} {lt("能力")}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono">{doc.stats?.profiles ?? 0} {lt("岗位")}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono">{doc.stats?.gaps ?? 0} {lt("缺口")}</span>
                <span className="ml-auto font-mono text-primary">{doc.version ? `v${doc.version}` : ""} →</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
