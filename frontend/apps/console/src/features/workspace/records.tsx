import { CodeEditor } from "@/shared/code-editor";
import type { ReactNode } from "react";
import { ChevronRight, Clock3, Search, SearchX, X } from "lucide-react";
import type { Page, PanelTab } from "@/shared/api";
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

type RecordTab = Exclude<PanelTab, "current">;
type Entry = Record<string, unknown>;

const columns = {
  schema: ["field", "kind", "required", "editable", "mode"],
  history: ["version", "event", "mode", "reason", "time", "metadata"],
  instances: [
    "instance",
    "status",
    "observed",
    "applied",
    "build",
    "heartbeat",
    "metadata",
  ],
  clients: ["instance", "key", "issued", "expires", "revoked"],
  audit: ["id", "action", "actor", "time", "metadata"],
} as const;

const names: Record<string, [string, string]> = {
  "bootstrap-account": ["命令行创建账号", "Created via CLI"],
  "create-member": ["创建成员", "Member created"],
  "change-password": ["本人修改密码", "Password changed by member"],
  "reset-password": ["重置密码", "Password reset"],
  disable: ["停用账号", "Account disabled"],
  enable: ["启用账号", "Account enabled"],
  reviewer: ["审核人", "Reviewer"],
  decision: ["审核决定", "Decision"],
  comment: ["审核意见", "Review comment"],
  reviewed: ["审核时间", "Reviewed"],
  approved: ["已通过", "Approved"],
  rejected: ["已驳回", "Rejected"],
  withdrawn: ["已撤回", "Withdrawn"],
  incident: ["告警处置", "Incident action"],
  reorder: ["调整配置顺序", "Reorder configuration"],
  resource: ["资源管理", "Resource change"],
  "issue-enrollment": ["签发注册令牌", "Enrollment token issued"],
  "revoke-enrollment": ["撤销注册令牌", "Enrollment token revoked"],
  enroll: ["实例自动注册", "Instance enrolled"],
  "renewal-policy": ["续期策略", "Renewal policy"],
  "auto-renew": ["自动续期", "Automatic renewal"],
  renewal_failed: ["凭据自动续期受阻", "Renewal blocked"],
  missing: ["暂无心跳", "No heartbeat"],
  out_of_sync: ["版本未同步", "Out of sync"],
  soon: ["7 天内到期", "Due within 7 days"],
  urgent: ["24 小时内到期", "Due within 24h"],
  "batch-grant": ["批量权限变更", "Bulk access change"],
  members: ["成员账号", "Members"],
  freeze: ["冻结项目", "Freeze project"],
  unfreeze: ["解冻项目", "Unfreeze project"],
  author: ["发布人", "Author"],
  base: ["上一发布 ID", "Base release ID"],
  rollback: ["恢复来源 ID", "Restored from ID"],
  contract: ["应用协议", "Protocol"],
  run_id: ["运行 ID", "Run ID"],
  hint: ["处理建议", "Next step"],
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
  issued: ["签发时间", "Issued"],
  expires: ["到期时间", "Expires"],
  revoked: ["凭据状态", "Status"],
  id: ["记录 ID", "Record ID"],
  action: ["操作", "Action"],
  actor: ["操作人", "Operator"],
  metadata: ["详情", "Details"],
  release_id: ["发布 ID", "Release ID"],
  paths: ["变更字段", "Changed fields"],
  target: ["目标账号 ID", "Account ID"],
  hours: ["有效小时", "Valid hours"],
  capabilities: ["权限", "Permissions"],
  scheduled: ["等待定时发布", "Scheduled"],
  canary: ["灰度中", "Canary"],
  review: ["待审核", "In review"],
  failed: ["执行失败", "Blocked"],
  schedule: ["定时执行", "Scheduled"],
  pilot: ["灰度目标版本", "Canary version"],
  delivery: ["发布计划", "Delivery plan"],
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
  "cancel-rotation": ["取消自动轮换", "Cancel automatic rotation"],
  "save-channel": ["保存通知渠道", "Save channel"],
  "delete-channel": ["删除通知渠道", "Delete channel"],
  "test-channel": ["测试通知渠道", "Test channel"],
  "save-rule": ["保存告警规则", "Save alert rule"],
  "delete-rule": ["删除告警规则", "Delete alert rule"],
  "request-rotation": ["发起自动轮换", "Request automatic rotation"],
  next: ["新凭据 ID", "New key ID"],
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
export function recordLabel(key: string, zh: boolean) {
  return names[key]?.[zh ? 0 : 1] ?? key;
}
export function localTime(value: unknown) {
  if (value == null || value === "") return "";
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
  const label = (key: string) => recordLabel(key, zh);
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
  const notRevoked = zh ? "有效" : "Valid";
  const expired = zh ? "已过期" : "Expired";
  const credentialState = (r: Entry) =>
    r.revoked
      ? revoked
      : Date.parse(String(r.expires)) <= Date.now()
        ? expired
        : r.pending === "switching"
          ? zh
            ? "等待实例切换"
            : "Awaiting switch"
          : r.pending === "confirming"
            ? zh
              ? "等待新凭据心跳"
              : "Awaiting confirmation"
            : r.overlap
              ? zh
                ? "轮换中"
                : "Overlapping"
              : notRevoked;
  const query = filter.trim().toLowerCase();
  const rows = !query
    ? items
    : items.filter((row) =>
        [
          JSON.stringify(row),
          row.id === page.current && tab === "history" ? t.current : "",
          row.version ? "v" + row.version : "",
          row.id ? "#" + row.id : "",
          tab === "clients" ? credentialState(row) : "",
          zh && row.mode ? policyName(String(row.mode)) : "",
          label(String(row.alert ?? row.notice ?? "")),
          label(String(row.event ?? row.status ?? row.action ?? "")),
          ...[row.time, row.issued, row.expires, row.revoked]
            .filter((v) => v != null)
            .map(localTime),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query),
      );

  function detail(key: string, value: unknown) {
    if (Array.isArray(value)) return value.join("\n");
    if (key === "event") return label(String(value));
    if (value !== null && typeof value === "object")
      return (
        <CodeEditor
          zh={zh}
          format="json"
          name={label(key)}
          text={JSON.stringify(value, null, 2)}
          readOnly
        />
      );
    return String(value);
  }

  function cell(row: Entry, key: string) {
    const value = row[key];
    const text = String(value ?? "");
    switch (key) {
      case "field":
      case "key":
        return <code>{text}</code>;
      case "version":
        return (
          <div className="grid gap-1">
            <strong>{text && "v" + text}</strong>
            <span className="text-xs text-muted-foreground">
              {row.id != null && "#" + String(row.id)}
            </span>
          </div>
        );
      case "instance":
        return (
          <div className="grid gap-1">
            <strong>{text}</strong>
            {row.pilot != null && (
              <Badge variant="secondary">
                {zh ? "灰度" : "Canary"} · v{String(row.pilot)}
              </Badge>
            )}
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
        if (key === "event" && row.plan && row.event === "prepared") {
          const state = (row.plan as { state: string }).state;
          return (
            <Badge variant={state === "failed" ? "destructive" : "secondary"}>
              {label(state)}
            </Badge>
          );
        }
        if (row.alert === "out_of_sync")
          return <Badge variant="outline">{label("out_of_sync")}</Badge>;
        const failed = [
          "missing",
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
      case "issued":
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
          <div className="grid gap-1">
            <Badge
              variant={row.notice === "expired" ? "destructive" : "outline"}
            >
              {credentialState(row)}
            </Badge>
            {(row.notice === "urgent" || row.notice === "soon") && (
              <Badge
                variant={row.notice === "urgent" ? "destructive" : "secondary"}
              >
                {label(row.notice)}
              </Badge>
            )}
            {row.pickup_until != null && (
              <span className="text-xs text-muted-foreground">
                {zh ? "接收截止 " : "Pickup by "}
                {localTime(row.pickup_until)}
              </span>
            )}
          </div>
        );
      case "actor":
        return row.login
          ? String(row.login) + (text ? " · #" + text : "")
          : text;
      case "action":
        return <Badge variant="secondary">{label(text)}</Badge>;
      case "metadata": {
        const instance = tab === "instances";
        const release = tab === "history";
        const hints: Record<string, [string, string]> = {
          missing: [
            "有有效凭据但未收到心跳，请确认实例是否已启动或需要撤销凭据。",
            "Valid credential without a heartbeat. Check the service or retire the credential.",
          ],
          out_of_sync: [
            "检查配置同步和应用日志，确认版本是否持续落后。",
            "Check synchronization and application logs.",
          ],
          stale: [
            "检查配置中心连接和最近一次同步时间。",
            "Check connectivity and the last synchronization.",
          ],
          pending_restart: [
            "确认维护窗口后重启应用。",
            "Restart during a maintenance window.",
          ],
          validation_failed: [
            "核对应用所需字段和类型，必要时恢复旧版本。",
            "Check required fields and types or restore a release.",
          ],
          apply_failed: [
            "检查应用日志和依赖状态。",
            "Check application logs and dependencies.",
          ],
          incompatible: [
            "核对应用构建支持的配置协议。",
            "Check protocol support in this build.",
          ],
          offline: [
            "检查服务进程和网络连接。",
            "Check process and network connectivity.",
          ],
          unauthorized: [
            "检查接入凭据是否已过期或被撤销。",
            "Check credential expiry and revocation.",
          ],
          identity_conflict: [
            "同一实例标识只能由一个进程使用。",
            "Use a unique ID for each process.",
          ],
        };
        const entries = Object.entries(
          release
            ? {
                author: row.author,
                ...(row.plan
                  ? {
                      delivery: (row.plan as { at?: number }).at
                        ? localTime((row.plan as { at: number }).at)
                        : (row.plan as { instances: string[] }).instances.join(
                            ", ",
                          ),
                    }
                  : {}),
                ...(row.review
                  ? ((r: Record<string, string>) => ({
                      reviewer: r.reviewer,
                      decision: label(r.decision),
                      comment: r.comment,
                      reviewed: localTime(r.time),
                    }))(row.review as Record<string, string>)
                  : {}),
                reason: row.reason,
                base: row.base,
                rollback: row.rollback,
                contract: row.contract,
              }
            : instance
              ? {
                  run_id: row.run_id,
                  key: row.key,
                  build: row.build,
                  observed: row.observed,
                  applied: row.applied,
                  hint: hints[String(row.alert ?? row.status)]?.[zh ? 0 : 1],
                }
              : (value ?? {}),
        ).filter(([, v]) => v != null);
        if (!entries.length) return null;
        return (
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm">
                {zh ? "查看详情" : "View details"}
                <ChevronRight data-icon="inline-end" />
              </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85dvh] overflow-y-auto wrap-anywhere sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>
                  {instance
                    ? String(row.instance)
                    : release
                      ? "v" + String(row.version) + " · #" + String(row.id)
                      : label(String(row.action)) + " · #" + String(row.id)}
                </DialogTitle>
                <DialogDescription>
                  {instance
                    ? label(String(row.status))
                    : release
                      ? label(String(row.event))
                      : label("actor") +
                        " " +
                        String(row.login ?? row.actor)}{" "}
                  {row.time != null && "· " + localTime(row.time)}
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
          <Table className="records" data-records={tab}>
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
                    <TableCell key={k} data-column={k} data-label={label(k)}>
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
