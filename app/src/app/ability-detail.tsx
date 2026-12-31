// 能力详情（mobile-clients / S-mobile-control-plane-read A1）：原生客户端侧，只读。
//
// 与桌面 /abilities/:abilityId 读同一份能力目录：内核 fetchAbilities 归一化 +
// groupAbilitiesByDomain 归并，本页只按 abilityId 找条目并展示结构/版本/状态/说明。
// 未知 abilityId 必须显示「未找到该能力」，不造假。503（能力库没起来）与 404
// （实例没有能力目录面）各说各的话，都不是「没有这条能力」。

import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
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
import {
  abilityStatus,
  normalizeAbilityId,
  resolveAbilityDetail,
} from "@/lib/ability-detail-model";

const ROW_MIN = 56;

export default function AbilityDetailScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ abilityId?: string }>();
  const abilityId = normalizeAbilityId(params.abilityId);
  const [rows, setRows] = useState<AbilitySummary[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setNotice(null);
    try {
      setRows(await fetchAbilities());
    } catch (e) {
      setRows(null);
      // 503 = 能力库没起来；404 = 没有这个面。都不是「没有能力」。
      if (isControlPlaneUnavailable(e)) setNotice(t("abilityDetail.unavailable"));
      else if (isControlPlaneAbsent(e)) setNotice(t("abilityDetail.absent"));
      else setError(t("abilityDetail.failed", { message: String((e as Error)?.message ?? e) }));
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

  const groups = rows ? groupAbilitiesByDomain(rows) : [];
  const resolution = abilityId
    ? resolveAbilityDetail({ abilityId, rows, groups })
    : { state: rows ? ("picker" as const) : ("loading" as const), ability: null, domain: null, siblingCount: 0 };
  const ability = resolution.ability;
  const loading = rows === null && !notice && !error;
  const status = abilityStatus(ability);
  const statusText =
    status === "deprecated"
      ? t("abilityDetail.deprecated")
      : status === "in_use"
        ? t("abilityDetail.inUse")
        : t("abilityDetail.statusUnknown");

  return (
    <View style={[styles.page, { paddingTop: insets.top }]} testID="app-ability-detail-page">
      <View style={styles.head}>
        <Pressable
          onPress={() => appSafeBack(router, "/ability-detail")}
          style={styles.back}
          accessibilityRole="button"
          accessibilityLabel={t("abilityDetail.back")}
          testID="app-ability-detail-back"
        >
          <Text style={styles.backGlyph}>‹</Text>
        </Pressable>
        <Text style={styles.title}>{t("abilityDetail.title")}</Text>
        <View style={styles.back} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollBody}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      >
        {loading ? (
          <>
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.skel} />
            ))}
          </>
        ) : null}

        {notice ? (
          <View style={styles.notice} testID="app-ability-detail-notice">
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        {error ? (
          <View style={styles.error} testID="app-ability-detail-error">
            <Text style={styles.errorText}>{error}</Text>
            <Pressable onPress={() => void load()} accessibilityRole="button" style={styles.retryHit}>
              <Text style={styles.retry}>{t("abilityDetail.retry")}</Text>
            </Pressable>
          </View>
        ) : null}

        {resolution.state === "missing" ? (
          <View style={styles.empty} testID="app-ability-detail-missing">
            <Text style={styles.emptyText}>{t("abilityDetail.missing", { id: abilityId })}</Text>
            <Text style={styles.emptyHint}>{t("abilityDetail.pickHint")}</Text>
          </View>
        ) : null}

        {resolution.state === "picker" && rows ? (
          <View testID="app-ability-detail-picker">
            <Text style={styles.summary}>{t("abilityDetail.pickTitle")}</Text>
            {rows.map((a) => (
              <Pressable
                key={a.id}
                style={styles.row}
                accessibilityRole="button"
                testID={`app-ability-detail-pick-${a.id}`}
                onPress={() => router.push({ pathname: "/ability-detail", params: { abilityId: a.id } })}
              >
                <View style={styles.rowMain}>
                  <Text style={styles.rowTitle}>{a.name || a.id}</Text>
                  <Text style={styles.rowMeta}>
                    {[abilityVersionLabel(a) || t("abilityDetail.versionUnknown"), a.description].filter(Boolean).join(" · ")}
                  </Text>
                </View>
                <Text style={styles.badge}>›</Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        {resolution.state === "ready" && ability ? (
          <>
            <View style={styles.row} testID="app-ability-detail-card">
              <View style={styles.rowMain}>
                <Text style={styles.rowTitle}>{ability.name || ability.id}</Text>
                <Text style={styles.rowMeta}>{ability.id}</Text>
              </View>
              <Text style={status === "deprecated" ? styles.badgeWarn : styles.badge}>{statusText}</Text>
            </View>

            <View style={styles.field} testID="app-ability-detail-version">
              <Text style={styles.fieldLabel}>{t("abilityDetail.version")}</Text>
              <Text style={styles.fieldValue}>
                {abilityVersionLabel(ability) || t("abilityDetail.versionUnknown")}
              </Text>
            </View>

            <View style={styles.field} testID="app-ability-detail-domain">
              <Text style={styles.fieldLabel}>{t("abilityDetail.domain")}</Text>
              <Text style={styles.fieldValue}>
                {[
                  resolution.domain ?? t("abilityDetail.noDomain"),
                  resolution.siblingCount > 0
                    ? t("abilityDetail.siblings", { count: resolution.siblingCount })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>

            <View style={styles.field} testID="app-ability-detail-explain">
              <Text style={styles.fieldLabel}>{t("abilityDetail.explain")}</Text>
              <Text style={styles.fieldValue}>
                {ability.description?.trim() ? ability.description : t("abilityDetail.noDescription")}
              </Text>
            </View>
          </>
        ) : null}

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
    summary: { paddingVertical: 4, paddingBottom: 8, fontSize: 12, color: palette.muted },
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
    rowTitle: { fontSize: 16, fontWeight: "600", color: palette.ink },
    rowMeta: { marginTop: 4, fontSize: 12, color: palette.muted },
    badge: { fontSize: 16, color: palette.muted },
    badgeWarn: { fontSize: 12, color: palette.danger },
    field: {
      padding: 14,
      marginBottom: 8,
      borderRadius: 12,
      backgroundColor: palette.card,
      borderWidth: 1,
      borderColor: palette.line,
    },
    fieldLabel: { fontSize: 12, color: palette.muted, marginBottom: 4 },
    fieldValue: { fontSize: 14, color: palette.ink, lineHeight: 20 },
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
    emptyText: { fontSize: 14, color: palette.ink, lineHeight: 20 },
    emptyHint: { marginTop: 6, fontSize: 12, color: palette.muted },
    readOnly: { marginTop: 8, fontSize: 12, color: palette.muted, textAlign: "center", lineHeight: 18 },
  });
