// CaptureEntry — the phone's full long-recording surface: background-capable
// slice recording, live captions, pause/resume, AI minutes and confirmed topic
// delivery.
//
// The slicing and retry decisions still come from the shared uploader (which
// imports @platform/core); this file wires expo-audio, core http, the Zhiyu
// topics API and i18n. No CJK literals live here: every visible string rides
// the i18n bundles (app/test/no-cjk.test.mjs).
//
// Recording is slice-by-slice through the expo recorder adapter: each take is
// one ~30s temp file uploaded immediately, so transcript text appears while the
// meeting is still going and a failed slice costs 30s, not the recording.
// Timeline offsets are cumulative recorded duration (not seq * SLICE_MS), so a
// pause creates no hole in the merged transcript.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from "expo-audio";
import { http } from "@platform/core";
import { useTranslation } from "react-i18next";
import {
  createCaptureUploader,
  type CaptureState,
  type CaptureUpload,
  type CaptureUploadRequest,
  type CaptureUploadResponse,
} from "@/lib/capture-upload";
import { createExpoRecorderAdapter, type ExpoRecorderLike } from "@/lib/recorder";
import { createE2eCaptureAdapter } from "@/lib/e2e-capture-fixture";
import { e2eCaptureName } from "@/lib/e2e-capture-seam";
import { runtime } from "@/lib/session";
import {
  bindMeetingCapture,
  createTopic,
  generateCaptureMinutes,
  listTopics,
  sendCaptureToVoiceRoom,
  ZhiyuApiError,
  type CaptureMinutes,
  type ZhiyuTopicSummary,
} from "@/lib/zhiyu-api";
import { type Palette, usePalette, useThemedStyles } from "@/components/palette";

const SLICE_MS = 30_000;
// A take shorter than this is a stop landing before any audio: dropping it
// avoids paying to transcribe 200ms of silence.
const MIN_SLICE_MS = 500;

type Phase = "idle" | "recording" | "paused" | "stopping" | "result";

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatOffset(ms: number): string {
  return formatElapsed(ms);
}

