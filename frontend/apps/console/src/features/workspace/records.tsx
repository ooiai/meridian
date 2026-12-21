import type { ReactNode } from "react";
import { ChevronRight, Clock3, Search, SearchX, X } from "lucide-react";
import type { Page, Tab } from "@/shared/api";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { CardContent, CardHeader, CardDescription } from "@/shared/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/shared/ui/dialog";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/shared/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/shared/ui/input-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { PolicyBadge, policyName } from "./fields";
import { labels } from "./messages";

type RecordTab = Exclude<Tab, "current">;
type Entry = Record<string, unknown>;

const columns = {
  schema: ["field", "kind", "required", "editable", "mode"],
  history: ["version", "event", "mode", "reason", "time"],
  instances: [
    "instance",
    "status",
    "observed",
    "applied",
    "build",
    "heartbeat",
  ],
  clients: ["instance", "key", "expires", "revoked"],
  audit: ["id", "action", "actor", "time", "metadata"],
} as const;

const names: Record<string, [string, string]> = {
  field: ["字段", "Field"],
  optional: ["可选", "Optional"],
  readonly: ["只读", "Read only"],
  writeonly: ["只写", "Write only"],
  kind: ["类型", "Type"],
  required: ["必填", "Required"],
  editable: ["可编辑", "Editable"],
  version: ["发布版本", "Release"],
  event: ["发布状态", "Release status"],
  mode: ["生效方式", "Mode"],
  reason: ["变更原因", "Reason"],
  time: ["时间", "Time"],
  instance: ["实例", "Instance"],
  status: ["运行状态", "Status"],
  observed: ["已观测版本", "Observed"],
  applied: ["已应用版本", "Applied"],
  build: ["构建版本", "Build"],
  heartbeat: ["最近心跳", "Last heartbeat"],
  key: ["凭据 ID", "Credential ID"],
  expires: ["到期时间", "Expires"],
  revoked: ["撤销状态", "Revocation"],
  id: ["记录 ID", "Record ID"],
  action: ["操作", "Action"],
  actor: ["操作人 ID", "Operator ID"],
  metadata: ["详情", "Details"],
  release_id: ["发布 ID", "Release ID"],
  paths: ["变更字段", "Changed fields"],
  target: ["目标账号 ID", "Account ID"],
  hours: ["有效小时", "Valid hours"],
  capabilities: ["权限", "Permissions"],
  activated: ["已激活", "Activated"],
  prepared: ["待激活", "Pending"],
  cancelled: ["已取消", "Cancelled"],
  starting: ["启动中", "Starting"],
  active: ["运行中", "Active"],
  pending_restart: ["待重启", "Restart required"],
  validation_failed: ["校验失败", "Validation failed"],
  apply_failed: ["应用失败", "Apply failed"],
  incompatible: ["不兼容", "Incompatible"],
  stale: ["已过时", "Stale"],
  unauthorized: ["未授权", "Unauthorized"],
  stopping: ["停止中", "Stopping"],
  offline: ["离线", "Offline"],
  identity_conflict: ["实例标识冲突", "Identity conflict"],
  publish: ["发布配置", "Publish"],
  activate: ["激活候选", "Activate"],
  cancel: ["取消候选", "Cancel"],
  issue: ["签发凭据", "Issue credential"],
  rotate: ["轮换凭据", "Rotate credential"],
  revoke: ["撤销凭据", "Revoke credential"],
  create: ["创建集群", "Create cluster"],
  schema: ["升级应用协议", "Upgrade protocol"],
  grant: ["成员授权", "Grant access"],
  inventory: ["更新清单", "Update inventory"],
};

const clock = new Intl.DateTimeFormat("sv-SE", {
  dateStyle: "short",
  timeStyle: "medium",
});
function localTime(value: unknown) {
  if (value == null || value === "") return "—";
  // Heartbeats use Redis seconds. PostgreSQL timestamps include their UTC offset.
  const date = new Date(
    typeof value === "number" ? value * 1000 : String(value),
  );
  return Number.isNaN(date.valueOf()) ? String(value) : clock.format(date);
}

