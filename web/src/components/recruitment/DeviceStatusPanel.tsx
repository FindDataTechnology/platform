// DeviceStatusPanel — 设备状态页（recruitment-local-executor §7.5）。
// 在线/离线、最近心跳、工具版本、今日计数、撤销按钮。离线判定复用 gate 里的 10 分钟规则。

import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { deviceOnlineAt } from "@/lib/recruitmentGate";

export interface RecruitmentDevice {
  deviceId: string;
  /** ISO 字符串；无心跳为 null。 */
  lastHeartbeatAt: string | null;
  toolVersion: string;
  todayCount: number;
}

export function DeviceStatusPanel({
  device,
  onRevoke,
}: {
  device: RecruitmentDevice | null;
  onRevoke?: () => void;
}) {
  const { t } = useTranslation();
  if (!device) {
    return (
      <section className="rounded-lg border border-border p-4 text-sm text-muted-foreground" data-testid="recruitment-device-none">
        {t("recruitmentPage.deviceNonePrefix")}<code className="rounded bg-muted px-1.5 py-0.5">fd-recruitment-bridge pair</code>{t("recruitmentPage.deviceNoneSuffix")}
      </section>
    );
  }

  const online = deviceOnlineAt(device.lastHeartbeatAt ? Date.parse(device.lastHeartbeatAt) : null);

  return (
    <section className="rounded-lg border border-border p-4" data-testid="recruitment-device-panel">
      <header className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{t("recruitmentPage.deviceTitle")}</h3>
        <span
          className={`rounded border px-1.5 py-0.5 text-xs ${online ? "border-success/50 text-success dark:text-success" : "border-border text-muted-foreground"}`}
          data-testid="recruitment-device-state"
        >
          {online ? t("recruitmentPage.deviceOnline") : t("recruitmentPage.deviceOffline")}
        </span>
      </header>
      <dl className="mt-3 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">{t("recruitmentPage.deviceId")}</dt>
        <dd className="font-mono text-xs">{device.deviceId}</dd>
        <dt className="text-muted-foreground">{t("recruitmentPage.lastHeartbeat")}</dt>
        <dd>{device.lastHeartbeatAt ?? "—"}</dd>
        <dt className="text-muted-foreground">{t("recruitmentPage.toolVersion")}</dt>
        <dd>{device.toolVersion || "—"}</dd>
        <dt className="text-muted-foreground">{t("recruitmentPage.todayCount")}</dt>
        <dd>{device.todayCount}</dd>
      </dl>
      {onRevoke ? (
        <Button type="button" variant="destructive" size="sm" className="mt-3" onClick={onRevoke} data-testid="recruitment-device-revoke">
          {t("recruitmentPage.revokeDevice")}
        </Button>
      ) : null}
    </section>
  );
}