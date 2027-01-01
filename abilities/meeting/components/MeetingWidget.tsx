// Meeting ability composite widget (ADR-0038): host mounts it in a pack page
// or dashboard and injects the capture dialog via captureSlot (no private API).
import type { ReactNode } from "react";
import { MinutesEditor, type MinutesEditorProps } from "./MinutesEditor";
import { RecordingButton } from "./RecordingButton";

export interface MeetingWidgetProps {
  title?: string;
  description?: string;
  recording?: boolean;
  busy?: boolean;
  disabled?: boolean;
  startLabel?: string;
  stopLabel?: string;
  onToggleRecording?: () => void;
  minutes?: MinutesEditorProps;
  captureSlot?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export function MeetingWidget({
  title = "会议录音与纪要",
  description = "录制当前会议语音，结束后生成逐字稿与可编辑 AI 纪要。",
  recording = false,
  busy = false,
  disabled = false,
  startLabel = "开始会议录音",
  stopLabel = "收起会议录音",
  onToggleRecording,
  minutes,
  captureSlot,
  children,
  className = "",
}: MeetingWidgetProps) {
  return (
    <section data-testid="meeting-capture-widget" className={`rounded-lg border border-slate-200 bg-white p-4 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <p className="mt-1 text-xs leading-5 text-slate-500">{description}</p>
        </div>
        {onToggleRecording ? (
          <RecordingButton
            recording={recording}
            busy={busy}
            disabled={disabled}
            startLabel={startLabel}
            stopLabel={stopLabel}
            onToggle={onToggleRecording}
          />
        ) : null}
      </div>
      {minutes ? (
        <div className="mt-4">
          <MinutesEditor {...minutes} />
        </div>
      ) : null}
      {captureSlot ? <div className="mt-3">{captureSlot}</div> : null}
      {children}
    </section>
  );
}
