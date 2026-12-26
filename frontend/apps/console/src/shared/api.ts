export type PanelTab =
  "schema" | "current" | "history" | "instances" | "clients" | "audit";
export type Tab =
  | PanelTab
  | "source"
  | "overview"
  | "servers"
  | "ssh"
  | "terminal"
  | "docker"
  | "compose"
  | "operations"
  | "alerts"
  | "notifications"
  | "projects"
  | "members";
export type Target = {
  project: string;
  environment: string;
  application: string;
  cluster: string;
  production: boolean;
  review?: boolean;
  epoch: string;
  scope: {
    project: string;
    environment: string;
    application: string;
    cluster: string;
  };
  capabilities: string[];
};
export type Session = {
  password_key?: string;
  login: string;
  admin: boolean;
  owner?: boolean;
  csrf: string;
  deployment: string;
  items: Target[];
};
export type Row = Record<string, string | string[]>;
export type FieldValue = string | number | boolean | null | string[] | Row[];
export type Fields = Record<string, Record<string, FieldValue>>;
export type Secrets = Record<
  string,
  Record<string, { configured: boolean; destination?: string; rows?: Row[] }>
>;
export type Rule = {
  kind: string;
  editable: boolean;
  mode: string;
  optional: boolean;
  nullable: boolean;
  format?: string;
  access?: "managed" | "secret";
  revealable?: boolean;
  identity?: string;
  choices?: string[];
  min?: number;
  max?: number;
  columns?: string[];
  private?: string[];
  lists?: string[];
};
export type Rules = Record<
  string,
  { required: boolean; fields: Record<string, Rule> }
>;
export type Contract = { version: string; digest: string };
export type StructureChange = {
  path: string;
  before: Rule | boolean | null;
  after: Rule | boolean | null;
};
export type Plan = {
  state:
    "scheduled" | "review" | "canary" | "failed" | "activated" | "cancelled";
  instances: string[];
  at: number | null;
};
type ValueChange = {
  path: string;
  kind: "added" | "changed" | "removed";
  redacted?: boolean;
  before?: unknown;
  after?: unknown;
};
export type Page = {
  field_order?: string[];
  plan?: Plan;
  next?: string;
  stats?: { active: number; total: number; alerts: number; urgent: number };
  current: string | null;
  pending: string | null;
  version?: string;
  enrollment_contract?: Contract;
  enrollment?: {
    id: string;
    status: "active" | "expired" | "revoked" | "full";
    used: number;
    capacity: number;
    expires: number;
    hours: number;
  } | null;
  renewal?: { enabled: boolean; hours: number; lead: number; revision: string };
  review?: boolean;
  proposed?: {
    secrets?: Secrets;
    mine?: boolean;
    structure?: StructureChange[];
    version: string;
    author: string;
    reason: string;
    time: string;
    mode: string;
    compatibility: string;
    changes: ValueChange[];
  };
  values: Fields;
  form_values?: Record<string, Record<string, string>>;
  rules?: Rules;
  secrets?: Secrets;
  contract: Contract;
  notices?: { total: number; urgent: number };
  has_more?: boolean;
  items?: Record<string, unknown>[] | null;
};
export type Preview = {
  changes?: ValueChange[];
  review?: boolean;
  structure?: StructureChange[];
  mode: string;
  paths: string[];
  before: Fields;
  after: Fields;
  preview_token: string;
  secrets?: Secrets;
};
export const channel = "meridian-auth";
export const accessDenied = "meridian-access-denied";
export class ApiError extends Error {
  constructor(
    status: number,
    readonly code: string,
    readonly field?: string,
    readonly trace?: string,
  ) {
    super(String(status));
  }
}
export async function api<T>(
  path: string,
  body: unknown = {},
  csrf = "",
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch("/apiv1/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    body: JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!r.ok) {
    if (
      (r.status === 401 || r.status === 403) &&
      (path.startsWith("config/") ||
        ["auth/member", "auth/manage", "auth/password", "auth/verify"].includes(
          path,
        ))
    )
      window.dispatchEvent(new Event(accessDenied));
    const detail = await r.json().catch(() => null);
    const code =
      typeof detail?.error_key === "string"
        ? detail.error_key.replace(/^errors\.biz\.meridian\./, "")
        : "";
    throw new ApiError(
      r.status,
      r.status === 413 ? "request_size" : code,
      typeof detail?.field === "string" ? detail.field : undefined,
      typeof detail?.trace_id === "string" ? detail.trace_id : undefined,
    );
  }
  return r.json();
}
