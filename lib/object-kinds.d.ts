export interface ObjectKindAction {
  name: string;
  risk: string;
  endpoint: string;
}

export interface ObjectKindSpec {
  idShape: string;
  summary: Readonly<Record<string, number>>;
  url: string;
  actions: readonly ObjectKindAction[];
}

export declare const OBJECT_KINDS: Readonly<Record<string, ObjectKindSpec>>;
export declare const OBJECT_KIND_IDS: readonly string[];
export declare const FORBIDDEN_OBJECT_KEYS: readonly string[];
export declare function validateRegistry(registry?: Readonly<Record<string, unknown>>): string[];
export declare function assertRegistry(registry?: Readonly<Record<string, unknown>>): typeof OBJECT_KINDS;
export declare function assertKnownKind(kind: string): string;
export declare function projectSummary(kind: string, raw: Record<string, unknown> | null | undefined): Record<string, unknown>;
