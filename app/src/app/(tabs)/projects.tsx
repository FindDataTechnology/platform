// 项目 tab（mobile-clients / S-mobile-shell-one-nav）：原生客户端侧。
//
// 与小程序同一页、同一份语义：手机端只读。项目列表来自 @platform/core 的
// fetchProjects（归一化 / 排序 / 时间格式都在内核，两个原生端不各写一份），
// 机器归属取 FACET 的 mobile 面作附加信息——附加信息失败就整块不显示，绝不
// 因此把整页判成错误。
//
// 交互刻意只有一个：点一行复制项目标识。新建 / 改名 / 在项目里开新会话留在
// 桌面端；手机上不做重编辑（设计约束，不是还没做）。

import { useCallback, useEffect, useState } from "react";
import { View, Text, FlatList, Pressable, StyleSheet, RefreshControl } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { fetchProjects, http, isProjectsAbsent, shortProjectTime, type ProjectSummary } from "@platform/core";
import { type Palette, useThemedStyles } from "@/components/palette";

interface HostingProject {
  project: string;
  nodes?: string[];
  runningTasks?: number;
}

// 44pt 触控地板：行本身是 56 起，复制按钮占满行高右端。
const ROW_MIN = 56;

export default function ProjectsScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [hosting, setHosting] = useState<Record<string, HostingProject>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    setNotice(null);
    try {
      setProjects(await fetchProjects());
    } catch (e) {
      setProjects(null);
      // 404 = 老实例没有项目面：诚实缺席，不是空列表，也不是错误页。
      if (isProjectsAbsent(e)) setNotice(t("projects.absent"));
      else setError(String((e as Error)?.message ?? e));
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
      } else setHosting({});
    } catch {
      setHosting({});
    }
    setRefreshing(false);
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const copyId = useCallback(async (p: ProjectSummary) => {
    await Clipboard.setStringAsync(p.id);
    setCopied(p.id);
  }, []);

  const renderRow = ({ item }: { item: ProjectSummary }) => {
    const host = hosting[item.id];
    const nodes = host?.nodes ?? [];
    const meta = [
      shortProjectTime(item.updatedAt ?? item.createdAt),
      nodes.length ? t("projects.machineCount", { count: nodes.length }) : null,
      host?.runningTasks ? t("projects.runningTasks", { count: host.runningTasks }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <Pressable
        onPress={() => void copyId(item)}
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        accessibilityRole="button"
        accessibilityLabel={item.name}
        testID={`project-row-${item.id}`}
      >
        <View style={styles.rowMain}>
          <Text style={styles.rowName} numberOfLines={1}>
            {item.name}
          </Text>
          {meta ? <Text style={styles.rowMeta}>{meta}</Text> : null}
        </View>
        <Text style={styles.rowAction}>{copied === item.id ? t("projects.copied") : t("projects.copy")}</Text>
      </Pressable>
    );
  };

  return (
    <View style={[styles.page, { paddingTop: insets.top + 8 }]}>
      <Text style={styles.title}>{t("tabs.projects")}</Text>
      <Text style={styles.subtitle}>{t("projects.readOnlyNote")}</Text>
      {notice ? (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}
      {error ? (
        <Pressable onPress={() => void load()} style={styles.error} accessibilityRole="button">
          <Text style={styles.errorText}>{t("projects.loadFailed", { message: error })}</Text>
          <Text style={styles.retry}>{t("projects.retry")}</Text>
        </Pressable>
      ) : null}
      <FlatList
        data={projects ?? []}
        keyExtractor={(p) => p.id}
        renderItem={renderRow}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} />}
        ListEmptyComponent={
          projects !== null && !error && !notice ? <Text style={styles.empty}>{t("projects.empty")}</Text> : null
        }
      />
    </View>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.paper, paddingHorizontal: 16 },
  title: { fontSize: 22, fontWeight: "600", color: palette.ink },
  subtitle: { marginTop: 4, marginBottom: 12, fontSize: 12, color: palette.muted },
  row: {
    minHeight: ROW_MIN,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
    borderRadius: 12,
    backgroundColor: palette.card,
    borderWidth: 1,
    borderColor: palette.line,
  },
  rowPressed: { backgroundColor: palette.codeBg },
  rowMain: { flex: 1, minWidth: 0 },
  rowName: { fontSize: 16, fontWeight: "600", color: palette.ink },
  rowMeta: { marginTop: 4, fontSize: 12, color: palette.muted },
  rowAction: { fontSize: 13, color: palette.muted, paddingHorizontal: 8, paddingVertical: 10 },
  notice: { padding: 14, borderRadius: 12, backgroundColor: palette.codeBg, marginBottom: 12 },
  noticeText: { fontSize: 14, color: palette.muted, lineHeight: 20 },
  error: { padding: 14, borderRadius: 12, backgroundColor: palette.dangerSoft, borderWidth: 1, borderColor: palette.dangerSoftEdge },
  errorText: { fontSize: 14, color: palette.danger, lineHeight: 20 },
  retry: { marginTop: 8, fontSize: 15, fontWeight: "600", color: palette.ink, paddingVertical: 10 },
  empty: { marginTop: 24, fontSize: 14, color: palette.muted, textAlign: "center" },
});
