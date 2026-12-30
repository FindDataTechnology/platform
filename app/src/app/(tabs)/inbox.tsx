// 待办 tab (openspec: owner-inbox). The native client's face of the same
// aggregation the web surface and the mini program read: one endpoint, one set
// of actions, one set of approve-consequence strings (server-derived).
//
// Rendering differences are allowed; semantics are not. RN has no good diff
// widget, so evidence falls back to readable text — the spec says a client that
// cannot style evidence must still SHOW it, and must not drop an action just
// because it could not render a preview.
//
// An instance that does not advertise the capability renders the honest absent
// state ("this instance has no inbox yet"), never an empty queue.

import { useCallback, useEffect, useState } from "react";
import { View, Text, FlatList, Pressable, StyleSheet, RefreshControl, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import {
  cacheAgeLabel,
  classifyInboxFailure,
  enqueueOutbox,
  fetchInbox,
  inboxActionBody,
  inboxIsReadonly,
  itemsInBucket,
  outboxPending,
  replayOutbox,
  resolveInboxChoice,
  runAction,
  type ConnectivityState,
  type InboxAction,
  type InboxItem,
  type InboxPayload,
  type OutboxAction,
} from "@platform/core";
import { type Palette, useThemedStyles } from "@/components/palette";
import { inboxWaitingFrom, isInboxAbsent } from "@/lib/inbox-badge";
import { probe, readInboxCache, readOutbox, writeInboxCache, writeOutbox } from "@/lib/offline";
import { useAppStore } from "@/store/app-store";

type Segment = "waiting" | "inflight";

export default function InboxScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [payload, setPayload] = useState<InboxPayload | null>(null);
  const [absent, setAbsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [segment, setSegment] = useState<Segment>("waiting");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Which option a ruling submits, per itemRef. Without this a ruling with
  // several options could only ever take the server recommendation.
  const [choiceByItem, setChoiceByItem] = useState<Record<string, string>>({});
  // 离线诚实（S-mobile-offline-honest）：连接状态、缓存时间戳、待发条数与重放
  // 回执。断网时列表不是「空」，而是「离线 + 这份数据是几分钟前读的」。
  const [link, setLink] = useState<ConnectivityState>("unknown");
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [pending, setPending] = useState(0);
  const [replayNote, setReplayNote] = useState<string | null>(null);
  // Publish the badge count from the same envelope this screen renders: the
  // tab badge and the 等你 segment are one number, and it moves the moment an
  // approval lands (no waiting for the 60s poll).
  const setInboxWaiting = useAppStore((s) => s.setInboxWaiting);
  const baseUrl = useAppStore((s) => s.baseUrl);

  // 重放一条待发动作：直接打它当初记录的车道端点，复用内核 runAction 的
  // same-origin 校验与 JSON 语义。
  const runOne = useCallback(async (action: OutboxAction) => {
    const pseudo = {
      op: "replay",
      label: action.label,
      endpoint: action.endpoint,
      method: action.method,
    } as InboxAction;
    const res = await runAction(pseudo, (action.body ?? {}) as Record<string, unknown>);
    return { status: res.status, data: res.data };
  }, []);

  // 待发队列：先在联网时按序重放（409 记「已被先裁定」而不是失败），再重拉列表。
  const replayQueued = useCallback(async (): Promise<number> => {
    const queue = await readOutbox();
    setPending(outboxPending(queue));
    if (queue.length === 0) return 0;
    const state = await probe(baseUrl);
    setLink(state);
    if (state === "offline") return queue.length;
    const { results, remaining } = await replayOutbox({ queue, send: (action) => runOne(action) });
    await writeOutbox(remaining);
    setPending(remaining.length);
    const applied = results.filter((r) => r.outcome === "applied").length;
    const duplicate = results.filter((r) => r.outcome === "duplicate").length;
    const failed = results.filter((r) => r.outcome === "failed").length;
    if (applied + duplicate + failed > 0) {
      setReplayNote(t("inbox.replay", { applied, duplicate, failed, left: remaining.length }));
    }
    return remaining.length;
  }, [baseUrl, runOne, t]);

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    await replayQueued();
    try {
      const body = await fetchInbox();
      setAbsent(false);
      setPayload(body);
      setCachedAt(Date.now());
      setLink("online");
      setInboxWaiting(inboxWaitingFrom(body));
      void writeInboxCache(body);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      // 404 = an instance older than this capability: honest absence, not an
      // empty queue and not an error page — and no badge.
      if (isInboxAbsent(e)) {
        setAbsent(true);
        setPayload(null);
        setInboxWaiting(null);
      } else {
        // 传输层失败：先判连接、再决定说「离线（显示 N 分钟前的数据）」还是
        // 「服务端真报错」。有缓存就不摆空列表。
        const state = await probe(baseUrl);
        setLink(state);
        const cached = await readInboxCache<InboxPayload>();
        if (cached) {
          setAbsent(false);
          setPayload(cached.data);
          setCachedAt(cached.savedAt);
          setInboxWaiting(inboxWaitingFrom(cached.data));
        } else if (state === "offline") {
          setPayload(null);
          setCachedAt(null);
        } else {
          setError(msg);
        }
      }
    } finally {
      setRefreshing(false);
    }
  }, [baseUrl, replayQueued, setInboxWaiting]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (item: InboxItem, action: InboxAction) => {
    setBusy(`${item.itemRef}:${action.op}`);
    setNotice(null);
    // 离线时不摆「提交中」的假象，也不假装成功：动作进待发队列并明说。
    if (link === "offline") {
      const body = inboxActionBody(item, action, choiceByItem[item.itemRef]);
      const queue = enqueueOutbox(await readOutbox(), {
        id: `${item.itemRef}:${action.op}`,
        label: `${item.title}：${action.label}`,
        endpoint: action.endpoint,
        method: action.method,
        body,
        queuedAt: Date.now(),
      });
      await writeOutbox(queue);
      setPending(outboxPending(queue));
      setBusy(null);
      setNotice(t("inbox.queued", { title: item.title, action: action.label }));
      return;
    }
    try {
      const body = inboxActionBody(item, action, choiceByItem[item.itemRef]);
      const res = await runAction(action, body, item.actions);
      if (res.ok) {
        setNotice(t("inbox.done", { title: item.title, action: action.label }));
        await load();
      } else {
        const fail = classifyInboxFailure(res.status, res.data);
        // 409 first-resolution-wins / 403 not owner / 404 gone are states, not
        // opaque failures: say what happened, then re-read the ledger so the
        // card reflects the ruling that actually landed.
        if (fail.kind === "conflict") {
          setNotice(t("inbox.conflict", { title: item.title }));
          await load();
        } else if (fail.kind === "forbidden") {
          setNotice(t("inbox.forbidden", { title: item.title }));
          await load();
        } else if (fail.kind === "not_found") {
          setNotice(t("inbox.notFound", { title: item.title }));
          await load();
        } else {
          setNotice(t("inbox.failed", { title: item.title, error: fail.detail }));
        }
      }
    } catch (e) {
      setNotice(t("inbox.failed", { title: item.title, error: String((e as Error)?.message ?? e) }));
    } finally {
      setBusy(null);
    }
  };

  const items = itemsInBucket(payload, segment);
  const failed = (payload?.lanes ?? []).filter((l) => l.status === "error");

  return (
    <View style={[styles.page, { paddingTop: insets.top }]}>
      <Text style={styles.title}>{t("tabs.inbox")}</Text>

      <View style={styles.segments}>
        {(["waiting", "inflight"] as Segment[]).map((s) => (
          <Pressable key={s} onPress={() => setSegment(s)} style={[styles.segment, segment === s && styles.segmentOn]}>
            <Text style={[styles.segmentText, segment === s && styles.segmentTextOn]}>
              {t(`inbox.segment.${s}`)}
              {payload ? ` · ${s === "waiting" ? payload.counts.waiting : payload.counts.inflight}` : ""}
            </Text>
          </Pressable>
        ))}
      </View>

      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {/* Offline banner: offline, how old the cached read is, how many are queued. */}
      {link === "offline" ? (
        <View style={styles.offline} testID="inbox-offline">
          <Text style={styles.offlineText}>
            {cachedAt !== null
              ? t("inbox.offlineBanner", { age: cacheAgeLabel(cachedAt, Date.now()) })
              : t("inbox.offlineNoCache")}
          </Text>
          {pending > 0 ? <Text style={styles.offlineText}>{t("inbox.pendingNote", { count: pending })}</Text> : null}
          <Pressable accessibilityRole="button" onPress={() => void load()} style={styles.offlineRetry}>
            <Text style={styles.offlineRetryText}>{t("inbox.retry")}</Text>
          </Pressable>
        </View>
      ) : null}
      {replayNote ? (
        <Text style={styles.notice} testID="inbox-replay">
          {replayNote}
        </Text>
      ) : null}
      {error ? <Text style={styles.error}>{t("inbox.loadError", { message: error })}</Text> : null}
      {absent ? <Text style={styles.empty}>{t("inbox.absent")}</Text> : null}
      {failed.length > 0 ? (
        <View style={styles.laneError}>
          {failed.map((l) => (
            <Text key={l.id} style={styles.error}>
              {t("inbox.laneError", { lane: l.label, message: l.error ?? "" })}
            </Text>
          ))}
        </View>
      ) : null}

      {payload ? (
        <FlatList
          data={items}
          keyExtractor={(i) => `${i.laneId}:${i.itemRef}`}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} />}
          ListEmptyComponent={
            <Text style={styles.empty}>{segment === "waiting" ? t("inbox.empty.waiting") : t("inbox.empty.inflight")}</Text>
          }
          renderItem={({ item }) => (
            <View style={styles.card}>
              <View style={styles.cardHead}>
                <Text style={styles.chip}>{t(`inbox.type.${item.itemType}`)}</Text>
                <Text style={styles.origin}>{item.originLabel}</Text>
              </View>
              <Text style={styles.itemTitle}>{item.title}</Text>
              {/* The consequence is the point: stated before the buttons. */}
              <Text style={styles.consequence}>{item.consequence}</Text>
              {item.evaluation && item.evaluation.status !== "passed" ? (
                <Text style={styles.eval}>{t(`inbox.eval.${item.evaluation.status}`)}</Text>
              ) : null}
              {item.evidence ? (
                <ScrollView style={styles.evidence} horizontal={false}>
                  <Text style={styles.evidenceText}>{JSON.stringify(item.evidence, null, 2)}</Text>
                </ScrollView>
              ) : null}
              {(item.options ?? []).length > 0 ? (
                <View style={styles.choices} testID={`inbox-choice-${item.itemRef}`}>
                  <Text style={styles.chooseHint}>{t("inbox.chooseHint")}</Text>
                  <View style={styles.choiceRow}>
                    {(item.options ?? []).map((o) => {
                      const active = resolveInboxChoice(item, choiceByItem[item.itemRef]) === o.value;
                      return (
                        <Pressable
                          key={o.value}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          testID={`inbox-choice-${item.itemRef}-${o.value}`}
                          disabled={busy !== null}
                          onPress={() => setChoiceByItem((m) => ({ ...m, [item.itemRef]: o.value }))}
                          style={[styles.choiceChip, active && styles.choiceChipOn]}
                        >
                          <Text style={[styles.choiceText, active && styles.choiceTextOn]}>{o.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}
              {inboxIsReadonly(item) ? (
                <Text style={styles.readonly} testID={`inbox-readonly-${item.itemRef}`}>
                  {t("inbox.readonly")}
                </Text>
              ) : null}
              <View style={styles.actions}>
                {item.actions
                  .filter((a) => a.op !== "evaluate")
                  .map((a) => (
                    <Pressable
                      key={a.op}
                      accessibilityRole="button"
                      disabled={busy !== null}
                      onPress={() => void act(item, a)}
                      style={[styles.btn, (a.op === "reject" || a.op === "reopen") && styles.btnGhost]}
                    >
                      <Text style={styles.btnText}>
                        {busy === `${item.itemRef}:${a.op}` ? t("inbox.working") : a.label}
                      </Text>
                    </Pressable>
                  ))}
              </View>
            </View>
          )}
        />
      ) : null}
    </View>
  );
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.paper },
  title: { fontSize: 18, fontWeight: "600", color: palette.ink, paddingHorizontal: 16, paddingVertical: 10 },
  segments: { flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  segment: { minHeight: 44, justifyContent: "center", borderRadius: 8, borderWidth: 1, borderColor: palette.line, paddingHorizontal: 10, paddingVertical: 6 },
  segmentOn: { borderColor: palette.primary, backgroundColor: palette.primarySoft },
  segmentText: { fontSize: 12, color: palette.muted },
  segmentTextOn: { color: palette.primary, fontWeight: "600" },
  notice: { paddingHorizontal: 16, paddingBottom: 6, fontSize: 12, color: palette.ink },
  offline: {
    marginHorizontal: 16,
    marginBottom: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.warnSoft,
    padding: 10,
    gap: 6,
  },
  offlineText: { fontSize: 12, color: palette.ink, lineHeight: 18 },
  offlineRetry: {
    minHeight: 44,
    justifyContent: "center",
    alignSelf: "flex-start",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: palette.line,
    paddingHorizontal: 12,
  },
  offlineRetryText: { fontSize: 12, color: palette.ink },
  error: { paddingHorizontal: 16, paddingBottom: 6, fontSize: 12, color: palette.danger },
  laneError: { paddingBottom: 4 },
  empty: { textAlign: "center", color: palette.muted, fontSize: 13, paddingVertical: 28 },
  card: {
    marginHorizontal: 16,
    marginBottom: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.card,
    padding: 12,
  },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  chip: { fontSize: 11, color: palette.primary, backgroundColor: palette.primarySoft, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  origin: { fontSize: 12, color: palette.muted },
  itemTitle: { marginTop: 6, fontSize: 14, fontWeight: "600", color: palette.ink },
  consequence: { marginTop: 4, fontSize: 12, lineHeight: 18, color: palette.muted },
  eval: { marginTop: 4, fontSize: 12, color: palette.danger },
  evidence: { marginTop: 6, maxHeight: 120, backgroundColor: palette.codeBg, borderRadius: 6, padding: 8 },
  evidenceText: { fontSize: 11, color: palette.ink, fontFamily: "Menlo" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  choices: { marginTop: 8 },
  chooseHint: { fontSize: 11, color: palette.muted, marginBottom: 4 },
  choiceRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choiceChip: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.card,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  choiceChipOn: { borderColor: palette.primary, backgroundColor: palette.primary },
  choiceText: { fontSize: 12, color: palette.ink },
  choiceTextOn: { color: palette.onPrimary, fontWeight: "600" },
  readonly: { marginTop: 10, fontSize: 12, color: palette.muted },
  btn: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: palette.primary,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  btnGhost: { backgroundColor: "transparent", borderWidth: 1, borderColor: palette.line },
  btnText: { fontSize: 12, color: palette.ink },
});
