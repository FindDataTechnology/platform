// Interactive human-facing previews for the Ability detail page.
//
// These are explicitly labelled "示意" demos. They never call backend APIs or
// pretend to write real records: they help a non-builder understand what an
// ability feels like before leaving for the real chat / pack entry point.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AbilityPresentationScenario, AbilityPreviewKind } from "../../lib/ability-presentation";

interface AbilityHumanPreviewProps {
  kind: AbilityPreviewKind;
  abilityName: string;
  scenarios: AbilityPresentationScenario[];
  highlights: string[];
  onUsePrompt: (prompt: string) => void;
}

function usePreviewLocale() {
  const { i18n } = useTranslation();
  const raw = (i18n.resolvedLanguage ?? i18n.language ?? "zh-CN").toLowerCase();
  return {
    raw,
    zh: raw.startsWith("zh"),
  };
}

function ChatPreview({
  abilityName,
  scenarios,
  highlights,
  onUsePrompt,
}: Omit<AbilityHumanPreviewProps, "kind">) {
  const { t } = useTranslation();
  const { zh } = usePreviewLocale();
  const seeded = useMemo(
    () =>
      scenarios.length
        ? scenarios
        : [
            {
              title: t("domainsPage.abilityCatalog.human.defaultScenarioTitle"),
              description: t("domainsPage.abilityCatalog.human.defaultScenarioDescription"),
              prompt: t("domainsPage.abilityCatalog.human.defaultScenarioPrompt", { ability: abilityName }),
            },
          ],
    [scenarios, t, abilityName],
  );
  const [selected, setSelected] = useState(0);
  const [input, setInput] = useState("");
  const active = seeded[Math.min(selected, seeded.length - 1)] ?? seeded[0];
  const [sentPrompt, setSentPrompt] = useState(active?.prompt || active?.title || "");
  const [sentTitle, setSentTitle] = useState(active?.title || "");

  const selectScenario = (index: number) => {
    const next = seeded[index];
    setSelected(index);
    setSentPrompt(next?.prompt || next?.title || "");
    setSentTitle(next?.title || "");
  };

  const submitPreview = () => {
    const prompt = input.trim() || active?.prompt || active?.title || "";
    if (!prompt) return;
    setSentPrompt(prompt);
    setSentTitle(zh ? t("domainsPage.abilityCatalog.human.customScenarioTitle") : "Custom preview");
    setInput("");
  };

  const responseLines = (highlights.length
    ? highlights
    : [t("domainsPage.abilityCatalog.human.defaultHighlight")]
  ).slice(0, 3);

  return (
    <div
      className="overflow-hidden rounded-xl border border-border bg-background"
      data-testid="ability-human-preview-chat"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2.5">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-primary/10 text-primary">对</span>
          {t("domainsPage.abilityCatalog.human.previewChatTitle")}
        </div>
        <span className="rounded-full border border-border px-2 py-0.5 text-[0.68rem] text-muted-foreground">
          {t("domainsPage.abilityCatalog.human.previewNotice")}
        </span>
      </div>
      <div className="grid min-h-[340px] md:grid-cols-[200px_1fr]">
        <aside className="hidden border-r border-border bg-muted/20 p-3 md:block">
          <div className="px-1 pb-2 font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
            {t("domainsPage.abilityCatalog.human.previewRecent")}
          </div>
          <div className="space-y-1">
            {seeded.map((scenario, index) => (
              <button
                key={`${scenario.title}:${index}`}
                type="button"
                onClick={() => selectScenario(index)}
                className={`w-full rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                  index === selected
                    ? "bg-background font-medium text-foreground shadow-sm"
                    : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                }`}
                data-testid={`ability-human-preview-session-${index}`}
              >
                <span className="line-clamp-2 leading-5">{scenario.title}</span>
              </button>
            ))}
          </div>
        </aside>
        <div className="flex min-w-0 flex-col">
          <div className="flex-1 space-y-3 p-4">
            <div className="flex flex-wrap gap-1.5">
              {seeded.map((scenario, index) => (
                <button
                  key={`chip:${scenario.title}:${index}`}
                  type="button"
                  onClick={() => selectScenario(index)}
                  className={`rounded-full border px-2.5 py-1 text-[0.72rem] transition-colors ${
                    index === selected
                      ? "border-primary/50 bg-primary/5 text-foreground"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {scenario.title}
                </button>
              ))}
            </div>
            <div className="ml-auto max-w-[88%] rounded-2xl rounded-br-sm bg-primary px-3.5 py-2.5 text-sm leading-6 text-primary-foreground">
              {sentPrompt || active?.prompt || active?.title}
            </div>
            <div className="max-w-[92%] rounded-2xl rounded-bl-sm border border-border bg-muted/30 px-3.5 py-2.5 text-sm leading-6 text-foreground">
              <div className="mb-1.5 text-xs font-medium text-muted-foreground">{sentTitle || active?.title}</div>
              <p>{active?.description || t("domainsPage.abilityCatalog.human.defaultScenarioDescription")}</p>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-[0.82rem] text-muted-foreground">
                {responseLines.map((line, index) => (
                  <li key={`${line}:${index}`}>{line}</li>
                ))}
              </ul>
            </div>
          </div>
          <div className="space-y-2.5 border-t border-border bg-muted/10 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submitPreview();
                  }
                }}
                placeholder={t("domainsPage.abilityCatalog.human.previewChatPlaceholder")}
                data-testid="ability-human-preview-chat-input"
                className="min-h-11 flex-1 rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary md:min-h-9"
              />
              <button
                type="button"
                onClick={submitPreview}
                data-testid="ability-human-preview-chat-send"
                className="inline-flex min-h-11 items-center rounded-md border border-border bg-background px-3 text-sm text-foreground hover:border-primary/50 hover:text-primary md:min-h-9"
              >
                {t("domainsPage.abilityCatalog.human.previewChatSend")}
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[0.72rem] text-muted-foreground">
                {t("domainsPage.abilityCatalog.human.previewChatNote")}
              </span>
              <button
                type="button"
                onClick={() => onUsePrompt(sentPrompt || active?.prompt || active?.title || "")}
                data-testid="ability-human-preview-chat-use"
                className="inline-flex min-h-11 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 md:min-h-9"
              >
                {t("domainsPage.abilityCatalog.human.previewChatUse")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function MeetingPreview({ abilityName, onUsePrompt }: Omit<AbilityHumanPreviewProps, "kind">) {
  const { t } = useTranslation();
  const { zh } = usePreviewLocale();
  const [step, setStep] = useState<"idle" | "recording" | "transcribing" | "ready" | "sent">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [confirmed, setConfirmed] = useState(false);

  const transcript = zh
    ? [
        "主持人：今天先确认展示面改造的范围，重点是让普通人先看懂能力能做什么。",
        "设计：首页先给一句话和三个典型场景，技术规格收到底部折叠。",
        "工程：chat 和 meeting 先做交互预览，其余能力走通用投影。",
        "主持人：结论是本周完成样板，再覆盖其余能力；待办由工程跟进。",
      ]
    : [
        "Host: Let's confirm the scope of the presentation update — help non-builders understand what each ability does first.",
        "Design: Start with one sentence and three scenarios; fold technical specs to the bottom.",
        "Engineering: Build interactive previews for chat and meeting first, then a generic projection for the rest.",
        "Host: Decision: finish the two samples this week, then cover the remaining abilities; engineering owns the follow-up.",
      ];
  const [minutes, setMinutes] = useState(
    zh
      ? "## 结论\n- 能力展示采用「一份能力，双面呈现」：机器读 manifest，人先看用途与场景。\n- chat 与 meeting 作为首批交互预览样板。\n\n## 待办\n- [ ] 工程：本周完成样板并覆盖其余能力的通用投影\n- [ ] 设计：复核预览区的文案与移动端布局"
      : "## Decisions\n- Abilities use one source with two projections: AI reads the manifest, people see purpose and scenarios first.\n- Chat and meeting are the first interactive preview samples.\n\n## Action items\n- [ ] Engineering: finish the samples this week and roll out the generic projection\n- [ ] Design: review preview copy and mobile layout",
  );

  useEffect(() => {
    if (step !== "recording") return;
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [step]);

  useEffect(() => {
    if (step !== "transcribing") return;
    const timer = window.setTimeout(() => setStep("ready"), 900);
    return () => window.clearTimeout(timer);
  }, [step]);

  const reset = () => {
    setStep("idle");
    setElapsed(0);
    setConfirmed(false);
  };
  const clock = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
  const activeStep = step === "idle" || step === "recording" ? 0 : step === "transcribing" ? 1 : 2;
  const steps = [
    t("domainsPage.abilityCatalog.human.previewMeetingStepRecord"),
    t("domainsPage.abilityCatalog.human.previewMeetingStepTranscript"),
    t("domainsPage.abilityCatalog.human.previewMeetingStepMinutes"),
  ];

  return (
    <div
      className="overflow-hidden rounded-xl border border-border bg-background"
      data-testid="ability-human-preview-meeting"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2.5">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-primary/10 text-primary">会</span>
          {t("domainsPage.abilityCatalog.human.previewMeetingTitle")}
        </div>
        <span className="rounded-full border border-border px-2 py-0.5 text-[0.68rem] text-muted-foreground">
          {t("domainsPage.abilityCatalog.human.previewNotice")}
        </span>
      </div>
      <div className="space-y-4 p-4">
        <ol className="flex flex-wrap items-center gap-2 text-xs">
          {steps.map((label, index) => (
            <li key={label} className="flex items-center gap-2">
              <span
                className={`inline-flex h-5 w-5 items-center justify-center rounded-full border text-[0.65rem] ${
                  index <= activeStep
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border text-muted-foreground"
                }`}
              >
                {index + 1}
              </span>
              <span className={index <= activeStep ? "text-foreground" : "text-muted-foreground"}>{label}</span>
              {index < steps.length - 1 ? <span className="text-muted-foreground/50">→</span> : null}
            </li>
          ))}
        </ol>

        {step === "idle" ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-muted/20 px-4 py-8 text-center">
            <p className="max-w-md text-sm leading-6 text-muted-foreground">
              {t("domainsPage.abilityCatalog.human.previewMeetingIdle")}
            </p>
            <button
              type="button"
              onClick={() => setStep("recording")}
              data-testid="ability-human-preview-meeting-start"
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary-foreground" />
              {t("domainsPage.abilityCatalog.human.previewMeetingStart")}
            </button>
          </div>
        ) : null}

        {step === "recording" ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-8 text-center">
            <div className="flex items-center gap-2 text-sm font-medium text-foreground">
              <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" />
              {t("domainsPage.abilityCatalog.human.previewMeetingRecording")}
              <span className="font-mono tabular-nums text-muted-foreground">{clock}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setStep("transcribing");
                setConfirmed(false);
              }}
              data-testid="ability-human-preview-meeting-stop"
              className="inline-flex min-h-11 items-center rounded-md border border-border bg-background px-4 text-sm text-foreground hover:border-primary/50 hover:text-primary"
            >
              {t("domainsPage.abilityCatalog.human.previewMeetingStop")}
            </button>
          </div>
        ) : null}

        {step === "transcribing" ? (
          <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-muted/20 px-4 py-10 text-sm text-muted-foreground">
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            {t("domainsPage.abilityCatalog.human.previewMeetingTranscribing")}
          </div>
        ) : null}

        {step === "ready" ? (
          <div className="space-y-3">
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-border p-3">
                <div className="mb-2 font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                  {t("domainsPage.abilityCatalog.human.previewMeetingTranscript")}
                </div>
                <ul className="space-y-2 text-[0.82rem] leading-6 text-muted-foreground">
                  {transcript.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-lg border border-border p-3">
                <label className="mb-2 block font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground" htmlFor="ability-human-meeting-minutes">
                  {t("domainsPage.abilityCatalog.human.previewMeetingMinutes")}
                </label>
                <textarea
                  id="ability-human-meeting-minutes"
                  value={minutes}
                  onChange={(event) => setMinutes(event.target.value)}
                  data-testid="ability-human-preview-meeting-minutes"
                  rows={8}
                  className="w-full resize-y rounded-md border border-border bg-background p-2.5 text-[0.82rem] leading-6 text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  data-testid="ability-human-preview-meeting-confirm"
                  className="h-4 w-4 accent-primary"
                />
                {t("domainsPage.abilityCatalog.human.previewMeetingConfirm")}
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={reset}
                  className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-sm text-muted-foreground hover:text-foreground"
                >
                  {t("domainsPage.abilityCatalog.human.previewMeetingReset")}
                </button>
                <button
                  type="button"
                  disabled={!confirmed}
                  onClick={() => setStep("sent")}
                  data-testid="ability-human-preview-meeting-send"
                  className="inline-flex min-h-11 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t("domainsPage.abilityCatalog.human.previewMeetingSend")}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {step === "sent" ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-8 text-center">
            <div className="text-sm font-medium text-foreground">
              {t("domainsPage.abilityCatalog.human.previewMeetingSent")}
            </div>
            <p className="max-w-md text-xs leading-5 text-muted-foreground">
              {t("domainsPage.abilityCatalog.human.previewMeetingSentHint")}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={reset}
                data-testid="ability-human-preview-meeting-reset"
                className="inline-flex min-h-11 items-center rounded-md border border-border bg-background px-3 text-sm text-foreground hover:border-primary/50 hover:text-primary"
              >
                {t("domainsPage.abilityCatalog.human.previewMeetingReset")}
              </button>
              <button
                type="button"
                onClick={() => onUsePrompt(`请用「${abilityName}」帮我准备一场周会的录音、转写和纪要流程。`)}
                className="inline-flex min-h-11 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90"
              >
                {t("domainsPage.abilityCatalog.human.previewChatUse")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function GenericPreview({ abilityName, scenarios, highlights, onUsePrompt }: Omit<AbilityHumanPreviewProps, "kind">) {
  const { t } = useTranslation();
  const { zh } = usePreviewLocale();
  const seeded: AbilityPresentationScenario[] = scenarios.length
    ? scenarios
    : highlights.slice(0, 3).map((highlight) => ({ title: highlight }));
  const [selected, setSelected] = useState(0);
  const active = seeded[Math.min(selected, seeded.length - 1)];
  const prompt =
    active?.prompt ||
    (zh
      ? `请用「${abilityName}」帮我完成：${active?.title || highlights[0] || abilityName}`
      : `Use "${abilityName}" to help me with: ${active?.title || highlights[0] || abilityName}`);

  return (
    <div
      className="rounded-xl border border-border bg-background p-4"
      data-testid="ability-human-preview-generic"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium text-foreground">{t("domainsPage.abilityCatalog.human.previewGenericTitle")}</div>
        <span className="rounded-full border border-border px-2 py-0.5 text-[0.68rem] text-muted-foreground">
          {t("domainsPage.abilityCatalog.human.previewGenericHint")}
        </span>
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_1.1fr]">
        <ul className="space-y-2">
          {seeded.map((scenario, index) => (
            <li key={`${scenario.title}:${index}`}>
              <button
                type="button"
                onClick={() => setSelected(index)}
                data-testid={`ability-human-preview-generic-item-${index}`}
                className={`w-full rounded-lg border p-3 text-left transition-colors ${
                  index === selected
                    ? "border-primary/50 bg-primary/5"
                    : "border-border hover:border-primary/30"
                }`}
              >
                <div className="text-sm font-medium text-foreground">{scenario.title}</div>
                {scenario.description ? (
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{scenario.description}</p>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-col justify-between rounded-lg border border-border bg-muted/20 p-3">
          <div>
            <div className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
              {t("domainsPage.abilityCatalog.human.previewPromptLabel")}
            </div>
            <p className="mt-2 text-sm leading-6 text-foreground">{prompt}</p>
          </div>
          <button
            type="button"
            onClick={() => onUsePrompt(prompt)}
            data-testid="ability-human-preview-generic-use"
            className="mt-4 inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 md:min-h-9"
          >
            {t("domainsPage.abilityCatalog.human.previewChatUse")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function AbilityHumanPreview(props: AbilityHumanPreviewProps) {
  if (props.kind === "chat") return <ChatPreview {...props} />;
  if (props.kind === "meeting") return <MeetingPreview {...props} />;
  return <GenericPreview {...props} />;
}
