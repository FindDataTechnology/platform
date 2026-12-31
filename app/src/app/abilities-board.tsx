// 能力组合看板（mobile-clients / S-mobile-control-plane-read A1）：原生客户端侧，只读。
//
// 与控制面「能力」那一格的差别：控制面按域列能力清单（有哪些），这一页看组合面
// ——哪些域已经接入、每个域声明了多少能力、其中多少在线上注册表里真的存在。
// 声明来自 /api/abilities（经内核 fetchAbilities 归一化），归并与在线与否的判定
// 与 web 的 /abilities/board 同源。
//
// 一条不糊弄的显示规则：能力在声明里但注册表里没有 ⇒ 显示「部分未上线」并点名
// 差额，不显示成 0 个能力，也不把整个域藏起来。

import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import {
  abilityVersionLabel,
  fetchAbilities,
  groupAbilitiesByDomain,
  isControlPlaneAbsent,
  isControlPlaneUnavailable,
  type AbilitySummary,
} from "@platform/core";
import { type Palette, useThemedStyles } from "@/components/palette";
import { appSafeBack } from "@/lib/back";

const ROW_MIN = 56;

interface DomainRow {
  domain: string | null;
  label: string;
  declared: number;
  online: number;
  /** 下钻到能力详情页用（mobile-control-plane-tier2）：逐条能力带真实 id。 */
  items: AbilitySummary[];
}

/** 把「按域分组的声明」折成组合面的一行：声明数 + 在线数。
 *  online 判定：有 stableVersion 或 latestVersion（deprecated 也算在线——
 *  它确实发布过，把弃用当不存在会让在线数对不上注册表）。 */
function toDomainRows(abilities: AbilitySummary[]): DomainRow[] {
  return groupAbilitiesByDomain(abilities).map((group) => ({
    domain: group.domain,
    label: group.domain ?? "",
    declared: group.items.length,
    online: group.items.filter((a) => a.stableVersion || a.latestVersion).length,
    items: group.items,
  }));
}

