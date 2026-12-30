// Session history as a bottom sheet: the sessions list from the store, tap
// to switch (switch_session), ＋ for a new session. Titles/updated times
// come from SessionMeta.
//
// Per-row ↗ shares that session (openspec: wire-app-session-sharing): the
// share goes through @platform/core's share API — the same endpoint web and
// the mini program use — and a successful mint is copied to the clipboard and
// reported inline. The sheet also owns the active-shares group: listShares on
// open, revoke per row behind a confirm. Failures are reported as errors and
// never leave a row behind that the server did not confirm.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Modal, Text, View, Pressable, FlatList, ScrollView, StyleSheet } from "react-native";
import {
  createShare,
  listShares,
  revokeShare,
  useChatStore,
  type SessionMeta,
  type ShareInfo,
} from "@platform/core";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { type Palette, usePalette, useThemedStyles } from "./palette";
import { createShareFlow, reduceShares, EMPTY_SHARE_STATE, type ShareListState } from "@/lib/share-flow";
import { useAppStore } from "@/store/app-store";

export function HistoryDrawer({
  visible,
  onClose,
  onSwitch,
  onNewSession,
}: {
  visible: boolean;
  onClose(): void;
  onSwitch(id: string): void;
  onNewSession(): void;
}) {
  const palette = usePalette();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const sessions = useChatStore((s) => s.sessions);
  const currentSessionId = useChatStore((s) => s.currentSessionId);
  const baseUrl = useAppStore((s) => s.baseUrl);

  const [shareState, setShareState] = useState<ShareListState>(EMPTY_SHARE_STATE);
  const [sharesOpen, setSharesOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback((message: string, tone: "ok" | "error") => {
    setToast({ text: message, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  const flow = useMemo(
    () =>
      createShareFlow({
        api: { createShare, listShares, revokeShare },
        origin: () => baseUrl,
        copyLink: async (url) => {
          const written = await Clipboard.setStringAsync(url);
          if (!written) throw new Error("clipboard write failed");
        },
        messages: {
          copied: (url) => t("history.shares.copied", { url }),
          createFailed: (reason) => t("history.shares.createFailed", { message: reason }),
          copyFailed: (url) => t("history.shares.copyFailed", { url }),
          loadFailed: (reason) => t("history.shares.loadFailed", { message: reason }),
          revoked: () => t("history.shares.revoked"),
          revokeFailed: (reason) => t("history.shares.revokeFailed", { message: reason }),
        },
        notify,
        dispatch: (event) => setShareState((prev) => reduceShares(prev, event)),
      }),
    [baseUrl, notify, t],
  );

  useEffect(() => {
    if (visible) {
      // Count badge for the collapsed group; a failure here stays quiet (the
      // explicit open below is where an error becomes the user's to fix).
      void flow.refresh(true);
    } else {
      setSharesOpen(false);
      setToast(null);
    }
  }, [visible, flow]);

  const toggleShares = () => {
    const next = !sharesOpen;
    setSharesOpen(next);
    if (next && (shareState.shares === null || shareState.failed)) void flow.refresh(false);
  };

  const confirmRevoke = (share: ShareInfo) => {
    Alert.alert(t("history.shares.revokeTitle"), t("history.shares.revokeBody"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("history.shares.revoke"),
        style: "destructive",
        onPress: () => void flow.revoke(share.token),
      },
    ]);
  };

  const activeShares = shareState.shares;
  const pending = shareState.pending;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.grab} />
          <View style={styles.headerRow}>
            <Text style={styles.title}>{t("history.title")}</Text>
            <Pressable style={styles.newButton} onPress={onNewSession}>
              <Text style={styles.newButtonText}>{t("history.newSession")}</Text>
            </Pressable>
          </View>
          {toast ? (
            <Text
              testID="app-share-toast"
              style={[styles.toast, toast.tone === "error" && { color: palette.danger }]}
              numberOfLines={3}
            >
              {toast.text}
            </Text>
          ) : null}
          <FlatList
            data={sessions}
            keyExtractor={(s) => s.id}
            style={{ flex: 1 }}
            renderItem={({ item }: { item: SessionMeta }) => {
              const on = item.id === currentSessionId;
              return (
                <View style={[styles.row, on && styles.rowOn]}>
                  <Pressable
                    style={styles.rowMain}
                    testID={`session-${item.id}`}
                    onPress={() => onSwitch(item.id)}
                  >
                    <Text style={[styles.rowTitle, on && { color: palette.primary }]} numberOfLines={1}>
                      {item.title || t("history.untitled")}
                    </Text>
                    <Text style={styles.rowTime}>
                      {item.updatedAt ? new Date(item.updatedAt).toLocaleString() : ""}
                    </Text>
                  </Pressable>
                  <Pressable
                    style={styles.shareButton}
                    testID={`share-${item.id}`}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={t("history.share")}
                    onPress={() => void flow.share({ id: item.id, title: item.title ?? "" })}
                  >
                    <Text style={styles.shareGlyph}>↗</Text>
                  </Pressable>
                </View>
              );
            }}
            ListEmptyComponent={<Text style={styles.empty}>{t("history.empty")}</Text>}
          />
          <View style={styles.sharesGroup}>
            <Pressable style={styles.groupHeader} testID="app-shares-toggle" onPress={toggleShares}>
              <Text style={styles.groupTitle}>{t("history.shares.title")}</Text>
              {activeShares && activeShares.length > 0 ? (
                <Text style={styles.groupCount}>{activeShares.length}</Text>
              ) : null}
              <Text style={styles.groupCaret}>{sharesOpen ? "▾" : "▸"}</Text>
            </Pressable>
            {sharesOpen ? (
              <ScrollView style={styles.sharesBody} contentContainerStyle={{ paddingBottom: 6 }}>
                {activeShares === null ? (
                  shareState.failed ? (
                    <Pressable testID="app-shares-retry" onPress={() => void flow.refresh(false)}>
                      <Text style={styles.groupEmpty}>{t("common.retry")}</Text>
                    </Pressable>
                  ) : (
                    <Text style={styles.groupEmpty}>{t("history.shares.loading")}</Text>
                  )
                ) : activeShares.length === 0 ? (
                  <Text style={styles.groupEmpty}>{t("history.shares.empty")}</Text>
                ) : (
                  activeShares.map((share) => {
                    const revoking = pending.includes(share.token);
                    return (
                      <View key={share.token} style={styles.shareRow} testID={`share-row-${share.token}`}>
                        <Text style={styles.shareRowTitle} numberOfLines={1}>
                          {share.title || share.sessionId}
                        </Text>
                        <Pressable
                          testID={`share-revoke-${share.token}`}
                          hitSlop={8}
                          disabled={revoking}
                          onPress={() => confirmRevoke(share)}
                        >
                          <Text style={[styles.revoke, revoking && styles.revokeBusy]}>
                            {revoking ? t("history.shares.revoking") : t("history.shares.revoke")}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })
                )}
              </ScrollView>
            ) : null}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  scrim: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: palette.paper,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    height: "70%",
    paddingHorizontal: 16,
    paddingBottom: 20,
  },
  grab: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: palette.line, marginTop: 8 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 12 },
  title: { fontSize: 17, fontWeight: "700", color: palette.ink },
  newButton: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9, backgroundColor: palette.primary },
  newButtonText: { color: "#fff", fontSize: 13, fontWeight: "600" },
  toast: { fontSize: 12, color: palette.good, paddingBottom: 8 },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, borderRadius: 10 },
  rowOn: { backgroundColor: palette.primary + "12" },
  rowMain: { flex: 1, paddingVertical: 12, gap: 2 },
  rowTitle: { fontSize: 15, color: palette.ink },
  rowTime: { fontSize: 12, color: palette.muted },
  shareButton: { paddingHorizontal: 10, paddingVertical: 10 },
  shareGlyph: { fontSize: 16, color: palette.muted },
  empty: { textAlign: "center", color: palette.muted, paddingVertical: 24, fontSize: 14 },
  sharesGroup: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line, marginTop: 4 },
  groupHeader: { flexDirection: "row", alignItems: "center", paddingVertical: 12, gap: 8 },
  groupTitle: { fontSize: 14, fontWeight: "600", color: palette.ink },
  groupCount: { fontSize: 12, color: palette.muted },
  groupCaret: { marginLeft: "auto", fontSize: 14, color: palette.muted },
  sharesBody: { maxHeight: 190 },
  groupEmpty: { fontSize: 13, color: palette.muted, paddingVertical: 10 },
  shareRow: { flexDirection: "row", alignItems: "center", paddingVertical: 9, gap: 12 },
  shareRowTitle: { flex: 1, fontSize: 13, color: palette.ink },
  revoke: { fontSize: 13, color: palette.danger },
  revokeBusy: { color: palette.muted },
});
