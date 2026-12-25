// RecruitmentPage — 招聘投递读面（recruitment-local-executor §7 页面挂载点）。
// 数据面 /api/recruitment/* 尚未接线（云端 fd-recruitment-mcp 的 MCP 工具/桥端点由
// recruitment-local-executor 的 §1-§6 交付）；读面在此只做展示与 gating，未接线时
// 如实显示「读取面未接线」，不伪造已投递。

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RecruitmentJobCard, type RecruitmentJob } from "@/components/recruitment/RecruitmentJobCard";
import { RecruitmentApplyModal, type RecruitmentApplyPayload } from "@/components/recruitment/RecruitmentApplyModal";
import { RecruitmentResult, type Outcome } from "@/components/recruitment/RecruitmentResult";
import { DeviceStatusPanel, type RecruitmentDevice } from "@/components/recruitment/DeviceStatusPanel";
import { RecruitmentSourceMeta } from "@/components/recruitment/RecruitmentSourceMeta";
import type { RecruitmentSourceMeta as SourceMeta } from "@/lib/recruitmentSourceCopy";
import { deviceOnlineAt } from "@/lib/recruitmentGate";

interface SourcesState {
  writeEnabled: boolean;
  sources: Record<string, boolean>;
  meta: SourceMeta[];
}

interface RecruitmentData {
  writeEnabled: boolean;
  sources: Record<string, boolean>;
  sourceMeta: SourceMeta[];
  jobPostings: RecruitmentJob[];
  device: RecruitmentDevice | null;
  wired: boolean;
}

function readSources(raw: string): SourcesState | null {
  try {
    const d = JSON.parse(raw);
    const sources: Record<string, boolean> = {};
    const rawSources: Record<string, unknown>[] = Array.isArray(d.sources) ? d.sources : [];
    const text = (v: unknown) => (typeof v === "string" ? v : null);
    const meta: SourceMeta[] = rawSources
      .filter((s) => s.capture_mode || s.captured_at || s.company_anchor || s.source_tool || s.status === "gated")
      .map((s) => ({
        source: text(s.source),
        captureMode: text(s.capture_mode),
        capturedAt: text(s.captured_at),
        companyAnchor: text(s.company_anchor),
        sourceTool: text(s.source_tool),
        sourceToolVersion: text(s.source_tool_version),
        officialApiGated: s.official_api_gated === true || s.status === "gated",
      }));
    for (const s of rawSources) sources[text(s.source) ?? ""] = s.enabled === true;
    return { writeEnabled: d.writeEnabled === true, sources, meta };
  } catch {
    return null;
  }
}

