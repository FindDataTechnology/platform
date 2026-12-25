// Settings → Workbench layout (openspec: layout-configuration). The admin face
// for the deployment layer: choose the deployment default preset, assign a
// preset per business role, and toggle per-surface terminal hiding.
//
// The slug lists come from the shared registry (packages/core) so the editor
// can never offer a surface the resolver does not know. Saves are partial
// patches onto the stored document; the server validates whole-write-or-nothing.
//
// facetize-settings-surface 4.3: the two per-role lists become kit `DataTable`s
// (the section title is the column header, one row per business role), and a
// failed read renders kit `ErrorState` instead of a form built from defaults —
// the old code drew an editable form over a failed GET, which the surface spec
// forbids (a failure may not look like an empty configuration). **Hidden
// surfaces stay chips**: that cloud is a multi-select control, and the kit has
// no toggle-group (G7); a checkbox-per-surface table would turn three chip rows
// into ~28 rows. Edit rules moved to ./layout-view.ts and are node --test'd.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Lock } from "lucide-react";
import {
  DataTable,
  ErrorState,
  LoadingState,
  type DataTableColumn,
} from "@finddatatechnology/facet-components";
import {
  AGENTS_TAB_SURFACES,
  BOARD_LINES,
  BUSINESS_ROLES,
  NAV_SURFACES,
  SETTINGS_SURFACES,
} from "@platform/core";

import { cn } from "@/lib/utils";
import { hideable, toggleHidden, withRoleValue } from "./layout-view";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";

interface LayoutConfig {
  defaultPreset: string | null;
  rolePresets: Record<string, string>;
  hidden: string[];
  // Landings (add-role-landing-board): where users start. Validated server-side
  // (invalid values are rejected, never silently stored), so this face only has
  // to offer choices that can validate.
  defaultLanding: string | null;
  roleLandings: Record<string, string>;
}

const FACTORY_PRESETS = ["standard-snapshot", "simple"] as const;

const selectCls =
  "rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none";

// Surface label keys, client-side (labels are presentation; the registry
// carries slug + i18n key and the nav labels already exist under `nav.*`).
const NAV_LABEL_KEYS: Record<string, string> = {
  chat: "nav.chat",
  knowledge: "nav.knowledge",
  resources: "nav.resources",
  agents: "nav.agents",
  apps: "nav.apps",
  tasks: "nav.tasks",
  fleet: "nav.fleet",
  blueprints: "nav.blueprints",
};

