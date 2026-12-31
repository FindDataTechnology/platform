// 智语房间（openspec: add-zhiyu-mobile-clients 4.1 / 4.2 / 3.3 / 3.4 on the app）。
//
// 与小程序**同一个**状态机与**同一套**状态迁移（`@platform/core` 的
// ZhiyuRoomClient + PollDriver + zhiyu-mobile-model），差别只在适配器与渲染：
// 这里用 RN 的 fetch（platform.wireCore 已把 core 的 http 指到它）与 RN 组件。
// 如果这一页开始自己算游标或自己决定失败后草稿怎么办，就是三端开始分叉了。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { Markdown } from "@/components/Markdown";
import {
  applyIncoming,
  applyOlder,
  applySent,
  applySendFailed,
  beginLoadingOlder,
  canSend,
  composeTranscript,
  connectionNote,
  createPollingTransport,
  holdFor,
  http,
  initialScreen,
  isRenderableRow,
  PollDriver,
  presenceLine,
  setDraft,
  setRecording,
  syncFailures,
  transcriptIntoDraft,
  ZhiyuRoomClient,
  // Room attachments (zhiyu-room-attachments): same machine + card model as
  // web and the mini program; only the picker and transport are app-shaped.
  applyAttachmentEvent,
  attachmentCardModel,
  formatBytes,
  type AttachmentDraft,
  type RoomScreenState,
} from "@platform/core";
import { type Palette, usePalette, useThemedStyles } from "@/components/palette";
import { useExpoVoiceRecorder } from "@/lib/recorder-expo";
import { e2eAttachmentPath } from "@/lib/room-attachment-transport";
import { materializeE2eAttachment } from "@/lib/e2e-attachment-fixture";
import { getRoom, mintHandoff, sendMessage, uploadRoomAttachment, type ZhiyuMemberRow, type ZhiyuRoomSummary } from "@/lib/zhiyu-api";

const HANDOFFS = ["private_window", "invite", "subscription"] as const;

