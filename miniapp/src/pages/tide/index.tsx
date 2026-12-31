// Tide 看板（mobile-clients / S-mobile-control-plane-read A1）：小程序侧，只读。
//
// 与控制面（pages/control）的分工：控制面按「格」看目标/能力/机群/蓝图，
// 这一页只看一件事——潮汐台账里的任务卡现在是什么状态、卡在哪道闸上。
// 两者都是「手机不该写」的面。
//
// 三条不糊弄的显示规则（与 web 的 /tide 同源，规则都在 @platform/core：
// normalizeTideBoardPage 与 tideBoardStatusKey / tideBoardVerdictKey）：
//   • 状态词条只认内核认识的词；不认识就原样显示，绝不翻成「就绪」；
//   • 没有 updatedAt 的行显示「—」，不写 1970；
//   • 服务端不带 total / hasMore 的旧实例按「一整页」读，不当成还有下一页。

import { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, View } from "@tarojs/components";
import { useDidShow } from "@tarojs/taro";
import PageHeader from "@/components/PageHeader";
import { http } from "@platform/core";
import {
  appendTideBoardRows,
  normalizeTideBoardPage,
  tideBoardStatusKey,
  tideBoardVerdictKey,
  TIDE_BOARD_PAGE_SIZE,
  TIDE_BOARD_STATUSES,
  type TideBoardRow,
} from "@platform/core";

// 小程序无 i18n 运行时，按既有约定直接用中文字面量；顺序与 web 的筛选条一致。
const STATUS_TEXT: Record<string, string> = {
  all: "全部",
  queued: "排队",
  offered: "待领",
  running: "执行中",
  ready: "就绪",
  blocked: "阻塞",
  done: "完成",
  failed: "失败",
  cancelled: "已取消",
};

const VERDICT_TEXT: Record<string, string> = {
  pass: "通过",
  block: "阻塞",
  fail: "失败",
  unknown: "未判定",
  env_gated_pending: "待环境门",
};

/** 内核给的是 i18n key（`tideBoard.statuses.queued`）；小程序没有 i18n 运行时，
 *  取最后一段再查本页的静态词表。词表里没有就原样显示原始词，绝不猜。 */
function wordFromKey(key: string | null, table: Record<string, string>, raw: string): string {
  if (!key) return raw || "未知";
  return table[key.slice(key.lastIndexOf(".") + 1)] ?? (raw || "未知");
}

function tasksUrl(status: string, offset: number): string {
  const qs = new URLSearchParams();
  if (status && status !== "all") qs.set("status", status);
  qs.set("limit", String(TIDE_BOARD_PAGE_SIZE));
  qs.set("offset", String(offset));
  return `/api/tide/tasks?${qs.toString()}`;
}

async function readPage(status: string, offset: number): Promise<ReturnType<typeof normalizeTideBoardPage>> {
  const res = await http(tasksUrl(status, offset));
  // 404 = 这个实例没有潮汐面；503 = 没接台账库。两者都不是「没有任务」，
  // 由调用方分别说清楚，而不是显示一张空列表。
  if (res.status === 404) throw Object.assign(new Error("absent"), { absent: true });
  if (res.status === 503) throw Object.assign(new Error("unavailable"), { unavailable: true });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return normalizeTideBoardPage(await res.json());
}

