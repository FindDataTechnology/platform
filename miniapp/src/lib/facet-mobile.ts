// FACET multi-machine control-plane client (mini-program, mobile-clients).
//
// The mini program never dials a FACET host directly: it calls the 壹座
// gateway it is already logged into (`${baseUrl()}/api/facet/mobile/*`), and
// the gateway forwards the verified mp identity to FACET over its internal
// channel. Same endpoints and shapes as the App's lib/facet-mobile.ts.
//
//   GET  /api/facet/mobile/machines        online/stale nodes + projects + harness
//   GET  /api/facet/mobile/projects        project -> hosting nodes + recent tasks
//   POST /api/facet/mobile/work            {project, prompt, node?, harness?, title?}
//   GET  /api/facet/mobile/work?project=   recent tasks
//   GET  /api/facet/mobile/work/:taskId    task + output + ledger
//   POST /api/facet/mobile/work/:taskId/cancel

export interface FacetTransportResult {
  status: number;
  data: unknown;
}

export type FacetTransport = (
  path: string,
  init?: { method?: string; body?: unknown },
) => Promise<FacetTransportResult>;

export interface FacetMachine {
  node: string;
  hostname?: string | null;
  os?: string | null;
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
  state: string;
  stateReason?: string | null;
  node?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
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
}

export interface FacetWorkOutcome {
  taskId: string;
  task: FacetTask;
  node: string | null;
  harness: string | null;
}

export interface FacetMobileClient {
  machines(): Promise<{ machines: FacetMachine[] }>;
  projects(): Promise<{ projects: FacetProject[] }>;
  work(input: FacetWorkInput): Promise<FacetWorkOutcome>;
  tasks(project?: string): Promise<{ tasks: FacetTask[] }>;
  task(taskId: string): Promise<FacetTaskDetail>;
  cancel(taskId: string): Promise<{ task: FacetTask }>;
}

export class FacetMobileError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = "http", status = 0) {
    super(message);
    this.name = "FacetMobileError";
    this.code = code;
    this.status = status;
  }
}

export function isTerminalTaskState(state: unknown): boolean {
  return state === "committed" || state === "predicate_failed" || state === "abandoned" || state === "not_executed";
}

// Stable error code the page maps to a Chinese sentence.
export function facetErrorCode(err: unknown): string {
  if (err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string") {
    const code = (err as { code: string }).code;
    if (code === "NO_TASK") return "no_task";
    if (
      [
        "unauthorized",
        "unreachable",
        "http",
        "invalid_request",
        "project_unhosted",
        "node_unavailable",
        "project_node_offline",
        "harness_mismatch",
        "harness_unknown",
      ].includes(code)
    ) {
      return code;
    }
  }
  return "unknown";
}

export function createFacetMobileClient(transport: FacetTransport): FacetMobileClient {
  async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<Record<string, unknown>> {
    let res: FacetTransportResult;
    try {
      res = await transport(path, init);
    } catch (err) {
      throw new FacetMobileError(err instanceof Error ? err.message : String(err), "unreachable");
    }
    const data =
      res.data && typeof res.data === "object" && !Array.isArray(res.data)
        ? (res.data as Record<string, unknown>)
        : {};
    if (res.status === 401) {
      throw new FacetMobileError(typeof data.error === "string" ? data.error : "Authentication required", "unauthorized", 401);
    }
    if (res.status < 200 || res.status >= 300 || data.ok === false) {
      throw new FacetMobileError(
        typeof data.error === "string" ? data.error : `HTTP ${res.status}`,
        typeof data.code === "string" ? data.code : "http",
        res.status,
      );
    }
    return data;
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
      const out = await call("/api/facet/mobile/work", { method: "POST", body });
      return {
        taskId: String(out.taskId ?? ""),
        task: out.task as FacetTask,
        node: typeof out.node === "string" ? out.node : null,
        harness: typeof out.harness === "string" ? out.harness : null,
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