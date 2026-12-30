// 控制面（mobile-clients / S-mobile-control-plane）：原生客户端侧，只读。
//
// 与小程序同一页、同一份语义：Tide 目标跑到第几轮、还剩几轮、能力目录里有什么、
// 机群节点在不在线、产品蓝图的故事跑到哪一步（S-mobile-control-plane-read A1）。
// 归一化在 @platform/core 的 mobile-control-plane 里（「缺 stats ⇒ 轮次未知，
// 不写 0/12」「503 ⇒ 读不到，不是空列表」两条规则只写一次）。
//
// 刻意不做成 tab：原生工作模式已有 5 格（work/projects/inbox/cron/resources），
// 声明智语包时第 6 格，再塞一格就是窄屏挤成一排。这里是从「资源」页推开的
// 二级页；返回走 appSafeBack（栈空时落回内核里的父级，而不是点了没反应）。

import { useCallback, useState } from "react";
import { ScrollView, Text, Pressable, StyleSheet, View, RefreshControl } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter, useFocusEffect } from "expo-router";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import {
  abilityVersionLabel,
  fetchAbilities,
  fetchBlueprintReport,
  fetchFleetNodes,
  fetchGoalSummaries,
  fleetMinutesSinceHeartbeat,
  fleetNodeHasAlert,
  fleetNodeStatus,
  goalRoundsLabel,
  groupAbilitiesByDomain,
  groupStoriesByBlueprint,
  isControlPlaneAbsent,
  isControlPlaneUnavailable,
  shortProjectTime,
  sortFleetNodes,
  type AbilitySummary,
  type BlueprintDoc,
  type BlueprintReport,
  type BlueprintStory,
  type FleetNode,
  type GoalSummary,
} from "@platform/core";
import { type Palette, useThemedStyles } from "@/components/palette";
import { appSafeBack } from "@/lib/back";

type Tab = "goals" | "abilities" | "fleet" | "blueprints";
const ROW_MIN = 56;

interface SectionState<T> {
  rows: T[] | null;
  notice: string | null;
  error: string | null;
}

