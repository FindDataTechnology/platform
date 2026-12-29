// Compact operations summary for the versioned ability registry. Renders
// read-only counts from GET /api/abilities/stats so operators can see the
// blast radius of capabilities, channels, mounts and executions at a glance.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersionedAbilityStats, type VersionedAbilityStats } from "@/lib/abilities-client";

export function AbilityOpsSummary() {
  const { t } = useTranslation();
  const [stats, setStats] = useState<VersionedAbilityStats | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    getVersionedAbilityStats()
      .then((next) => {
        if (alive) {
          setStats(next);
          setFailed(false);
        }
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (failed || !stats) return null;

  const tiles = [
    {
      key: "abilities",
      label: t("domainsPage.abilityCatalog.versioned.opsAbilities"),
      value: stats.abilities.total,
      hint: `${t("domainsPage.abilityCatalog.versioned.opsDeprecated")} ${stats.abilities.deprecated}`,
    },
    {
      key: "versions",
      label: t("domainsPage.abilityCatalog.versioned.opsVersions"),
      value: stats.versions.total,
      hint: `${t("domainsPage.abilityCatalog.versioned.opsChannelEvents")} ${stats.channelEvents}`,
    },
    {
      key: "channels",
      label: t("domainsPage.abilityCatalog.versioned.opsChannels"),
      value: stats.channels.total,
      hint: Object.entries(stats.channels.byChannel)
        .map(([name, count]) => `${name} ${count}`)
        .join(" · "),
    },
    {
      key: "mounts",
      label: t("domainsPage.abilityCatalog.versioned.opsMounts"),
      value: stats.mounts.total,
      hint: `${t("domainsPage.abilityCatalog.versioned.opsResident")} ${stats.mounts.resident} · ${t("domainsPage.abilityCatalog.versioned.opsSpawn")} ${stats.mounts.spawn}`,
    },
    {
      key: "executions",
      label: t("domainsPage.abilityCatalog.versioned.opsExecutions"),
      value: stats.executions.total,
      hint: `${t("domainsPage.abilityCatalog.versioned.opsLast30d")} ${stats.executions.last30d}`,
    },
    {
      key: "relations",
      label: t("domainsPage.abilityCatalog.versioned.opsRelations"),
      value: stats.relations,
      hint: Object.entries(stats.executions.byHarness)
        .map(([name, count]) => `${name} ${count}`)
        .join(" · "),
    },
  ];

  return (
    <div
      className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-muted/20 p-3 text-xs md:grid-cols-3 xl:grid-cols-6"
      data-testid="ability-ops-summary"
    >
      <div className="col-span-full text-xs font-medium text-foreground">
        {t("domainsPage.abilityCatalog.versioned.opsTitle")}
      </div>
      {tiles.map((tile) => (
        <div
          key={tile.key}
          className="rounded-md border border-border bg-background p-2"
          data-testid={`ability-ops-${tile.key}`}
        >
          <div className="text-[0.68rem] text-muted-foreground">{tile.label}</div>
          <div className="mt-0.5 font-mono text-base text-foreground">{tile.value}</div>
          {tile.hint ? (
            <div className="mt-0.5 truncate font-mono text-[0.62rem] text-muted-foreground" title={tile.hint}>
              {tile.hint}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
