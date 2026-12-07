// DeviceStatusPanel — 设备状态页（recruitment-local-executor §7.5）。
// 在线/离线、最近心跳、工具版本、今日计数、撤销按钮。离线判定复用 gate 里的 10 分钟规则。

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
  if (!device) {
    return (
      <section className="rounded-lg border border-border p-4 text-sm text-muted-foreground" data-testid="recruitment-device-none">
        尚未配对本机执行器。在云端点「连接本机」生成配对码，再到本机运行 <code className="rounded bg-muted px-1.5 py-0.5">fd-recruitment-bridge pair</code>。
      </section>
    );
  }

  const online = deviceOnlineAt(device.lastHeartbeatAt ? Date.parse(device.lastHeartbeatAt) : null);

  return (
    <section className="rounded-lg border border-border p-4" data-testid="recruitment-device-panel">
      <header className="flex items-center justify-between">
        <h3 className="text-sm font-medium">本机执行器</h3>
        <span
          className={`rounded border px-1.5 py-0.5 text-xs ${online ? "border-green-600/50 text-green-700 dark:text-green-400" : "border-border text-muted-foreground"}`}
          data-testid="recruitment-device-state"
        >
          {online ? "在线" : "离线"}
        </span>
      </header>
      <dl className="mt-3 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">设备</dt>
        <dd className="font-mono text-xs">{device.deviceId}</dd>
        <dt className="text-muted-foreground">最近心跳</dt>
        <dd>{device.lastHeartbeatAt ?? "—"}</dd>
        <dt className="text-muted-foreground">工具版本</dt>
        <dd>{device.toolVersion || "—"}</dd>
        <dt className="text-muted-foreground">今日投递</dt>
        <dd>{device.todayCount}</dd>
      </dl>
      {onRevoke ? (
        <Button type="button" variant="destructive" size="sm" className="mt-3" onClick={onRevoke} data-testid="recruitment-device-revoke">
          撤销设备
        </Button>
      ) : null}
    </section>
  );
}