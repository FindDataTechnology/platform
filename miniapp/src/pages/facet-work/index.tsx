// 多机开发页（mobile-clients）：小程序侧。
//
// 走的是已经登录的壹座 gateway：`${baseUrl()}/api/facet/mobile/*` 由网关把
// 已验证的 mp 身份转发给 FACET，不需要第二套域名/登录。页面上看机器、看项目、
// 给某个项目派活、看任务状态与输出、取消任务；具体落到哪台机器由 FACET 按
// project 路由，客户端不直连任何一台机器。
//
// 小程序无 i18n 运行时，按既有约定直接用中文字面量。

import { useCallback, useEffect, useState } from "react";
import { Input, ScrollView, Text, Textarea, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";
import PageHeader from "@/components/PageHeader";
import { authHeaders, refreshToken } from "@/lib/auth";
import { baseUrl } from "@/lib/config";
import {
  createFacetMobileClient,
  facetErrorCode,
  isTerminalTaskState,
  type FacetMachine,
  type FacetProject,
  type FacetTask,
  type FacetTaskDetail,
  type FacetTransportResult,
} from "@/lib/facet-mobile";

const STATE_TEXT: Record<string, string> = {
  pending: "排队中",
  leased: "已领取",
  working: "执行中",
  produced: "已产出",
  committed: "已完成",
  predicate_failed: "验收未通过",
  abandoned: "已取消",
  not_executed: "未执行",
};

const ERROR_TEXT: Record<string, string> = {
  unauthorized: "登录已过期或网关未认可这次身份，请重新登录后重试。",
  unreachable: "连接不上壹座网关或 FACET，请检查网络后重试。",
  project_unhosted: "没有机器承载这个项目。",
  node_unavailable: "指定的机器不承载这个项目。",
  project_node_offline: "承载这个项目的机器都离线了。",
  harness_mismatch: "这台机器的 harness 与请求不一致。",
  harness_unknown: "这台机器没有声明 harness。",
  invalid_request: "项目或任务内容缺了。",
  no_task: "找不到这个任务。",
  http: "请求失败，请稍后重试。",
  unknown: "出错了，请稍后重试。",
};

function errorText(err: unknown): string {
  return ERROR_TEXT[facetErrorCode(err)] ?? ERROR_TEXT.unknown;
}

async function facetRequest(
  path: string,
  init: { method?: string; body?: unknown } = {},
  retried = false,
): Promise<FacetTransportResult> {
  const res = await Taro.request({
    url: baseUrl() + path,
    method: (init.method ?? "GET") as keyof Taro.request.Method,
    header: { "content-type": "application/json", ...authHeaders() },
    data: init.body,
    dataType: "json",
  });
  if (res.statusCode === 401 && !retried) {
    if (await refreshToken()) return facetRequest(path, init, true);
  }
  return { status: res.statusCode, data: res.data };
}

const client = createFacetMobileClient(facetRequest);

export default function FacetWorkPage() {
  const [machines, setMachines] = useState<FacetMachine[]>([]);
  const [projects, setProjects] = useState<FacetProject[]>([]);
  const [tasks, setTasks] = useState<FacetTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [project, setProject] = useState("");
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [composeError, setComposeError] = useState<string | null>(null);

  const [detail, setDetail] = useState<FacetTaskDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, p, tk] = await Promise.all([client.machines(), client.projects(), client.tasks()]);
      setMachines(m.machines);
      setProjects(p.projects);
      setTasks(tk.tasks);
      setProject((cur) => cur || p.projects.find((x) => x.online)?.project || p.projects[0]?.project || "");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useDidShow(() => {
    void load();
  });

  useEffect(() => {
    const id = setInterval(() => void load(), 10_000);
    return () => clearInterval(id);
  }, [load]);

  const submit = async () => {
    if (submitting || !project.trim() || !prompt.trim()) return;
    setSubmitting(true);
    setComposeError(null);
    setNotice(null);
    try {
      const out = await client.work({ project: project.trim(), prompt: prompt.trim() });
      setNotice(`已派给 ${out.node ?? "-"}：${out.taskId}`);
      setPrompt("");
      await load();
    } catch (err) {
      setComposeError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  };

  const openTask = async (taskId: string) => {
    setDetailError(null);
    try {
      const d = await client.task(taskId);
      setDetail(d);
    } catch (err) {
      setDetailError(errorText(err));
    }
  };

  const cancelTask = async () => {
    if (!detail || cancelling) return;
    setCancelling(true);
    setDetailError(null);
    try {
      const out = await client.cancel(detail.task.id);
      setDetail({ ...detail, task: out.task });
      await load();
    } catch (err) {
      setDetailError(errorText(err));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <View className="facet-page" data-testid="mp-facet-page">
      <PageHeader title="多机开发" />
      <View className="command-toolbar">
        <Text className="cron-count">
          {loading ? "读取中…" : `${machines.length} 台机器 · ${projects.length} 个项目`}
        </Text>
        <Text className="picker-link" data-testid="mp-facet-refresh" onClick={() => void load()}>
          刷新
        </Text>
        <Text
          className="picker-link"
          data-testid="mp-facet-control-plane"
          onClick={() => void Taro.navigateTo({ url: "/pages/control/index" })}
        >
          控制面
        </Text>
      </View>

      <ScrollView scrollY className="facet-scroll">
        {error ? (
          <View className="facet-card facet-error" data-testid="mp-facet-error">
            <Text>{error}</Text>
          </View>
        ) : null}
        {notice ? (
          <View className="facet-card" data-testid="mp-facet-notice">
            <Text>{notice}</Text>
          </View>
        ) : null}

        <View className="facet-section-title">
          <Text>机器</Text>
        </View>
        {machines.length === 0 ? (
          <View className="command-empty" data-testid="mp-facet-machines-empty">
            <Text>还没有机器上线（在机器上运行 facet work 节点后会出现在这里）</Text>
          </View>
        ) : (
          machines.map((m) => (
            <View key={m.node} className="facet-card" data-testid={`mp-facet-machine-${m.node}`}>
              <View className="facet-card-head">
                <Text className="facet-card-title">{m.node}</Text>
                <Text className={m.status === "online" ? "facet-online" : "facet-offline"}>
                  {m.status === "online" ? "在线" : "离线"}
                </Text>
              </View>
              <Text className="facet-meta">
                {m.harness ? m.harness : "未声明 harness"}
                {m.os ? ` · ${m.os}` : ""}
              </Text>
              {m.projects && m.projects.length > 0 ? <Text className="facet-meta">{m.projects.join(" · ")}</Text> : null}
              {m.currentTask ? <Text className="facet-meta">当前任务：{m.currentTask.id}</Text> : null}
            </View>
          ))
        )}

        <View className="facet-section-title">
          <Text>项目</Text>
        </View>
        {projects.length === 0 ? (
          <View className="command-empty" data-testid="mp-facet-projects-empty">
            <Text>还没有项目（节点声明项目后会自动出现）</Text>
          </View>
        ) : (
          projects.map((p) => (
            <View key={p.project} className="facet-card" data-testid={`mp-facet-project-${p.project}`}>
              <View className="facet-card-head">
                <Text className="facet-card-title">{p.project}</Text>
                <Text className={p.online ? "facet-online" : "facet-offline"}>{p.online ? "在线" : "离线"}</Text>
              </View>
              <Text className="facet-meta">
                {p.machines.map((m) => `${m.node}${m.harness ? ` (${m.harness})` : ""}`).join(" · ")}
              </Text>
              <Text
                className="facet-action"
                data-testid={`mp-facet-project-pick-${p.project}`}
                onClick={() => {
                  setProject(p.project);
                  setNotice(null);
                  setComposeError(null);
                }}
              >
                选这个项目派活
              </Text>
            </View>
          ))
        )}

        <View className="facet-section-title">
          <Text>给项目派活</Text>
        </View>
        <View className="facet-card">
          <Text className="facet-label">项目</Text>
          <Input
            className="facet-input"
            data-testid="mp-facet-compose-project"
            value={project}
            onInput={(e) => setProject(e.detail.value)}
            placeholder="项目 id"
          />
          <Text className="facet-label">任务</Text>
          <Textarea
            className="facet-textarea"
            data-testid="mp-facet-compose-prompt"
            value={prompt}
            onInput={(e) => setPrompt(e.detail.value)}
            maxlength={2000}
            placeholder="描述要这台机器做的事…"
          />
          <Text
            className={`facet-btn ${submitting || !project.trim() || !prompt.trim() ? "facet-btn-disabled" : ""}`}
            data-testid="mp-facet-submit"
            onClick={() => {
              if (!submitting && project.trim() && prompt.trim()) void submit();
            }}
          >
            {submitting ? "派活中…" : "派活"}
          </Text>
          {composeError ? (
            <Text className="facet-error" data-testid="mp-facet-compose-error">
              {composeError}
            </Text>
          ) : null}
        </View>

        <View className="facet-section-title">
          <Text>最近任务</Text>
        </View>

        {detailError ? (
          <View className="facet-card facet-error" data-testid="mp-facet-detail-error">
            <Text>{detailError}</Text>
          </View>
        ) : null}

        {detail ? (
          <View className="facet-card" data-testid="mp-facet-task-detail">
            <View className="facet-card-head">
              <Text className="facet-card-title">{detail.task.title || detail.task.id}</Text>
              <Text className="facet-close" data-testid="mp-facet-detail-close" onClick={() => setDetail(null)}>
                关闭
              </Text>
            </View>
            <Text className="facet-meta">
              {[
                detail.task.id,
                detail.task.project,
                detail.task.node,
                detail.task.harness,
                STATE_TEXT[detail.task.state] ?? detail.task.state,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {detail.task.error ? <Text className="facet-error">{String(detail.task.error)}</Text> : null}
            <Text className="facet-label">输出</Text>
            <Text className="facet-output" data-testid="mp-facet-output">
              {detail.output && detail.output.trim() ? detail.output : "还没有输出。"}
            </Text>
            {!isTerminalTaskState(detail.task.state) ? (
              <Text
                className={`facet-btn facet-btn-danger ${cancelling ? "facet-btn-disabled" : ""}`}
                data-testid="mp-facet-cancel"
                onClick={() => {
                  if (!cancelling) void cancelTask();
                }}
              >
                {cancelling ? "取消中…" : "取消任务"}
              </Text>
            ) : null}
          </View>
        ) : null}

        {tasks.length === 0 ? (
          <View className="command-empty" data-testid="mp-facet-tasks-empty">
            <Text>还没有任务</Text>
          </View>
        ) : (
          tasks.map((task) => (
            <View
              key={task.id}
              className="facet-card"
              data-testid={`mp-facet-task-${task.id}`}
              onClick={() => void openTask(task.id)}
            >
              <View className="facet-card-head">
                <Text className="facet-card-title">{task.title || task.id}</Text>
                <Text className="facet-state">{STATE_TEXT[task.state] ?? task.state}</Text>
              </View>
              <Text className="facet-meta">{[task.project, task.node, task.id].filter(Boolean).join(" · ")}</Text>
            </View>
          ))
        )}
        <View className="facet-bottom" />
      </ScrollView>
    </View>
  );
}