// 待办页（openspec: owner-inbox）。小程序侧。
//
// 读与 web / 原生客户端同一个聚合端点（GET /api/inbox），同一套动作动词，
// 同一份「批准后果」文本——后果由服务端从各车道回调读取的同一组字段派生，
// 客户端不自行推导。
//
// 三条纪律：
//   1. 就地动作打的是各车道既有端点，绝不新增第二条裁定路径；
//   2. 失败原样回显、提交后等服务器确认，绝不乐观关单（复用确认门语义）；
//   3. 老实例 404 = 诚实缺席（「该实例暂无待办面」），不是空队列。
//
// 小程序无 i18n 运行时，按既有约定直接用中文字面量。diff 渲染能力弱，
// 改动证据以可读文本呈现，动作集合不变。

import { useCallback, useState } from "react";
import { Picker, ScrollView, Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";
import PageHeader from "@/components/PageHeader";
// Types AND ordering come from the shared package — this page used to keep its
// own copy of both, which is exactly how the mini-program ended up with a
// hand-rolled flatMap that skipped the lane-priority fix.
import {
  classifyInboxFailure,
  enqueueOutbox,
  inboxActionBody,
  inboxIsReadonly,
  itemsInBucket,
  offlineBannerText,
  outboxPending,
  replayOutbox,
  resolveInboxChoice,
  type ConnectivityState,
  type InboxAction,
  type InboxItem,
  type InboxPayload,
} from "@platform/core";
import { authHeaders, refreshToken } from "@/lib/auth";
import { baseUrl } from "@/lib/config";
import { probe, readInboxCache, readOutbox, writeInboxCache, writeOutbox } from "@/lib/offline";

type Segment = "waiting" | "inflight";

const TYPE_TEXT: Record<string, string> = {
  decision: "拍板",
  "config-change": "配置改动",
  "carrier-change": "承载变更",
  "iteration-chain": "铸版链",
  "input-request": "待填表",
  "skill-candidate": "技能候选",
  "persona-candidate": "人格修订",
  "team-approval": "团队调用",
};

async function request(path: string, init: { method?: string; body?: unknown } = {}, retried = false): Promise<
  { status: number; data: unknown }
> {
  const res = await Taro.request({
    url: baseUrl() + path,
    method: (init.method ?? "GET") as keyof Taro.request.Method,
    header: { "content-type": "application/json", ...authHeaders() },
    data: init.body === undefined ? undefined : init.body,
    dataType: "json",
  });
  if (res.statusCode === 401 && !retried) {
    if (await refreshToken()) return request(path, init, true);
  }
  return { status: res.statusCode, data: res.data };
}

export default function InboxPage() {
  const [payload, setPayload] = useState<InboxPayload | null>(null);
  const [absent, setAbsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [segment, setSegment] = useState<Segment>("waiting");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 每个条目的裁决选项(默认推荐值),与 web choiceByItem 同键(itemRef)。
  const [choiceByItem, setChoiceByItem] = useState<Record<string, string>>({});
  // 离线诚实：连接状态、缓存时间戳、待发条数与重放回执。断网时列表不是「空」，
  // 而是「离线 + 这份数据是几分钟前读的」。
  const [link, setLink] = useState<ConnectivityState>("unknown");
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [pending, setPending] = useState(0);
  const [replayNote, setReplayNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await request("/api/inbox");
      if (r.status === 404) {
        setAbsent(true);
        setPayload(null);
        setCachedAt(null);
        setLink("online");
      } else if (r.status >= 400) {
        setAbsent(false);
        const cached = await readInboxCache<InboxPayload>();
        if (cached) {
          setPayload(cached.data);
          setCachedAt(cached.savedAt);
        } else {
          setError(`读取失败（HTTP ${r.status}）`);
        }
      } else {
        setAbsent(false);
        setPayload(r.data as InboxPayload);
        setCachedAt(Date.now());
        setLink("online");
        void writeInboxCache(r.data as InboxPayload);
      }
    } catch (e) {
      // 传输层真抛错才可能离线：先探测，再把「离线 + 缓存」和「服务端真报错」分开。
      const state = await probe();
      setLink(state);
      const cached = await readInboxCache<InboxPayload>();
      if (cached) {
        setAbsent(false);
        setPayload(cached.data);
        setCachedAt(cached.savedAt);
      } else if (state === "offline") {
        setPayload(null);
        setCachedAt(null);
      } else {
        setError((e as Error).message || "读取失败");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // 回到前台：先把离线期间攒下的待发动作按序重放（409 记为「已被先裁定」而不是
  // 失败），再重拉列表。重放结果逐条如实报，不合并成一个「成功」。
  const syncAndLoad = useCallback(async () => {
    const queue = readOutbox();
    setPending(outboxPending(queue));
    if (queue.length > 0) {
      const state = await probe();
      setLink(state);
      if (state !== "offline") {
        const { results, remaining } = await replayOutbox({
          queue,
          send: (action) => request(action.endpoint, { method: action.method, body: action.body }),
        });
        writeOutbox(remaining);
        setPending(remaining.length);
        const applied = results.filter((r) => r.outcome === "applied").length;
        const duplicate = results.filter((r) => r.outcome === "duplicate").length;
        const failed = results.filter((r) => r.outcome === "failed").length;
        const bits = [
          applied > 0 ? `已生效 ${applied}` : "",
          duplicate > 0 ? `已被先裁定 ${duplicate}` : "",
          failed > 0 ? `失败 ${failed}` : "",
          remaining.length > 0 ? `仍待发 ${remaining.length}` : "",
        ].filter(Boolean);
        if (bits.length > 0) setReplayNote(`待发重放：${bits.join(" · ")}`);
      }
    }
    await load();
  }, [load]);

  useDidShow(() => {
    void syncAndLoad();
  });

  // 一次处置：提交 → 等服务器回执 → 失败原样回显 → 成功后重拉。
  // 绝不乐观关单：没有服务器确认就不改本地列表（确认门同款语义）。
  const runAction = async (item: InboxItem, action: InboxAction) => {
    const key = `${item.itemRef}:${action.op}`;
    setBusy(key);
    setNotice(null);
    // 离线时不给「提交中」的假象，也不假装成功：动作进待发队列并明说。
    if (link === "offline") {
      const body = inboxActionBody(item, action, choiceByItem[item.itemRef]);
      const queue = enqueueOutbox(readOutbox(), {
        id: key,
        label: `${item.title}：${action.label}`,
        endpoint: action.endpoint,
        method: action.method,
        body,
        queuedAt: Date.now(),
      });
      writeOutbox(queue);
      setPending(outboxPending(queue));
      setBusy(null);
      setNotice(`${item.title}：${action.label} 已加入待发队列（离线），联网后按序提交`);
      return;
    }
    try {
      const body = inboxActionBody(item, action, choiceByItem[item.itemRef]);
      const r = await request(action.endpoint, { method: action.method, body });
      if (r.status >= 200 && r.status < 300) {
        setNotice(`${item.title}：${action.label} 已确认`);
        await load();
      } else {
        const fail = classifyInboxFailure(r.status, r.data);
        const msg =
          fail.kind === "conflict"
            ? "已被其他裁定先落定（首次裁定生效），已刷新"
            : fail.kind === "forbidden"
              ? "无权限处置该事项（只读）"
              : fail.kind === "not_found"
                ? "该事项已不存在（可能已被处理或撤回）"
                : fail.detail;
        setNotice(`${item.title}：${action.label} 未成功 —— ${msg}`);
        if (fail.kind === "conflict" || fail.kind === "forbidden" || fail.kind === "not_found") await load();
      }
    } catch (e) {
      setNotice(`${item.title}：${action.label} 未成功 —— ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  // Shared with web and native (packages/core): the notification lane is
  // surfaced first, everything else keeps the server's order. This page used to
  // hand-roll the flatMap, which meant a fix in the shared function silently
  // skipped the mini-program (found 2026-11-24 when acceptance checked the
  // three clients against one implementation).
  const items = itemsInBucket(payload, segment);
  const failedLanes = (payload?.lanes ?? []).filter((l) => l.status === "error");

  return (
    <View className="inbox-page" data-testid="mp-inbox-page">
      <PageHeader title="待办" />
      <View className="command-toolbar">
        <Text className="cron-count">
          {payload ? `等你 ${payload.counts.waiting} · 在途 ${payload.counts.inflight}` : ""}
        </Text>
        <Text className="picker-link" onClick={() => void syncAndLoad()}>
          刷新
        </Text>
      </View>

      {/* 离线横幅：说清「现在离线」「这份数据是几分钟前读的」「有几条待发」，
          不给空列表也不给红字「读取失败」。 */}
      {link === "offline" ? (
        <View className="sessions-empty" data-testid="mp-inbox-offline">
          <Text data-testid="mp-inbox-offline-text">{offlineBannerText(link, cachedAt)}</Text>
          {pending > 0 ? <Text data-testid="mp-inbox-pending">{`待发 ${pending} 条（联网后按序提交）`}</Text> : null}
          <Text className="picker-link" onClick={() => void syncAndLoad()}>
            重试
          </Text>
        </View>
      ) : null}

      {replayNote ? (
        <View className="sessions-empty" data-testid="mp-inbox-replay">
          <Text>{replayNote}</Text>
        </View>
      ) : null}

      <View className="inbox-segments" data-testid="mp-inbox-segments">
        {(["waiting", "inflight"] as Segment[]).map((s) => (
          <Text
            key={s}
            className={`inbox-segment ${segment === s ? "inbox-segment-on" : ""}`}
            data-testid={`mp-inbox-segment-${s}`}
            onClick={() => setSegment(s)}
          >
            {s === "waiting" ? "等你" : "在途"} · {payload ? (s === "waiting" ? payload.counts.waiting : payload.counts.inflight) : 0}
          </Text>
        ))}
      </View>

      {loading && !payload ? (
        <View className="sessions-empty">
          <Text>读取中…</Text>
        </View>
      ) : null}

      {absent ? (
        <View className="sessions-empty" data-testid="mp-inbox-absent">
          <Text>该实例暂无待办面，升级后会亮起来</Text>
        </View>
      ) : null}

      {error ? (
        <View className="sessions-empty">
          <Text>{error}</Text>
        </View>
      ) : null}

      {notice ? (
        <View className="sessions-empty" data-testid="mp-inbox-notice">
          <Text>{notice}</Text>
        </View>
      ) : null}

      {failedLanes.length > 0 ? (
        <View className="sessions-empty" data-testid="mp-inbox-lane-errors">
          {failedLanes.map((l) => (
            <Text key={l.id}>{`${l.label} 读取失败：${l.error ?? ""}`}</Text>
          ))}
        </View>
      ) : null}

      {payload ? (
        <ScrollView scrollY className="command-list">
          {items.length === 0 ? (
            <View className="sessions-empty" data-testid="mp-inbox-empty">
              <Text>{segment === "waiting" ? "现在没有等你处置的事项" : "没有已裁定未闭环的事项"}</Text>
            </View>
          ) : (
            items.map((it) => {
              const approve = it.actions.find((a) => a.op === "approve" || a.op === "accept");
              const reject = it.actions.find((a) => a.op === "reject");
              const other = it.actions.find((a) => a.op !== "approve" && a.op !== "accept" && a.op !== "reject" && a.op !== "amend" && a.op !== "evaluate");
              const evalAction = it.actions.find((a) => a.op === "evaluate");
              const options = it.options ?? [];
              const readonly = inboxIsReadonly(it);
              const choiceValue = resolveInboxChoice(it, choiceByItem[it.itemRef]);
              const choiceIdx = Math.max(0, options.findIndex((o) => o.value === choiceValue));
              return (
                <View key={`${it.laneId}:${it.itemRef}`} className="command-card" data-testid={`mp-inbox-item-${it.itemRef}`}>
                  <View className="command-card-head">
                    <Text className="cron-chip cron-chip-running">{TYPE_TEXT[it.itemType] ?? it.itemType}</Text>
                    <Text className="command-card-title">{it.originLabel}</Text>
                  </View>
                  <Text className="command-card-line">{it.title}</Text>
                  {/* 按钮之前先说后果——这条文案来自服务端，客户端不改写。 */}
                  <Text className="command-card-line inbox-consequence" data-testid={`mp-inbox-consequence-${it.itemRef}`}>
                    {it.consequence}
                  </Text>
                  {it.evaluation && it.evaluation.status !== "passed" ? (
                    <Text className="command-card-line inbox-eval">
                      {it.evaluation.status === "unevaluated" ? "未评测（不视为通过）" : "已评测 · 未通过"}
                      {it.evaluation.reason ? `：${it.evaluation.reason}` : ""}
                    </Text>
                  ) : null}
                  {/* 有选项的裁决先给选择器:用户看得到、改得了「同意」的是哪个
                      选项(默认服务端推荐),提交取这里的值。 */}
                  {options.length > 0 ? (
                    <Picker
                      mode="selector"
                      range={options.map((o) => o.label)}
                      value={choiceIdx}
                      onChange={(e) => {
                        const picked = options[Number(e.detail.value)];
                        if (picked) setChoiceByItem((m) => ({ ...m, [it.itemRef]: picked.value }));
                      }}
                    >
                      <View className="inbox-choice" data-testid={`mp-inbox-choice-${it.itemRef}`}>
                        <Text className="inbox-choice-text">裁决选项：{options[choiceIdx]?.label ?? choiceValue} ▾</Text>
                      </View>
                    </Picker>
                  ) : null}
                  {readonly ? (
                    <Text className="command-card-line inbox-readonly" data-testid={`mp-inbox-readonly-${it.itemRef}`}>
                      只读：这一项当前没有可执行动作（不归你拍板，或被策略锁定）
                    </Text>
                  ) : null}
                  <View className="inbox-actions">
                    {approve ? (
                      <Text
                        className="inbox-btn inbox-btn-primary"
                        data-testid={`mp-inbox-approve-${it.itemRef}`}
                        onClick={() => busy === null && void runAction(it, approve)}
                      >
                        {busy === `${it.itemRef}:${approve.op}` ? "提交中…" : approve.label}
                      </Text>
                    ) : null}
                    {other ? (
                      <Text
                        className="inbox-btn"
                        data-testid={`mp-inbox-action-${other.op}-${it.itemRef}`}
                        onClick={() => busy === null && void runAction(it, other)}
                      >
                        {busy === `${it.itemRef}:${other.op}` ? "提交中…" : other.label}
                      </Text>
                    ) : null}
                    {reject ? (
                      <Text
                        className="inbox-btn inbox-btn-ghost"
                        data-testid={`mp-inbox-reject-${it.itemRef}`}
                        onClick={() => busy === null && void runAction(it, reject)}
                      >
                        {reject.label}
                      </Text>
                    ) : null}
                    {evalAction ? (
                      <Text
                        className="inbox-btn inbox-btn-ghost"
                        data-testid={`mp-inbox-evaluate-${it.itemRef}`}
                        onClick={() => busy === null && void runAction(it, evalAction)}
                      >
                        重跑评测
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })
          )}
        </ScrollView>
      ) : null}
    </View>
  );
}