export function RecruitmentPage() {
  const { t } = useTranslation();
  const [data, setData] = useState<RecruitmentData | null>(null);
  const [pendingJob, setPendingJob] = useState<RecruitmentJob | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [verifiedApplied, setVerifiedApplied] = useState<boolean | null>(null);
  const [markJobId, setMarkJobId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      fetch("/api/recruitment/sources").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
      fetch("/api/recruitment/job-postings").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
      fetch("/api/recruitment/device").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
    ])
      .then(([sources, postings, device]) => {
        if (cancelled) return;
        if (sources.status === "rejected" && postings.status === "rejected" && device.status === "rejected") {
          // 后端未部署：如实显示未接线，不装数据。
          setData({ writeEnabled: false, sources: {}, sourceMeta: [], jobPostings: [], device: null, wired: false });
          return;
        }
        const s: SourcesState | null = sources.status === "fulfilled" ? readSources(JSON.stringify(sources.value)) : null;
        const p = postings.status === "fulfilled" ? (postings.value?.jobPostings ?? []) : [];
        const d = device.status === "fulfilled" ? device.value : null;
        setData({
          writeEnabled: s?.writeEnabled ?? false,
          sources: s?.sources ?? {},
          sourceMeta: s?.meta ?? [],
          jobPostings: p,
          device: d ?? null,
          wired: sources.status === "fulfilled" && postings.status === "fulfilled" && device.status === "fulfilled",
        });
      })
      .catch(() => {
        if (!cancelled) setData({ writeEnabled: false, sources: {}, sourceMeta: [], jobPostings: [], device: null, wired: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const onApply = useCallback((job: RecruitmentJob) => setPendingJob(job), []);

  const onConfirm = useCallback(
    (payload: RecruitmentApplyPayload) => {
      void fetch(`/api/recruitment/application-intents/${encodeURIComponent(payload.job.id)}/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ack: true, answers: payload.answers }),
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((body) => {
          const o: Outcome = body?.outcome === "unknown" ? "unknown" : "submitted";
          setOutcome(o);
          // §6.6: 未知结果时记录 job id 供后续核对标记使用
          if (o === "unknown") setMarkJobId(payload.job.id);
        })
        .catch(() => setOutcome("failed"));
    },
    [],
  );

  const onRevoke = useCallback(() => {
    void fetch("/api/recruitment/device", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revoke: true }) })
      .then(() => setData((d) => (d ? { ...d, device: null } : d)))
      .catch(() => setOutcome("failed"));
  }, []);

  // §6.6: 标记核对结果，写 verification_note，不改原始 outcome
  const onMarkVerified = useCallback(
    (applied: boolean) => {
      const id = markJobId;
      if (!id) return;
      void fetch(`/api/recruitment/application-intents/${encodeURIComponent(id)}/verify`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ verification_note: applied ? "已核对：已投递" : "已核对：未投递" }),
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then(() => setVerifiedApplied(applied))
        .catch(() => setOutcome("failed"));
    },
    [markJobId],
  );

  const deviceOnline = data?.device
    ? deviceOnlineAt(data.device.lastHeartbeatAt ? Date.parse(data.device.lastHeartbeatAt) : null)
    : false;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header>
        <h1 className="text-xl font-semibold">{t("recruitmentPage.title")}</h1>
        {!data?.wired ? (
          <p className="mt-1 text-sm text-muted-foreground" data-testid="recruitment-not-wired">
            {t("recruitmentPage.notWired")}
          </p>
        ) : null}
      </header>

      {/* §6.1：方案页来源声明，四块仅在数据存在时渲染；此处不列岗位、不挂平台 logo。 */}
      {data?.sourceMeta.map((m) => (
        <RecruitmentSourceMeta key={m.source ?? "source"} {...m} />
      ))}

      <DeviceStatusPanel device={data?.device ?? null} onRevoke={onRevoke} />

      {data && data.jobPostings.length > 0 ? (
        <section className="grid gap-3" data-testid="recruitment-job-list">
          {data.jobPostings.map((job) => (
            <RecruitmentJobCard
              key={job.id}
              job={job}
              deviceOnline={deviceOnline}
              writeEnabled={data.writeEnabled}
              sourceEnabled={data.sources[job.source] === true}
              onApply={onApply}
            />
          ))}
        </section>
      ) : data?.wired ? (
        <p className="text-sm text-muted-foreground">{t("recruitmentPage.noJobs")}</p>
      ) : null}

      {pendingJob ? (
        <RecruitmentApplyModal
          payload={{
            job: pendingJob,
            sourceTool: pendingJob.source === "boss" ? "boss-agent-cli" : "linkedin-mcp-server",
            resumeAlias: "默认简历",
            answers: {},
          }}
          onConfirm={() => {
            const payload: RecruitmentApplyPayload = {
              job: pendingJob,
              sourceTool: pendingJob.source === "boss" ? "boss-agent-cli" : "linkedin-mcp-server",
              resumeAlias: "默认简历",
              answers: {},
            };
            setPendingJob(null);
            onConfirm(payload);
          }}
          onCancel={() => setPendingJob(null)}
        />
      ) : null}

      {outcome ? <RecruitmentResult outcome={outcome} verifiedApplied={verifiedApplied} onMarkVerified={onMarkVerified} /> : null}
    </div>
  );
}