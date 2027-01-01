// Resources tab (task 4.3 + openspec: wire-app-resource-actions): the library
// list with type filter and search, chart preview through the embedded
// renderer, and — for file rows — the row action sheet the mini program has:
// return to the source session, rename, delete.
//
// Every mutation goes through @platform/core's shared endpoints; the local
// list only moves after the server confirms (design D2: no optimistic delete).
// The availability rules and the list patches live in lib/resource-actions.ts
// so they can be pinned without a renderer.

import { useEffect, useMemo, useState } from "react";
import { View, Text, FlatList, Pressable, TextInput, Modal, StyleSheet, RefreshControl } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { deleteResource, listResources, renameResource, useChatStore, type Resource } from "@platform/core";
import { type Palette, schemeConstant, usePalette, useThemedStyles } from "@/components/palette";
import { ChartView } from "@/components/ChartView";
import { wireCore } from "@/lib/platform";
import {
  afterResourceDelete,
  afterResourceRename,
  normalizeRenameTitle,
  resourceActions,
  returnableSessionId,
  sessionIdSet,
  type ResourcePage,
} from "@/lib/resource-actions";
import { runtime } from "@/lib/session";
import { tabDeclared } from "@/lib/declared-surfaces";
import { useAppStore } from "@/store/app-store";

type SheetMode = "actions" | "rename";

/** The action sheet's own state; the row it targets is captured at open time. */
interface SheetState {
  row: Resource;
  mode: SheetMode;
  /** Rename draft (seeded from the row's title). */
  draft: string;
  /** Delete is two-step: the sheet swaps to a confirmation before the call. */
  confirming: boolean;
  pending: null | "rename" | "delete";
  error: string | null;
}

/** The server's message when it has one, else the localized fallback. */
function failureText(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message.trim() : "";
  return message || fallback;
}