export default function ZhiyuRoomScreen() {
  const palette = usePalette();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { roomId = "" } = useLocalSearchParams<{ roomId?: string }>();
  const [screen, setScreen] = useState<RoomScreenState>(() => initialScreen(roomId));
  const [room, setRoom] = useState<ZhiyuRoomSummary | null>(null);
  const [members, setMembers] = useState<ZhiyuMemberRow[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [voicePhase, setVoicePhase] = useState("idle");
  const [drafts, setDrafts] = useState<AttachmentDraft[]>([]);

  const screenRef = useRef(screen);
  screenRef.current = screen;
  const draftRef = useRef("");
  draftRef.current = screen.draft;
  const driverRef = useRef<PollDriver | null>(null);

  const patch = useCallback((fn: (s: RoomScreenState) => RoomScreenState) => setScreen((prev) => fn(prev)), []);

  const loadRoom = useCallback(async () => {
    if (!roomId) return;
    try {
      const d = await getRoom(roomId);
      setRoom(d.room);
      setMembers(d.members ?? []);
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message || t("zhiyu.loadFailed"));
    }
  }, [roomId, t]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  useEffect(() => {
    if (!roomId) return;
    const transport = createPollingTransport({ roomId, request: (path, init) => http(path, init) });
    const client = new ZhiyuRoomClient({ transport, roomId, tailCount: 30, pageSize: 20 });
    const driver = new PollDriver({
      client,
      holdMs: holdFor(screenRef.current.transport),
      onState: (_state, meta) => patch((s) => syncFailures(s, meta.failures)),
    });
    driverRef.current = driver;
    const unsubscribe = client.subscribe((state) => {
      if (state.error) {
        patch((s) => syncFailures(s, driver.failureCount));
        return;
      }
      // applyIncoming carries hasOlder from the room client so the list
      // header ("load earlier") renders once an older page exists.
      patch((s) =>
        applyIncoming(s, { messages: state.messages as never, cursor: state.cursor, hasOlder: state.hasOlder }),
      );
    });
    void driver.start().catch(() => patch((s) => syncFailures(s, driver.failureCount)));
    return () => {
      unsubscribe();
      driver.stop();
      driverRef.current = null;
    };
  }, [roomId, patch]);

  useEffect(() => {
    driverRef.current?.setHold(holdFor(screen.transport));
  }, [screen.transport]);

  const loadEarlier = useCallback(async () => {
    if (screenRef.current.loadingOlder) return;
    patch(beginLoadingOlder);
    const before = screenRef.current.rows[0]?.seq;
    if (!before) {
      patch((s) => applyOlder(s, { messages: [] }));
      return;
    }
    try {
      const res = await http(`/api/zhiyu/rooms/${encodeURIComponent(roomId)}/messages?before=${before}&limit=20`);
      const body = await res.json().catch(() => null);
      patch((s) => applyOlder(s, { messages: (body?.messages ?? []) as never }));
    } catch {
      patch((s) => applyOlder(s, { messages: [] }));
    }
  }, [roomId, patch]);

  // Attach one file (zhiyu-room-attachments). expo-document-picker is already a
  // dependency; the state machine and card model are the shared ones.
  const pickFile = useCallback(async () => {
    // The Android chooser is a separate process's UI, which Maestro cannot
    // drive — so the CI build turns on the seam, which writes a fixture into
    // our own cache and returns it. Production never sets the env var and
    // takes the real picker.
    const fixture = e2eAttachmentPath();
    const asset = fixture
      ? materializeE2eAttachment(fixture)
      : await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false }).then((p) =>
          p.canceled || !p.assets?.[0] ? null : { uri: p.assets[0].uri, name: p.assets[0].name, size: p.assets[0].size ?? undefined, mimeType: p.assets[0].mimeType ?? undefined },
        );
    if (!asset) return;
    const key = `att-${Date.now()}`;
    const name = asset.name || t("zhiyu.attachmentFile");
    setDrafts((prev) => [...prev, { key, name, bytes: asset.size ?? 0, state: "uploading" }]);
    try {
      const out = await uploadRoomAttachment({ roomId, file: { uri: asset.uri, name, mimeType: asset.mimeType ?? undefined } });
      setDrafts((prev) => applyAttachmentEvent(prev, { kind: "uploaded", key, attachment: out.attachment }));
    } catch (err) {
      console.warn("[zhiyu-attachment] upload failed:", err);
      setDrafts((prev) => applyAttachmentEvent(prev, { kind: "failed", key, error: String((err as Error)?.message ?? err).slice(0, 120) }));
    }
  }, [roomId, t]);

  const send = useCallback(async () => {
    const current = screenRef.current;
    // A pending upload blocks the send (files and the sentence describing them
    // must land together).
    if (drafts.some((d) => d.state === "uploading")) return;
    if (!canSend(current) && drafts.length === 0) return;
    const text = current.draft.trim();
    const names = drafts.map((d) => d.name);
    const composed = [names.length ? t("zhiyu.attachment", { names: names.join(", ") }) : "", text].filter(Boolean).join(" ");
    patch((s) => ({ ...s, sending: true }));
    try {
      await sendMessage(roomId, composed);
      patch(applySent);
      setDrafts([]);
      Keyboard.dismiss();
    } catch (err) {
      // The text stays: losing a sentence to a blip is worse than a duplicate.
      patch((s) => applySendFailed(s, (err as Error).message || t("zhiyu.sendFailed")));
    }
  }, [roomId, patch, t, drafts]);

  const voice = useExpoVoiceRecorder({
    insert: (text) => {
      const next = composeTranscript(draftRef.current, text);
      if (next === null) return;
      // Transcription lands in the composer for editing; never auto-sent.
      patch((s) => transcriptIntoDraft(s, text));
    },
    tooLargeMessage: t("chat.voiceTooLarge"),
  });
  useEffect(() => voice.subscribe((phase) => setVoicePhase(phase === "requesting" ? "idle" : phase)), [voice]);
  useEffect(() => () => void voice.cancel(), [voice]);
  useEffect(() => {
    const recording = voicePhase === "recording";
    if (recording !== screenRef.current.recording) patch((s) => setRecording(s, recording));
  }, [voicePhase, patch]);

  const handoff = useCallback(
    async (purpose: string) => {
      try {
        const link = await mintHandoff(roomId, purpose);
        await Clipboard.setStringAsync(link.url);
        setNote(t("zhiyu.handoffCopied"));
      } catch (err) {
        setNote(t("zhiyu.handoffFailed", { message: (err as Error).message }));
      }
    },
    [roomId, t],
  );

  const rows = useMemo(() => screen.rows.filter(isRenderableRow), [screen.rows]);
  const listRef = useRef<FlatList<RoomScreenState["rows"][number]>>(null);
  // A room opens on its newest rows (the tail), not on the oldest row of the
  // window. Stay pinned to the bottom while the user is there; once they scroll
  // up to load earlier, prepended rows must not yank the viewport back down
  // (maintainVisibleContentPosition keeps row 31 anchored while 11..30 arrive).
  const stickToBottom = useRef(true);
  // Only a USER drag may unpin the list. Programmatic scrollToEnd calls also
  // emit onScroll, and during initial render they fire while contentSize is
  // still growing — recomputing stickToBottom from those events reads the old
  // offset against the new height as "scrolled away", so the list stopped
  // halfway (run 51872178480: opened on 第 43–51 条 instead of 第 31–60 条).
  const dragging = useRef(false);
  const syncStickToBottom = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    stickToBottom.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 80;
  };
  const pinToTail = useCallback(() => {
    if (stickToBottom.current && !dragging.current) listRef.current?.scrollToEnd({ animated: false });
  }, []);
  // The first scrollToEnd is easy to lose: FlatList may not be laid out yet
  // when onContentSizeChange fires (a single early size event with
  // initialNumToRender=30), and no later content event retries. Re-pin over
  // the first second so initial rendering settles on the newest rows; user
  // drags stop the retries immediately.
  const initialPinDone = useRef(false);
  useEffect(() => {
    if (!rows.length || initialPinDone.current) return;
    initialPinDone.current = true;
    const timers = [0, 80, 200, 500, 900, 1400].map((ms) => setTimeout(pinToTail, ms));
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [rows.length, pinToTail]);
  const connNote = connectionNote(screen.transport);
  const presence = useMemo(
    () => presenceLine(members.map((m) => ({ id: m.id, display: m.display, kind: m.kind, presence: m.presence }))),
    [members],
  );

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: palette.paper, paddingTop: insets.top }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Text style={styles.title}>{room?.title || t("zhiyu.untitled")}</Text>
      {connNote ? <Text testID="app-zy-conn-note" style={styles.note}>{t("zhiyu.shortPoll")}</Text> : null}
      {note ? <Text testID="app-zy-handoff-note" style={styles.info}>{note}</Text> : null}
      {loadError ? <Text testID="app-zy-load-error" style={styles.error}>{loadError}</Text> : null}

      <FlatList
        ref={listRef}
        testID="app-zy-stream"
        data={rows}
        keyExtractor={(r) => String(r.seq)}
        contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 8 }}
        maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
        // The tail window is 30 rows; render it in one batch so the first
        // scrollToEnd has the full contentSize instead of chasing a growing
        // virtualized window.
        initialNumToRender={30}
        maxToRenderPerBatch={30}
        scrollEventThrottle={16}
        onScrollBeginDrag={() => {
          dragging.current = true;
        }}
        onScroll={(e) => {
          if (dragging.current) syncStickToBottom(e);
        }}
        onScrollEndDrag={(e) => {
          dragging.current = false;
          syncStickToBottom(e);
        }}
        onMomentumScrollEnd={(e) => {
          dragging.current = false;
          syncStickToBottom(e);
        }}
        onLayout={pinToTail}
        onContentSizeChange={pinToTail}
        ListHeaderComponent={
          screen.hasOlder ? (
            <Pressable testID="app-zy-load-earlier" onPress={() => void loadEarlier()}>
              <Text style={{ textAlign: "center", color: palette.muted, paddingVertical: 8 }}>
                {screen.loadingOlder ? t("zhiyu.loading") : t("zhiyu.loadEarlier")}
              </Text>
            </Pressable>
          ) : null
        }
        renderItem={({ item }) => (
          <View
            testID={`app-zy-msg-${item.seq}`}
            style={{ marginBottom: 10, alignItems: item.kind === "agent" ? "flex-start" : "flex-end" }}
          >
            {item.kind === "agent" ? (
              <View testID={`app-zy-msg-md-${item.seq}`} style={styles.agentBubble}>
                <Markdown text={item.content} />
              </View>
            ) : (
              <Text style={[styles.bubble, { backgroundColor: palette.bubbleSoft }]}>{item.content}</Text>
            )}
          </View>
        )}
      />

      {/* Read-only presence: the app shows who is here, it does not manage seats. */}
      <Text testID="app-zy-presence" style={{ paddingHorizontal: 16, paddingVertical: 4, fontSize: 12, color: palette.muted }}>
        {presence}
      </Text>

      {drafts.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 16, paddingBottom: 8 }}>
          {drafts.map((d) => {
            const card = attachmentCardModel(d);
            return (
              <Text
                key={d.key}
                testID={`app-zy-attachment-${d.state}`}
                onPress={() => setDrafts((prev) => applyAttachmentEvent(prev, { kind: "removed", key: d.key }))}
                style={{
                  fontSize: 12,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: palette.line,
                  color: card.tone === "error" ? palette.danger : card.tone === "warn" ? palette.warnStrong : palette.ink,
                }}
              >
                {d.name} · {formatBytes(d.bytes)}
                {d.state === "failed" && d.error ? ` · ${d.error}` : ""} ×
              </Text>
            );
          })}
        </View>
      )}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
        <Pressable testID="app-zy-attach" onPress={() => void pickFile()} style={styles.talk}>
          <Text style={{ color: palette.ink, fontSize: 14 }}>＋</Text>
        </Pressable>
        <TextInput
          testID="app-zy-composer"
          value={screen.draft}
          onChangeText={(v) => patch((s) => setDraft(s, v))}
          placeholder={t("zhiyu.placeholder")}
          placeholderTextColor={palette.muted}
          style={styles.input}
          multiline
        />
        <Pressable
          testID="app-zy-talk"
          onPressIn={() => void voice.start()}
          onPressOut={() => void voice.stop()}
          style={[styles.talk, screen.recording && { backgroundColor: palette.danger }]}
        >
          <Text style={{ color: screen.recording ? "#fff" : palette.ink, fontSize: 12 }}>
            {screen.recording ? t("zhiyu.talkRelease") : t("zhiyu.talk")}
          </Text>
        </Pressable>
        <Pressable
          testID="app-zy-send"
          onPress={() => void send()}
          style={[styles.send, { backgroundColor: canSend(screen) ? palette.primary : palette.line }]}
        >
          <Text style={{ color: canSend(screen) ? "#fff" : palette.muted, fontSize: 12 }}>
            {screen.sending ? t("zhiyu.sending") : t("zhiyu.send")}
          </Text>
        </Pressable>
      </View>

      <View style={{ flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingBottom: 12 }}>
        {HANDOFFS.map((purpose) => (
          <Text
            key={purpose}
            testID={`app-zy-handoff-${purpose}`}
            onPress={() => void handoff(purpose)}
            style={{ fontSize: 12, color: palette.primary }}
          >
            {t(`zhiyu.handoff.${purpose}`)}
          </Text>
        ))}
      </View>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  title: { fontSize: 18, fontWeight: "600", color: palette.ink, paddingHorizontal: 16, paddingVertical: 12 },
  note: { paddingHorizontal: 16, paddingVertical: 6, fontSize: 12, color: palette.warnInk },
  info: { paddingHorizontal: 16, paddingVertical: 6, fontSize: 12, color: palette.primary },
  error: { paddingHorizontal: 16, paddingVertical: 6, fontSize: 12, color: palette.danger },
  bubble: { maxWidth: "80%", paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, fontSize: 15, color: palette.ink },
  agentBubble: { maxWidth: "86%", paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, backgroundColor: palette.codeBg },
  input: {
    flex: 1,
    minWidth: 0,
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: palette.ink,
    backgroundColor: palette.card,
  },
  talk: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, backgroundColor: palette.codeBg },
  send: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
});
