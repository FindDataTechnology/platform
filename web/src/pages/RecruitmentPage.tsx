// RecruitmentPage — 招聘投递读面（recruitment-local-executor §7 页面挂载点）。
// 数据面 /api/recruitment/* 尚未接线（云端 fd-recruitment-mcp 的 MCP 工具/桥端点由
// recruitment-local-executor 的 §1-§6 交付）；读面在此只做展示与 gating，未接线时
// 如实显示「读取面未接线」，不伪造已投递。

import { useCallback, useEffect, useState } from "react";
import { RecruitmentJobCard, type RecruitmentJob } from "@/components/recruitment/RecruitmentJobCard";
import { RecruitmentApplyModal, type RecruitmentApplyPayload } from "@/components/recruitment/RecruitmentApplyModal";
import { RecruitmentResult, type Outcome } from "@/components/recruitment/RecruitmentResult";
import { DeviceStatusPanel, type RecruitmentDevice } from "@/components/recruitment/DeviceStatusPanel";
import { deviceOnlineAt } from "@/lib/recruitmentGate";

interface SourcesState {
  writeEnabled: boolean;
  sources: Record<string, boolean>;
}

interface RecruitmentData {
  writeEnabled: boolean;
  sources: Record<string, boolean>;
  jobPostings: RecruitmentJob[];
  device: RecruitmentDevice | null;
  wired: boolean;
}

function readSources(raw: string): SourcesState | null {
  try {
    const d = JSON.parse(raw);
    const sources: Record<string, boolean> = {};
    for (const s of d.sources ?? []) sources[s.source] = s.enabled === true;
    return { writeEnabled: d.writeEnabled === true, sources };
  } catch {
    return null;
  }
}

export function RecruitmentPage() {
  const [data, setData] = useState<RecruitmentData | null>(null);
  const [pendingJob, setPendingJob] = useState<RecruitmentJob | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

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
          setData({ writeEnabled: false, sources: {}, jobPostings: [], device: null, wired: false });
          return;
        }
        const s: SourcesState | null = sources.status === "fulfilled" ? readSources(JSON.stringify(sources.value)) : null;
        const p = postings.status === "fulfilled" ? (postings.value?.jobPostings ?? []) : [];
        const d = device.status === "fulfilled" ? device.value : null;
        setData({
          writeEnabled: s?.writeEnabled ?? false,
          sources: s?.sources ?? {},
          jobPostings: p,
          device: d ?? null,
          wired: sources.status === "fulfilled" && postings.status === "fulfilled" && device.status === "fulfilled",
        });
      })
      .catch(() => {
        if (!cancelled) setData({ writeEnabled: false, sources: {}, jobPostings: [], device: null, wired: false });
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
        .then(() => setOutcome("submitted"))
        .catch(() => setOutcome("failed"));
    },
    [],
  );

  const onRevoke = useCallback(() => {
    void fetch("/api/recruitment/device", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revoke: true }) })
      .then(() => setData((d) => (d ? { ...d, device: null } : d)))
      .catch(() => setOutcome("failed"));
  }, []);

  const deviceOnline = data?.device
    ? deviceOnlineAt(data.device.lastHeartbeatAt ? Date.parse(data.device.lastHeartbeatAt) : null)
    : false;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header>
        <h1 className="text-xl font-semibold">招聘投递 · 本地工具</h1>
        {!data?.wired ? (
          <p className="mt-1 text-sm text-muted-foreground" data-testid="recruitment-not-wired">
            云端投递桥端点尚未接线（recruitment-local-executor §1-§6 交付后自动生效），当前可查看配对与设备状态。
          </p>
        ) : null}
      </header>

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
        <p className="text-sm text-muted-foreground">暂无已导入岗位。</p>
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

      {outcome ? <RecruitmentResult outcome={outcome} /> : null}
    </div>
  );
}