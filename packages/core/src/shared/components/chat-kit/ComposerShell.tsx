// ComposerShell — the one frame every conversation input renders through
// (openspec: unify-conversation-surface 2.3).
//
// The shell owns the outer surface, drag/drop affordance and the bordered
// input card. Hosts keep their own slot implementations — voice, attachments,
// control strip, mention/autocomplete — and pass them in:
//
//   above        outside the card, above it (room: attachment chips + voice)
//   leading      inside the card, before the input (PlanDock / room buttons)
//   attachments  inside the card, chips row (chat)
//   status       inside the card, voice/mention state line (chat)
//   children     the input body (textarea + hidden inputs) — host owns keys
//   controls     after the input (ControlStrip / room send)
//
// Drag/drop is shared here so both hosts agree on the gesture; omit
// `onDropFiles` to disable it.
import { useState } from "react";
import { cn } from "../../lib/utils";

export interface ComposerShellProps {
  above?: React.ReactNode;
  leading?: React.ReactNode;
  attachments?: React.ReactNode;
  status?: React.ReactNode;
  children: React.ReactNode;
  controls?: React.ReactNode;
  onDropFiles?: (files: File[]) => void;
  dropHint?: React.ReactNode;
  layout?: "row" | "column";
  className?: string;
  dragClassName?: string;
  cardClassName?: string;
}

const LAYOUT = {
  column: "flex flex-col gap-2",
  row: "flex items-end gap-1.5",
} as const;

export function ComposerShell({
  above,
  leading,
  attachments,
  status,
  children,
  controls,
  onDropFiles,
  dropHint,
  layout = "row",
  className,
  dragClassName,
  cardClassName,
}: ComposerShellProps) {
  const [drag, setDrag] = useState(false);
  const droppable = !!onDropFiles;
  return (
    <div
      className={cn("relative", className, drag && dragClassName)}
      onDragOver={
        droppable
          ? (e) => {
              e.preventDefault();
              setDrag(true);
            }
          : undefined
      }
      onDragLeave={
        droppable
          ? (e) => {
              if (e.target === e.currentTarget) setDrag(false);
            }
          : undefined
      }
      onDrop={
        droppable
          ? (e) => {
              e.preventDefault();
              setDrag(false);
              const files = [...(e.dataTransfer?.files ?? [])];
              if (files.length) onDropFiles(files);
            }
          : undefined
      }
    >
      {above}
      <div className={cn(LAYOUT[layout], cardClassName)}>
        {leading}
        {attachments}
        {status}
        {children}
        {controls}
      </div>
      {drag && dropHint}
    </div>
  );
}
