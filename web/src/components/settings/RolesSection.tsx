// Settings → User roles (openspec: role-system). The admin surface for
// business-role assignment: every known user with their primary role,
// secondary roles and the orthogonal admin flag. One row edit = one PUT of
// the whole assignment (server replaces wholesale, mirrors the route).
//
// The section is admin-gated in sections.ts when auth is on; when auth is off
// the machine owner sees it too, exactly like the REST gate (requireAdmin is
// open without auth). Role labels resolve through the i18n bundle keyed by
// slug so the copy follows the locale while slugs stay stable.
//
// facetize-settings-surface 2.2: the list is the kit DataTable (loading /
// empty / error come from it) and the controls live in `render` cells because
// `rowActions` cannot host a <select> (G4). Every edit still saves immediately —
// the change's own spec keeps observable behavior identical, so no confirm step
// is invented here; the kit ConfirmDialog remains the only form a future change
// may add one in (see notes/section-kit-map.md, 2.2). No new copy is
// introduced: the headers reuse the keys the section already had.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";
import { DataTable, type DataTableColumn } from "@finddatatechnology/facet-components";
import { cn } from "@/lib/utils";
import {
  assignmentPayload,
  secondaryChoices,
  toggleSecondary,
  type AssignmentLike,
} from "./roles-view";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";

interface RoleInfo {
  slug: string;
  labelKey: string;
}

type AssignmentRow = AssignmentLike;

const selectCls =
  "rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none";