export function Records({
  tab,
  managed,
  page,
  lang,
  filter,
  onFilter,
  action,
}: {
  tab: RecordTab;
  managed: boolean;
  page: Page;
  lang: keyof typeof labels;
  filter: string;
  onFilter: (value: string) => void;
  action?: (row: Entry) => ReactNode;
}) {
  const zh = lang === "zh";
  const t = labels[lang];
  const label = (key: string) => names[key]?.[zh ? 0 : 1] ?? key;
  const items: Entry[] =
    tab === "schema"
      ? Object.entries(page.rules ?? {}).flatMap(([group, def]) =>
          Object.entries(def.fields).map(([name, rule]) => ({
            field: group + "." + name,
            kind: rule.kind + (rule.nullable ? "?" : ""),
            required: label(
              def.required && !rule.optional ? "required" : "optional",
            ),
            editable: label(
              rule.access === "secret"
                ? "writeonly"
                : rule.editable || (managed && rule.access === "managed")
                  ? "editable"
                  : "readonly",
            ),
            mode: rule.mode,
          })),
        )
      : (page.items ?? []);
  const revoked = zh ? "已撤销" : "Revoked";
  const notRevoked = zh ? "未撤销" : "Not revoked";
  const query = filter.trim().toLowerCase();
  const rows = !query
    ? items
    : items.filter((row) =>
        [
          JSON.stringify(row),
          row.id === page.current && tab === "history" ? t.current : "",
          row.version ? "v" + row.version : "",
          row.id ? "#" + row.id : "",
          tab === "clients" ? (row.revoked ? revoked : notRevoked) : "",
          zh && row.mode ? policyName(String(row.mode)) : "",
          label(String(row.event ?? row.status ?? row.action ?? "")),
          ...[row.time, row.expires, row.revoked]
            .filter((v) => v != null)
            .map(localTime),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query),
      );

  function detail(key: string, value: unknown) {
    if (Array.isArray(value)) return value.join("\n") || "—";
    if (key === "event") return label(String(value));
    if (typeof value === "object") return JSON.stringify(value, null, 2);
    return String(value);
  }

  function cell(row: Entry, key: string) {
    const value = row[key];
    const text = value == null ? "—" : String(value);
    switch (key) {
      case "field":
      case "key":
        return <code>{text}</code>;
      case "version":
        return (
          <div className="grid gap-1">
            <strong>v{text}</strong>
            <span className="text-xs text-muted-foreground">
              #{String(row.id)}
            </span>
          </div>
        );
      case "instance":
        return (
          <div className="grid gap-1">
            <strong>{text}</strong>
            {row.run_id != null && (
              <code className="text-xs text-muted-foreground">
                {String(row.run_id)}
              </code>
            )}
          </div>
        );
      case "event":
      case "status": {
        const current = key === "event" && row.id === page.current;
        const failed = [
          "offline",
          "validation_failed",
          "apply_failed",
          "incompatible",
          "unauthorized",
          "identity_conflict",
          "stale",
        ].includes(text);
        return (
          <Badge
            variant={
              current || text === "active"
                ? "secondary"
                : failed
                  ? "destructive"
                  : "outline"
            }
            data-state={text}
          >
            {current ? t.current : label(text)}
          </Badge>
        );
      }
      case "mode":
        return <PolicyBadge mode={text} zh={zh} />;
      case "time":
      case "heartbeat":
      case "expires":
        return (
          <span className="tabular-nums">
            {localTime(key === "heartbeat" ? row.time : value)}
          </span>
        );
      case "revoked":
        return value ? (
          <div className="grid gap-1">
            <Badge variant="destructive">{revoked}</Badge>
            <span className="text-xs text-muted-foreground">
              {localTime(value)}
            </span>
          </div>
        ) : (
          <Badge variant="outline">{notRevoked}</Badge>
        );
      case "action":
        return <Badge variant="secondary">{label(text)}</Badge>;
      case "metadata": {
        const entries = Object.entries(value ?? {}).filter(
          ([, v]) => v != null,
        );
        if (!entries.length) return "—";
        return (
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm">
                {zh ? "查看详情" : "View details"}
                <ChevronRight data-icon="inline-end" />
              </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85dvh] overflow-y-auto wrap-anywhere">
              <DialogHeader>
                <DialogTitle>
                  {label(String(row.action))} · #{String(row.id)}
                </DialogTitle>
                <DialogDescription>
                  {label("actor")} {String(row.actor)} · {localTime(row.time)}
                </DialogDescription>
              </DialogHeader>
              <dl className="grid gap-3">
                {entries.map(([k, v]) => (
                  <div className="grid gap-1" key={k}>
                    <dt className="text-xs text-muted-foreground">
                      {label(k)}
                    </dt>
                    <dd className="whitespace-pre-wrap">
                      {k === "paths" ? (
                        <code>{detail(k, v)}</code>
                      ) : (
                        detail(k, v)
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </DialogContent>
          </Dialog>
        );
      }
      default:
        return text;
    }
  }

  const search =
    tab === "schema"
      ? zh
        ? "搜索字段、类型或生效方式"
        : "Search fields, types or modes"
      : zh
        ? "筛选当前页"
        : "Filter this page";
  return (
    <>
      <CardHeader className="flex flex-wrap items-center gap-3">
        <InputGroup className="max-w-sm">
          <InputGroupInput
            aria-label={search}
            placeholder={search}
            value={filter}
            onChange={(e) => onFilter(e.target.value)}
          />
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          {filter && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label={zh ? "清除筛选" : "Clear filter"}
                size="icon-xs"
                onClick={() => onFilter("")}
              >
                <X />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
        <Badge variant="outline">
          {rows.length} / {items.length} {zh ? "条" : "records"}
        </Badge>
        {tab === "schema" ? (
          <CardDescription className="w-full wrap-anywhere text-xs">
            {zh
              ? "字段随配置发布。应用按需读取，未使用的字段不会自动改变业务行为。"
              : "Fields ship with the configuration. Only applications that read them change behavior."}
          </CardDescription>
        ) : (
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            <Clock3 aria-hidden size={14} />
            {clock.resolvedOptions().timeZone}
          </span>
        )}
      </CardHeader>
      <CardContent className="@container/records px-0">
        {rows.length ? (
          <Table className="records">
            <TableHeader>
              <TableRow>
                {columns[tab].map((k) => (
                  <TableHead key={k}>{label(k)}</TableHead>
                ))}
                {action && (
                  <TableHead className="text-right">
                    {zh ? "操作" : "Actions"}
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={
                    tab === "instances"
                      ? [row.instance, row.run_id].join("/")
                      : String(row.id ?? row.key ?? row.field)
                  }
                >
                  {columns[tab].map((k) => (
                    <TableCell key={k} data-label={label(k)}>
                      {cell(row, k)}
                    </TableCell>
                  ))}
                  {action && (
                    <TableCell className="text-right">{action(row)}</TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SearchX />
              </EmptyMedia>
              <EmptyTitle>
                {page.items === null
                  ? t.unavailable
                  : items.length
                    ? t.noRecords
                    : t.empty}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </CardContent>
    </>
  );
}
