/**
 * @deprecated Frozen old primitive (component-library-base-ui 5.2).
 * New code must use `@finddatatechnology/facet-components`; this file’s
 * destination is listed in docs/component-library-migration.md. Existing
 * imports only shrink — design-lint’s `frozen-old-primitive` rule refuses a new
 * `@/components/ui/*` import and names the offending file.
 */
import { Skeleton } from "@/components/ui/states-kit"
import { cn } from "@/lib/utils"

// RouteSkeleton — the Suspense fallback for every lazy page (openspec:
// loading-state-sweep). It mirrors PageShell's header/body spacing so the
// content column does not move when the real page takes over. Copy-free on
// purpose: a skeleton owes no strings.
export function RouteSkeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn("flex h-full flex-col overflow-hidden", className)}
      aria-busy="true"
      data-testid="route-skeleton"
    >
      <header className="flex shrink-0 items-start justify-between gap-4 px-4 pb-3 pl-12 pt-4 md:px-6 md:pl-6">
        <div className="w-full max-w-md min-w-0">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="mt-2 h-4 w-64" />
        </div>
        <Skeleton className="h-8 w-24 shrink-0" />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 md:px-6">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={`route-skeleton-card-${i}`} className="h-24" />
          ))}
        </div>
      </div>
    </div>
  )
}
