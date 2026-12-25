// SolutionOpsSection — 领域方案的运行面：套件能力（toolkit）、方案看板、
// 评估快照、监控指标与公开入口探针。数据来自 FACET 通用公开读面
// `/api/solutions/:id/ops`；本组件不按领域写死，任何在 solution-ops.json /
// pack manifest 里声明了 ops 与 toolkits/dashboards 的领域都会自动渲染。

export type SolutionOpsPayload = {
  schema?: string;
  domain?: string;
  available?: boolean;
  reason?: string;
  generated_at?: string;
  packs?: Array<Record<string, any>>;
  toolkits?: Array<Record<string, any>>;
  dashboards?: Array<Record<string, any>>;
  evaluation?: Record<string, any> | null;
  monitoring?: Record<string, any> | null;
  metrics?: Array<Record<string, any>>;
  probes?: Array<Record<string, any>>;
  upstream?: Record<string, any> | null;
};

function val(v: any): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "是" : "否";
  if (typeof v === "number") return String(v);
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function StatusPill({ status, zh }: { status?: string; zh: boolean }) {
  const tone =
    status === "pass" || status === "ok"
      ? "border-primary text-primary"
      : status === "fail" || status === "error" || status === "down"
        ? "border-red-400 text-red-500"
        : "border-border text-muted-foreground";
  const text =
    status === "pass" || status === "ok"
      ? zh ? "通过" : "pass"
      : status === "fail" || status === "error" || status === "down"
        ? zh ? "失败" : "fail"
        : status === "info"
          ? zh ? "读数" : "info"
          : val(status);
  return (
    <span className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[0.66rem] ${tone}`}>
      {text}
    </span>
  );
}

export function SolutionOpsSection({
  ops,
  zh,
  installedDashboards,
}: {
  ops: SolutionOpsPayload;
  zh: boolean;
  // null/undefined = 未登录或未取到安装态；Set = 当前用户已安装的 "${packId}:${dashboardId}"。
  installedDashboards?: Set<string> | null;
}) {
  if (!ops || !ops.available) return null;
  const toolkits = ops.toolkits ?? [];
  const dashboards = ops.dashboards ?? [];
  const metrics = ops.metrics ?? [];
  const probes = ops.probes ?? [];
  const evaluation = ops.evaluation ?? null;
  const monitoring = ops.monitoring ?? null;
  const evalChecks: any[] = Array.isArray(evaluation?.checks) ? evaluation!.checks : [];
  const synth = evaluation?.synthetic_learning ?? null;
  const disclosure = evaluation?.disclosure ?? null;
  const graph = monitoring?.graph ?? null;
  const usage = monitoring?.usage ?? null;
  const policy = monitoring?.policy ?? null;

  return (
    <section className="mt-10 border-t border-border pt-8" data-testid="domain-solution-ops">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[1.25rem] font-semibold tracking-[-0.02em]">
            {zh ? "方案运行面" : "Solution operations"}
          </h2>
          <p className="mt-1 text-[0.86rem] text-muted-foreground">
            {zh
              ? "套件能力、方案看板、真实可复跑的评估读数与监控指标；数据由方案运行时公开只读接口提供。"
              : "Toolkits, solution dashboards, reproducible evaluation readings and monitoring metrics from the solution's public read-only ops surface."}
          </p>
        </div>
        {ops.generated_at ? (
          <span className="font-mono text-[0.68rem] text-muted-foreground">
            {zh ? "生成" : "generated"} {ops.generated_at}
          </span>
        ) : null}
      </div>

      {/* 套件 toolkit */}
      <div className="mb-8" data-testid="solution-ops-toolkits">
        <h3 className="mb-3 text-[1rem] font-semibold">{zh ? "套件能力（Toolkit）" : "Pack toolkits"}</h3>
        {toolkits.length === 0 ? (
          <p className="text-[0.88rem] text-muted-foreground">
            {zh ? "该领域尚未声明 toolkit。先发布带 toolkits[] 的套件版本后会自动显示。" : "No toolkit declared yet. Publish a pack version with toolkits[] to make it appear."}
          </p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {toolkits.map((tk) => (
              <div key={`${tk.packId}:${tk.id}`} className="rounded-xl border border-border p-4">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-[0.95rem] font-semibold">{tk.title || tk.id}</span>
                  <span className="font-mono text-[0.66rem] text-muted-foreground">
                    {tk.packName} · v{val(tk.version)} · {tk.id}
                  </span>
                </div>
                {tk.description ? (
                  <p className="mt-1.5 text-[0.86rem] leading-6 text-muted-foreground">{tk.description}</p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  {(Array.isArray(tk.mcpServers) ? tk.mcpServers : []).map((s: any, i: number) => (
                    <span key={`${s.registryName}:${i}`} className="rounded-md border border-border px-2 py-1 font-mono text-[0.7rem] text-muted-foreground">
                      {s.registryName}
                      {Array.isArray(s.allowTools) && s.allowTools.length > 0 ? ` · ${s.allowTools.join(", ")}` : ""}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 方案看板 */}
      <div className="mb-8" data-testid="solution-ops-dashboards">
        <h3 className="mb-3 text-[1rem] font-semibold">{zh ? "方案看板（Dashboard）" : "Solution dashboards"}</h3>
        {dashboards.length === 0 ? (
          <p className="text-[0.88rem] text-muted-foreground">
            {zh ? "该领域尚未声明业务看板。发布带 dashboards[] 的套件版本并安装后，会在看板总览出现。" : "No business dashboard declared yet. Publish a pack version with dashboards[] and install it to see it in the dashboard hub."}
          </p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {dashboards.map((board) => {
              const key = `${board.packId}:${board.id}`;
              const installed = installedDashboards ? installedDashboards.has(key) : false;
              const href = installed ? board.href : "#/dashboards";
              return (
                <div key={key} className="flex flex-col justify-between rounded-xl border border-border p-4">
                  <div>
                    <div className="text-[0.95rem] font-semibold">{board.title}</div>
                    <div className="mt-1 font-mono text-[0.66rem] text-muted-foreground">
                      {board.packName} · v{val(board.version)} · {board.id}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <a
                      href={href}
                      {...(installed ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                      className="inline-flex rounded-lg border border-primary px-3 py-1.5 text-[0.84rem] text-primary no-underline hover:bg-primary/5"
                    >
                      {installed
                        ? (zh ? "打开方案看板 ↗" : "Open dashboard ↗")
                        : installedDashboards
                          ? (zh ? "安装套件后在 #/dashboards 打开" : "Install pack, then open in #/dashboards")
                          : (zh ? "登录后在 #/dashboards 打开" : "Sign in, then open in #/dashboards")}
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 评估快照 */}
      <div className="mb-8" data-testid="solution-ops-evaluation">
        <h3 className="mb-3 flex flex-wrap items-center gap-2 text-[1rem] font-semibold">
          {zh ? "验证评估" : "Evaluation"}
          <StatusPill status={evaluation?.status} zh={zh} />
          {evaluation?.simulated ? (
            <span className="font-mono text-[0.66rem] font-normal text-muted-foreground">
              {zh ? "合成学习者 · 非真人效果" : "synthetic learners · not human outcomes"}
            </span>
          ) : null}
        </h3>
        {!evaluation?.available ? (
          <p className="text-[0.88rem] text-muted-foreground">
            {zh ? `评估读数暂不可用：${evaluation?.reason ?? "未配置上游"}` : `Evaluation unavailable: ${evaluation?.reason ?? "no upstream configured"}`}
          </p>
        ) : (
          <div className="space-y-3">
            {evalChecks.length > 0 ? (
              <div className="grid gap-2">
                {evalChecks.map((c: any) => (
                  <div key={c.id} className="flex flex-wrap items-start gap-2 rounded-lg border border-border px-3 py-2">
                    <StatusPill status={c.ok ? "pass" : "fail"} zh={zh} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[0.88rem] font-medium">{c.label || c.id}</div>
                      {c.detail ? <div className="mt-0.5 text-[0.82rem] leading-6 text-muted-foreground">{c.detail}</div> : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="grid gap-2 text-[0.84rem] leading-6 md:grid-cols-2">
              {disclosure ? (
                <div className="rounded-lg border border-border px-3 py-2">
                  <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">disclosure</span>
                  <p className="mt-1">
                    {zh
                      ? `${val(disclosure.scenarios)} 场景 · 越界 ${val(disclosure.breaches)} 次 · 策略 ${val(disclosure.policy_version)}`
                      : `${val(disclosure.scenarios)} scenarios · ${val(disclosure.breaches)} breaches · policy ${val(disclosure.policy_version)}`}
                  </p>
                </div>
              ) : null}
              {synth?.per_version_mean ? (
                <div className="rounded-lg border border-border px-3 py-2">
                  <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">synthetic closed-loop</span>
                  <p className="mt-1 font-mono text-[0.78rem]">
                    {Object.entries(synth.per_version_mean).map(([k, v]) => (
                      <span key={k} className="mr-3 inline-block">{k}={val(v)}</span>
                    ))}
                  </p>
                  {synth.threshold != null ? (
                    <p className="text-[0.78rem] text-muted-foreground">
                      {zh ? `负例差阈值 ≥ ${val(synth.threshold)}` : `negative-control gap ≥ ${val(synth.threshold)}`}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {evaluation.anchors ? (
                <div className="rounded-lg border border-border px-3 py-2">
                  <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">anchors</span>
                  <p className="mt-1">
                    {zh
                      ? `总计 ${val(evaluation.anchors.total)} · human ${val(evaluation.anchors.human)} · candidate ${val(evaluation.anchors.candidate)}`
                      : `total ${val(evaluation.anchors.total)} · human ${val(evaluation.anchors.human)} · candidate ${val(evaluation.anchors.candidate)}`}
                  </p>
                </div>
              ) : null}
              {evaluation.rerun ? (
                <div className="rounded-lg border border-border px-3 py-2">
                  <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">{zh ? "可复跑命令" : "re-run commands"}</span>
                  {Object.entries(evaluation.rerun).map(([k, v]) => (
                    <p key={k} className="mt-1 break-all font-mono text-[0.72rem] text-muted-foreground">{val(v)}</p>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {/* 监控指标 */}
      <div className="mb-8" data-testid="solution-ops-monitoring">
        <h3 className="mb-3 text-[1rem] font-semibold">{zh ? "监控指标" : "Monitoring"}</h3>
        {metrics.length > 0 ? (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full border-collapse text-left text-[0.82rem]">
              <thead>
                <tr className="border-b border-border bg-muted/20 font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">
                  <th className="px-3 py-2 font-normal">{zh ? "指标" : "metric"}</th>
                  <th className="px-3 py-2 font-normal">{zh ? "读数" : "value"}</th>
                  <th className="px-3 py-2 font-normal">{zh ? "状态" : "status"}</th>
                  <th className="px-3 py-2 font-normal">{zh ? "阈值" : "threshold"}</th>
                  <th className="px-3 py-2 font-normal">{zh ? "来源" : "source"}</th>
                </tr>
              </thead>
              <tbody>
                {metrics.map((m: any, i: number) => (
                  <tr key={`${m.id ?? i}`} className="border-b border-border/60 last:border-b-0">
                    <td className="px-3 py-2 font-medium">{m.label || m.id}</td>
                    <td className="px-3 py-2 font-mono text-[0.78rem]">{val(m.value)}</td>
                    <td className="px-3 py-2"><StatusPill status={m.status} zh={zh} /></td>
                    <td className="px-3 py-2 text-muted-foreground">{val(m.threshold)}</td>
                    <td className="px-3 py-2 font-mono text-[0.68rem] text-muted-foreground">{val(m.source)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-[0.88rem] text-muted-foreground">
            {zh ? "暂无监控指标读数。" : "No monitoring metrics yet."}
          </p>
        )}

        {monitoring ? (
          <div className="mt-3 grid gap-2 text-[0.84rem] leading-6 md:grid-cols-3">
            {graph ? (
              <div className="rounded-lg border border-border px-3 py-2">
                <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">graph</span>
                <p className="mt-1">
                  {zh
                    ? `${val(graph.schema)} · ${val(graph.knowledge_points)} 知识点 · ${val(graph.modules)} 模块 · ${val(graph.errors)} 错因 · 先修 ${val(graph.prereq_edges?.total)}（hard ${val(graph.prereq_edges?.hard)} / soft ${val(graph.prereq_edges?.soft)}）`
                    : `${val(graph.schema)} · ${val(graph.knowledge_points)} KCs · ${val(graph.modules)} modules · ${val(graph.errors)} errors · ${val(graph.prereq_edges?.total)} prereq edges (hard ${val(graph.prereq_edges?.hard)} / soft ${val(graph.prereq_edges?.soft)})`}
                </p>
              </div>
            ) : null}
            {usage ? (
              <div className="rounded-lg border border-border px-3 py-2">
                <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">usage</span>
                <p className="mt-1">
                  {zh
                    ? `学习者 ${val(usage.learners)} · 作答 ${val(usage.attempts)} · 正确率 ${val(usage.correct_rate)}（聚合，无个人明细）`
                    : `learners ${val(usage.learners)} · attempts ${val(usage.attempts)} · correct rate ${val(usage.correct_rate)} (aggregate, no PII)`}
                </p>
              </div>
            ) : null}
            {policy ? (
              <div className="rounded-lg border border-border px-3 py-2">
                <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">policy</span>
                <p className="mt-1">
                  {zh
                    ? `掌握阈值 ${val(policy.mastery_threshold)} · 慢答 ${val(policy.slow_seconds)}s · 期望保留 ${val(policy.fsrs?.desired_retention)} · 最长间隔 ${val(policy.fsrs?.maximum_interval_days)}d`
                    : `mastery ${val(policy.mastery_threshold)} · slow ${val(policy.slow_seconds)}s · retention ${val(policy.fsrs?.desired_retention)} · max interval ${val(policy.fsrs?.maximum_interval_days)}d`}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}

        {probes.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {probes.map((p: any) => (
              <span
                key={p.id}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[0.78rem] ${p.ok ? "border-border" : "border-red-400 text-red-500"}`}
                title={p.error || p.url}
              >
                <span className="font-medium">{p.label}</span>
                <span className="font-mono text-[0.66rem] text-muted-foreground">
                  {p.ok ? `✓ ${p.httpStatus}` : `✗ ${p.httpStatus ?? p.error ?? "down"}`} · {p.latencyMs}ms
                </span>
              </span>
            ))}
          </div>
        ) : null}

        {ops.upstream && !ops.upstream.ok ? (
          <p className="mt-2 text-[0.78rem] text-muted-foreground">
            {zh ? `上游 ops 读取失败：${ops.upstream.error}` : `Upstream ops read failed: ${ops.upstream.error}`}
          </p>
        ) : null}
      </div>
    </section>
  );
}