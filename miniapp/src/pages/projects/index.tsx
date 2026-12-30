// 项目页（mobile-clients / S-mobile-shell-one-nav）：小程序侧。
//
// 手机端的「项目」主入口。手机不做重编辑，所以这一页只读：列项目、看它住在
// 哪几台机器上、最近有没有在跑的任务，点一行复制项目标识（拿到对话里用）。
// 新建、改名、在项目里开新会话仍在桌面端——不在手机上再造一套写路径。
//
// 数据与 web /projects 同一端点（GET /api/projects），机器归属取 FACET 的
// mobile 面（GET /api/facet/mobile/projects，走已登录的壹座网关）。两者都失败
// 时如实报错，不拿空数组冒充「没有项目」。

import { useCallback, useState } from "react";
import { ScrollView, Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";
import PageHeader from "@/components/PageHeader";
import { authHeaders, refreshToken } from "@/lib/auth";
import { baseUrl } from "@/lib/config";

interface ProjectRow {
  id: string;
  name: string;
  // 归一化后一定存在（拿不到时间就是 null），所以不是可选字段——可选字段
  // 会让「有没有时间」这种不确定性一路漏到渲染层。
  updatedAt: string | null;
  createdAt: string | null;
}

interface HostingProject {
  project: string;
  nodes?: string[];
  onlineNodes?: number;
  runningTasks?: number;
}

interface FacetProjectsPayload {
  projects?: HostingProject[];
}

async function getJson<T>(path: string, retried = false): Promise<{ status: number; data: T | null }> {
  const res = await Taro.request({
    url: baseUrl() + path,
    method: "GET",
    header: { "content-type": "application/json", ...authHeaders() },
    dataType: "json",
  });
  if (res.statusCode === 401 && !retried) {
    if (await refreshToken()) return getJson<T>(path, true);
  }
  return { status: res.statusCode, data: (res.data ?? null) as T | null };
}

/** Web's /projects list comes back as { projects: [...] } or a bare array. */
function readProjects(data: unknown): ProjectRow[] {
  const raw = Array.isArray(data)
    ? data
    : Array.isArray((data as { projects?: unknown })?.projects)
      ? ((data as { projects: unknown[] }).projects as unknown[])
      : [];
  return raw
    .map((r) => r as Partial<ProjectRow> & Record<string, unknown>)
    .filter((r) => typeof r?.id === "string" && r.id.length > 0)
    .map((r) => ({
      id: String(r.id),
      name: typeof r.name === "string" && r.name.trim() ? r.name : String(r.id),
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : null,
      createdAt: typeof r.createdAt === "string" ? r.createdAt : null,
    }))
    .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
}

/** 同日只显示时分，跨日显示月-日：手机上一行要短。 */
function shortTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  return sameDay ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [hosting, setHosting] = useState<Record<string, HostingProject>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await getJson<unknown>("/api/projects");
      if (list.status === 404) {
        // 老实例没有项目面：诚实缺席，不是空列表。
        setProjects([]);
        setError("该实例暂时没有项目面。");
      } else if (list.status >= 400 || list.data === null) {
        setProjects(null);
        setError(`项目列表读取失败（HTTP ${list.status}）。`);
      } else {
        setProjects(readProjects(list.data));
      }
      // 机器归属是附加信息：拿不到就整块不显示，不让列表跟着失败。
      const facet = await getJson<FacetProjectsPayload>("/api/facet/mobile/projects");
      if (facet.status < 400 && facet.data) {
        const map: Record<string, HostingProject> = {};
        for (const p of facet.data.projects ?? []) {
          if (p && typeof p.project === "string") map[p.project] = p;
        }
        setHosting(map);
      } else {
        setHosting({});
      }
    } catch {
      setProjects(null);
      setError("网络异常，项目列表没读出来。");
    } finally {
      setLoading(false);
    }
  }, []);

  useDidShow(() => {
    void load();
  });

  const copyId = (p: ProjectRow) => {
    void Taro.setClipboardData({ data: p.id }).then(() => {
      void Taro.showToast({ title: `已复制 ${p.name}`, icon: "none", duration: 1500 });
    });
  };

  return (
    <View className="proj-page">
      <PageHeader title="项目" onBack={() => void Taro.switchTab({ url: "/pages/chat/index" })} />

      <ScrollView scrollY className="proj-list" enhanced showScrollbar={false}>
        {loading && projects === null ? (
          <>
            {[0, 1, 2].map((i) => (
              <View key={i} className="proj-skel" />
            ))}
          </>
        ) : null}

        {error ? (
          <View className="proj-err">
            <Text className="proj-err-text">{error}</Text>
            <Text className="proj-err-retry" onClick={() => void load()}>
              重试
            </Text>
          </View>
        ) : null}

        {projects !== null && projects.length === 0 && !error ? (
          <View className="proj-empty">
            <Text>还没有项目。</Text>
            <Text className="proj-empty-hint">新建项目在桌面端完成，手机端只读。</Text>
          </View>
        ) : null}

        {projects?.map((p) => {
          const host = hosting[p.id];
          const nodes = host?.nodes ?? [];
          return (
            <View key={p.id} className="proj-row" onClick={() => copyId(p)}>
              <View className="proj-row-main">
                <Text className="proj-row-name">{p.name}</Text>
                <Text className="proj-row-meta">
                  {[
                    shortTime(p.updatedAt ?? p.createdAt),
                    nodes.length ? `${nodes.length} 台机器` : null,
                    host?.runningTasks ? `${host.runningTasks} 个任务在跑` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
              <Text className="proj-row-copy">复制</Text>
            </View>
          );
        })}

        {projects && projects.length > 0 ? (
          <Text className="proj-foot">手机端项目只读：新建 / 改名 / 开新会话请在桌面端操作。</Text>
        ) : null}
      </ScrollView>
    </View>
  );
}
