// Tide 看板（mobile-clients / S-mobile-control-plane-read A1）：原生客户端侧，只读。
//
// 与控制面（/control）的分工：控制面按「格」看目标/能力/机群/蓝图，这一页只看
// 潮汐台账里的任务卡现在是什么状态、卡在哪道闸上。归一化与词条都在
// @platform/core 的 tide-board 里（「不认识的词原样显示」「没有时间戳显示 —」
// 「旧服务端按一整页读」三条规则只写一次）。
//
// 刻意不做成 tab：原生工作模式已有 5 格，控制面是二级页，这一页从控制面下钻。

import { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import {
  appendTideBoardRows,
  http,
  normalizeTideBoardPage,
  TIDE_BOARD_PAGE_SIZE,
  TIDE_BOARD_STATUSES,
  tideBoardStatusKey,
  tideBoardVerdictKey,
  type TideBoardPage,
  type TideBoardRow,
} from "@platform/core";
import { type Palette, useThemedStyles } from "@/components/palette";
import { appSafeBack } from "@/lib/back";

const ROW_MIN = 56;

/** 内核给 i18n key（`tideBoard.statuses.queued`）；这里只取最后一段去查 locale。 */
const keyTail = (key: string | null): string | null => (key ? key.slice(key.lastIndexOf(".") + 1) : null);

async function readPage(status: string, offset: number): Promise<TideBoardPage> {
  const qs = new URLSearchParams();
  if (status && status !== "all") qs.set("status", status);
  qs.set("limit", String(TIDE_BOARD_PAGE_SIZE));
  qs.set("offset", String(offset));
  const res = await http(`/api/tide/tasks?${qs.toString()}`);
  // 404 = 这个实例没有潮汐面；503 = 没接台账库。两者都不是「没有任务」。
  if (res.status === 404) throw Object.assign(new Error("absent"), { absent: true });
  if (res.status === 503) throw Object.assign(new Error("unavailable"), { unavailable: true });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return normalizeTideBoardPage(await res.json());
}

export default function TideBoardScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [status, setStatus] = useState<string>("all");
  const [rows, setRows] = useState<TideBoardRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadFirst = useCallback(
    async (which: string) => {
      setError(null);
      setNotice(null);
      try {
        const page = await readPage(which, 0);
        setRows(page.rows);
        setTotal(page.total);
        setHasMore(page.hasMore);
      } catch (e) {
        const err = e as { absent?: boolean; unavailable?: boolean; message?: string };
        setRows(null);
        setHasMore(false);
        if (err.absent) setNotice(t("tide.absent"));
        else if (err.unavailable) setNotice(t("tide.unavailable"));
        else setError(t("tide.loadFailed", { message: String(err.message ?? e) }));
      }
    },
    [t],
  );

  // 每次进入这一页都重读：来看板就是为了看「现在卡在哪」，过期的一页比转圈更糟。
  useFocusEffect(
    useCallback(() => {
      setRows(null);
      void loadFirst(status);
    }, [status, loadFirst]),
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await loadFirst(status);
    setRefreshing(false);
  }, [status, loadFirst]);

  const loadMore = useCallback(async () => {
    if (rows === null || loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const page = await readPage(status, rows.length);
      // 追加而不是替换：按 taskId 去重，翻页间插入的新行不会重复显示。
      setRows((prev) => appendTideBoardRows(prev ?? [], page.rows));
      setTotal(page.total);
      setHasMore(page.hasMore);
    } catch (e) {
      setError(t("tide.loadFailed", { message: String((e as Error)?.message ?? e) }));
    }
    setLoadingMore(false);
  }, [rows, loadingMore, hasMore, status, t]);

  const statusText = (row: TideBoardRow): string => {
    const tail = keyTail(tideBoardStatusKey(row.status));
    // 认识的词条走 locale；不认识就原样显示台账里的词，绝不翻成「就绪」。
    return tail ? t(`tide.statuses.${tail}`, { defaultValue: row.status }) : row.status || t("tide.unknownStatus");
  };
  const verdictText = (row: TideBoardRow): string => {
    if (row.gateVerdict === null) return t("tide.gateUnjudged");
    const tail = keyTail(tideBoardVerdictKey(row.gateVerdict));
    return t("tide.gate", { verdict: tail ? t(`tide.verdicts.${tail}`, { defaultValue: row.gateVerdict }) : row.gateVerdict });
  };

  return (
    <View style={[styles.page, { paddingTop: insets.top }]} testID="app-tide-page">
      <View style={styles.head}>
        <Pressable
          onPress={() => appSafeBack(router, "/control")}
          style={styles.back}
          accessibilityRole="button"
          accessibilityLabel={t("control.back")}
          testID="app-tide-back"
        >
          <Text style={styles.backGlyph}>‹</Text>
        </Pressable>
        <Text style={styles.title}>{t("tide.title")}</Text>
        <View style={styles.back} />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters} style={styles.filtersBar}>
        {TIDE_BOARD_STATUSES.map((key) => (
          <Pressable
            key={key}
            onPress={() => {
              if (key !== status) {
                setStatus(key);
                setRows(null);
              }
            }}
            style={[styles.filter, status === key ? styles.filterOn : null]}
            accessibilityRole="button"
            testID={`app-tide-filter-${key}`}
          >
            <Text style={[styles.filterText, status === key ? styles.filterTextOn : null]}>
              {t(`tide.statuses.${key}`)}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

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
          <View style={styles.notice} testID="app-tide-notice">
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        {error ? (
          <View style={styles.error} testID="app-tide-error">
            <Text style={styles.errorText}>{error}</Text>
            <Pressable onPress={() => void loadFirst(status)} accessibilityRole="button" style={styles.retryHit}>
              <Text style={styles.retry}>{t("control.retry")}</Text>
            </Pressable>
          </View>
        ) : null}

        {rows && rows.length === 0 && !notice && !error ? (
          <View style={styles.empty} testID="app-tide-empty">
            <Text style={styles.emptyText}>
              {status === "all" ? t("tide.emptyAll") : t("tide.emptyFiltered", { status: t(`tide.statuses.${status}`) })}
            </Text>
            <Text style={styles.emptyHint}>{t("tide.readOnlyHint")}</Text>
          </View>
        ) : null}

        {rows?.map((row) => (
          <View key={row.taskId} style={styles.row} testID={`app-tide-task-${row.taskId}`}>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {row.changeId ?? row.taskId}
              </Text>
              <Text style={styles.rowMeta}>
                {[statusText(row), verdictText(row), row.updatedLabel].filter(Boolean).join(" · ")}
              </Text>
              {row.changeId && row.changeId !== row.taskId ? <Text style={styles.rowId}>{row.taskId}</Text> : null}
            </View>
          </View>
        ))}

        {rows && rows.length > 0 ? (
          <View style={styles.foot} testID="app-tide-paging">
            {hasMore ? (
              <Pressable onPress={loadMore} accessibilityRole="button" style={styles.moreHit} testID="app-tide-more">
                {loadingMore ? (
                  <ActivityIndicator />
                ) : (
                  <Text style={styles.more}>{t("tide.more", { shown: rows.length, total })}</Text>
                )}
              </Pressable>
            ) : (
              <Text style={styles.count}>{t("tide.count", { shown: rows.length, total })}</Text>
            )}
          </View>
        ) : null}

        <Text style={styles.readOnly}>{t("tide.readOnlyNote")}</Text>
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
    filtersBar: { flexGrow: 0, marginBottom: 12 },
    filters: { gap: 8, paddingVertical: 2 },
    filter: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: palette.line,
      backgroundColor: palette.paper,
      alignItems: "center",
      justifyContent: "center",
    },
    filterOn: { backgroundColor: palette.card, borderColor: palette.muted },
    filterText: { fontSize: 14, color: palette.muted },
    filterTextOn: { color: palette.ink, fontWeight: "600" },
    scroll: { flex: 1, minHeight: 0 },
    scrollBody: { paddingBottom: 24 },
    row: {
      minHeight: ROW_MIN,
      flexDirection: "row",
      alignItems: "center",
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
    rowId: { marginTop: 2, fontSize: 11, color: palette.muted },
    skel: { height: 72, marginBottom: 8, borderRadius: 12, backgroundColor: palette.codeBg },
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
    foot: { paddingVertical: 8, alignItems: "center" },
    moreHit: { minHeight: 44, justifyContent: "center", paddingHorizontal: 20 },
    more: { fontSize: 15, fontWeight: "600", color: palette.ink },
    count: { fontSize: 13, color: palette.muted },
    readOnly: { marginTop: 8, fontSize: 12, color: palette.muted, textAlign: "center", lineHeight: 18 },
  });
