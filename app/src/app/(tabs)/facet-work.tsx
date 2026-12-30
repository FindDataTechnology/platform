// Multi-machine work screen (mobile-clients): pairs with a FACET deployment
// (6-digit code from FACET web Settings → 配对) and drives its mobile plane:
// machines, projects, dispatch a prompt to a project, watch task state/output,
// cancel. FACET decides which node hosts the project; nothing here targets a
// machine directly.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { type Palette, usePalette, useThemedStyles } from "@/components/palette";
import { loadOrCreateIdentity } from "@/lib/device-identity";
import { createPairingClient } from "@/lib/pairing";
import { secureKeyStore, expoRandom } from "@/lib/rn-secure";
import {
  FACET_DEFAULT_BASE,
  createFacetMobileClient,
  facetErrorCode,
  isTerminalTaskState,
  normalizeFacetBase,
  type FacetMachine,
  type FacetProject,
  type FacetTask,
  type FacetTaskDetail,
} from "@/lib/facet-mobile";
import { useAppStore } from "@/store/app-store";

type PairError = "code" | "older" | "unreachable" | "no_base" | "unknown" | null;

export default function FacetWorkScreen() {
  const palette = usePalette();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const facetBaseUrl = useAppStore((s) => s.facetBaseUrl);
  const facetToken = useAppStore((s) => s.facetToken);
  const facetEmail = useAppStore((s) => s.facetEmail);
  const connectFacet = useAppStore((s) => s.connectFacet);
  const disconnectFacet = useAppStore((s) => s.disconnectFacet);
  const connected = Boolean(facetBaseUrl && facetToken);

  // Pairing form.
  const [server, setServer] = useState(facetBaseUrl || FACET_DEFAULT_BASE);
  const [code, setCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<PairError>(null);

  // Plane data.
  const [machines, setMachines] = useState<FacetMachine[]>([]);
  const [projects, setProjects] = useState<FacetProject[]>([]);
  const [tasks, setTasks] = useState<FacetTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [planeError, setPlaneError] = useState<string | null>(null);

  // Compose form.
  const [project, setProject] = useState("");
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dispatchError, setDispatchError] = useState<string | null>(null);

  // Task detail.
  const [detail, setDetail] = useState<FacetTaskDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const client = useMemo(
    () => (connected ? createFacetMobileClient({ baseUrl: facetBaseUrl as string, token: facetToken as string }) : null),
    [connected, facetBaseUrl, facetToken],
  );

  const refresh = useCallback(
    async (soft = false) => {
      if (!client) return;
      if (soft) setRefreshing(true);
      else setLoading(true);
      try {
        const [m, p, tk] = await Promise.all([client.machines(), client.projects(), client.tasks()]);
        setMachines(m.machines);
        setProjects(p.projects);
        setTasks(tk.tasks);
        setPlaneError(null);
        setProject((cur) => cur || p.projects.find((x) => x.online)?.project || p.projects[0]?.project || "");
      } catch (err) {
        setPlaneError(facetErrorCode(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [client],
  );

  useEffect(() => {
    if (connected) void refresh();
  }, [connected, refresh]);

  useEffect(() => {
    if (!connected) return;
    const id = setInterval(() => void refresh(), 10_000);
    return () => clearInterval(id);
  }, [connected, refresh]);

  const pair = async () => {
    if (pairing) return;
    setPairing(true);
    setPairError(null);
    try {
      const base = normalizeFacetBase(server);
      if (!base) {
        setPairError("no_base");
        return;
      }
      const pairClient = createPairingClient((path, init) =>
        fetch(base + path, init as RequestInit) as Promise<Response>,
      );
      const probe = await pairClient.probeConfig();
      if (probe === "older-server") {
        setPairError("older");
        return;
      }
      const identity = await loadOrCreateIdentity(secureKeyStore, expoRandom);
      const result = await pairClient.pair({
        code: code.trim(),
        deviceId: identity.deviceId,
        publicKey: identity.publicKey,
        label: `phone-${Platform.OS}`,
      });
      if (!result.ok) {
        setPairError(result.status === 401 ? "code" : result.status === 503 ? "older" : "unknown");
        return;
      }
      connectFacet(base, result.token, result.email);
      setCode("");
    } catch {
      setPairError("unreachable");
    } finally {
      setPairing(false);
    }
  };

  const submit = async () => {
    if (!client || submitting || !project.trim() || !prompt.trim()) return;
    setSubmitting(true);
    setDispatchError(null);
    setNotice(null);
    try {
      const out = await client.work({ project: project.trim(), prompt: prompt.trim() });
      setNotice(t("facetWork.dispatched", { node: out.node ?? "-", taskId: out.taskId }));
      setPrompt("");
      void refresh();
    } catch (err) {
      setDispatchError(facetErrorCode(err));
    } finally {
      setSubmitting(false);
    }
  };

  const openTask = async (taskId: string) => {
    if (!client) return;
    setDetailError(null);
    try {
      const d = await client.task(taskId);
      setDetail(d);
    } catch (err) {
      setDetailError(facetErrorCode(err));
    }
  };

  const cancelTask = async () => {
    if (!client || !detail || cancelling) return;
    setCancelling(true);
    try {
      const out = await client.cancel(detail.task.id);
      setDetail({ ...detail, task: out.task });
      void refresh();
    } catch (err) {
      setDetailError(facetErrorCode(err));
    } finally {
      setCancelling(false);
    }
  };

  const localeKey = (state: string) =>
    ["pending", "leased", "working", "produced", "committed", "predicate_failed", "abandoned", "not_executed"].includes(
      state,
    )
      ? state
      : "unknown";

  const pairErrorText = () => {
    switch (pairError) {
      case "code":
        return t("facetWork.errors.code");
      case "older":
        return t("facetWork.errors.older");
      case "unreachable":
        return t("facetWork.errors.unreachable");
      case "no_base":
        return t("facetWork.errors.no_base");
      default:
        return t("facetWork.errors.unknown");
    }
  };

  return (
    <View style={[styles.page, { paddingTop: insets.top }]}>
      <View style={styles.topbar}>
        {/* Tab root (kernel primary entry "machines"): no back control — a tab has no parent. */}
        <View style={styles.backBtn} />
        <Text style={styles.title}>{t("facetWork.title")}</Text>
        {connected ? (
          <Pressable
            testID="facet-work-disconnect"
            onPress={() => {
              disconnectFacet();
              setMachines([]);
              setProjects([]);
              setTasks([]);
              setDetail(null);
              setNotice(null);
            }}
          >
            <Text style={styles.backText}>{t("facetWork.disconnect")}</Text>
          </Pressable>
        ) : (
          <View style={{ width: 40 }} />
        )}
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          connected ? <RefreshControl refreshing={refreshing} onRefresh={() => void refresh(true)} /> : undefined
        }
      >
        {!connected ? (
          <View testID="facet-pair-form" style={styles.card}>
            <Text style={styles.sectionTitle}>{t("facetWork.connectTitle")}</Text>
            <Text style={styles.subtitle}>{t("facetWork.connectHint")}</Text>
            <Text style={styles.label}>{t("facetWork.serverLabel")}</Text>
            <TextInput
              testID="facet-server"
              style={styles.input}
              value={server}
              onChangeText={setServer}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={FACET_DEFAULT_BASE}
              placeholderTextColor={palette.muted}
            />
            <Text style={styles.label}>{t("facetWork.codeLabel")}</Text>
            <TextInput
              testID="facet-code"
              style={styles.input}
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              maxLength={6}
              placeholder={t("facetWork.codePlaceholder")}
              placeholderTextColor={palette.muted}
            />
            <Pressable
              testID="facet-pair-submit"
              style={[styles.primaryBtn, (pairing || code.trim().length === 0) && styles.disabled]}
              disabled={pairing || code.trim().length === 0}
              onPress={() => void pair()}
            >
              <Text style={styles.primaryText}>{pairing ? t("facetWork.connecting") : t("facetWork.connect")}</Text>
            </Pressable>
            {pairError && (
              <Text testID="facet-pair-error" style={styles.errorText}>
                {pairErrorText()}
              </Text>
            )}
          </View>
        ) : (
          <>
            <View style={styles.connBar} testID="facet-connected">
              <View style={styles.dotOn} />
              <Text style={styles.connText}>
                {facetEmail ? t("facetWork.connectedAs", { email: facetEmail }) : t("facetWork.connected")}
              </Text>
              {loading && <ActivityIndicator size="small" color={palette.muted} />}
            </View>

            {planeError && (
              <Text testID="facet-plane-error" style={styles.errorText}>
                {t(`facetWork.errors.${planeError}`, { status: 0 })}
              </Text>
            )}

            {/* Machines */}
            <Text style={styles.sectionTitle}>{t("facetWork.machines")}</Text>
            {machines.length === 0 ? (
              <Text style={styles.empty}>{t("facetWork.machinesEmpty")}</Text>
            ) : (
              machines.map((m) => (
                <View key={m.node} style={styles.row} testID={`facet-machine-${m.node}`}>
                  <View style={styles.rowHead}>
                    <Text style={styles.rowTitle}>{m.node}</Text>
                    <Text style={[styles.badge, m.status === "online" ? styles.badgeOn : styles.badgeOff]}>
                      {m.status === "online" ? t("facetWork.online") : t("facetWork.offline")}
                    </Text>
                  </View>
                  <Text style={styles.meta}>
                    {m.harness ? m.harness : t("facetWork.noHarness")}
                    {m.os ? ` · ${m.os}` : ""}
                  </Text>
                  {Array.isArray(m.projects) && m.projects.length > 0 && (
                    <Text style={styles.meta}>{m.projects.join(" · ")}</Text>
                  )}
                  {m.currentTask && (
                    <Text style={styles.meta}>{t("facetWork.currentTask", { id: m.currentTask.id })}</Text>
                  )}
                </View>
              ))
            )}

            {/* Projects */}
            <Text style={styles.sectionTitle}>{t("facetWork.projects")}</Text>
            {projects.length === 0 ? (
              <Text style={styles.empty}>{t("facetWork.projectsEmpty")}</Text>
            ) : (
              projects.map((p) => (
                <View key={p.project} style={styles.row} testID={`facet-project-${p.project}`}>
                  <View style={styles.rowHead}>
                    <Text style={styles.rowTitle}>{p.project}</Text>
                    <Text style={[styles.badge, p.online ? styles.badgeOn : styles.badgeOff]}>
                      {p.online ? t("facetWork.online") : t("facetWork.offline")}
                    </Text>
                  </View>
                  <Text style={styles.meta}>
                    {p.machines.map((m) => `${m.node}${m.harness ? ` (${m.harness})` : ""}`).join(" · ")}
                  </Text>
                  <Pressable
                    testID={`facet-project-pick-${p.project}`}
                    style={styles.inlineBtn}
                    onPress={() => {
                      setProject(p.project);
                      setNotice(null);
                      setDispatchError(null);
                    }}
                  >
                    <Text style={styles.inlineBtnText}>{t("facetWork.pickProject")}</Text>
                  </Pressable>
                </View>
              ))
            )}

            {/* Compose */}
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>{t("facetWork.compose")}</Text>
              <Text style={styles.label}>{t("facetWork.projectLabel")}</Text>
              <TextInput
                testID="facet-compose-project"
                style={styles.input}
                value={project}
                onChangeText={setProject}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={t("facetWork.projectPlaceholder")}
                placeholderTextColor={palette.muted}
              />
              <Text style={styles.label}>{t("facetWork.promptLabel")}</Text>
              <TextInput
                testID="facet-compose-prompt"
                style={[styles.input, styles.multiline]}
                value={prompt}
                onChangeText={setPrompt}
                multiline
                placeholder={t("facetWork.promptPlaceholder")}
                placeholderTextColor={palette.muted}
              />
              <Pressable
                testID="facet-compose-submit"
                style={[styles.primaryBtn, (submitting || !project.trim() || !prompt.trim()) && styles.disabled]}
                disabled={submitting || !project.trim() || !prompt.trim()}
                onPress={() => void submit()}
              >
                <Text style={styles.primaryText}>
                  {submitting ? t("facetWork.submitting") : t("facetWork.submit")}
                </Text>
              </Pressable>
              {notice && (
                <Text testID="facet-compose-notice" style={styles.noticeText}>
                  {notice}
                </Text>
              )}
              {dispatchError && (
                <Text testID="facet-compose-error" style={styles.errorText}>
                  {t(`facetWork.errors.${dispatchError}`, { status: 0 })}
                </Text>
              )}
            </View>

            {/* Recent tasks */}
            <Text style={styles.sectionTitle}>{t("facetWork.tasks")}</Text>
            {tasks.length === 0 ? (
              <Text style={styles.empty}>{t("facetWork.tasksEmpty")}</Text>
            ) : (
              tasks.map((task) => (
                <Pressable
                  key={task.id}
                  style={styles.row}
                  testID={`facet-task-${task.id}`}
                  onPress={() => void openTask(task.id)}
                >
                  <View style={styles.rowHead}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {task.title || task.id}
                    </Text>
                    <Text style={styles.badge}>{t(`facetWork.state.${localeKey(task.state)}`)}</Text>
                  </View>
                  <Text style={styles.meta}>
                    {[task.project, task.node, task.id].filter(Boolean).join(" · ")}
                  </Text>
                </Pressable>
              ))
            )}

            {detailError && (
              <Text testID="facet-detail-error" style={styles.errorText}>
                {t(`facetWork.errors.${detailError}`, { status: 0 })}
              </Text>
            )}

            {detail && (
              <View style={styles.card} testID="facet-task-detail">
                <View style={styles.rowHead}>
                  <Text style={styles.sectionTitle}>{t("facetWork.detail")}</Text>
                  <Pressable testID="facet-detail-close" onPress={() => setDetail(null)}>
                    <Text style={styles.backText}>{t("facetWork.closeDetail")}</Text>
                  </Pressable>
                </View>
                <Text style={styles.rowTitle}>{detail.task.title || detail.task.id}</Text>
                <Text style={styles.meta}>
                  {[
                    detail.task.id,
                    detail.task.project,
                    detail.task.node,
                    detail.task.harness,
                    t(`facetWork.state.${localeKey(detail.task.state)}`),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
                {detail.task.error ? <Text style={styles.errorText}>{String(detail.task.error)}</Text> : null}
                <Text style={styles.label}>{t("facetWork.output")}</Text>
                <Text style={styles.output} testID="facet-task-output">
                  {detail.output && detail.output.trim() ? detail.output : t("facetWork.noOutput")}
                </Text>
                {!isTerminalTaskState(detail.task.state) && (
                  <Pressable
                    testID="facet-task-cancel"
                    style={[styles.dangerBtn, cancelling && styles.disabled]}
                    disabled={cancelling}
                    onPress={() => void cancelTask()}
                  >
                    <Text style={styles.dangerText}>
                      {cancelling ? t("facetWork.cancelling") : t("facetWork.cancelTask")}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}
          </>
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
  backBtn: { paddingVertical: 4, paddingRight: 12, minWidth: 56 },
  backText: { fontSize: 13, color: palette.muted },
  title: { flex: 1, fontSize: 18, fontWeight: "700", color: palette.ink, textAlign: "center" },
  content: { padding: 16, gap: 8, paddingBottom: 40 },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.card,
    padding: 12,
    gap: 8,
    marginVertical: 4,
  },
  connBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  dotOn: { width: 8, height: 8, borderRadius: 4, backgroundColor: palette.good },
  connText: { flex: 1, fontSize: 13, color: palette.ink },
  subtitle: { fontSize: 13, color: palette.muted, lineHeight: 19 },
  sectionTitle: { fontSize: 15, fontWeight: "700", color: palette.ink, marginTop: 8 },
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
  multiline: { minHeight: 88, textAlignVertical: "top" },
  primaryBtn: { backgroundColor: palette.primary, borderRadius: 12, paddingVertical: 12, alignItems: "center", marginTop: 6 },
  primaryText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  disabled: { opacity: 0.4 },
  row: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.card,
    padding: 12,
    gap: 4,
  },
  rowHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  rowTitle: { flex: 1, fontSize: 14.5, fontWeight: "600", color: palette.ink },
  meta: { fontSize: 12, color: palette.muted },
  badge: { fontSize: 11.5, color: palette.muted },
  badgeOn: { color: palette.good },
  badgeOff: { color: palette.danger },
  inlineBtn: { alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: palette.primary },
  inlineBtnText: { color: "#fff", fontSize: 12.5, fontWeight: "600" },
  empty: { fontSize: 12.5, color: palette.muted, paddingVertical: 4 },
  errorText: { fontSize: 12.5, color: palette.danger, lineHeight: 18 },
  noticeText: { fontSize: 12.5, color: palette.good, lineHeight: 18 },
  output: {
    fontSize: 12.5,
    color: palette.ink,
    lineHeight: 18,
    backgroundColor: palette.paper,
    borderRadius: 8,
    padding: 10,
  },
  dangerBtn: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.danger,
    paddingVertical: 10,
    alignItems: "center",
    marginTop: 6,
  },
  dangerText: { color: palette.danger, fontSize: 14, fontWeight: "600" },
});