export default function ControlScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>("goals");
  const [goals, setGoals] = useState<SectionState<GoalSummary>>({ rows: null, notice: null, error: null });
  const [abilities, setAbilities] = useState<SectionState<AbilitySummary>>({ rows: null, notice: null, error: null });
  const [fleet, setFleet] = useState<SectionState<FleetNode>>({ rows: null, notice: null, error: null });
  // 蓝图故事要同时保留报告本体（摘要 + 分组），所以单独一份状态。
  const [blueprints, setBlueprints] = useState<{ report: BlueprintReport | null; notice: string | null; error: string | null }>({
    report: null,
    notice: null,
    error: null,
  });
  const [refreshing, setRefreshing] = useState(false);

  const loadGoals = useCallback(async () => {
    try {
      setGoals({ rows: await fetchGoalSummaries(), notice: null, error: null });
    } catch (e) {
      // 503 = 没有台账库，404 = 没有这个面。都不是「没有目标」。
      if (isControlPlaneUnavailable(e)) setGoals({ rows: null, notice: t("control.goalsUnavailable"), error: null });
      else if (isControlPlaneAbsent(e)) setGoals({ rows: null, notice: t("control.goalsAbsent"), error: null });
      else setGoals({ rows: null, notice: null, error: String((e as Error)?.message ?? e) });
    }
  }, [t]);

  const loadAbilities = useCallback(async () => {
    try {
      setAbilities({ rows: await fetchAbilities(), notice: null, error: null });
    } catch (e) {
      if (isControlPlaneUnavailable(e)) setAbilities({ rows: null, notice: t("control.abilitiesUnavailable"), error: null });
      else if (isControlPlaneAbsent(e)) setAbilities({ rows: null, notice: t("control.abilitiesAbsent"), error: null });
      else setAbilities({ rows: null, notice: null, error: String((e as Error)?.message ?? e) });
    }
  }, [t]);

  const loadFleet = useCallback(async () => {
    try {
      setFleet({ rows: await fetchFleetNodes(), notice: null, error: null });
    } catch (e) {
      if (isControlPlaneUnavailable(e)) setFleet({ rows: null, notice: t("control.fleetUnavailable"), error: null });
      else if (isControlPlaneAbsent(e)) setFleet({ rows: null, notice: t("control.fleetAbsent"), error: null });
      else setFleet({ rows: null, notice: null, error: String((e as Error)?.message ?? e) });
    }
  }, [t]);

  const loadBlueprints = useCallback(async () => {
    try {
      const report = await fetchBlueprintReport();
      // absent 是「这个部署没有 product-blueprints 目录」，不是「0 条故事」。
      setBlueprints({ report, notice: report.absent ? t("control.blueprintAbsent") : null, error: null });
    } catch (e) {
      if (isControlPlaneUnavailable(e)) setBlueprints({ report: null, notice: t("control.blueprintUnavailable"), error: null });
      else if (isControlPlaneAbsent(e)) setBlueprints({ report: null, notice: t("control.blueprintNoFace"), error: null });
      else setBlueprints({ report: null, notice: null, error: String((e as Error)?.message ?? e) });
    }
  }, [t]);

  const loadTab = useCallback(
    (which: Tab) =>
      which === "goals" ? loadGoals() : which === "abilities" ? loadAbilities() : which === "fleet" ? loadFleet() : loadBlueprints(),
    [loadGoals, loadAbilities, loadFleet, loadBlueprints],
  );

  const load = useCallback(async () => {
    setRefreshing(true);
    await loadTab(tab);
    setRefreshing(false);
  }, [tab, loadTab]);

  // Refresh on focus: this screen is opened to check "where is Tide now", and a
  // stale round counter is worse than a spinner.
  useFocusEffect(
    useCallback(() => {
      void loadTab(tab);
    }, [tab, loadTab]),
  );

  const copy = useCallback(async (value: string) => {
    await Clipboard.setStringAsync(value);
  }, []);

  const section: SectionState<unknown> =
    tab === "goals" ? goals : tab === "abilities" ? abilities : tab === "fleet" ? fleet : { rows: null, notice: blueprints.notice, error: blueprints.error };
  const groups = tab === "abilities" && abilities.rows ? groupAbilitiesByDomain(abilities.rows) : [];
  const statusText = (status: string) => t(`control.goalStatus.${status || "unknown"}`, { defaultValue: status });
  // Recomputed with the phone clock each render: refreshing past the 30-min
  // threshold flips a node to abnormal even if the payload still said online.
  const now = Date.now();
  const fleetRows = fleet.rows ? sortFleetNodes(fleet.rows, { now }) : [];
  const heartbeatText = (node: FleetNode): string => {
    const mins = fleetMinutesSinceHeartbeat(node, now);
    if (mins === null) return t("control.fleetHeartbeatNever");
    if (mins < 1) return t("control.fleetHeartbeatNow");
    if (mins < 60) return t("control.fleetHeartbeatMinutes", { mins });
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? t("control.fleetHeartbeatHours", { h, m }) : t("control.fleetHeartbeatHoursOnly", { h });
  };
  const blueprintReport = blueprints.report;
  const blueprintGroups = blueprintReport ? groupStoriesByBlueprint(blueprintReport) : [];
  const digest = blueprintReport?.digest ?? null;
  const digestText = digest && digest.total !== null
    ? [
        t("control.blueprintDigest", { total: digest.total, verified: digest.verified ?? 0, ready: digest.ready ?? 0 }),
        digest.unknown ? t("control.blueprintDigestUnknownRows", { count: digest.unknown }) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : t("control.blueprintDigestUnknown");
  const storyStatusText = (story: BlueprintStory) =>
    story.statusKnown ? t(`control.storyStatus.${story.status}`) : t("control.storyStatus.unknown");
  const docLine = (doc: BlueprintDoc | null): string => {
    if (!doc) return t("control.blueprintDocMissing");
    const version = doc.version === null ? t("control.blueprintVersionUnknown") : t("control.blueprintVersion", { version: doc.version });
    const done =
      doc.storyCount === null || doc.verified === null
        ? t("control.blueprintDoneUnknown")
        : t("control.blueprintDone", { done: doc.verified, total: doc.storyCount });
    return [doc.id, version, done, shortProjectTime(doc.updated)].filter(Boolean).join(" · ");
  };
  const fleetStatusText = (status: string) =>
    status === "online"
      ? t("control.fleetOnline")
      : status === "silent"
        ? t("control.fleetSilent")
        : t("control.fleetNever");

  return (
    <View style={[styles.page, { paddingTop: insets.top + 8 }]} testID="app-control-page">
      <View style={styles.head}>
        <Pressable onPress={() => appSafeBack(router, "/control")} style={styles.back} accessibilityRole="button" accessibilityLabel={t("control.back")} testID="app-control-back">
          <Text style={styles.backGlyph}>‹</Text>
        </Pressable>
        <Text style={styles.title}>{t("control.title")}</Text>
        <View style={styles.back} />
      </View>

      <View style={styles.tabs}>
        {(["goals", "abilities", "fleet", "blueprints"] as Tab[]).map((key) => (
          <Pressable
            key={key}
            onPress={() => {
              if (key === tab) return;
              setTab(key);
              void loadTab(key);
            }}
            style={[styles.tab, tab === key && styles.tabOn]}
            accessibilityRole="button"
            testID={`app-control-tab-${key}`}
          >
            <Text numberOfLines={1} style={[styles.tabText, tab === key && styles.tabTextOn]}>
              {key === "goals"
                ? t("control.tabGoals")
                : key === "abilities"
                  ? t("control.tabAbilities")
                  : key === "fleet"
                    ? t("control.tabFleet")
                    : t("control.tabBlueprints")}
            </Text>
          </Pressable>
        ))}
      </View>

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} />}
      >
        {section.notice ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>{section.notice}</Text>
          </View>
        ) : null}
        {section.error ? (
          <Pressable onPress={() => void load()} style={styles.error} accessibilityRole="button">
            <Text style={styles.errorText}>{t("control.loadFailed", { message: section.error })}</Text>
            <Text style={styles.retry}>{t("control.retry")}</Text>
          </Pressable>
        ) : null}
        {section.rows === null && !section.notice && !section.error ? (
          <>
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.skel} />
            ))}
          </>
        ) : null}

        {tab === "fleet" ? (
          <>
            {fleetRows.map((n) => {
              const status = fleetNodeStatus(n, { now });
              const alert = fleetNodeHasAlert(n, { now });
              const meta = [
                fleetStatusText(status),
                t("control.fleetLastSeen", { when: heartbeatText(n) }),
                n.alerts.length ? t("control.fleetAlerts", { count: n.alerts.length }) : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <Pressable
                  key={n.deviceId}
                  onPress={() => void copy(n.deviceId)}
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  accessibilityRole="button"
                  testID={`app-control-fleet-${n.deviceId}`}
                >
                  <View style={styles.rowMain}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {n.label}
                      {alert ? <Text style={styles.rowTag}> · {t("control.fleetAlertTag")}</Text> : null}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {meta}
                    </Text>
                  </View>
                  <Text style={styles.rowAction}>{t("control.copy")}</Text>
                </Pressable>
              );
            })}
          </>
        ) : tab === "blueprints" ? (
          <>
            {blueprintReport ? (
              <View style={styles.notice} testID="app-control-blueprint-digest">
                <Text style={styles.noticeText}>{digestText}</Text>
                {blueprintReport.problems ? (
                  <Text style={styles.noticeText}>{t("control.blueprintProblems", { count: blueprintReport.problems })}</Text>
                ) : null}
              </View>
            ) : null}
            {blueprintReport && !blueprintReport.absent && blueprintReport.stories.length === 0 ? (
              <Text style={styles.empty}>{t("control.blueprintEmpty")}</Text>
            ) : null}
            {blueprintGroups.map((group) => (
              <View key={group.doc?.id ?? group.stories[0]?.blueprint ?? "orphan"}>
                <Text style={styles.sectionTitle}>{docLine(group.doc)}</Text>
                {group.stories.map((story) => (
                  <Pressable
                    key={story.id}
                    onPress={() => void copy(story.id)}
                    style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                    accessibilityRole="button"
                    testID={`app-control-story-${story.id}`}
                  >
                    <View style={styles.rowMain}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {story.title}
                        {story.statusKnown ? null : <Text style={styles.rowTag}> · {t("control.storyUndeclared")}</Text>}
                      </Text>
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {[
                          storyStatusText(story),
                          story.acceptanceCount === null
                            ? t("control.storyAcceptanceUnknown")
                            : t("control.storyAcceptance", { count: story.acceptanceCount }),
                          story.verdict ? t("control.storyVerdict", { verdict: story.verdict }) : null,
                          story.id,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                    <Text style={styles.rowAction}>{t("control.copy")}</Text>
                  </Pressable>
                ))}
              </View>
            ))}
          </>
        ) : tab === "goals"
          ? goals.rows?.map((g) => {
              const rounds = goalRoundsLabel(g);
              const roundText = g.openRound
                ? t("control.roundLine", { number: g.openRound.number, status: g.openRound.status })
                : null;
              const meta = [
                statusText(g.status),
                rounds || t("control.roundsUnknown"),
                roundText,
                shortProjectTime(g.updatedAt),
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <Pressable
                  key={g.id}
                  onPress={() => void copy(g.id)}
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  accessibilityRole="button"
                  testID={`app-control-goal-${g.id}`}
                >
                  <View style={styles.rowMain}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {g.title}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {meta}
                    </Text>
                    {g.pauseReason ? <Text style={styles.rowNote}>{g.pauseReason}</Text> : null}
                  </View>
                  <Text style={styles.rowAction}>{t("control.copy")}</Text>
                </Pressable>
              );
            })
          : groups.map((group) => (
              <View key={group.domain ?? "__none"}>
                <Text style={styles.sectionTitle}>{group.domain ?? t("control.noDomain")}</Text>
                {group.items.map((a) => (
                  <Pressable
                    key={a.id}
                    onPress={() => void copy(a.id)}
                    style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                    accessibilityRole="button"
                    testID={`app-control-ability-${a.id}`}
                  >
                    <View style={styles.rowMain}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {a.name}
                        {a.deprecated ? <Text style={styles.rowTag}> · {t("control.deprecated")}</Text> : null}
                      </Text>
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {[abilityVersionLabel(a) || t("control.versionUnknown"), a.description].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    <Text style={styles.rowAction}>{t("control.copy")}</Text>
                  </Pressable>
                ))}
              </View>
            ))}

        {section.rows && section.rows.length === 0 ? (
          <Text style={styles.empty}>
            {tab === "goals" ? t("control.goalsEmpty") : tab === "abilities" ? t("control.abilitiesEmpty") : t("control.fleetEmpty")}
          </Text>
        ) : null}

        <Text style={styles.foot}>{t("control.readOnlyNote")}</Text>
      </ScrollView>
    </View>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.paper, paddingHorizontal: 16 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: ROW_MIN },
  back: { width: ROW_MIN, justifyContent: "center" },
  backGlyph: { fontSize: 26, color: palette.ink },
  title: { fontSize: 20, fontWeight: "600", color: palette.ink },
  tabs: { flexDirection: "row", gap: 8, marginBottom: 12 },
  tab: {
    flex: 1,
    minHeight: ROW_MIN,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.paper,
  },
  tabOn: { backgroundColor: palette.card, borderColor: palette.muted },
  tabText: { fontSize: 13, color: palette.muted },
  tabTextOn: { color: palette.ink, fontWeight: "600" },
  sectionTitle: { marginTop: 8, marginBottom: 6, fontSize: 12, color: palette.muted },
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
  rowTitle: { fontSize: 16, fontWeight: "600", color: palette.ink },
  rowTag: { fontSize: 12, fontWeight: "400", color: palette.danger },
  rowMeta: { marginTop: 4, fontSize: 12, color: palette.muted },
  rowNote: { marginTop: 4, fontSize: 12, color: palette.danger },
  rowAction: { fontSize: 13, color: palette.muted, paddingHorizontal: 8, paddingVertical: 10 },
  skel: { height: ROW_MIN, marginBottom: 8, borderRadius: 12, backgroundColor: palette.codeBg },
  notice: { padding: 14, borderRadius: 12, backgroundColor: palette.codeBg, marginBottom: 12 },
  noticeText: { fontSize: 14, color: palette.muted, lineHeight: 20 },
  error: { padding: 14, borderRadius: 12, backgroundColor: palette.dangerSoft, borderWidth: 1, borderColor: palette.dangerSoftEdge },
  errorText: { fontSize: 14, color: palette.danger, lineHeight: 20 },
  retry: { marginTop: 8, fontSize: 15, fontWeight: "600", color: palette.ink, paddingVertical: 10 },
  empty: { marginTop: 24, fontSize: 14, color: palette.muted, textAlign: "center" },
  foot: { marginTop: 16, fontSize: 12, color: palette.muted, textAlign: "center", lineHeight: 18 },
});
