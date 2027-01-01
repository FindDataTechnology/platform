// Meeting ability component surface (ADR-0038): atom-level recording action.
// Host injects theme/i18n/labels and callback; the component owns no capture
// backend state and imports no pack-private module.
import type { ButtonHTMLAttributes } from "react";

export interface RecordingButtonProps {
  recording: boolean;
  onToggle: () => void;
  busy?: boolean;
  disabled?: boolean;
  startLabel?: string;
  stopLabel?: string;
  busyLabel?: string;
  className?: string;
  buttonProps?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "disabled" | "className" | "type">;
}

export function RecordingButton({
  recording,
  onToggle,
  busy = false,
  disabled = false,
  startLabel = "开始录音",
  stopLabel = "停止录音",
  busyLabel = "处理中…",
  className = "",
  buttonProps,
}: RecordingButtonProps) {
  const label = busy ? busyLabel : recording ? stopLabel : startLabel;
  return (
    <button
      type="button"
      data-testid="meeting-recording-button"
      data-recording={recording ? "true" : "false"}
      aria-pressed={recording}
      disabled={disabled || busy}
      onClick={onToggle}
      className={`inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${recording ? "border-red-300 bg-red-50 text-red-700 hover:bg-red-100" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"} ${className}`}
      {...buttonProps}
    >
      <span aria-hidden="true">{recording ? "■" : "●"}</span>
      <span>{label}</span>
    </button>
  );
}
