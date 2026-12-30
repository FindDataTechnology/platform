// 项目页（mobile-clients / S-mobile-shell-one-nav）：小程序侧。
//
// 手机端的「项目」主入口。手机不做重编辑，所以这一页只读：列项目、看它住在
// 哪几台机器上、最近有没有在跑的任务，点一行复制项目标识（拿到对话里用）。
// 新建、改名、在项目里开新会话仍在桌面端——不在手机上再造一套写路径。
//
// 归一化、排序与时间格式都来自 @platform/core 的 mobile-projects（与原生
// 客户端同一份）：两端不能各自解释「什么算一个项目」。机器归属取 FACET 的
// mobile 面（GET /api/facet/mobile/projects，走已登录的壹座网关），它是附加
// 信息，拿不到就不显示，绝不因为附加信息失败而把整页判成错误。

import { useCallback, useState } from "react";
import { ScrollView, Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";
import PageHeader from "@/components/PageHeader";
import { fetchProjects, http, isProjectsAbsent, shortProjectTime, type ProjectSummary } from "@platform/core";

interface HostingProject {
  project: string;
  nodes?: string[];
  onlineNodes?: number;
  runningTasks?: number;
}

export default function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [hosting, setHosting] = useState<Record<string, HostingProject>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      setProjects(await fetchProjects());
    } catch (e) {
      setProjects(null);
      // 404 = 老实例没有项目面：诚实缺席，不是空列表，也不是错误页。
      if (isProjectsAbsent(e)) setNotice("该实例暂时没有项目面。");
      else setError(`项目列表读取失败（${String((e as Error)?.message ?? e)}）。`);
    }
    try {
      const r = await http("/api/facet/mobile/projects");
      if (r.ok) {
        const body = (await r.json()) as { projects?: HostingProject[] };
        const map: Record<string, HostingProject> = {};
        for (const p of body?.projects ?? []) {
          if (p && typeof p.project === "string") map[p.project] = p;
        }
        setHosting(map);
      } else {
        setHosting({});
      }
    } catch {
      setHosting({});
    }
    setLoading(false);
  }, []);

  useDidShow(() => {
    void load();
  });

  const copyId = (p: ProjectSummary) => {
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

        {notice ? (
          <View className="proj-empty">
            <Text>{notice}</Text>
          </View>
        ) : null}

        {error ? (
          <View className="proj-err">
            <Text className="proj-err-text">{error}</Text>
            <Text className="proj-err-retry" onClick={() => void load()}>
              重试
            </Text>
          </View>
        ) : null}

        {projects !== null && projects.length === 0 && !error && !notice ? (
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
                    shortProjectTime(p.updatedAt ?? p.createdAt),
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
