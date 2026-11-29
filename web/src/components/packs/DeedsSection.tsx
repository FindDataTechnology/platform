// DeedsSection —「做过什么」的只读读面（surface-abilities-and-deeds）。
//
// 只消费服务端的 `PackDeeds` 投影，不自行取数、不编排顺序（服务端已按可信度
// 排序）。空数组就是「尚无实测记录」——这是诚实空态，不是待填充的占位。
// 模板形态另行标注「尚无可追溯的运行实绩」，绝不把模板讲成跑过的实例。
import { useTranslation } from "react-i18next";
import type { PackDeeds, PackDeed } from "@/lib/packs-api";

function when(at?: number): string {
  return at ? new Date(at).toLocaleString() : "";
}

function DeedRow({ deed }: { deed: PackDeed }) {
  const { t } = useTranslation();
  if (deed.kind === "verification") {
    return (
      <li className="rounded-md border border-border px-3 py-2 text-xs">
        <span className="font-medium text-foreground">
          {deed.status === "passed" ? t("packDeeds.verificationPassed") : t("packDeeds.verificationFailed")}
        </span>
        {deed.total ? <span className="text-muted-foreground"> · {deed.passed ? `${deed.total}/${deed.total}` : `0/${deed.total}`}</span> : null}
        {deed.at ? <span className="text-muted-foreground"> · {when(deed.at)}</span> : null}
      </li>
    );
  }
  if (deed.kind === "report") {
    const slots = deed.slotValues ? Object.entries(deed.slotValues) : [];
    return (
      <li className="rounded-md border border-border px-3 py-2 text-xs">
        <span className="font-medium text-foreground">{t("packDeeds.report")}</span>
        {slots.length > 0 ? (
          <span className="ml-1 font-mono text-muted-foreground">
            {slots.map(([k, v]) => `${k}=${String(v)}`).join(" · ")}
          </span>
        ) : null}
        {deed.blockers && deed.blockers.length > 0 ? (
          <span className="ml-1 text-muted-foreground"> · ⚠ {deed.blockers.join("; ")}</span>
        ) : null}
        {deed.at ? <span className="text-muted-foreground"> · {when(deed.at)}</span> : null}
      </li>
    );
  }
  if (deed.kind === "usage") {
    const days = deed.windowDays ?? 30;
    return (
      <li className="rounded-md border border-border px-3 py-2 text-xs">
        <span className="text-foreground">
          {deed.activeUsers
            ? t("packDeeds.usageWithUsers", { days, turns: deed.turns ?? 0, users: deed.activeUsers })
            : t("packDeeds.usage", { days, turns: deed.turns ?? 0 })}
        </span>
        {deed.at ? <span className="text-muted-foreground"> · {when(deed.at)}</span> : null}
      </li>
    );
  }
  // adoption
  const d = deed.deployments ?? 0;
  const s = deed.subscribers ?? 0;
  const text = d > 0 && s > 0 ? t("packDeeds.adoption", { deployments: d, subscribers: s })
    : d > 0 ? t("packDeeds.adoptionDeploy", { deployments: d })
      : t("packDeeds.adoptionSubs", { subscribers: s });
  return (
    <li className="rounded-md border border-border px-3 py-2 text-xs">
      <span className="text-foreground">{text}</span>
      {deed.at ? <span className="text-muted-foreground"> · {when(deed.at)}</span> : null}
    </li>
  );
}

export function DeedsSection({ deeds, anchor, testId = "pack-deeds" }: {
  deeds: PackDeeds | null;
  anchor?: string;
  testId?: string;
}) {
/** The deeds list alone (rows or an honest empty line), without the section
 *  heading. Reused by the spec sheet's team dual view so both surfaces render
 *  the same content from the same projection. */
export function DeedsList({ deeds, testId = "deeds-list" }: { deeds: PackDeeds | null; testId?: string }) {
  const { t } = useTranslation();
  const rows = deeds?.deeds ?? [];
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid={`${testId}-empty`}>
        {deeds?.mode === "template" ? t("packDeeds.templateNote") : t("packDeeds.empty")}
      </p>
    );
  }
  return (
    <ul className="space-y-1.5">
      {rows.map((deed) => (
        <DeedRow key={`${deed.kind}-${deed.postId ?? deed.at ?? "na"}`} deed={deed} />
      ))}
    </ul>
  );
}

export function DeedsSection({ deeds, anchor, testId = "pack-deeds" }: {
  deeds: PackDeeds | null;
  anchor?: string;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <section data-section={anchor} data-testid={testId} className="mt-8">
      <h2 className="mb-2 text-lg font-semibold">{t("packDeeds.title")}</h2>
      <DeedsList deeds={deeds} testId={`${testId}-list`} />
    </section>
  );
}