export default function AbilitiesBoardScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState<DomainRow[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setNotice(null);
    try {
      setRows(toDomainRows(await fetchAbilities()));
    } catch (e) {
      setRows(null);
      // 503 = 能力库没起来；404 = 没有这个面。都不是「没有能力」。
      if (isControlPlaneUnavailable(e)) setNotice(t("control.abilitiesUnavailable"));
      else if (isControlPlaneAbsent(e)) setNotice(t("control.abilitiesAbsent"));
      else setError(t("abilitiesBoard.loadFailed", { message: String((e as Error)?.message ?? e) }));
    }
  }, [t]);

  useFocusEffect(
    useCallback(() => {
      setRows(null);
      void load();
    }, [load]),
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const totalDeclared = rows ? rows.reduce((n, r) => n + r.declared, 0) : 0;

  return (
    <View style={[styles.page, { paddingTop: insets.top }]} testID="app-abilities-board-page">
      <View style={styles.head}>
        <Pressable
          onPress={() => appSafeBack(router, "/control")}
          style={styles.back}
          accessibilityRole="button"
          accessibilityLabel={t("control.back")}
          testID="app-abilities-board-back"
        >
          <Text style={styles.backGlyph}>‹</Text>
        </Pressable>
        <Text style={styles.title}>{t("abilitiesBoard.title")}</Text>
        <View style={styles.back} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollBody}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      >
        {rows === null && !notice && !error ? (
          <>
            {[0, 1, 2, 3].map((i) => (
              <View key={i} style={styles.skel} />
            ))}
          </>
        ) : null}

        {notice ? (
          <View style={styles.notice} testID="app-abilities-board-notice">
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        {error ? (
          <View style={styles.error} testID="app-abilities-board-error">
            <Text style={styles.errorText}>{error}</Text>
            <Pressable onPress={() => void load()} accessibilityRole="button" style={styles.retryHit}>
              <Text style={styles.retry}>{t("control.retry")}</Text>
            </Pressable>
          </View>
        ) : null}

        {rows && rows.length === 0 && !notice && !error ? (
          <View style={styles.empty} testID="app-abilities-board-empty">
            <Text style={styles.emptyText}>{t("control.abilitiesEmpty")}</Text>
            <Text style={styles.emptyHint}>{t("abilitiesBoard.readOnlyHint")}</Text>
          </View>
        ) : null}

        {rows && rows.length > 0 ? (
          <View style={styles.summary} testID="app-abilities-board-summary">
            <Text style={styles.summaryText}>
              {t("abilitiesBoard.summary", { domains: rows.length, declared: totalDeclared })}
            </Text>
          </View>
        ) : null}

        {rows?.map((row) => {
          const offline = row.declared - row.online;
          return (
            <View key={row.domain ?? "__none"} testID={`app-abilities-board-domain-${row.domain ?? "none"}`}>
              <View style={styles.row}>
                <View style={styles.rowMain}>
                  <Text style={styles.rowTitle}>{row.domain ? row.label : t("control.noDomain")}</Text>
                  <Text style={styles.rowMeta}>
                    {[
                      t("abilitiesBoard.declared", { count: row.declared }),
                      offline > 0 ? t("abilitiesBoard.offline", { count: offline }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </View>
                <Text style={offline > 0 ? styles.badgeWarn : styles.badge}>
                  {offline > 0 ? t("abilitiesBoard.partial") : t("abilitiesBoard.allOnline")}
                </Text>
              </View>
              {/* 能力下钻（mobile-control-plane-tier2）：每个能力条目可达
                  /ability-detail?abilityId=…，未知 id 在详情页诚实报「未找到」。 */}
              {row.items.map((a) => (
                <Pressable
                  key={a.id}
                  style={styles.abilityRow}
                  accessibilityRole="button"
                  testID={`app-abilities-board-ability-${a.id}`}
                  onPress={() => router.push({ pathname: "/ability-detail", params: { abilityId: a.id } })}
                >
                  <View style={styles.rowMain}>
                    <Text style={styles.abilityName}>{a.name || a.id}</Text>
                    <Text style={styles.rowMeta}>
                      {[
                        a.deprecated
                          ? t("abilityDetail.deprecated")
                          : abilityVersionLabel(a) || t("abilityDetail.versionUnknown"),
                        a.id,
                      ].join(" · ")}
                    </Text>
                  </View>
                  <Text style={styles.badge}>›</Text>
                </Pressable>
              ))}
            </View>
          );
        })}

        <Text style={styles.readOnly}>{t("abilitiesBoard.readOnlyNote")}</Text>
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
    scroll: { flex: 1, minHeight: 0 },
    scrollBody: { paddingBottom: 24 },
    summary: { paddingVertical: 4, paddingBottom: 8 },
    summaryText: { fontSize: 12, color: palette.muted },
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
    rowMain: { flex: 1, minWidth: 0 },
    abilityRow: {
      minHeight: ROW_MIN,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 10,
      marginBottom: 8,
      marginLeft: 12,
      borderRadius: 10,
      backgroundColor: palette.codeBg,
    },
    abilityName: { fontSize: 14, fontWeight: "600", color: palette.ink },
    rowTitle: { fontSize: 16, fontWeight: "600", color: palette.ink },
    rowMeta: { marginTop: 4, fontSize: 12, color: palette.muted },
    badge: { fontSize: 12, color: palette.muted },
    badgeWarn: { fontSize: 12, color: palette.danger },
    skel: { height: 64, marginBottom: 8, borderRadius: 12, backgroundColor: palette.codeBg },
    notice: { padding: 14, borderRadius: 12, backgroundColor: palette.codeBg, marginBottom: 12 },
    noticeText: { fontSize: 14, color: palette.muted, lineHeight: 20 },
    error: {
      padding: 14,
      borderRadius: 12,
      backgroundColor: palette.dangerSoft,
      borderWidth: 1,
      borderColor: palette.dangerSoftEdge,
      marginBottom: 12,
    },
    errorText: { fontSize: 14, color: palette.danger, lineHeight: 20 },
    retryHit: { minHeight: 44, justifyContent: "center" },
    retry: { fontSize: 15, fontWeight: "600", color: palette.ink },
    empty: { padding: 16, borderRadius: 12, backgroundColor: palette.codeBg, marginBottom: 12 },
    emptyText: { fontSize: 14, color: palette.muted },
    emptyHint: { marginTop: 6, fontSize: 12, color: palette.muted },
    readOnly: { marginTop: 8, fontSize: 12, color: palette.muted, textAlign: "center", lineHeight: 18 },
  });
