// Meeting ability component surface (ADR-0038): editable AI minutes editor.
// Controlled component: host owns data loading/saving and i18n labels.
export interface MinutesEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave?: (value: string) => void;
  onCancel?: () => void;
  saving?: boolean;
  disabled?: boolean;
  placeholder?: string;
  saveLabel?: string;
  cancelLabel?: string;
  className?: string;
}

export function MinutesEditor({
  value,
  onChange,
  onSave,
  onCancel,
  saving = false,
  disabled = false,
  placeholder = "编辑会议纪要…",
  saveLabel = "保存纪要",
  cancelLabel = "取消",
  className = "",
}: MinutesEditorProps) {
  return (
    <div data-testid="meeting-minutes-editor" className={`flex flex-col gap-2 ${className}`}>
      <textarea
        data-testid="meeting-minutes-textarea"
        aria-label={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        disabled={disabled || saving}
        rows={8}
        className="w-full resize-y rounded-md border border-slate-300 bg-white p-3 text-sm leading-6 text-slate-800 disabled:opacity-60"
      />
      <div className="flex items-center gap-2">
        {onSave ? (
          <button
            type="button"
            data-testid="meeting-minutes-save"
            disabled={disabled || saving}
            onClick={() => onSave(value)}
            className="rounded-md border border-slate-900 bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {saving ? "保存中…" : saveLabel}
          </button>
        ) : null}
        {onCancel ? (
          <button
            type="button"
            data-testid="meeting-minutes-cancel"
            disabled={saving}
            onClick={onCancel}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}