export default function ResourcesScreen() {
  const palette = usePalette();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const sessions = useChatStore((s) => s.sessions);
  const liveSessionIds = useMemo(() => sessionIdSet(sessions), [sessions]);
  // 智语的入口（S-mobile-shell-one-nav A4）：底栏固定五格后，它不再占一格，
  // 只在 /api/config 声明了智语包时出现在这一页。
  const declaredNav = useAppStore((s) => s.declaredNav);
  const showZhiyu = tabDeclared(declaredNav, "zhiyu");
  const [page, setPage] = useState<ResourcePage<Resource> | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<"all" | "chart" | "file">("all");
  const [preview, setPreview] = useState<Resource | null>(null);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [toast, setToast] = useState<{ text: string; at: number } | null>(null);

  const load = async () => {
    setFailed(false);
    try {
      const baseUrl = useAppStore.getState().baseUrl;
      const token = useAppStore.getState().token;
      if (baseUrl && token) {
        wireCore({
          baseUrl,
          // Read the store per request: the retry after a 401 must use the
          // freshly minted token, not the captured one.
          authProvider: () => {
            const t = useAppStore.getState().token;
            return t ? `Bearer ${t}` : null;
          },
          refresh: () => runtime.refresher.refreshOnce(),
        });
      }
      const list = await listResources({ limit: 200 });
      setPage({ items: list.items, total: list.total });
    } catch {
      setFailed(true);
    }
  };

  // Runs once on mount: `load` is recreated each render, so listing it would
  // re-fire the fetch every render. The one-shot mount fetch is intentional.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only load
  useEffect(() => {
    void load();
  }, []);

  // A toast is transient: it clears itself, and a second one restarts the clock.
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  const showToast = (text: string) => setToast({ text, at: Date.now() });

  const shown = (page?.items ?? []).filter(
    (r) => (type === "all" || r.type === type) && (!query || r.title.toLowerCase().includes(query.toLowerCase())),
  );

  // Availability is judged per row (arc: wire-app-resource-actions 2.1).
  const actions = sheet ? resourceActions(sheet.row, liveSessionIds) : [];
  const openAction = actions.find((a) => a.id === "open_session");
  const renameAction = actions.find((a) => a.id === "rename");
  const deleteAction = actions.find((a) => a.id === "delete");

  const openSheet = (row: Resource) =>
    setSheet({ row, mode: "actions", draft: row.title, confirming: false, pending: null, error: null });

  const closeSheet = () => {
    // A pending request owns the sheet; closing mid-flight would orphan it.
    if (sheet?.pending) return;
    setSheet(null);
  };

  const runOpenSession = () => {
    if (!sheet) return;
    const sessionId = returnableSessionId(sheet.row, liveSessionIds);
    if (!sessionId) return; // disabled path — never a wrong jump
    if (!runtime.send({ type: "switch_session", id: sessionId })) return; // socket down: keep the sheet
    setSheet(null);
    router.navigate("/");
  };

  const submitRename = async () => {
    if (!sheet || sheet.pending) return;
    const title = normalizeRenameTitle(sheet.draft, sheet.row.title);
    if (!title) {
      setSheet((s) => (s ? { ...s, error: t("resources.action.emptyTitle") } : s));
      return;
    }
    const row = sheet.row;
    setSheet((s) => (s ? { ...s, pending: "rename", error: null } : s));
    try {
      const updated = await renameResource(row.id, title);
      setPage((prev) => (prev ? afterResourceRename(prev, updated) : prev));
      setSheet(null);
      showToast(t("resources.action.renamed"));
    } catch (e) {
      // The row stays exactly as it was; only the sheet reports the failure.
      setSheet((s) =>
        s ? { ...s, pending: null, error: failureText(e, t("resources.action.renameFailed")) } : s,
      );
      showToast(t("resources.action.renameFailed"));
    }
  };

  const submitDelete = async () => {
    if (!sheet || sheet.pending) return;
    const row = sheet.row;
    setSheet((s) => (s ? { ...s, pending: "delete", error: null } : s));
    try {
      await deleteResource(row.id);
      setPage((prev) => (prev ? afterResourceDelete(prev, row.id) : prev));
      setSheet(null);
      showToast(t("resources.action.deleted"));
    } catch (e) {
      setSheet((s) =>
        s ? { ...s, pending: null, error: failureText(e, t("resources.action.deleteFailed")) } : s,
      );
      showToast(t("resources.action.deleteFailed"));
    }
  };

  return (
    <View style={[styles.page, { paddingTop: insets.top }]}>
      {/* This screen doubles as work mode's "more" control (MOBILE_MORE_CONTROL):
          the bar stays at the kernel's four entries + this one, and the secondary
          work surfaces (cron / zhiyu / control) are pushed from this hub. */}
      <View style={styles.headRow}>
        <Text style={styles.title}>{t("tabs.more")}</Text>
      </View>
      <View style={styles.hub}>
        <Pressable
          onPress={() => router.push("/control")}
          style={styles.hubLink}
          accessibilityRole="button"
          accessibilityLabel={t("control.title")}
          testID="app-resources-control-link"
        >
          <Text style={styles.hubLinkText}>{t("control.title")} ›</Text>
        </Pressable>
        {/* 第一梯队控制面（mobile-control-plane-tier1）：潮汐看板与能力组合是
            控制面的两张独立页，也从这里直达——深链 / 冷启动时不必先过控制面。 */}
        <Pressable
          onPress={() => router.push("/tide")}
          style={styles.hubLink}
          accessibilityRole="button"
          accessibilityLabel={t("tide.title")}
          testID="app-resources-tide-link"
        >
          <Text style={styles.hubLinkText}>{t("tide.title")} ›</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push("/abilities-board")}
          style={styles.hubLink}
          accessibilityRole="button"
          accessibilityLabel={t("abilitiesBoard.title")}
          testID="app-resources-abilities-board-link"
        >
          <Text style={styles.hubLinkText}>{t("abilitiesBoard.title")} ›</Text>
        </Pressable>
        {/* 第二梯队（mobile-control-plane-tier2）：能力详情页直达（无 id 时页内给
            能力选择列表），以及商店审核要求的协议/隐私两页。 */}
        <Pressable
          onPress={() => router.push("/ability-detail")}
          style={styles.hubLink}
          accessibilityRole="button"
          accessibilityLabel={t("abilityDetail.title")}
          testID="app-resources-ability-detail-link"
        >
          <Text style={styles.hubLinkText}>{t("abilityDetail.title")} ›</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push("/legal/terms")}
          style={styles.hubLink}
          accessibilityRole="button"
          accessibilityLabel={t("legal.terms.title")}
          testID="app-resources-legal-terms-link"
        >
          <Text style={styles.hubLinkText}>{t("legal.terms.title")} ›</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push("/legal/privacy")}
          style={styles.hubLink}
          accessibilityRole="button"
          accessibilityLabel={t("legal.privacy.title")}
          testID="app-resources-legal-privacy-link"
        >
          <Text style={styles.hubLinkText}>{t("legal.privacy.title")} ›</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push("/cron")}
          style={styles.hubLink}
          accessibilityRole="button"
          accessibilityLabel={t("tabs.cron")}
          testID="app-more-cron"
        >
          <Text style={styles.hubLinkText}>{t("tabs.cron")} ›</Text>
        </Pressable>
        {showZhiyu ? (
          <Pressable
            onPress={() => router.push("/zhiyu")}
            style={styles.hubLink}
            accessibilityRole="button"
            accessibilityLabel={t("tabs.zhiyu")}
            testID="app-more-zhiyu"
          >
            <Text style={styles.hubLinkText}>{t("tabs.zhiyu")} ›</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.controls}>
        <TextInput
          style={styles.search}
          value={query}
          onChangeText={setQuery}
          placeholder={t("resources.search")}
          placeholderTextColor={palette.muted}
        />
        <View style={styles.filters}>
          {(["all", "chart", "file"] as const).map((k) => (
            <Pressable key={k} style={[styles.filter, type === k && styles.filterOn]} onPress={() => setType(k)}>
              <Text style={[styles.filterText, type === k && { color: palette.primary, fontWeight: "600" }]}>
                {t(`resources.type.${k}`)}
              </Text>
            </Pressable>
          ))}
          <View style={styles.filtersSpacer} />
          {page ? <Text style={styles.count}>{t("resources.count", { count: page.total })}</Text> : null}
        </View>
      </View>

      <FlatList
        data={shown}
        keyExtractor={(r) => r.id}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={page === null} onRefresh={() => void load()} />}
        renderItem={({ item }) => (
          <Pressable
            style={styles.card}
            testID={`resource-row-${item.id}`}
            onPress={() => (item.type === "chart" ? setPreview(item) : openSheet(item))}
          >
            <Text style={styles.cardGlyph}>{item.type === "chart" ? "📈" : "📄"}</Text>
            <View style={styles.cardBody}>
              <Text style={styles.cardTitle} numberOfLines={1}>
                {item.title}
              </Text>
              <Text style={styles.cardMeta} numberOfLines={1}>
                {fileMeta(item) || item.sessionTitle || ""}
              </Text>
            </View>
            {item.type === "file" ? <Text style={styles.cardChevron}>⋯</Text> : null}
          </Pressable>
        )}
        ListEmptyComponent={
          <Text style={styles.empty}>{failed ? t("common.error") : t("resources.empty")}</Text>
        }
      />

      <Modal visible={preview !== null} animationType="slide" transparent onRequestClose={() => setPreview(null)}>
        <View style={styles.previewScrim}>
          <View style={styles.previewSheet}>
            <Pressable style={styles.previewClose} onPress={() => setPreview(null)}>
              <Text style={styles.previewCloseText}>✕</Text>
            </Pressable>
            <Text style={styles.previewTitle} numberOfLines={1}>
              {preview?.title}
            </Text>
            {preview?.type === "chart" && preview.payload ? (
              <ChartView option={safeParse(preview.payload)} height={280} />
            ) : null}
          </View>
        </View>
      </Modal>

      <Modal visible={sheet !== null} animationType="fade" transparent onRequestClose={closeSheet}>
        <Pressable style={styles.previewScrim} onPress={closeSheet}>
          {sheet ? (
            <Pressable style={styles.actionSheet} testID="resource-action-sheet" onPress={(e) => e.stopPropagation()}>
              <View style={styles.sheetHead}>
                <Text style={styles.previewTitle} numberOfLines={1}>
                  {sheet.row.title}
                </Text>
                <Pressable style={styles.previewClose} onPress={closeSheet} disabled={sheet.pending !== null}>
                  <Text style={styles.previewCloseText}>✕</Text>
                </Pressable>
              </View>

              {sheet.error ? (
                <Text style={styles.sheetError} testID="resource-action-error">
                  {sheet.error}
                </Text>
              ) : null}

              {sheet.mode === "rename" ? (
                <>
                  <TextInput
                    testID="resource-rename-input"
                    style={styles.renameInput}
                    value={sheet.draft}
                    onChangeText={(v) => setSheet((s) => (s ? { ...s, draft: v } : s))}
                    placeholder={sheet.row.title}
                    placeholderTextColor={palette.muted}
                    autoFocus
                    editable={sheet.pending === null}
                    onSubmitEditing={() => void submitRename()}
                  />
                  <View style={styles.sheetFooter}>
                    <Pressable
                      style={styles.secondaryButton}
                      onPress={() => setSheet((s) => (s ? { ...s, mode: "actions", error: null } : s))}
                      disabled={sheet.pending !== null}
                    >
                      <Text style={styles.secondaryButtonText}>{t("common.cancel")}</Text>
                    </Pressable>
                    <Pressable
                      testID="resource-rename-save"
                      style={[
                        styles.primaryButton,
                        (sheet.pending !== null || !normalizeRenameTitle(sheet.draft, sheet.row.title)) &&
                          styles.buttonOff,
                      ]}
                      onPress={() => void submitRename()}
                      disabled={sheet.pending !== null || !normalizeRenameTitle(sheet.draft, sheet.row.title)}
                    >
                      <Text style={styles.primaryButtonText}>
                        {sheet.pending === "rename" ? t("resources.action.working") : t("resources.action.save")}
                      </Text>
                    </Pressable>
                  </View>
                </>
              ) : sheet.confirming ? (
                <>
                  <Text style={styles.confirmText}>{t("resources.action.deleteConfirm")}</Text>
                  <View style={styles.sheetFooter}>
                    <Pressable
                      style={styles.secondaryButton}
                      onPress={() => setSheet((s) => (s ? { ...s, confirming: false } : s))}
                      disabled={sheet.pending !== null}
                    >
                      <Text style={styles.secondaryButtonText}>{t("common.cancel")}</Text>
                    </Pressable>
                    <Pressable
                      testID="resource-action-delete-confirm"
                      style={[styles.primaryButton, styles.dangerButton, sheet.pending !== null && styles.buttonOff]}
                      onPress={() => void submitDelete()}
                      disabled={sheet.pending !== null}
                    >
                      <Text style={styles.primaryButtonText}>
                        {sheet.pending === "delete" ? t("resources.action.working") : t("resources.action.delete")}
                      </Text>
                    </Pressable>
                  </View>
                </>
              ) : (
                <>
                  <Pressable
                    testID="resource-action-open-session"
                    style={[styles.actionRow, !openAction?.enabled && styles.actionRowOff]}
                    onPress={runOpenSession}
                    disabled={!openAction?.enabled || sheet.pending !== null}
                  >
                    <Text style={[styles.actionText, !openAction?.enabled && styles.actionTextOff]}>
                      {t("resources.action.open")}
                    </Text>
                    {!openAction?.enabled ? (
                      <Text style={styles.actionHint}>
                        {t(
                          openAction?.reason === "session_gone"
                            ? "resources.action.sessionGone"
                            : "resources.action.noSession",
                        )}
                      </Text>
                    ) : null}
                  </Pressable>
                  <Pressable
                    testID="resource-action-rename"
                    style={styles.actionRow}
                    onPress={() => setSheet((s) => (s ? { ...s, mode: "rename", error: null } : s))}
                    disabled={!renameAction?.enabled || sheet.pending !== null}
                  >
                    <Text style={styles.actionText}>{t("resources.action.rename")}</Text>
                  </Pressable>
                  <Pressable
                    testID="resource-action-delete"
                    style={styles.actionRow}
                    onPress={() => setSheet((s) => (s ? { ...s, confirming: true } : s))}
                    disabled={!deleteAction?.enabled || sheet.pending !== null}
                  >
                    <Text style={[styles.actionText, { color: palette.danger }]}>
                      {t("resources.action.delete")}
                    </Text>
                  </Pressable>
                </>
              )}
            </Pressable>
          ) : null}
        </Pressable>
      </Modal>

      {toast ? (
        <View style={[styles.toast, { bottom: insets.bottom + 72 }]} pointerEvents="none" testID="resource-toast">
          <Text style={styles.toastText}>{toast.text}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** File metadata: size first, then provenance — both when both exist. */
function fileMeta(r: Resource): string {
  if (r.type !== "file") return "";
  const size = r.fileSize != null ? `${(r.fileSize / 1024).toFixed(1)} KB` : "";
  return [size, r.sessionTitle].filter(Boolean).join(" · ");
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return { title: json.slice(0, 200) };
  }
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.paper },
  headRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  hub: { flexDirection: "row", flexWrap: "wrap", gap: 4, paddingHorizontal: 16 },
  hubLink: { minHeight: 44, justifyContent: "center", paddingHorizontal: 6 },
  hubLinkText: { fontSize: 13, color: palette.muted },
  title: { fontSize: 22, fontWeight: "700", color: palette.ink, padding: 20, paddingBottom: 8 },
  controls: { paddingHorizontal: 16, gap: 8, paddingBottom: 8 },
  search: {
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 10,
    backgroundColor: palette.card,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: palette.ink,
  },
  filters: { flexDirection: "row", gap: 6, alignItems: "center" },
  filtersSpacer: { flex: 1 },
  count: { fontSize: 12, color: palette.muted },
  filter: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: palette.line, backgroundColor: palette.card },
  filterOn: { borderColor: palette.primary, backgroundColor: palette.primary + "10" },
  filterText: { fontSize: 12.5, color: palette.muted },
  list: { paddingHorizontal: 16, paddingBottom: 24, gap: 8 },
  card: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: palette.card, borderWidth: 1, borderColor: palette.line, borderRadius: 12, padding: 12 },
  cardGlyph: { fontSize: 18 },
  cardBody: { flex: 1, gap: 2 },
  cardTitle: { fontSize: 14.5, color: palette.ink },
  cardMeta: { fontSize: 12, color: palette.muted },
  cardChevron: { fontSize: 16, color: palette.muted },
  empty: { textAlign: "center", color: palette.muted, paddingTop: 48, fontSize: 14 },
  previewScrim: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "center", padding: 20 },
  previewSheet: { backgroundColor: palette.paper, borderRadius: 16, padding: 16, gap: 10 },
  previewClose: { alignSelf: "flex-end", width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  previewCloseText: { fontSize: 16, color: palette.muted },
  previewTitle: { fontSize: 16, fontWeight: "600", color: palette.ink, flex: 1 },
  actionSheet: { backgroundColor: palette.paper, borderRadius: 16, padding: 16, gap: 10 },
  sheetHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  sheetError: { fontSize: 12.5, color: palette.danger },
  actionRow: { paddingVertical: 14, paddingHorizontal: 4, borderTopWidth: 1, borderTopColor: palette.line, gap: 2 },
  actionRowOff: { opacity: 0.45 },
  actionText: { fontSize: 15, color: palette.ink },
  actionTextOff: { color: palette.muted },
  actionHint: { fontSize: 11.5, color: palette.muted },
  sheetFooter: { flexDirection: "row", justifyContent: "flex-end", gap: 10, paddingTop: 6 },
  secondaryButton: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 9, borderWidth: 1, borderColor: palette.line },
  secondaryButtonText: { fontSize: 13.5, color: palette.muted },
  primaryButton: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 9, backgroundColor: palette.primary, minWidth: 84, alignItems: "center" },
  dangerButton: { backgroundColor: palette.danger },
  buttonOff: { opacity: 0.5 },
  primaryButtonText: { fontSize: 13.5, fontWeight: "600", color: palette.onPrimary },
  confirmText: { fontSize: 14, color: palette.ink, lineHeight: 20 },
  renameInput: {
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 10,
    backgroundColor: palette.card,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: palette.ink,
  },
  toast: { position: "absolute", left: 20, right: 20, backgroundColor: schemeConstant.overlayBg, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  toastText: { color: schemeConstant.overlayInk, fontSize: 13, textAlign: "center" },
});
