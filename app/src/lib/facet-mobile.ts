// FACET multi-machine control-plane client (mobile-clients).
//
// The phone never dials a machine directly: it talks to FACET's mobile plane
// (/api/facet/mobile/{machines,projects,work}) with its paired "app" Bearer,
// and FACET routes each project job to a node that hosts it. Pure + injected
// fetch so node tests pin the contract without React Native.
//
//   GET  /api/facet/mobile/machines        online/stale nodes + projects + harness
//   GET  /api/facet/mobile/projects        project -> hosting nodes + recent tasks
//   POST /api/facet/mobile/work            {project, prompt, node?, harness?, title?}
//   GET  /api/facet/mobile/work?project=   recent tasks
//   GET  /api/facet/mobile/work/:taskId    task + output + ledger
//   POST /api/facet/mobile/work/:taskId/cancel

export const FACET_DEFAULT_BASE = "https://facet.finddatatech.cloud";

export interface FacetMachine {
  node: string;
  nodeId?: string;
  hostname?: string | null;
  os?: string | null;
  capabilities?: string[];
  projects?: string[];
  harness?: string | null;
  status: string;
  heartbeatAt?: string | null;
  currentTask?: { id: string; project: string | null } | null;
}

export interface FacetProjectMachine {
  node: string;
  status: string;
  harness?: string | null;
}

export interface FacetProjectRecent {
  id: string;
  title: string;
  state: string;
  at?: string | null;
}

export interface FacetProject {
  project: string;
  hosted: boolean;
  online: boolean;
  machines: FacetProjectMachine[];
  recent: FacetProjectRecent[];
}

export interface FacetTask {
  id: string;
  title: string;
  project: string | null;
  prompt?: string | null;
  harness?: string | null;
  requestedBy?: string | null;
  state: string;
  stateReason?: string | null;
  paused?: boolean;
  node?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  lastRunAt?: string | null;
  lastRunState?: string | null;
  verdict?: unknown;
  error?: unknown;
}

export interface FacetTaskDetail {
  task: FacetTask;
  output: string | null;
}

export interface FacetWorkInput {
  project: string;
  prompt: string;
  node?: string;
  harness?: string;
  title?: string;
  timeoutSec?: number;
}

export interface FacetMobileClient {
  machines(): Promise<{ machines: FacetMachine[] }>;
  projects(): Promise<{ projects: FacetProject[] }>;
  work(input: FacetWorkInput): Promise<{ taskId: string; task: FacetTask; node: string | null; harness: string | null }>;
  tasks(project?: string): Promise<{ tasks: FacetTask[] }>;
  task(taskId: string): Promise<FacetTaskDetail>;
  cancel(taskId: string): Promise<{ task: FacetTask }>;
}

export type FacetMobileErrorCode =
  | "no_base"
  | "unauthorized"
  | "unreachable"
  | "http"
  | string;

export class FacetMobileError extends Error {
  code: FacetMobileErrorCode;
  status: number;
  constructor(message: string, opts: { code?: FacetMobileErrorCode; status?: number } = {}) {
    super(message);
    this.name = "FacetMobileError";
    this.code = opts.code ?? "http";
    this.status = opts.status ?? 0;
  }
}

export function normalizeFacetBase(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  return s.replace(/\/+$/, "");
}

// A task in one of these states will not move again; the detail view hides
// Cancel and the list stops polling a terminal row for a verdict.
export function isTerminalTaskState(state: unknown): boolean {
  return state === "committed" || state === "predicate_failed" || state === "abandoned" || state === "not_executed";
}

// Stable i18n key suffix for any thrown error (facetWork.errors.<code>).
export function facetErrorCode(err: unknown): string {
  if (err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string") {
    const code = (err as { code: string }).code;
    if (code === "NO_TASK") return "no_task";
    if (["no_base", "unauthorized", "unreachable", "http", "invalid_request", "project_unhosted", "node_unavailable", "project_node_offline", "harness_mismatch", "harness_unknown"].includes(code)) {
      return code;
    }
  }
  return "unknown";
}

interface FetchLike {
  (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
  }>;
}

export function createFacetMobileClient({
  baseUrl,
  token,
  fetchImpl,
}: {
  baseUrl: string;
  token: string;
  fetchImpl?: FetchLike;
}): FacetMobileClient {
  const base = normalizeFacetBase(baseUrl);
  const doFetch: FetchLike = fetchImpl ?? ((url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<FetchLike>);

  async function call(path: string, opts: { method?: string; body?: unknown } = {}): Promise<Record<string, unknown>> {
    if (!base) throw new FacetMobileError("facet base url missing", { code: "no_base" });
    if (!token) throw new FacetMobileError("not paired with facet", { code: "unauthorized", status: 401 });
    const hasBody = opts.body !== undefined;
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await doFetch(base + path, {
        method: opts.method ?? "GET",
        headers: {
          authorization: `Bearer ${token}`,
          ...(hasBody ? { "content-type": "application/json" } : {}),
        },
        ...(hasBody ? { body: JSON.stringify(opts.body) } : {}),
      });
    } catch (err) {
      throw new FacetMobileError(err instanceof Error ? err.message : String(err), { code: "unreachable" });
    }
    let json: Record<string, unknown> | null = null;
    try {
      const parsed = await res.json();
      if (parsed && typeof parsed === "object") json = parsed as Record<string, unknown>;
    } catch {
      /* non-JSON error page */
    }
    if (res.status === 401) {
      throw new FacetMobileError((json?.error as string) ?? "Authentication required", { code: "unauthorized", status: 401 });
    }
    if (!res.ok || json?.ok === false) {
      throw new FacetMobileError((json?.error as string) ?? `HTTP ${res.status}`, {
        code: (json?.code as string) ?? "http",
        status: res.status,
      });
    }
    return json ?? {};
  }

  return {
    async machines() {
      const body = await call("/api/facet/mobile/machines");
      return { machines: Array.isArray(body.machines) ? (body.machines as FacetMachine[]) : [] };
    },
    async projects() {
      const body = await call("/api/facet/mobile/projects");
      return { projects: Array.isArray(body.projects) ? (body.projects as FacetProject[]) : [] };
    },
    async work(input) {
      const body: Record<string, unknown> = { project: input.project.trim(), prompt: input.prompt.trim() };
      if (input.node) body.node = input.node;
      if (input.harness) body.harness = input.harness;
      if (input.title) body.title = input.title;
      if (typeof input.timeoutSec === "number") body.timeoutSec = input.timeoutSec;
      const out = await call("/api/facet/mobile/work", { method: "POST", body });
      return {
        taskId: String(out.taskId ?? ""),
        task: out.task as FacetTask,
        node: (out.node as string | null) ?? null,
        harness: (out.harness as string | null) ?? null,
      };
    },
    async tasks(project) {
      const q = project && project.trim() ? `?project=${encodeURIComponent(project.trim())}` : "";
      const body = await call(`/api/facet/mobile/work${q}`);
      return { tasks: Array.isArray(body.tasks) ? (body.tasks as FacetTask[]) : [] };
    },
    async task(taskId) {
      const body = await call(`/api/facet/mobile/work/${encodeURIComponent(taskId)}`);
      return { task: body.task as FacetTask, output: typeof body.output === "string" ? body.output : null };
    },
    async cancel(taskId) {
      const body = await call(`/api/facet/mobile/work/${encodeURIComponent(taskId)}/cancel`, { method: "POST", body: {} });
      return { task: body.task as FacetTask };
    },
  };
}