/** core http behind the uploader's transport contract, with the one-retry law. */
function createHttpTransport(): CaptureUpload {
  const postJson = async (path: string, body: Record<string, unknown>): Promise<CaptureUploadResponse> => {
    const send = () =>
      http(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    let res = await send();
    // A lapsed pairing token: re-exchange silently and retry exactly once.
    if (res.status === 401) {
      await runtime.refresher.refreshOnce();
      res = await send();
    }
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  const postChunk = async (req: CaptureUploadRequest): Promise<CaptureUploadResponse> => {
    const send = () => {
      const form = new FormData();
      form.append("seq", String(req.seq));
      form.append("start_ms", String(req.startMs));
      form.append("duration_ms", String(req.durationMs));
      // React Native's FormData takes a file descriptor object (same shape the
      // document-attachment path uses).
      form.append("file", {
        uri: String(req.filePath ?? ""),
        name: `slice-${req.seq}.m4a`,
        type: "audio/m4a",
      } as unknown as Blob);
      return http(`/api/voice/captures/${req.captureId}/chunks`, { method: "POST", body: form });
    };
    let res = await send();
    if (res.status === 401) {
      await runtime.refresher.refreshOnce();
      res = await send();
    }
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  return async (req) => {
    if (req.op === "chunk") return postChunk(req);
    if (req.op === "create")
      return postJson("/api/voice/captures", {
        title: req.title ?? "",
        // Spread-when-present, not `undefined`: the loose capture path's body
        // must stay byte-identical (meeting-capture-client-wiring, 5.2).
        ...(req.speakerMode ? { speakerMode: req.speakerMode } : {}),
        ...(req.meetingId ? { meetingId: req.meetingId } : {}),
      });
    if (req.op === "finish") return postJson(`/api/voice/captures/${req.captureId}/finish`, {});
    return postJson(`/api/voice/captures/${req.captureId}/abandon`, {});
  };
}

function SectionTitle({ children }: { children: string }) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={styles.sectionLabel}>{children}</Text>;
}

export function CaptureEntry({
  available,
  onActiveChange,
  meetingId,
  meetingRoomId,
}: {
  available: boolean;
  /** Lets the screen mute the hold-to-talk mic while a capture owns the recorder. */
  onActiveChange?: (active: boolean) => void;
  /** Meeting mode (meeting-capture-client-wiring, D4): this phone records ONE
   *  person's stream for that meeting. Absent = the loose capture path. */
  meetingId?: string;
  /** The meeting's Zhiyu room — the destination offered when the take ends. */
  meetingRoomId?: string;
}) {
  const palette = usePalette();
  const styles = useThemedStyles(makeStyles);
  const { t, i18n } = useTranslation();
  // The capture sheet is a full-screen RN Modal. On iOS, SafeAreaView inside
  // a Modal measures the modal window (zero insets), so the header landed
  // under the status bar (iOS checkpoint 03/05/06, caught in run 52173952739).
  // Read the provider's insets from the root surface and pad the sheet here.
  const insets = useSafeAreaInsets();
  const audioRecorder = useAudioRecorder(RecordingPresets.LOW_QUALITY);
  const adapter = useMemo(() => {
    // E2E seam only: a headless emulator has no microphone input. Production
    // never sets EXPO_PUBLIC_E2E_CAPTURE, so this is always the expo adapter.
    const fixture = e2eCaptureName();
    if (fixture) return createE2eCaptureAdapter(fixture);
    return createExpoRecorderAdapter({
      recorder: audioRecorder as unknown as ExpoRecorderLike,
      requestPermission: async () => Boolean((await requestRecordingPermissionsAsync())?.granted),
      recordingOptions: RecordingPresets.LOW_QUALITY,
      beforeStart: async () => {
        // iOS records into a silent route without allowsRecording; background
        // recording + the config plugin keep the session alive on lock screen
        // (iOS UIBackgroundModes:audio, Android microphone foreground service).
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
          allowsBackgroundRecording: true,
          shouldPlayInBackground: true,
          interruptionMode: "doNotMix",
        });
      },
    });
  }, [audioRecorder]);
  const uploader = useMemo(
    () =>
      createCaptureUploader({
        upload: createHttpTransport(),
        platform: { name: "app", sliceMs: SLICE_MS },
      }),
    [],
  );
  const [snapshot, setSnapshot] = useState<CaptureState>(() => uploader.getState());
  const [modalOpen, setModalOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [, setTick] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  // Error keys, resolved through i18n at render (no CJK literals in app/src).
  const [errorKey, setErrorKey] = useState("");
  // Meeting-mode outcome (bound / could not bind / sent to the room). Separate
  // from errorKey: failing to bind does not fail the recording.
  const [noticeKey, setNoticeKey] = useState("");

  // Minutes + topic delivery.
  const [minutes, setMinutes] = useState<CaptureMinutes | null>(null);
  const [minutesDraft, setMinutesDraft] = useState("");
  const [minutesErrorKey, setMinutesErrorKey] = useState("");
  const [minutesBusy, setMinutesBusy] = useState(false);
  const [editingMinutes, setEditingMinutes] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [topics, setTopics] = useState<ZhiyuTopicSummary[] | null>(null);
  const [topicsErrorKey, setTopicsErrorKey] = useState("");
  const [topicQuery, setTopicQuery] = useState("");
  const [newTopicTitle, setNewTopicTitle] = useState("");
  const [creatingTopic, setCreatingTopic] = useState(false);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [selectedRoomTitle, setSelectedRoomTitle] = useState("");
  const [sending, setSending] = useState(false);
  const [sendErrorKey, setSendErrorKey] = useState("");
  const [sentRoomId, setSentRoomId] = useState<string | null>(null);
  const [sentRoomTitle, setSentRoomTitle] = useState("");

  useEffect(() => uploader.subscribe(setSnapshot), [uploader]);

  const running = useRef(false);
  const paused = useRef(false);
  const starting = useRef(false);
  const wake = useRef<(() => void) | null>(null);
  const resumeWaiters = useRef<Array<() => void>>([]);
  const seq = useRef(0);
  const timelineMs = useRef(0);
  const emptyTakes = useRef(0);
  const elapsedAccum = useRef(0);
  const activeSince = useRef<number | null>(null);
  const alive = useRef(true);
  const minutesDraftRef = useRef("");
  const languageRef = useRef<"zh-CN" | "en">("zh-CN");
  const liveScrollRef = useRef<ScrollView | null>(null);

  minutesDraftRef.current = minutesDraft;
  languageRef.current = (i18n.language || "").toLowerCase().startsWith("en") ? "en" : "zh-CN";

  const state = snapshot;
  const active = state.status === "recording";
  const liveActive = phase === "recording" || phase === "paused";

  // One render per half-second while recording so the timer and live captions
  // stay fresh without storing a ticking number in state.
  useEffect(() => {
    if (!active || phase !== "recording") return;
    const timer = setInterval(() => setTick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [active, phase]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  function currentElapsed(): number {
    if (phase === "recording" && activeSince.current != null) {
      return elapsedAccum.current + (Date.now() - activeSince.current);
    }
    return elapsedAccum.current || elapsedMs;
  }

  function freezeElapsed(): void {
    if (activeSince.current != null) {
      elapsedAccum.current += Date.now() - activeSince.current;
      activeSince.current = null;
    }
    setElapsedMs(elapsedAccum.current);
  }

  function releaseResumeWaiters(): void {
    const list = resumeWaiters.current;
    resumeWaiters.current = [];
    for (const resolve of list) resolve();
  }

  // One slice of wall-clock, cut short by stop/pause.
  const waitSlice = () =>
    new Promise<void>((resolve) => {
      if (!running.current) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        wake.current = null;
        resolve();
      }, SLICE_MS);
      wake.current = () => {
        clearTimeout(timer);
        wake.current = null;
        resolve();
      };
    });

  const waitResume = () =>
    new Promise<void>((resolve) => {
      if (!paused.current || !running.current) {
        resolve();
        return;
      }
      resumeWaiters.current.push(resolve);
    });

  function resetResultUi(): void {
    setMinutes(null);
    setMinutesDraft("");
    setMinutesErrorKey("");
    setMinutesBusy(false);
    setEditingMinutes(false);
    setTranscriptOpen(false);
    setPickerOpen(false);
    setTopics(null);
    setTopicsErrorKey("");
    setTopicQuery("");
    setNewTopicTitle("");
    setCreatingTopic(false);
    setSelectedRoomId(null);
    setSelectedRoomTitle("");
    setSending(false);
    setSendErrorKey("");
    setSentRoomId(null);
    setSentRoomTitle("");
  }

  async function runMinutes(regenerate: boolean): Promise<void> {
    const captureId = uploader.getState().captureId;
    if (!captureId) {
      setPhase("result");
      setMinutesErrorKey("voiceCapture.recordMissing");
      return;
    }
    setPhase("stopping");
    setMinutesBusy(true);
    setMinutesErrorKey("");
    try {
      const out = await generateCaptureMinutes(captureId, {
        regenerate,
        language: languageRef.current,
      });
      if (!alive.current) return;
      setMinutes(out);
      setMinutesDraft(typeof out.markdown === "string" ? out.markdown : "");
      setEditingMinutes(false);
      setNewTopicTitle((cur) => (cur.trim() ? cur : out.title || t("voiceCapture.title")));
    } catch (err) {
      if (!alive.current) return;
      const code = err instanceof ZhiyuApiError ? err.code : "";
      setMinutesErrorKey(code === "minutes_lane_unavailable" ? "voiceCapture.minutesUnavailable" : "voiceCapture.minutesFailed");
    } finally {
      if (alive.current) {
        setMinutesBusy(false);
        setPhase("result");
      }
    }
  }

  async function loop(): Promise<void> {
    while (running.current) {
      if (paused.current) {
        await waitResume();
        continue;
      }
      const mine = seq.current;
      try {
        await adapter.start();
      } catch {
        if (alive.current) setErrorKey("voiceCapture.audioFailed");
        break;
      }
      await waitSlice();
      let take: Awaited<ReturnType<typeof adapter.stop>> = null;
      try {
        take = await adapter.stop();
      } catch {
        take = null;
      }
      if (!take || take.empty || take.durationMs < MIN_SLICE_MS) {
        if (!running.current) break;
        if (paused.current) continue;
        emptyTakes.current += 1;
        // A recorder that keeps producing nothing would spin here; give up
        // after three in a row instead of hammering start/stop forever.
        if (emptyTakes.current >= 3) {
          if (alive.current) setErrorKey("voiceCapture.noAudio");
          break;
        }
        continue; // nothing captured — retry this seq instead of advancing
      }
      emptyTakes.current = 0;
      const startMs = timelineMs.current;
      timelineMs.current += take.durationMs;
      const result = await uploader.uploadSlice(mine, startMs, take.durationMs, take.artifact.uri);
      seq.current = mine + 1;
      if (result.stopped) {
        if (alive.current) setErrorKey("voiceCapture.budget");
        break;
      }
      if (running.current && paused.current) await waitResume();
    }

    running.current = false;
    paused.current = false;
    releaseResumeWaiters();
    freezeElapsed();
    onActiveChange?.(false);
    if (!alive.current) return;

    if (seq.current === 0) {
      void uploader.abandonCapture();
      setPhase("idle");
      return;
    }

    setPhase("stopping");
    const final = await uploader.finishCapture();
    if (!alive.current) return;
    if (final.status !== "finished") {
      setErrorKey("voiceCapture.finishFailed");
      setPhase("result");
      return;
    }
    await runMinutes(false);
    await offerSendToMeeting();
  }

  /** Ask before publishing into the room — the same confirmation the web makes
   *  (meeting-capture-client-wiring D3): one take, one explicit yes. */
  async function offerSendToMeeting(): Promise<void> {
    if (!meetingId || !meetingRoomId) return;
    const captureId = uploader.getState().captureId;
    if (!captureId) return;
    const yes = await new Promise<boolean>((resolve) => {
      Alert.alert(t("zhiyu.meeting.sendTitle"), t("zhiyu.meeting.sendBody"), [
        { text: t("zhiyu.meeting.sendLater"), style: "cancel", onPress: () => resolve(false) },
        { text: t("zhiyu.meeting.send"), onPress: () => resolve(true) },
      ]);
    });
    if (!yes) {
      setNoticeKey("zhiyu.meeting.sendSkipped");
      return;
    }
    try {
      const md = minutesDraftRef.current.trim();
      await sendCaptureToVoiceRoom(captureId, meetingRoomId, md ? { minutesMarkdown: md } : undefined);
      setNoticeKey("zhiyu.meeting.sent");
    } catch {
      setNoticeKey("zhiyu.meeting.sendFailed");
    }
  }

  async function startRecording(): Promise<void> {
    if (running.current || starting.current) return;
    starting.current = true;
    setErrorKey("");
    setNoticeKey("");
    resetResultUi();
    setModalOpen(true);
    setPhase("idle");
    try {
      const granted = await adapter.requestPermission();
      if (!granted) {
        setErrorKey("voiceCapture.denied");
        return;
      }
      // Meeting mode declares WHAT this stream is; the server derives WHO from
      // the authenticated subject (D1 — the client must not name a member).
      const created = await uploader.startCapture({
        title: t("voiceCapture.title"),
        ...(meetingId ? { speakerMode: "session" as const, meetingId } : {}),
      });
      if (created.status === "error") {
        setErrorKey("voiceCapture.startFailed");
        return;
      }
      if (meetingId && created.captureId) {
        // Non-blocking: a failed bind must never cost the recording (D2).
        void bindMeetingCapture(meetingId, created.captureId)
          .then(() => setNoticeKey("zhiyu.meeting.boundMine"))
          .catch(() => setNoticeKey("zhiyu.meeting.bindFailed"));
      }
      running.current = true;
      paused.current = false;
      seq.current = 0;
      timelineMs.current = 0;
      emptyTakes.current = 0;
      elapsedAccum.current = 0;
      activeSince.current = Date.now();
      setElapsedMs(0);
      onActiveChange?.(true);
      setPhase("recording");
      void loop();
    } finally {
      starting.current = false;
    }
  }

  function pauseRecording(): void {
    if (!running.current || paused.current) return;
    paused.current = true;
    freezeElapsed();
    setPhase("paused");
    // Cut the current slice short and upload it, so pausing loses nothing.
    wake.current?.();
  }

  function resumeRecording(): void {
    if (!running.current || !paused.current) return;
    paused.current = false;
    activeSince.current = Date.now();
    setPhase("recording");
    releaseResumeWaiters();
  }

  function stopRecording(): void {
    running.current = false;
    paused.current = false;
    wake.current?.();
    releaseResumeWaiters();
    setModalOpen(true);
  }

  async function openPicker(): Promise<void> {
    setPickerOpen(true);
    setSendErrorKey("");
    if (!newTopicTitle.trim()) setNewTopicTitle(minutes?.title || t("voiceCapture.title"));
    if (topics === null && !topicsErrorKey) await loadTopics();
  }

  async function loadTopics(): Promise<void> {
    setTopicsErrorKey("");
    setTopics(null);
    try {
      const list = await listTopics();
      if (!alive.current) return;
      setTopics(list);
    } catch {
      if (!alive.current) return;
      setTopicsErrorKey("voiceCapture.topicsFailed");
    }
  }

  async function createAndSelectTopic(): Promise<void> {
    const title = newTopicTitle.trim();
    if (!title) {
      setSendErrorKey("voiceCapture.newTopicEmpty");
      return;
    }
    if (creatingTopic) return;
    setCreatingTopic(true);
    setSendErrorKey("");
    try {
      const topic = await createTopic({
        title,
        ...(minutes?.overview ? { description: minutes.overview.slice(0, 400) } : {}),
      });
      if (!alive.current) return;
      setTopics((cur) => [topic, ...(cur ?? []).filter((x) => x.id !== topic.id)]);
      setTopicsErrorKey("");
      setSelectedRoomId(topic.id);
      setSelectedRoomTitle(topic.title || title);
      setNewTopicTitle("");
      setTopicQuery("");
    } catch {
      if (alive.current) setSendErrorKey("voiceCapture.newTopicFailed");
    } finally {
      if (alive.current) setCreatingTopic(false);
    }
  }

  async function sendToTopic(): Promise<void> {
    if (!selectedRoomId || sending) return;
    const captureId = uploader.getState().captureId;
    if (!captureId) {
      setSendErrorKey("voiceCapture.recordMissing");
      return;
    }
    setSending(true);
    setSendErrorKey("");
    try {
      const markdown = minutesDraftRef.current.trim();
      await sendCaptureToVoiceRoom(captureId, selectedRoomId, markdown ? { minutesMarkdown: markdown } : undefined);
      if (!alive.current) return;
      setSentRoomId(selectedRoomId);
      setSentRoomTitle(selectedRoomTitle || t("zhiyu.untitled"));
      setPickerOpen(false);
    } catch {
      if (alive.current) setSendErrorKey("voiceCapture.sendTopicFailed");
    } finally {
      if (alive.current) setSending(false);
    }
  }

  function closeSheet(): void {
    if (phase === "stopping") return;
    if (phase === "recording" || phase === "paused") {
      setModalOpen(false);
      return;
    }
    setModalOpen(false);
    if (phase === "idle") setErrorKey("");
  }

  function onEntryPress(): void {
    if (phase === "recording" || phase === "paused" || phase === "stopping") {
      setModalOpen(true);
      return;
    }
    if (phase === "result" || uploader.getState().status === "finished") {
      setModalOpen(true);
      if (phase !== "result") setPhase("result");
      return;
    }
    void startRecording();
  }

  useEffect(
    () => () => {
      running.current = false;
      paused.current = false;
      wake.current?.();
      const waiters = resumeWaiters.current;
      resumeWaiters.current = [];
      for (const resolve of waiters) resolve();
      onActiveChange?.(false);
      void adapter.cancel();
      if (uploader.getState().status === "recording") void uploader.abandonCapture();
    },
    [adapter, onActiveChange, uploader],
  );

  if (!available) return null;

  const pending = state.pending;
  const transcribing = state.chunks.some((c) => c.status === "transcribing");
  const resultKnown = phase === "result" || state.status === "finished";
  const showEntry = !liveActive && phase !== "stopping" && !modalOpen;
  const edited = Boolean(minutes && minutesDraft.trim() && minutesDraft.trim() !== minutes.markdown.trim());
  const elapsedShown = currentElapsed();
  const filteredTopics = (topics ?? []).filter((tp) => {
    const q = topicQuery.trim().toLowerCase();
    return !q || String(tp.title ?? "").toLowerCase().includes(q);
  });
  const headerTitle =
    phase === "recording"
      ? t("voiceCapture.recordingTitle")
      : phase === "paused"
        ? t("voiceCapture.pausedTitle")
        : phase === "stopping"
          ? t("voiceCapture.organizing")
          : phase === "result"
            ? t("voiceCapture.resultTitle")
            : t("voiceCapture.title");

  return (
    <View style={styles.wrap}>
      {showEntry ? (
        resultKnown ? (
          <Pressable testID="capture-entry" style={styles.entry} onPress={onEntryPress} accessibilityLabel={t("voiceCapture.viewResult")}>
            <Text style={styles.entryTitle}>🎙 {t("voiceCapture.viewResult")}</Text>
            <Text style={styles.entryHint} numberOfLines={1}>
              {minutes?.title || t("voiceCapture.viewResultHint")}
            </Text>
          </Pressable>
        ) : (
          <Pressable testID="capture-entry" style={styles.entry} onPress={onEntryPress} accessibilityLabel={t("voiceCapture.entry")}>
            <Text style={styles.entryTitle}>🎙 {t("voiceCapture.entry")}</Text>
            <Text style={styles.entryHint}>{t("voiceCapture.hint")}</Text>
          </Pressable>
        )
      ) : null}

      {liveActive && !modalOpen ? (
        <View style={styles.miniBar}>
          <Pressable testID="capture-mini-open" style={styles.miniMain} onPress={() => setModalOpen(true)}>
            <Text style={styles.miniDot}>{phase === "paused" ? "⏸" : "●"}</Text>
            <Text style={styles.miniLabel} numberOfLines={1}>
              {phase === "paused" ? t("voiceCapture.pausedTitle") : t("voiceCapture.recordingTitle")} · {formatElapsed(elapsedShown)}
            </Text>
            <Text style={styles.miniHint} numberOfLines={1}>
              {t("voiceCapture.progress", {
                minutes: Math.floor(state.progress.transcribedMinutes),
                total: state.progress.total,
              })}
            </Text>
          </Pressable>
          <Pressable testID="capture-mini-stop" onPress={stopRecording} accessibilityLabel={t("voiceCapture.stop")}>
            <Text style={styles.stop}>{t("voiceCapture.stop")}</Text>
          </Pressable>
        </View>
      ) : null}

      {errorKey && !modalOpen ? (
        <View style={[styles.row, styles.errorRow]}>
          <Text style={styles.error} numberOfLines={2}>
            {t(errorKey)}
          </Text>
        </View>
      ) : null}

      {noticeKey && !modalOpen ? (
        <View style={styles.row}>
          <Text style={styles.progress} numberOfLines={2}>
            {t(noticeKey)}
          </Text>
        </View>
      ) : null}

      <Modal visible={modalOpen} animationType="slide" presentationStyle="fullScreen" onRequestClose={closeSheet}>
        <View style={[styles.safe, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={styles.topBar}>
            <Text style={styles.topTitle} numberOfLines={1}>
              {headerTitle}
            </Text>
            {phase !== "stopping" ? (
              <Pressable testID="capture-close" onPress={closeSheet} accessibilityLabel={t("voiceCapture.close")}>
                <Text style={styles.topAction}>
                  {phase === "recording" || phase === "paused" ? t("voiceCapture.minimize") : t("voiceCapture.close")}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {phase === "idle" ? (
            <View style={styles.idleBody}>
              <View style={styles.micOrb}>
                <Text style={styles.micGlyph}>🎙</Text>
              </View>
              <Text style={styles.idleTitle}>{t("voiceCapture.title")}</Text>
              <Text style={styles.idleHint}>{t("voiceCapture.hint")}</Text>
              <View style={styles.featureList}>
                <Text style={styles.featureItem}>• {t("voiceCapture.backgroundHint")}</Text>
                <Text style={styles.featureItem}>• {t("voiceCapture.livePreview")}</Text>
                <Text style={styles.featureItem}>• {t("voiceCapture.minutesTitle")}</Text>
              </View>
              {errorKey ? (
                <View style={[styles.banner, styles.bannerError]}>
                  <Text style={styles.error}>{t(errorKey)}</Text>
                </View>
              ) : null}
              <Pressable testID="capture-start" style={styles.primaryBtn} onPress={() => void startRecording()}>
                <Text style={styles.primaryBtnText}>{t("voiceCapture.entry")}</Text>
              </Pressable>
            </View>
          ) : null}

          {phase === "recording" || phase === "paused" ? (
            <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
              <View style={styles.recHead}>
                <Text style={styles.recDot}>{phase === "paused" ? "⏸" : "●"}</Text>
                <Text testID="capture-timer" style={styles.timer}>
                  {formatElapsed(elapsedShown)}
                </Text>
                <Text style={styles.recHint}>
                  {phase === "paused" ? t("voiceCapture.pausedTitle") : t("voiceCapture.backgroundHint")}
                </Text>
                <Text style={styles.recMeta}>
                  {t("voiceCapture.progress", {
                    minutes: Math.floor(state.progress.transcribedMinutes),
                    total: state.progress.total,
                  })}
                </Text>
              </View>

              {errorKey ? (
                <View style={[styles.banner, styles.bannerError]}>
                  <Text style={styles.error}>{t(errorKey)}</Text>
                </View>
              ) : null}
              {noticeKey ? (
                <View style={styles.banner}>
                  <Text style={styles.bannerText}>{t(noticeKey)}</Text>
                </View>
              ) : null}

              <View style={styles.recActions}>
                {phase === "paused" ? (
                  <Pressable testID="capture-pause" style={[styles.pillBtn, styles.pillPrimary]} onPress={resumeRecording}>
                    <Text style={styles.pillPrimaryText}>{t("voiceCapture.resume")}</Text>
                  </Pressable>
                ) : (
                  <Pressable testID="capture-pause" style={styles.pillBtn} onPress={pauseRecording}>
                    <Text style={styles.pillText}>{t("voiceCapture.pause")}</Text>
                  </Pressable>
                )}
                {pending > 0 ? (
                  <Pressable testID="capture-retry" style={styles.pillBtn} onPress={() => void uploader.retryPending()}>
                    <Text style={styles.retry}>{t("voiceCapture.pendingRetry", { n: pending })}</Text>
                  </Pressable>
                ) : null}
                <Pressable testID="capture-stop" style={[styles.pillBtn, styles.pillDanger]} onPress={stopRecording}>
                  <Text style={styles.pillDangerText}>{t("voiceCapture.stop")}</Text>
                </Pressable>
              </View>

              <View style={styles.liveCard}>
                <View style={styles.cardHead}>
                  <SectionTitle>{t("voiceCapture.livePreview")}</SectionTitle>
                  {transcribing ? <Text style={styles.meta}>{t("voiceCapture.transcribing")}</Text> : null}
                </View>
                <ScrollView
                  ref={liveScrollRef}
                  style={styles.flex}
                  contentContainerStyle={styles.liveContent}
                  onContentSizeChange={() => liveScrollRef.current?.scrollToEnd({ animated: true })}
                >
                  {state.liveSegments.length ? (
                    state.liveSegments.map((seg, i) => (
                      <View key={seg.seq ?? i} style={styles.liveRow}>
                        <Text style={styles.liveTime}>{formatOffset(seg.startMs)}</Text>
                        <Text style={styles.liveText}>{seg.text}</Text>
                      </View>
                    ))
                  ) : (
                    <Text style={styles.placeholder}>{t("voiceCapture.liveEmpty")}</Text>
                  )}
                </ScrollView>
              </View>
            </KeyboardAvoidingView>
          ) : null}

          {phase === "stopping" ? (
            <View style={styles.busyBody}>
              <ActivityIndicator color={palette.primary} size="large" />
              <Text style={styles.busyText}>{minutesBusy ? t("voiceCapture.organizing") : t("voiceCapture.minutesTitle")}</Text>
              {state.text ? (
                <ScrollView style={styles.busyScroll}>
                  <Text style={styles.resultText}>{state.text}</Text>
                </ScrollView>
              ) : null}
            </View>
          ) : null}

          {phase === "result" ? (
            <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
              <ScrollView style={styles.flex} contentContainerStyle={styles.resultContent} keyboardShouldPersistTaps="handled">
                {noticeKey ? (
                  <View style={styles.banner}>
                    <Text style={styles.bannerText}>{t(noticeKey)}</Text>
                  </View>
                ) : null}
                {errorKey ? (
                  <View style={[styles.banner, styles.bannerError]}>
                    <Text style={styles.error}>{t(errorKey)}</Text>
                  </View>
                ) : null}

                {minutesErrorKey ? (
                  <View style={[styles.banner, styles.bannerError]}>
                    <Text style={styles.error}>{t(minutesErrorKey)}</Text>
                    <Pressable testID="capture-retry-minutes" style={styles.inlineBtn} onPress={() => void runMinutes(true)}>
                      <Text style={styles.primaryLink}>{t("voiceCapture.retryMinutes")}</Text>
                    </Pressable>
                  </View>
                ) : null}

                {minutes ? (
                  <View style={styles.card}>
                    <View style={styles.cardHead}>
                      <SectionTitle>{t("voiceCapture.minutesTitle")}</SectionTitle>
                      <View style={styles.cardActions}>
                        <Pressable testID="capture-minutes-edit" onPress={() => setEditingMinutes((v) => !v)}>
                          <Text style={styles.primaryLink}>
                            {editingMinutes ? t("voiceCapture.editDone") : edited ? t("voiceCapture.edit") : t("voiceCapture.editing")}
                          </Text>
                        </Pressable>
                        <Pressable
                          testID="capture-minutes-regenerate"
                          disabled={editingMinutes}
                          onPress={() => void runMinutes(true)}
                        >
                          <Text style={[styles.primaryLink, editingMinutes && styles.disabled]}>{t("voiceCapture.regenerate")}</Text>
                        </Pressable>
                      </View>
                    </View>

                    {editingMinutes ? (
                      <TextInput
                        testID="capture-minutes-editor"
                        style={styles.editor}
                        multiline
                        value={minutesDraft}
                        onChangeText={setMinutesDraft}
                        textAlignVertical="top"
                      />
                    ) : edited ? (
                      <Text style={styles.editedMarkdown}>{minutesDraft}</Text>
                    ) : (
                      <>
                        <Text style={styles.minutesTitleText}>{minutes.title}</Text>
                        {minutes.overview ? (
                          <View style={styles.sectionBlock}>
                            <Text style={styles.sectionSub}>{t("voiceCapture.overview")}</Text>
                            <Text style={styles.bodyText}>{minutes.overview}</Text>
                          </View>
                        ) : null}
                        {minutes.keyPoints?.length ? (
                          <View style={styles.sectionBlock}>
                            <Text style={styles.sectionSub}>{t("voiceCapture.keyPoints")}</Text>
                            {minutes.keyPoints.map((p) => (
                              <Text key={p} style={styles.bullet}>
                                • {p}
                              </Text>
                            ))}
                          </View>
                        ) : null}
                        {minutes.decisions?.length ? (
                          <View style={styles.sectionBlock}>
                            <Text style={styles.sectionSub}>{t("voiceCapture.decisions")}</Text>
                            {minutes.decisions.map((p) => (
                              <Text key={p} style={styles.bullet}>
                                • {p}
                              </Text>
                            ))}
                          </View>
                        ) : null}
                        {minutes.actionItems?.length ? (
                          <View style={styles.sectionBlock}>
                            <Text style={styles.sectionSub}>{t("voiceCapture.actionItems")}</Text>
                            {minutes.actionItems.map((a) => {
                              const meta = [a.owner, a.due].filter(Boolean).join(" · ");
                              return (
                                <View key={`${a.task}-${a.owner}-${a.due}`} style={styles.todoRow}>
                                  <Text style={styles.todoBox}>☐</Text>
                                  <View style={styles.todoBody}>
                                    <Text style={styles.bodyText}>{a.task}</Text>
                                    {meta ? <Text style={styles.meta}>{meta}</Text> : null}
                                  </View>
                                </View>
                              );
                            })}
                          </View>
                        ) : null}
                        {minutes.followUps?.length ? (
                          <View style={styles.sectionBlock}>
                            <Text style={styles.sectionSub}>{t("voiceCapture.followUps")}</Text>
                            {minutes.followUps.map((p) => (
                              <Text key={p} style={styles.bullet}>
                                • {p}
                              </Text>
                            ))}
                          </View>
                        ) : null}
                      </>
                    )}
                  </View>
                ) : minutesErrorKey ? null : (
                  <View style={styles.card}>
                    <Text style={styles.placeholder}>{t("voiceCapture.empty")}</Text>
                  </View>
                )}

                <View style={styles.card}>
                  <Pressable testID="capture-transcript-toggle" style={styles.cardHead} onPress={() => setTranscriptOpen((v) => !v)}>
                    <SectionTitle>{t("voiceCapture.transcriptTitle")}</SectionTitle>
                    <Text style={styles.meta}>
                      {t("voiceCapture.transcriptChars", { count: state.text.length })} ·{' '}
                      {transcriptOpen ? t("voiceCapture.hideTranscript") : t("voiceCapture.showTranscript")}
                    </Text>
                  </Pressable>
                  {transcriptOpen ? (
                    <ScrollView style={styles.transcriptScroll}>
                      <Text style={styles.resultText}>{state.text || t("voiceCapture.empty")}</Text>
                    </ScrollView>
                  ) : null}
                </View>

                {sentRoomId ? (
                  <View style={[styles.card, styles.bannerGood]}>
                    <Text style={styles.successTitle}>{t("voiceCapture.sentTitle")}</Text>
                    <Text style={styles.bodyText}>
                      {minutes
                        ? t("voiceCapture.sentBody", { title: sentRoomTitle })
                        : t("voiceCapture.sentTranscriptOnlyBody", { title: sentRoomTitle })}
                    </Text>
                    <View style={styles.actionRow}>
                      <Pressable
                        testID="capture-open-topic"
                        style={[styles.primaryBtn, styles.flex]}
                        onPress={() => {
                          setModalOpen(false);
                          router.push({ pathname: "/(tabs)/zhiyu/[roomId]", params: { roomId: sentRoomId } });
                        }}
                      >
                        <Text style={styles.primaryBtnText}>{t("voiceCapture.openTopic")}</Text>
                      </Pressable>
                      <Pressable style={[styles.secondaryBtn, styles.flex]} onPress={() => void startRecording()}>
                        <Text style={styles.secondaryBtnText}>{t("voiceCapture.recordAgain")}</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : pickerOpen ? (
                  <View style={styles.card}>
                    <View style={styles.cardHead}>
                      <SectionTitle>{t("voiceCapture.pickerTitle")}</SectionTitle>
                      <Pressable onPress={() => setPickerOpen(false)}>
                        <Text style={styles.primaryLink}>{t("voiceCapture.pickerClose")}</Text>
                      </Pressable>
                    </View>
                    <Text style={styles.helperText}>{t("voiceCapture.pickerHint")}</Text>

                    <View style={styles.newTopicRow}>
                      <TextInput
                        testID="capture-new-topic-title"
                        style={styles.input}
                        value={newTopicTitle}
                        onChangeText={setNewTopicTitle}
                        placeholder={t("voiceCapture.newTopicPlaceholder")}
                        placeholderTextColor={palette.muted}
                        editable={!creatingTopic}
                      />
                      <Pressable
                        testID="capture-new-topic-create"
                        style={[styles.smallBtn, (!newTopicTitle.trim() || creatingTopic) && styles.disabled]}
                        disabled={!newTopicTitle.trim() || creatingTopic}
                        onPress={() => void createAndSelectTopic()}
                      >
                        <Text style={styles.smallBtnText}>
                          {creatingTopic ? t("voiceCapture.newTopicCreating") : t("voiceCapture.newTopicCreate")}
                        </Text>
                      </Pressable>
                    </View>

                    <TextInput
                      style={[styles.input, styles.searchInput]}
                      value={topicQuery}
                      onChangeText={setTopicQuery}
                      placeholder={t("voiceCapture.searchTopics")}
                      placeholderTextColor={palette.muted}
                    />

                    {topicsErrorKey ? (
                      <View style={styles.inlineErrorRow}>
                        <Text style={styles.error}>{t(topicsErrorKey)}</Text>
                        <Pressable onPress={() => void loadTopics()}>
                          <Text style={styles.primaryLink}>{t("voiceCapture.topicsRetry")}</Text>
                        </Pressable>
                      </View>
                    ) : topics === null ? (
                      <View style={styles.inlineLoading}>
                        <ActivityIndicator color={palette.primary} />
                        <Text style={styles.meta}>{t("voiceCapture.topicsLoading")}</Text>
                      </View>
                    ) : filteredTopics.length === 0 ? (
                      <Text style={styles.placeholder}>
                        {topics.length === 0 ? t("voiceCapture.topicsEmpty") : t("voiceCapture.topicsNoMatch")}
                      </Text>
                    ) : (
                      <View style={styles.topicList}>
                        {filteredTopics.slice(0, 50).map((tp) => {
                          const selected = selectedRoomId === tp.id;
                          const count = tp.stats?.messages;
                          return (
                            <Pressable
                              key={tp.id}
                              testID={`capture-topic-${tp.id}`}
                              style={[styles.topicRow, selected && styles.topicRowSelected]}
                              onPress={() => {
                                setSelectedRoomId(tp.id);
                                setSelectedRoomTitle(tp.title || t("zhiyu.untitled"));
                                setSendErrorKey("");
                              }}
                            >
                              <View style={styles.flex}>
                                <Text style={[styles.topicTitle, selected && styles.topicTitleSelected]} numberOfLines={1}>
                                  {tp.title || t("zhiyu.untitled")}
                                </Text>
                                <Text style={styles.meta} numberOfLines={1}>
                                  {typeof count === "number" ? t("voiceCapture.topicMessages", { count }) : tp.topicStatus || ""}
                                  {tp.stats?.lastMessage?.preview ? ` · ${tp.stats.lastMessage.preview}` : ""}
                                </Text>
                              </View>
                              <Text style={styles.topicCheck}>{selected ? "✓" : ""}</Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}

                    {sendErrorKey ? <Text style={styles.error}>{t(sendErrorKey)}</Text> : null}
                    <Pressable
                      testID="capture-send-topic"
                      style={[styles.primaryBtn, (!selectedRoomId || sending) && styles.disabled]}
                      disabled={!selectedRoomId || sending}
                      onPress={() => void sendToTopic()}
                    >
                      <Text style={styles.primaryBtnText}>
                        {sending
                          ? t("voiceCapture.sending")
                          : selectedRoomId
                            ? t("voiceCapture.sendToNamed", { title: selectedRoomTitle })
                            : t("voiceCapture.selectTopicFirst")}
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={styles.card}>
                    <Pressable testID="capture-open-picker" style={styles.primaryBtn} onPress={() => void openPicker()}>
                      <Text style={styles.primaryBtnText}>
                        {minutes ? t("voiceCapture.sendToTopic") : t("voiceCapture.sendTranscriptOnly")}
                      </Text>
                    </Pressable>
                    <Pressable style={[styles.secondaryBtn, styles.recordAgainBtn]} onPress={() => void startRecording()}>
                      <Text style={styles.secondaryBtnText}>{t("voiceCapture.recordAgain")}</Text>
                    </Pressable>
                  </View>
                )}
              </ScrollView>
            </KeyboardAvoidingView>
          ) : null}
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  wrap: { marginBottom: 8 },
  flex: { flex: 1 },
  safe: { flex: 1, backgroundColor: palette.paper },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.line,
    backgroundColor: palette.card,
  },
  topTitle: { flex: 1, fontSize: 17, fontWeight: "700", color: palette.ink },
  topAction: { fontSize: 14, color: palette.primary },
  entry: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
    backgroundColor: palette.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
  },
  entryTitle: { fontSize: 14, color: palette.ink, fontWeight: "600" },
  entryHint: { flex: 1, fontSize: 12, color: palette.muted },
  miniBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
    backgroundColor: palette.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
  },
  miniMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6 },
  miniDot: { fontSize: 12, color: palette.danger },
  miniLabel: { fontSize: 13, fontWeight: "600", color: palette.ink },
  miniHint: { flex: 1, fontSize: 11, color: palette.muted },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
    backgroundColor: palette.codeBg,
    marginBottom: 8,
  },
  progress: { flex: 1, fontSize: 13, color: palette.ink },
  retry: { fontSize: 12, color: palette.primary },
  stop: { fontSize: 13, color: palette.danger, fontWeight: "600" },
  errorRow: { backgroundColor: palette.dangerSoftAlt },
  error: { flex: 1, fontSize: 13, lineHeight: 19, color: palette.danger },
  idleBody: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28 },
  micOrb: {
    width: 86,
    height: 86,
    borderRadius: 43,
    backgroundColor: palette.primarySoftAlt,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  micGlyph: { fontSize: 38 },
  idleTitle: { fontSize: 20, fontWeight: "700", color: palette.ink, marginBottom: 8 },
  idleHint: { fontSize: 14, color: palette.muted, textAlign: "center", lineHeight: 21 },
  featureList: { alignSelf: "stretch", marginTop: 22, marginBottom: 8, gap: 6 },
  featureItem: { fontSize: 13, color: palette.ink, lineHeight: 20 },
  primaryBtn: {
    backgroundColor: palette.primary,
    borderRadius: 14,
    paddingVertical: 13,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 12,
  },
  primaryBtnText: { color: palette.onPrimary, fontSize: 15, fontWeight: "600" },
  secondaryBtn: {
    backgroundColor: palette.card,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
  },
  secondaryBtnText: { color: palette.ink, fontSize: 14, fontWeight: "600" },
  recordAgainBtn: { marginTop: 10 },
  disabled: { opacity: 0.45 },
  banner: {
    marginHorizontal: 16,
    marginBottom: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: palette.codeBg,
  },
  bannerError: { backgroundColor: palette.dangerSoftAlt, marginHorizontal: 12, marginTop: 8 },
  bannerGood: { backgroundColor: palette.goodSoft, borderColor: palette.goodSoftEdge },
  bannerText: { fontSize: 12, color: palette.ink, lineHeight: 18 },
  inlineBtn: { marginTop: 8, alignSelf: "flex-start" },
  recHead: { alignItems: "center", paddingTop: 24, paddingBottom: 8 },
  recDot: { fontSize: 20, color: palette.danger, marginBottom: 4 },
  timer: { fontSize: 46, fontWeight: "300", color: palette.ink, fontVariant: ["tabular-nums"], letterSpacing: 1 },
  recHint: { fontSize: 12, color: palette.muted, marginTop: 4, textAlign: "center" },
  recMeta: { fontSize: 12, color: palette.ink, marginTop: 6 },
  recActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  pillBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
    backgroundColor: palette.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
  },
  pillPrimary: { backgroundColor: palette.primary, borderColor: palette.primary },
  pillPrimaryText: { color: palette.onPrimary, fontSize: 14, fontWeight: "600" },
  pillText: { color: palette.ink, fontSize: 14, fontWeight: "600" },
  pillDanger: { backgroundColor: palette.dangerSoftAlt, borderColor: palette.dangerEdge },
  pillDangerText: { color: palette.danger, fontSize: 14, fontWeight: "700" },
  liveCard: {
    flex: 1,
    marginHorizontal: 12,
    marginBottom: 10,
    borderRadius: 18,
    backgroundColor: palette.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 6,
  },
  cardHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  cardActions: { flexDirection: "row", alignItems: "center", gap: 16 },
  sectionLabel: { fontSize: 14, fontWeight: "700", color: palette.ink },
  meta: { fontSize: 12, color: palette.muted },
  liveContent: { paddingBottom: 14 },
  liveRow: { flexDirection: "row", gap: 10, marginBottom: 10 },
  liveTime: { width: 46, fontSize: 12, color: palette.muted, fontVariant: ["tabular-nums"], paddingTop: 2 },
  liveText: { flex: 1, fontSize: 15, lineHeight: 23, color: palette.ink },
  placeholder: { fontSize: 13, lineHeight: 20, color: palette.muted, paddingVertical: 14 },
  busyBody: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  busyText: { fontSize: 15, color: palette.ink, marginTop: 14, fontWeight: "600" },
  busyScroll: { alignSelf: "stretch", marginTop: 16, maxHeight: 320 },
  resultContent: { padding: 12, paddingBottom: 36, gap: 10 },
  card: {
    borderRadius: 16,
    backgroundColor: palette.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
    padding: 14,
  },
  editor: {
    minHeight: 190,
    fontSize: 14,
    lineHeight: 21,
    color: palette.ink,
    borderRadius: 12,
    backgroundColor: palette.codeBg,
    padding: 12,
  },
  editedMarkdown: { fontSize: 14, lineHeight: 22, color: palette.ink },
  minutesTitleText: { fontSize: 17, fontWeight: "700", color: palette.ink, marginBottom: 10 },
  sectionBlock: { marginBottom: 12 },
  sectionSub: { fontSize: 13, fontWeight: "700", color: palette.ink, marginBottom: 4 },
  bodyText: { fontSize: 14, lineHeight: 22, color: palette.ink },
  bullet: { fontSize: 14, lineHeight: 22, color: palette.ink, marginBottom: 2 },
  todoRow: { flexDirection: "row", gap: 8, marginBottom: 6 },
  todoBox: { fontSize: 16, lineHeight: 22, color: palette.muted },
  todoBody: { flex: 1 },
  helperText: { fontSize: 12, lineHeight: 18, color: palette.muted, marginBottom: 10 },
  transcriptScroll: { maxHeight: 260, marginTop: 6 },
  resultText: { fontSize: 13, lineHeight: 21, color: palette.ink },
  successTitle: { fontSize: 15, fontWeight: "700", color: palette.good, marginBottom: 4 },
  actionRow: { flexDirection: "row", gap: 10, marginTop: 10 },
  newTopicRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: {
    flex: 1,
    fontSize: 14,
    color: palette.ink,
    backgroundColor: palette.codeBg,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  searchInput: { marginTop: 10 },
  smallBtn: {
    backgroundColor: palette.primary,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  smallBtnText: { color: palette.onPrimary, fontSize: 13, fontWeight: "600" },
  inlineLoading: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 14 },
  inlineErrorRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingVertical: 10 },
  topicList: { marginTop: 8, marginBottom: 4 },
  topicRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.line,
    marginBottom: 8,
    backgroundColor: palette.card,
  },
  topicRowSelected: { borderColor: palette.primary, backgroundColor: palette.primarySoftFaint },
  topicTitle: { fontSize: 14, fontWeight: "600", color: palette.ink },
  topicTitleSelected: { color: palette.primary },
  topicCheck: { fontSize: 15, fontWeight: "700", color: palette.primary, width: 18, textAlign: "center" },
  primaryLink: { fontSize: 13, color: palette.primary, fontWeight: "600" },
});
