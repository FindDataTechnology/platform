// The chat / work mode switch (openspec: split-mobile-chat-and-work-modes
// 2.2). Chat is the default and always reachable; work needs a paired
// instance, and work-mode DISPATCH additionally needs the team control plane
// (not ready in this change — the caption says so instead of pretending).
//
// This component only renders the two choices and the execution location; the
// tab shell owns the actual routing (tabsRedirect in chat-mode.ts).

import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { type Palette, useThemedStyles } from "@/components/palette";
import { workEntryState } from "@/lib/chat-mode";
import { DISPATCH_READY } from "@/lib/dispatch-client";
import { runtime } from "@/lib/session";
import { useAppStore } from "@/store/app-store";

export function ModeSwitch() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const mode = useAppStore((s) => s.mode);
  const paired = useAppStore((s) => Boolean(s.baseUrl && s.token));
  const setMode = useAppStore((s) => s.setMode);

  const entry = workEntryState(paired, DISPATCH_READY);
  const where =
    mode === "chat"
      ? t("mode.whereChat")
      : entry === "ok"
        ? t("mode.whereWork")
        : t("mode.whereWorkLocked");

  const chooseChat = () => {
    // Chat mode holds no cell connection: close any work-mode socket first.
    runtime.suspend();
    setMode("chat");
  };

  const chooseWork = () => {
    // Pairing is the on-demand gate into work mode — never a launch wall.
    if (entry === "needs-pairing") {
      router.push("/pair");
      return;
    }
    setMode("work");
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.segment} testID="mode-switch">
        <Pressable
          testID="mode-chat"
          accessibilityRole="button"
          accessibilityState={{ selected: mode === "chat" }}
          style={[styles.option, mode === "chat" && styles.optionOn]}
          onPress={chooseChat}
        >
          <Text style={[styles.optionText, mode === "chat" && styles.optionTextOn]}>
            {t("mode.chat")}
          </Text>
        </Pressable>
        <Pressable
          testID="mode-work"
          accessibilityRole="button"
          accessibilityState={{ selected: mode === "work" }}
          style={[styles.option, mode === "work" && styles.optionOn]}
          onPress={chooseWork}
        >
          <Text style={[styles.optionText, mode === "work" && styles.optionTextOn]}>
            {t("mode.work")}
          </Text>
        </Pressable>
      </View>
      <Text style={styles.where} testID="mode-where">
        {where}
      </Text>
    </View>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  wrap: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 6, gap: 5, backgroundColor: palette.card },
  segment: {
    flexDirection: "row",
    backgroundColor: palette.paper,
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 12,
    padding: 3,
  },
  option: { flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: "center" },
  optionOn: { backgroundColor: palette.primary },
  optionText: { fontSize: 14, fontWeight: "600", color: palette.muted },
  optionTextOn: { color: "#fff" },
  where: { fontSize: 11.5, color: palette.muted, textAlign: "center" },
});
