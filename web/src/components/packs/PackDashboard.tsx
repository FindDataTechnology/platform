// ── pack 内嵌 dashboard（pack-native-dashboard 3.1/3.2） ────────────────────
//
// dashboard 属于 pack：详情页按该 pack 的 `console.blocks` 声明**就地**渲染，
// 渲染器复用 ConsoleBody（与舰队控制台页同一实现，不新写）。与 BoardEntry
// （跳转入口）并存，不替换。
//
// 四态如实（与 BoardEntry 同一套 handle 语义）：
//   查询未回 → loading（骨架句，不渲染假空表）
//   handle === null（本机无此 pack 的舰队实例）→ 「需先建队」
//   console 读取失败（403/404/网络）→ unavailable(reason)，不伪装成空看板
//   view 取到 → ConsoleBody 渲染

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConsoleBody } from "@/components/console/ConsoleBody";
import type { ConsoleViewModel } from "@/components/console/console-types";
import { fetchConsoleHandle, type ConsoleHandle } from "@/lib/fleet-owner-api";

type State =
  | { kind: "loading" }
  | { kind: "needs-team" }
  | { kind: "view"; view: ConsoleViewModel }
  | { kind: "unavailable"; reason: string };

export function PackDashboard({ packId }: { packId: string }) {
  const { t } = useTranslation();
  // h 显式标注 ConsoleHandle | null（3.2）：null 是「已查、无实例」，
  // 与「还没查到」区分，绝不把 unknown 渲染成「没有」。
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    setState({ kind: "loading" });
    fetchConsoleHandle(packId)
      .then((h: ConsoleHandle | null) => {
        if (!alive) return;
        // null = 该 pack 尚未装作舰队：如实说「需先建队」，不给假空表。
        if (h === null) return setState({ kind: "needs-team" });
        return fetch(`/api/fleets/${encodeURIComponent(h.fleetId)}/console?surface=platform`)
          .then(async (r) => {
            if (!alive) return;
            if (r.ok) setState({ kind: "view", view: (await r.json()) as ConsoleViewModel });
            // 403/404 不伪装成空看板——「无权限」和「没有数据」是两件事
            else setState({ kind: "unavailable", reason: `HTTP ${r.status}` });
          })
          .catch((e: Error) => {
            if (alive) setState({ kind: "unavailable", reason: e.message });
          });
      })
      .catch((e: Error) => {
        // handle 查询本身失败（端点不可达）：unavailable，不是 needs-team
        if (alive) setState({ kind: "unavailable", reason: e.message });
      });
    return () => {
      alive = false;
    };
  }, [packId]);

  if (state.kind === "loading") {
    return <p className="text-xs text-muted-foreground" data-testid="pack-dashboard-loading">{t("packs.dashboard.loading")}</p>;
  }

  if (state.kind === "needs-team") {
    return (
      <p className="rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground" data-testid="pack-dashboard-needs-team">
        {t("packs.detail.boardNeedsTeam")}
      </p>
    );
  }

  if (state.kind === "unavailable") {
    return (
      <p className="rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground" data-testid="pack-dashboard-unavailable">
        {t("packs.dashboard.unavailable", { reason: state.reason })}
      </p>
    );
  }

  return (
    <div className="space-y-3" data-testid="pack-dashboard">
      <h3 className="text-sm font-medium text-muted-foreground">{t("packs.dashboard.title")}</h3>
      <ConsoleBody view={state.view} />
    </div>
  );
}
