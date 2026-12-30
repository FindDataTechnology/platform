// Default surface: chat mode (openspec: split-mobile-chat-and-work-modes 1.3).
// Single-turn straight to the Wanxing gateway with the device's sk- key — no
// instance, no pairing, no WS. The pure contract (key validation, honest
// degradation, request shape) lives in lib/chat-mode.ts; this file renders it.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { ModeSwitch } from "@/components/ModeSwitch";
import { type Palette, usePalette, useThemedStyles } from "@/components/palette";
import {
  chatFailMessageKey,
  type ChatFailureReason,
  type ChatKeyStatus,
} from "@/lib/chat-mode";
import { chatClient } from "@/lib/direct-llm";
import { probe, readChatCache, writeChatCache } from "@/lib/offline";
import { useAppStore } from "@/store/app-store";
import {
  beginSend,
  cacheAgeLabel,
  mergeTranscript,
  offlineBannerText,
  resolveSend,
  type ChatLine,
  type ConnectivityState,
} from "@platform/core";

type Message = ChatLine;

interface Notice {
  key: string;
  status?: number;
}

export default function ChatModeScreen() {
  const palette = usePalette();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [keyStatus, setKeyStatus] = useState<ChatKeyStatus>("missing");
  const [keyDraft, setKeyDraft] = useState("");
  const [keyPanelOpen, setKeyPanelOpen] = useState(false);
  const seq = useRef(0);
  const listRef = useRef<FlatList<Message>>(null);
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const [link, setLink] = useState<ConnectivityState | null>(null);
  const baseUrl = useAppStore((s) => s.baseUrl);

  useEffect(() => {
    let alive = true;
    void chatClient.keyStatus().then((status) => {
      if (!alive) return;
      setKeyStatus(status);
      // No usable key: open the configuration panel instead of a dead
      // composer that would silently do nothing.
      if (status !== "ready") setKeyPanelOpen(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (messages.length) listRef.current?.scrollToEnd({ animated: true });
  }, [messages.length]);

  // A backgrounded or killed app must not lose the conversation: restore what
  // the last session cached, without doubling lines the live state already has.
  useEffect(() => {
    let alive = true;
    void readChatCache().then((cached) => {
      if (!alive || !cached || cached.lines.length === 0) return;
      setMessages((prev) => {
        if (prev.length > 0) return prev;
        setRestoredAt(cached.savedAt);
        return mergeTranscript(prev, cached.lines);
      });
    });
    return () => {
      alive = false;
    };
  }, []);

  // A dead link must be named: with the transport down we say "offline" and
  // how old the cached lines are, instead of letting the screen look normal.
  useEffect(() => {
    let alive = true;
    void probe(baseUrl).then((state) => {
      if (alive) setLink(state);
    });
    return () => {
      alive = false;
    };
  }, [baseUrl]);

  // Persist on every change; the timestamp is what the restore hint shows.
  useEffect(() => {
    if (messages.length === 0) return;
    void writeChatCache(messages, Date.now());
  }, [messages]);

  const explain = useCallback((reason: ChatFailureReason, status?: number) => {
    setNotice({ key: chatFailMessageKey(reason), status });
  }, []);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || busy) return;
    if (keyStatus !== "ready") {
      // Honest preflight: guide configuration (or name the wgk-/domain
      // mistake) — never a blank reply, never a fake assistant bubble.
      explain(keyStatus === "wrong-domain" ? "bad-key" : "no-key");
      setKeyPanelOpen(true);
      return;
    }
    const lineId = `u-${++seq.current}`;
    setRestoredAt(null);
    setMessages((prev) => beginSend(prev, { id: lineId, text, at: Date.now() }));
    setDraft("");
    setBusy(true);
    const result = await chatClient.send(text);
    setBusy(false);
    if (result.ok) {
      setMessages((prev) =>
        resolveSend(prev, { id: lineId, ok: true, replyText: result.text, at: Date.now() }),
      );
      setNotice(null);
      return;
    }
    // A prompt that never landed stays visible as failed, with a retry — it
    // must never look delivered, and no assistant bubble is invented.
    setMessages((prev) =>
      resolveSend(prev, { id: lineId, ok: false, at: Date.now(), failureKey: result.reason }),
    );
    explain(result.reason, result.status);
    if (result.reason === "no-key" || result.reason === "bad-key") setKeyPanelOpen(true);
  }, [draft, busy, keyStatus, explain]);

  const resend = useCallback(
    async (line: Message) => {
      if (busy) return;
      setRestoredAt(null);
      setMessages((prev) => beginSend(prev, { id: line.id, text: line.text, at: Date.now() }));
      setBusy(true);
      const result = await chatClient.send(line.text);
      setBusy(false);
      if (result.ok) {
        setMessages((prev) =>
          resolveSend(prev, { id: line.id, ok: true, replyText: result.text, at: Date.now() }),
        );
        setNotice(null);
        return;
      }
      setMessages((prev) =>
        resolveSend(prev, { id: line.id, ok: false, at: Date.now(), failureKey: result.reason }),
      );
      explain(result.reason, result.status);
    },
    [busy, explain],
  );

  const saveKey = useCallback(async () => {
    try {
      await chatClient.saveKey(keyDraft);
      setKeyStatus(await chatClient.keyStatus());
      setKeyDraft("");
      setKeyPanelOpen(false);
      setNotice({ key: "chatmode.keySaved" });
    } catch {
      // The pure module refuses non-sk- keys before storage; the UI only
      // names the domain rule (it never echoes the rejected value back).
      setNotice({ key: "chatmode.badKey" });
    }
  }, [keyDraft]);

  const confirmClearKey = useCallback(() => {
    Alert.alert(t("chatmode.keyClear"), t("chatmode.keyClearHint"), [
      { text: t("chatmode.cancel"), style: "cancel" },
      {
        text: t("chatmode.keyClear"),
        style: "destructive",
        onPress: () => {
          void chatClient.clearKey().then(async () => {
            setKeyStatus(await chatClient.keyStatus());
            setNotice(null);
            setKeyPanelOpen(true);
          });
        },
      },
    ]);
  }, [t]);

  const confirmClearChat = useCallback(() => {
    Alert.alert(t("chatmode.clearConfirm"), undefined, [
      { text: t("chatmode.cancel"), style: "cancel" },
      {
        text: t("chatmode.clear"),
        style: "destructive",
        onPress: () => {
          setMessages([]);
          setRestoredAt(null);
          setNotice(null);
        },
      },
    ]);
  }, [t]);

  return (
    <View style={[styles.page, { paddingTop: insets.top }]}>
      <View style={styles.topbar}>
        <Text style={styles.title}>{t("chatmode.title")}</Text>
        {messages.length > 0 && (
          <Pressable testID="chat-mode-clear" style={styles.topButton} onPress={confirmClearChat}>
            <Text style={styles.topButtonText}>{t("chatmode.clear")}</Text>
          </Pressable>
        )}
        <Pressable
          testID="chat-key-entry"
          style={styles.topButton}
          onPress={() => setKeyPanelOpen((open) => !open)}
          accessibilityLabel={t("chatmode.keyButton")}
        >
          <Text style={styles.topGlyph}>🔑</Text>
        </Pressable>
        <Pressable testID="settings-entry" style={styles.topButton} onPress={() => router.push("/settings")}>
          <Text style={styles.topGlyph}>⚙</Text>
        </Pressable>
      </View>

      <ModeSwitch />

      <View style={styles.subtitleRow}>
        <Text style={styles.subtitle}>{t("chatmode.subtitle")}</Text>
      </View>

      {notice && (
        <Pressable
          testID="chat-mode-notice"
          style={styles.notice}
          onPress={() => setNotice(null)}
          accessibilityRole="button"
        >
          <Text style={styles.noticeText}>{t(notice.key, { status: notice.status ?? 0 })}</Text>
        </Pressable>
      )}

      {(keyPanelOpen || keyStatus !== "ready") && (
        <View style={styles.keyCard} testID="chat-key-panel">
          <Text style={styles.keyTitle}>{t("chatmode.keyTitle")}</Text>
          <Text style={styles.keyMeta}>
            {keyStatus === "ready"
              ? t("chatmode.keyReady")
              : keyStatus === "wrong-domain"
                ? t("chatmode.badKey")
                : t("chatmode.noKey")}
          </Text>
          {keyStatus !== "ready" && (
            <>
              <TextInput
                testID="chat-key-input"
                style={styles.keyInput}
                value={keyDraft}
                onChangeText={setKeyDraft}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={t("chatmode.keyPlaceholder")}
                placeholderTextColor={palette.muted}
              />
              <Pressable
                testID="chat-key-save"
                style={[styles.primaryButton, !keyDraft.trim() && styles.disabled]}
                disabled={!keyDraft.trim()}
                onPress={() => void saveKey()}
              >
                <Text style={styles.primaryText}>{t("chatmode.keySave")}</Text>
              </Pressable>
            </>
          )}
          {keyStatus === "ready" && (
            <Pressable testID="chat-key-clear" style={styles.clearKeyButton} onPress={confirmClearKey}>
              <Text style={styles.dangerText}>{t("chatmode.keyClear")}</Text>
            </Pressable>
          )}
          <Text style={styles.keyHint}>{t("chatmode.keyHint")}</Text>
          {keyStatus === "ready" && <Text style={styles.keyHint}>{t("chatmode.keyClearHint")}</Text>}
          <Pressable onPress={() => setKeyPanelOpen(false)} style={styles.closeButton}>
            <Text style={styles.closeText}>{t("chatmode.close")}</Text>
          </Pressable>
        </View>
      )}

      {link === "offline" && (
        <View testID="chat-offline" style={styles.offline}>
          <Text style={styles.offlineText}>
            {offlineBannerText("offline", restoredAt, Date.now())}
          </Text>
        </View>
      )}

      {restoredAt !== null && (
        <Text testID="chat-restored" style={styles.restored}>
          {t("chatmode.restored", { age: cacheAgeLabel(restoredAt, Date.now()) })}
        </Text>
      )}

      {messages.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>{t("chatmode.title")}</Text>
          <Text style={styles.emptyBody}>{t("chatmode.subtitle")}</Text>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          style={styles.list}
          data={messages}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={styles.transcript}
          renderItem={({ item }) => (
            <View style={[styles.bubble, item.role === "user" ? styles.userBubble : styles.assistantBubble]}>
              <Text style={styles.bubbleRole}>
                {item.role === "user" ? t("mode.chat") : t("chatmode.title")}
              </Text>
              <Text style={styles.bubbleText}>{item.text}</Text>
              {item.state === "pending" && <Text style={styles.bubbleState}>{t("chatmode.sending")}</Text>}
              {item.state === "failed" && (
                <Pressable
                  testID="chat-retry"
                  style={styles.retry}
                  onPress={() => void resend(item)}
                  accessibilityRole="button"
                >
                  <Text style={styles.retryText}>{t("chatmode.retry")}</Text>
                </Pressable>
              )}
            </View>
          )}
        />
      )}

      <View style={[styles.composer, { marginBottom: insets.bottom }]}>
        {busy && <Text style={styles.thinking}>{t("chatmode.thinking")}</Text>}
        <View style={styles.composerRow}>
          <TextInput
            testID="chat-mode-composer"
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            multiline
            placeholder={t("chatmode.placeholder")}
            placeholderTextColor={palette.muted}
            editable={!busy}
          />
          <Pressable
            testID="chat-mode-send"
            style={[styles.sendButton, (!draft.trim() || busy) && styles.disabled]}
            disabled={!draft.trim() || busy}
            onPress={() => void send()}
            accessibilityLabel={t("chatmode.send")}
          >
            <Text style={styles.sendGlyph}>↑</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.paper },
  topbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: palette.card,
  },
  title: { flex: 1, fontSize: 20, fontWeight: "700", color: palette.ink },
  topButton: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 9, borderWidth: 1, borderColor: palette.line },
  topButtonText: { fontSize: 12.5, color: palette.ink },
  topGlyph: { fontSize: 15, color: palette.ink },
  subtitleRow: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 2 },
  subtitle: { fontSize: 12, color: palette.muted, lineHeight: 17 },
  notice: {
    marginHorizontal: 14,
    marginTop: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: palette.danger + "14",
    borderWidth: 1,
    borderColor: palette.danger + "44",
  },
  noticeText: { fontSize: 12.5, color: palette.ink, lineHeight: 18 },
  keyCard: {
    margin: 14,
    padding: 14,
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.card,
  },
  keyTitle: { fontSize: 14, fontWeight: "700", color: palette.ink },
  keyMeta: { fontSize: 12.5, color: palette.muted, lineHeight: 18 },
  keyInput: {
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 10,
    backgroundColor: palette.paper,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: palette.ink,
  },
  keyHint: { fontSize: 11.5, color: palette.muted, lineHeight: 17 },
  primaryButton: { backgroundColor: palette.primary, borderRadius: 10, paddingVertical: 11, alignItems: "center" },
  primaryText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  clearKeyButton: { paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: palette.danger + "66", alignItems: "center" },
  dangerText: { color: palette.danger, fontSize: 13, fontWeight: "600" },
  closeButton: { alignSelf: "flex-end", paddingVertical: 2, paddingHorizontal: 4 },
  closeText: { fontSize: 12, color: palette.muted },
  disabled: { opacity: 0.4 },
  empty: { flex: 1, padding: 24, justifyContent: "center", gap: 8 },
  list: { flex: 1 },
  emptyTitle: { fontSize: 24, fontWeight: "700", color: palette.ink, textAlign: "center" },
  emptyBody: { fontSize: 13.5, color: palette.muted, lineHeight: 20, textAlign: "center" },
  transcript: { paddingHorizontal: 14, paddingVertical: 10, gap: 8 },
  bubble: { borderRadius: 12, padding: 11, gap: 3, maxWidth: "92%" },
  userBubble: { alignSelf: "flex-end", backgroundColor: palette.primary + "16", borderWidth: 1, borderColor: palette.primary + "33" },
  assistantBubble: { alignSelf: "flex-start", backgroundColor: palette.card, borderWidth: 1, borderColor: palette.line },
  bubbleRole: { fontSize: 10.5, fontWeight: "700", color: palette.muted, letterSpacing: 0.4 },
  bubbleText: { fontSize: 14.5, color: palette.ink, lineHeight: 21 },
  thinking: { paddingHorizontal: 12, paddingTop: 6, fontSize: 11.5, color: palette.muted },
  composer: { borderTopWidth: 1, borderTopColor: palette.line, backgroundColor: palette.card, padding: 10, gap: 4 },
  composerRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: {
    flex: 1,
    minHeight: 42,
    maxHeight: 130,
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 12,
    backgroundColor: palette.paper,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 15,
    color: palette.ink,
  },
  sendButton: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: palette.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  sendGlyph: { color: "#fff", fontSize: 18, fontWeight: "700" },
  restored: { paddingHorizontal: 16, paddingVertical: 6, fontSize: 12, color: palette.muted },
  offline: { marginHorizontal: 14, marginBottom: 6, padding: 10, borderRadius: 10, backgroundColor: palette.card },
  offlineText: { fontSize: 12, lineHeight: 18, color: palette.muted },
  bubbleState: { marginTop: 4, fontSize: 11, color: palette.muted },
  retry: {
    marginTop: 6,
    minHeight: 44,
    minWidth: 88,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: palette.muted,
  },
  retryText: { fontSize: 13, fontWeight: "600", color: palette.ink },
});