export function LayoutSection() {
  const { t } = useTranslation();
  // Board names ride the same localized brand nouns as the App Center
  // (appCenter.line.*.name); unknown/deployment-only ids fall back to the slug.
  const boardLabel = (line: string) => t(`appCenter.line.${line}.name`, { defaultValue: line });
  const [config, setConfig] = useState<LayoutConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/layout/config");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setConfig(await res.json());
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patch = useCallback(async (body: Partial<LayoutConfig>) => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/layout/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setConfig(data);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setSaving(false);
    }
  }, []);

  const hidden = useMemo(() => new Set(config?.hidden ?? []), [config]);
  const roleRows = useMemo(() => BUSINESS_ROLES.map((role) => ({ role })), []);

  if (loading || !config) {
    return (
      <div className="flex flex-col gap-4 p-4 md:p-6" data-testid="layout-section">
        {loading ? (
          <LoadingState type="card" label={t("settings.layout.loading")} testId="layout-loading" />
        ) : (
          <ErrorState
            message={t("state.unavailable.hint")}
            details={error || undefined}
            onRetry={() => void load()}
            labels={{ retry: t("state.unavailable.retry") }}
            testId="layout-error"
          />
        )}
      </div>
    );
  }

  const rolePresetColumns: DataTableColumn<{ role: string }>[] = [
    {
      key: "role",
      header: "",
      width: 180,
      render: (row) => <span className="text-sm text-foreground">{t(`roles.slug.${row.role}`)}</span>,
    },
    {
      key: "preset",
      header: t("settings.layout.rolePresets"),
      render: (row) => (
        <Select unstyled
          className={cn(selectCls, "w-full")}
          data-testid={`layout-role-preset-${row.role}`}
          value={config.rolePresets?.[row.role] ?? ""}
          disabled={saving}
          onChange={(e) => void patch({ rolePresets: withRoleValue(config.rolePresets, row.role, e.target.value) })}
        >
          <option value="">{t("settings.layout.roleInherit")}</option>
          {FACTORY_PRESETS.map((slug) => (
            <option key={slug} value={slug}>
              {t(`settings.layout.presets.${slug}`)}
            </option>
          ))}
        </Select>
      ),
    },
  ];

  const roleLandingColumns: DataTableColumn<{ role: string }>[] = [
    {
      key: "role",
      header: "",
      width: 180,
      render: (row) => <span className="text-sm text-foreground">{t(`roles.slug.${row.role}`)}</span>,
    },
    {
      key: "landing",
      header: t("settings.layout.roleLandings"),
      render: (row) => (
        <Select unstyled
          className={cn(selectCls, "w-full")}
          data-testid={`layout-role-landing-${row.role}`}
          value={config.roleLandings?.[row.role] ?? ""}
          disabled={saving}
          onChange={(e) => void patch({ roleLandings: withRoleValue(config.roleLandings, row.role, e.target.value) })}
        >
          <option value="">{t("settings.layout.landingInherit")}</option>
          {NAV_SURFACES.map((entry) => (
            <option key={entry.slug} value={`/${entry.slug}`}>
              {t(NAV_LABEL_KEYS[entry.slug] ?? `nav.${entry.slug}`, { defaultValue: entry.slug })}
            </option>
          ))}
          {BOARD_LINES.map((line) => (
            <option key={`board-${line}`} value={`/boards/${line}`}>
              {t("settings.layout.landingBoard", { line: boardLabel(line) })}
            </option>
          ))}
        </Select>
      ),
    },
  ];

  return (
    <div className="space-y-6 p-4 md:p-6" data-testid="layout-section">
      <p className="text-sm text-muted-foreground">{t("settings.layout.intro")}</p>
      {error ? (
        <p className="text-sm text-destructive" data-testid="layout-error">
          {error}
        </p>
      ) : null}

      {/* Deployment default preset */}
      <div className="space-y-2">
        <label className="text-sm font-medium text-foreground" htmlFor="layout-default-preset">
          {t("settings.layout.defaultPreset")}
        </label>
        <Select unstyled
          id="layout-default-preset"
          className={selectCls}
          data-testid="layout-default-preset"
          value={config?.defaultPreset ?? "standard-snapshot"}
          disabled={saving}
          onChange={(e) => void patch({ defaultPreset: e.target.value })}
        >
          {FACTORY_PRESETS.map((slug) => (
            <option key={slug} value={slug}>
              {t(`settings.layout.presets.${slug}`)}
            </option>
          ))}
        </Select>
        <p className="text-xs text-muted-foreground">{t("settings.layout.defaultPresetHint")}</p>
      </div>

      {/* Per-role preset */}
      <div className="space-y-2">
        <div className="text-sm font-medium text-foreground">{t("settings.layout.rolePresets")}</div>
        <p className="text-xs text-muted-foreground">{t("settings.layout.rolePresetsHint")}</p>
        <DataTable
          columns={rolePresetColumns}
          data={roleRows}
          rowKey={(row) => row.role}
          testId="layout-role-presets"
        />
      </div>

      {/* Delivery landing (add-role-landing-board): where a user who has no
          role-specific landing starts. Empty = 对话. */}
      <div className="space-y-2">
        <label className="text-sm font-medium text-foreground" htmlFor="layout-default-landing">
          {t("settings.layout.defaultLanding")}
        </label>
        <Select unstyled
          id="layout-default-landing"
          className={selectCls}
          data-testid="layout-default-landing"
          value={config?.defaultLanding ?? ""}
          disabled={saving}
          onChange={(e) => void patch({ defaultLanding: e.target.value || null })}
        >
          <option value="">{t("settings.layout.landingChat")}</option>
          {NAV_SURFACES.map((entry) => (
            <option key={entry.slug} value={`/${entry.slug}`}>
              {t(NAV_LABEL_KEYS[entry.slug] ?? `nav.${entry.slug}`, { defaultValue: entry.slug })}
            </option>
          ))}
          {BOARD_LINES.map((line) => (
            <option key={`board-${line}`} value={`/boards/${line}`}>
              {t("settings.layout.landingBoard", { line: boardLabel(line) })}
            </option>
          ))}
        </Select>
        <p className="text-xs text-muted-foreground">{t("settings.layout.defaultLandingHint")}</p>
      </div>

      {/* Per-role landing */}
      <div className="space-y-2">
        <div className="text-sm font-medium text-foreground">{t("settings.layout.roleLandings")}</div>
        <p className="text-xs text-muted-foreground">{t("settings.layout.roleLandingsHint")}</p>
        <DataTable
          columns={roleLandingColumns}
          data={roleRows}
          rowKey={(row) => row.role}
          testId="layout-role-landings"
        />
      </div>

      {/* Terminal hiding */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <Lock className="h-3.5 w-3.5" />
          {t("settings.layout.hiddenSurfaces")}
        </div>
        <p className="text-xs text-muted-foreground">{t("settings.layout.hiddenSurfacesHint")}</p>
        <div className="space-y-3">
          {[
            { title: t("settings.layout.groupNav"), surfaces: NAV_SURFACES, labelKeys: NAV_LABEL_KEYS },
            { title: t("settings.layout.groupSettings"), surfaces: SETTINGS_SURFACES, labelKeys: null },
            { title: t("settings.layout.groupAgentsTabs"), surfaces: AGENTS_TAB_SURFACES, labelKeys: null },
          ].map((group) => (
            <div key={group.title}>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground/70">
                {group.title}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {hideable(group.surfaces).map((s) => {
                    const isHidden = hidden.has(s.slug);
                    const label = group.labelKeys
                      ? t(group.labelKeys[s.slug] ?? s.i18nKey)
                      : s.container === "settings"
                        ? t(`settings.sections.${s.slug}`)
                        : t(`roles.slug.${s.slug}`, { defaultValue: s.slug });
                    return (
                      <Button variant="bare"
                        key={s.slug}
                        type="button"
                        aria-pressed={isHidden}
                        disabled={saving}
                        data-testid={`layout-hide-${s.slug}`}
                        onClick={() => void patch({ hidden: toggleHidden(config.hidden ?? [], s.slug) })}
                        className={cn(
                          "rounded-full border px-2.5 py-0.5 text-xs",
                          isHidden
                            ? "border-destructive/60 bg-destructive/10 text-destructive"
                            : "border-border text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {label}
                      </Button>
                    );
                  })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