export function RolesSection() {
  const { t } = useTranslation();
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [rows, setRows] = useState<AssignmentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [savingEmail, setSavingEmail] = useState<string | null>(null);

  const roleLabel = useCallback(
    (slug: string) => {
      const entry = roles.find((r) => r.slug === slug);
      return entry ? t(entry.labelKey) : slug;
    },
    [roles, t],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [rolesRes, listRes] = await Promise.all([
        fetch("/api/roles"),
        fetch("/api/roles/assignments"),
      ]);
      if (!listRes.ok) throw new Error(`HTTP ${listRes.status}`);
      const rolesBody = await rolesRes.json();
      const listBody = await listRes.json();
      setRoles(
        (rolesBody?.roles ?? []).map((slug: string) => ({ slug, labelKey: `roles.slug.${slug}` })),
      );
      setRows(listBody?.assignments ?? []);
    } catch (err) {
      setLoadError(String(err instanceof Error ? err.message : err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(
    async (row: AssignmentRow, patch: Partial<AssignmentRow>) => {
      setSavingEmail(row.email);
      setSaveError("");
      try {
        const res = await fetch(`/api/roles/assignments/${encodeURIComponent(row.email)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(assignmentPayload(row, patch)),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error || `HTTP ${res.status}`);
        }
        const saved = await res.json();
        setRows((prev) => prev.map((r) => (r.email === row.email ? { ...r, ...saved } : r)));
      } catch (err) {
        setSaveError(String(err instanceof Error ? err.message : err));
      } finally {
        setSavingEmail(null);
      }
    },
    [],
  );

  const renderPrimary = (row: AssignmentRow, mobile = false, extraClass?: string) => (
    <Select
      unstyled
      className={cn(selectCls, extraClass)}
      aria-label={t("settings.roles.primaryLabel")}
      value={row.primary}
      disabled={savingEmail === row.email}
      onChange={(e) => void save(row, { primary: e.target.value })}
      data-testid={`${mobile ? "roles-mobile-primary" : "roles-primary"}-${row.email}`}
    >
      {roles.map((r) => (
        <option key={r.slug} value={r.slug}>
          {roleLabel(r.slug)}
        </option>
      ))}
    </Select>
  );

  const renderSecondary = (row: AssignmentRow, mobile = false) => {
    const choices = secondaryChoices(
      roles.map((r) => r.slug),
      row.primary,
    );
    if (choices.length === 0) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5" data-testid={`${mobile ? "roles-mobile-secondary" : "roles-secondary"}-${row.email}`}>
        {choices.map((slug) => {
          const active = row.secondary.includes(slug);
          return (
            <Button variant="bare"
              key={slug}
              type="button"
              disabled={savingEmail === row.email}
              aria-pressed={active}
              onClick={() => void save(row, { secondary: toggleSecondary(row.secondary, slug) })}
              className={cn(
                "rounded-full border px-2.5 py-0.5 text-xs",
                active
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {roleLabel(slug)}
            </Button>
          );
        })}
      </div>
    );
  };

  const renderAdmin = (row: AssignmentRow, mobile = false) => (
    <Button variant="bare"
      type="button"
      disabled={savingEmail === row.email}
      aria-pressed={row.admin}
      onClick={() => void save(row, { admin: !row.admin })}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs",
        row.admin
          ? "border-primary bg-primary/10 text-foreground"
          : "border-border text-muted-foreground hover:text-foreground",
      )}
      data-testid={`${mobile ? "roles-mobile-admin" : "roles-admin"}-${row.email}`}
    >
      <ShieldCheck className="h-3.5 w-3.5" />
      {t("settings.roles.adminLabel")}
    </Button>
  );

  const columns: DataTableColumn<AssignmentRow>[] = [
    {
      key: "email",
      header: "",
      render: (row) => (
        <span
          className={cn(
            "block truncate text-sm text-foreground",
            savingEmail === row.email && "opacity-60",
          )}
          data-testid={`roles-row-${row.email}`}
        >
          {row.email}
        </span>
      ),
    },
    {
      key: "primary",
      header: t("settings.roles.primaryLabel"),
      width: 170,
      render: (row) => renderPrimary(row),
    },
    {
      key: "secondary",
      header: "",
      width: 280,
      render: (row) => renderSecondary(row),
    },
    {
      key: "admin",
      header: t("settings.roles.adminLabel"),
      width: 120,
      render: (row) => renderAdmin(row),
    },
  ];

  const table = (
    <DataTable
      columns={columns}
      data={rows}
      rowKey={(row) => row.email}
      loading={loading}
      error={
        loadError ? { message: loadError, onRetry: () => void load() } : null
      }
      emptyState={{ title: t("settings.roles.empty") }}
      labels={{ loading: t("settings.roles.loading"), retry: t("common.retry") }}
      testId="roles-table"
    />
  );

  return (
    <div className="space-y-4 p-4 md:p-6" data-testid="roles-section">
      <p className="text-sm text-muted-foreground">{t("settings.roles.intro")}</p>
      {saveError ? (
        <p className="text-sm text-destructive" data-testid="roles-save-error">
          {saveError}
        </p>
      ) : null}
      {!loading && !loadError && rows.length === 0 ? (
        // The table's fixed column widths (170+280+120) exceed the 390px
        // settings sheet, which would center this empty copy inside a 570px
        // cell and clip it. A settled empty list gets a plain full-width card.
        <div
          className="rounded-lg border border-border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
          data-testid="roles-table-empty"
        >
          {t("settings.roles.empty")}
        </div>
      ) : !loading && !loadError && rows.length > 0 ? (
        <>
          {/* Under 640px the fixed-width table can only be read by dragging it
              sideways, so a populated list gets a full-width card stack with
              the same controls and its own testids; desktop keeps the table. */}
          <div className="space-y-2 sm:hidden" data-testid="roles-mobile-list">
            {rows.map((row) => {
              const hasSecondary = secondaryChoices(roles.map((r) => r.slug), row.primary).length > 0;
              return (
                <div
                  key={row.email}
                  className="space-y-2.5 rounded-lg border border-border bg-card p-3"
                  data-testid={`roles-mobile-card-${row.email}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        "min-w-0 truncate text-sm font-medium text-foreground",
                        savingEmail === row.email && "opacity-60",
                      )}
                      data-testid={`roles-mobile-email-${row.email}`}
                    >
                      {row.email}
                    </span>
                    {renderAdmin(row, true)}
                  </div>
                  <label className="flex items-center gap-2 text-xs">
                    <span className="w-20 shrink-0 text-muted-foreground">{t("settings.roles.primaryLabel")}</span>
                    {renderPrimary(row, true, "min-w-0 flex-1")}
                  </label>
                  {hasSecondary ? (
                    <div className="flex items-start gap-2 text-xs">
                      <span className="w-20 shrink-0 pt-1 text-muted-foreground">{t("settings.roles.secondaryLabel")}</span>
                      {renderSecondary(row, true)}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="hidden sm:block">{table}</div>
        </>
      ) : (
        table
      )}
    </div>
  );
}
