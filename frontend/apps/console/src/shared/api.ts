export type PanelTab =
  "schema" | "current" | "history" | "instances" | "clients" | "audit";
export type Tab =
  PanelTab | "source" | "overview" | "notifications" | "projects" | "members";
export type Target = {
  project: string;
  environment: string;
  application: string;
  cluster: string;
  production: boolean;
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
  login: string;
  admin: boolean;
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
export type Page = {
  current: string | null;
  pending: string | null;
  version?: string;
  proposed?: {
    structure?: StructureChange[];
    paths: string[];
    values: Fields;
    secrets: Secrets;
  };
  values: Fields;
  rules?: Rules;
  secrets?: Secrets;
  contract: Contract;
  notices?: { total: number; urgent: number };
  has_more?: boolean;
  items?: Record<string, unknown>[] | null;
};
export type Preview = {
  structure?: StructureChange[];
  mode: string;
  paths: string[];
  before: Fields;
  after: Fields;
  preview_token: string;
  secrets?: Secrets;
};
export const channel = "meridian-auth";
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
      window.dispatchEvent(new Event(channel));
    throw Error(String(r.status));
  }
  return r.json();
}
