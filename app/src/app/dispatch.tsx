// Work-mode dispatch entry (openspec: split-mobile-chat-and-work-modes 2.3 /
// 5.1-5.2). It calls the facet-mobile-dispatch client contract, but that
// endpoint does not exist yet: DISPATCH_READY is false, so the client returns
// a local "not-ready" without any network call, and this screen labels the
// premise instead of showing a dispatched state.

import { useCallback, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { type Palette, usePalette, useThemedStyles } from "@/components/palette";
import { workEntryState } from "@/lib/chat-mode";
import {
  DISPATCH_READY,
  createDispatchClient,
  dispatchFailMessageKey,
  type DispatchResult,
} from "@/lib/dispatch-client";
import { useAppStore } from "@/store/app-store";

export default function DispatchScreen() {
  const palette = usePalette();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const paired = useAppStore((s) => Boolean(s.baseUrl && s.token));

  const [packId, setPackId] = useState("");
  const [task, setTask] = useState("");
  const [result, setResult] = useState<DispatchResult | null>(null);
  const [busy, setBusy] = useState(false);

  const entry = workEntryState(paired, DISPATCH_READY);

  const submit = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    // The control-plane base URL is provisioned by facet-mobile-dispatch; the
    // client refuses on `ready:false` before it ever needs one.
    const client = createDispatchClient({
      fetchImpl: (url, init) => fetch(url, init),
      baseUrl: "",
      token: useAppStore.getState().token,
      ready: DISPATCH_READY,
    });
    const outcome = await client.dispatch({ packId, task });
    setResult(outcome);
    setBusy(false);
  }, [busy, packId, task]);

  return (
    <View style={[styles.page, { paddingTop: insets.top }]}>
      <View style={styles.topbar}>
        <Text style={styles.title}>{t("dispatch.title")}</Text>
        <Pressable testID="dispatch-close" style={styles.close} onPress={() => router.replace("/")}>
          <Text style={styles.closeText}>{t("chatmode.close")}</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.subtitle}>{t("dispatch.subtitle")}</Text>

        {/* The real premise, stated before any action is offered. */}
        <View
          style={[styles.premise, entry === "ok" ? styles.premiseOk : styles.premiseWarn]}
          testID="dispatch-premise"
        >
          <Text style={styles.premiseText}>
            {entry === "needs-pairing"
              ? t("dispatch.needsPairing")
              : entry === "needs-dispatch"
                ? t("dispatch.needsDispatch")
                : t("dispatch.subtitle")}
          </Text>
          {entry === "needs-pairing" && (
            <Pressable style={styles.linkButton} onPress={() => router.push("/pair")}>
              <Text style={styles.linkText}>{t("pair.submit")}</Text>
            </Pressable>
          )}
        </View>

        <Text style={styles.label}>{t("dispatch.packLabel")}</Text>
        <TextInput
          testID="dispatch-pack"
          style={styles.input}
          value={packId}
          onChangeText={setPackId}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={t("dispatch.packPlaceholder")}
          placeholderTextColor={palette.muted}
        />

        <Text style={styles.label}>{t("dispatch.taskLabel")}</Text>
        <TextInput
          testID="dispatch-task"
          style={[styles.input, styles.taskInput]}
          value={task}
          onChangeText={setTask}
          multiline
          placeholder={t("dispatch.taskPlaceholder")}
          placeholderTextColor={palette.muted}
        />

        <Pressable
          testID="dispatch-submit"
          style={[styles.submit, (busy || !task.trim() || !packId.trim()) && styles.disabled]}
          disabled={busy || !task.trim() || !packId.trim()}
          onPress={() => void submit()}
        >
          <Text style={styles.submitText}>{busy ? t("chatmode.thinking") : t("dispatch.submit")}</Text>
        </Pressable>

        {result && (
          <View style={styles.result} testID="dispatch-result">
            <Text style={styles.resultText}>
              {result.ok
                ? t("dispatch.dispatched", { fleetId: result.fleetId })
                : t(dispatchFailMessageKey(result.reason), { status: result.status ?? 0 })}
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.paper },
  topbar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: palette.card,
    borderBottomWidth: 1,
    borderBottomColor: palette.line,
  },
  title: { flex: 1, fontSize: 20, fontWeight: "700", color: palette.ink },
  close: { paddingHorizontal: 10, paddingVertical: 6 },
  closeText: { fontSize: 13, color: palette.muted },
  content: { padding: 16, gap: 8 },
  subtitle: { fontSize: 13, color: palette.muted, lineHeight: 19 },
  premise: { borderRadius: 12, borderWidth: 1, padding: 12, gap: 8, marginVertical: 4 },
  premiseWarn: { backgroundColor: palette.danger + "10", borderColor: palette.danger + "44" },
  premiseOk: { backgroundColor: palette.good + "10", borderColor: palette.good + "44" },
  premiseText: { fontSize: 12.5, color: palette.ink, lineHeight: 18 },
  linkButton: { alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: palette.primary },
  linkText: { color: "#fff", fontSize: 12.5, fontWeight: "600" },
  label: { fontSize: 13, color: palette.ink, marginTop: 4 },
  input: {
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 10,
    backgroundColor: palette.card,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: palette.ink,
  },
  taskInput: { minHeight: 96, textAlignVertical: "top" },
  submit: { backgroundColor: palette.primary, borderRadius: 12, paddingVertical: 13, alignItems: "center", marginTop: 8 },
  submitText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  disabled: { opacity: 0.4 },
  result: {
    marginTop: 8,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.card,
  },
  resultText: { fontSize: 12.5, color: palette.ink, lineHeight: 18 },
});