export default function TideBoardPage() {
  const [status, setStatus] = useState<string>("all");
  const [rows, setRows] = useState<TideBoardRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const loadFirst = useCallback(() => {
    setRows(null);
    setError(null);
    setNotice(null);
    setLoadingMore(false);
    readPage(status, 0)
      .then((page) => {
        setRows(page.rows);
        setTotal(page.total);
        setHasMore(page.hasMore);
      })
      .catch((e: unknown) => {
        const err = e as { absent?: boolean; unavailable?: boolean; message?: string };
        setRows(null);
        setHasMore(false);
        if (err.absent) setNotice("这个实例没有潮汐看板面。");
        else if (err.unavailable) setNotice("这个实例没接台账库，任务读不到（不是没有任务）。");
        else setError(`潮汐任务读取失败（${String(err.message ?? e)}）。`);
      });
  }, [status]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey 是重试开关，重跑同一个 load 是目的
  useEffect(() => {
    loadFirst();
  }, [loadFirst, reloadKey]);

  useDidShow(() => {
    loadFirst();
  });

  const loadMore = useCallback(() => {
    if (rows === null || loadingMore || !hasMore) return;
    setLoadingMore(true);
    readPage(status, rows.length)
      .then((page) => {
        // 追加而不是替换：已经显示的行留在原地，按 taskId 去重。
        setRows((prev) => appendTideBoardRows(prev ?? [], page.rows));
        setTotal(page.total);
        setHasMore(page.hasMore);
      })
      .catch((e: unknown) => {
        setError(`加载更多失败（${String((e as Error)?.message ?? e)}）。`);
      })
      .finally(() => setLoadingMore(false));
  }, [rows, loadingMore, hasMore, status]);

  return (
    <View className="tb-page" data-testid="mp-tide-page">
      <PageHeader title="潮汐看板" />

      <ScrollView scrollX className="tb-filters" showScrollbar={false}>
        {TIDE_BOARD_STATUSES.map((key) => (
          <Text
            key={key}
            className={status === key ? "tb-filter tb-filter-on" : "tb-filter"}
            data-testid={`mp-tide-filter-${key}`}
            onClick={() => {
              if (key === status) return;
              setStatus(key);
            }}
          >
            {STATUS_TEXT[key] ?? key}
          </Text>
        ))}
      </ScrollView>

      <ScrollView scrollY className="tb-scroll" enhanced showScrollbar={false}>
        {rows === null && !notice && !error ? (
          <>
            {[0, 1, 2, 3].map((i) => (
              <View key={i} className="tb-skel" />
            ))}
          </>
        ) : null}

        {notice ? (
          <View className="tb-empty" data-testid="mp-tide-notice">
            <Text>{notice}</Text>
          </View>
        ) : null}

        {error ? (
          <View className="tb-err" data-testid="mp-tide-error">
            <Text className="tb-err-text">{error}</Text>
            <Text className="tb-err-retry" onClick={() => setReloadKey((n) => n + 1)}>
              重试
            </Text>
          </View>
        ) : null}

        {rows && rows.length === 0 && !notice && !error ? (
          <View className="tb-empty" data-testid="mp-tide-empty">
            <Text>{status === "all" ? "台账里还没有任务卡。" : `没有状态为「${STATUS_TEXT[status] ?? status}」的任务卡。`}</Text>
            <Text className="tb-empty-hint">派活、重派与收口都在桌面端或 Tide 里做，手机端只读。</Text>
          </View>
        ) : null}

        {rows?.map((row) => {
          const statusKey = tideBoardStatusKey(row.status);
          const verdictKey = tideBoardVerdictKey(row.gateVerdict);
          return (
            <View key={row.taskId} className="tb-row" data-testid={`mp-tide-task-${row.taskId}`}>
              <View className="tb-row-main">
                <Text className="tb-row-title">{row.changeId ?? row.taskId}</Text>
                <Text className="tb-row-meta">
                  {[
                    // 认识的词条走中文，不认识的原样显示 —— 不猜、不翻成「就绪」。
                    wordFromKey(statusKey, STATUS_TEXT, row.status),
                    row.gateVerdict === null
                      ? "闸门未判"
                      : `闸门 ${wordFromKey(verdictKey, VERDICT_TEXT, row.gateVerdict)}`,
                    // 没有可用时间戳时内核给「—」，页面不自己造时间。
                    row.updatedLabel,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
                {row.changeId && row.changeId !== row.taskId ? <Text className="tb-row-id">{row.taskId}</Text> : null}
              </View>
            </View>
          );
        })}

        {rows && rows.length > 0 ? (
          <View className="tb-foot" data-testid="mp-tide-paging">
            {hasMore ? (
              <Text className="tb-more" data-testid="mp-tide-more" onClick={loadMore}>
                {loadingMore ? "加载中…" : `加载更多（已显示 ${rows.length} / 共 ${total}）`}
              </Text>
            ) : (
              <Text className="tb-count">{`已显示 ${rows.length} / 共 ${total} 条`}</Text>
            )}
          </View>
        ) : null}

        <Text className="tb-readonly">手机端潮汐看板只读：派活、重派、合并与收口都在桌面端。</Text>
      </ScrollView>
    </View>
  );
}
