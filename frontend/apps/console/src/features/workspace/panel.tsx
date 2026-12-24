import { DeliveryFooter, PlanStatus, type Strategy } from "./delivery";
import { EnvironmentSync } from "./environment-sync";
import { EnrollmentDialog } from "./enrollment-dialog";
import { RenewalPolicy } from "./alert-center";
import { Textarea } from "@/shared/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TooltipProvider,
} from "@/shared/ui/tooltip";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Badge } from "@/shared/ui/badge";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/shared/ui/card";
import { Checkbox } from "@/shared/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";

import { Field, FieldLabel, FieldDescription } from "@/shared/ui/field";
import { ButtonGroup } from "@/shared/ui/button-group";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/shared/ui/input-group";
import {
  Item,
  ItemGroup,
  ItemContent,
  ItemTitle,
  ItemMedia,
  ItemDescription,
} from "@/shared/ui/item";
import { Separator } from "@/shared/ui/separator";
import { Spinner } from "@/shared/ui/spinner";
import { ConfigEditor, StructureSummary, type Tool } from "./config-editor";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import { CredentialDialog, type CredentialAction } from "./credential-dialog";
import { Records, localTime, recordLabel } from "./records";
import { Monitoring } from "./monitoring";
import { VersionComparison } from "./version-comparison";
import { AuditFilters, type Filters } from "./audit-filters";
import { useConfirmation } from "./confirmation";
import {
  ConfigurationFields,
  PolicyBadge,
  useConfigurationGroups,
} from "./fields";
import { FieldOrder } from "./field-order";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  KeyRound,
  Upload,
  Download,
  FolderPlus,
  RotateCw,
  GitBranch,
  FileCode2,
  Clock3,
  PencilLine,
  ChevronLeft,
  ChevronRight,
  Minus,
  Plus,
} from "lucide-react";
import {
  api,
  type Page,
  type Preview,
  type Fields,
  type Target,
} from "../../shared/api";
import { labels, failureText, problemText } from "./messages";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { tabs, descriptions } from "./navigation";
import type { PanelTab } from "../../shared/api";
type Edit = {
  delivery?: { strategy: Strategy };
  changes?: Fields;
  managed?: boolean;
  reason: string;
  expected_release_id: string | null;
  cluster_id: string;
  request_id: string;
  rollback_of?: string;
};
function ChangeDiff({
  path,
  before,
  after,
}: {
  path: string;
  before?: string;
  after?: string;
}) {
  return (
    <Item variant="outline" className="diff">
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">
          <code>{path}</code>
        </ItemTitle>
        <del>
          <Minus aria-hidden size={15} />
          {before ?? "—"}
        </del>
        <ins>
          <Plus aria-hidden size={15} />
          {after ?? "—"}
        </ins>
      </ItemContent>
    </Item>
  );
}

export function Panel({
  target,
  sources,
  admin,
  deployment,
  csrf,
  tab: view,
  navigate,
  lang,
  scopeKey,
  dirty,
}: {
  tab: PanelTab | "source";
  navigate: (view: PanelTab | "source") => void;
  target: Target;
  sources: Target[];
  admin: boolean;
  deployment: string;
  csrf: string;
  lang: "zh" | "en";
  scopeKey: string;
  dirty: (v: boolean) => void;
}) {
  const tab = view === "source" ? "current" : view;
  const [sourceDirty, markSource] = useState(false);
  const [revision, bump] = useState(0);
  const t = labels[lang],
    cache = useQueryClient();
  const { confirmAction, confirmation } = useConfirmation(lang === "zh");
  const [before, cursor] = useState<string[]>([]);
  const cid = target.scope.cluster;
  const [changes, edit] = useState<Fields>({});
  const [filter, filterBy] = useState("");
  const [compare, setCompare] = useState<[string, string]>();
  const [filters, setFilters] = useState<Filters>({});
  const [attention, setAttention] = useState(false);
  function applyFilters(next: Filters) {
    setFilters(next);
    cursor([]);
    filterBy("");
  }
  const [reason, explain] = useState("");
  const [message, error] = useState("");
  const [credential, setCredential] = useState<CredentialAction>();
  const write = useWrite();
  const [rotation, setRotation] = useState<{
    next: string;
    old: string;
    submitted: number;
  }>();
  const [issued, setIssued] = useState<{ key: string; previous?: string }>();
  const [busy, setBusy] = useState(false);
  const [candidate, preview] = useState<{ data: Edit; result: Preview }>();
  const [opinion, comment] = useState({ id: "", text: "" });
  const [drainedId, setDrainedId] = useState<string>();
  const [base, baseline] = useState<string | null | undefined>(undefined);
  const access = target.capabilities.includes(
    tab === "audit" ? "audit" : "read",
  );
  const managed = target.capabilities.includes("import");
  const form =
    view === "current" &&
    admin &&
    managed &&
    target.capabilities.includes("publish");
  const [tool, setTool] = useState<Tool>();
  const data = useQuery({
    queryKey: [
      "config",
      scopeKey,
      tab,
      before.at(-1),
      filters,
      (tab === "clients" || tab === "instances") && attention,
      form,
    ],
    gcTime: form ? 0 : undefined,
    enabled: access,
    queryFn: ({ signal }) =>
      api<Page>(
        "config/" + tab,
        {
          cluster_id: cid,
          before: before.at(-1),
          managed,
          ...(form && { form, scope: target.scope, deployment }),
          filters: tab === "audit" ? filters : undefined,
          attention:
            tab === "clients" || tab === "instances" ? attention : undefined,
          paged: tab === "instances" || undefined,
        },
        csrf,
        signal,
      ),
  });
  const page = data.data;
  const groups = useConfigurationGroups(view === "current" ? page : undefined);
  const drain = !!page?.pending && drainedId === page.pending;
  const affected = useQuery({
    queryKey: ["config", scopeKey, "instances", "review", page?.pending],
    enabled: tab === "current" && access && !!page?.proposed,
    queryFn: ({ signal }) =>
      api<Page>("config/instances", { cluster_id: cid }, csrf, signal),
  });
  const zh = lang === "zh";
  const editor = useQuery({
    queryKey: [
      "config",
      scopeKey,
      "editor",
      page?.current,
      page?.contract.digest,
    ],
    enabled: tab === "schema" && !!tool && access && admin && managed,
    queryFn: ({ signal }) =>
      api<Page>(
        "config/current",
        { cluster_id: cid, managed: true },
        csrf,
        signal,
      ),
  });
  const source = tab === "schema" ? editor.data : page;
  function openTool(next?: Tool) {
    error("");
    setTool(next);
    dirty(base !== undefined || (!!next && next.kind !== "export"));
  }
  function back() {
    if (busy) return;
    error("");
    if (candidate) {
      preview(undefined);
      dirty(sourceDirty || base !== undefined || !!tool);
    } else openTool();
  }
  function reset() {
    markSource(false);
    bump((n) => n + 1);
    setTool(undefined);
    edit({});
    preview(undefined);
    explain("");
    dirty(false);
    baseline(undefined);
    setDrainedId(undefined);
  }
  async function act(op: string, payload: unknown) {
    setBusy(true);
    error("");
    try {
      const path = "config/" + op;
      const res =
        op === "publish" || op === "activate"
          ? await api<Preview>(path, payload, csrf)
          : await write<Preview>(path, payload);
      if (op === "revoke" || op === "cancelrotation") {
        setIssued(undefined);
        setRotation(undefined);
      }
      if (op === "preview") {
        preview({ data: payload as Edit, result: res });
        dirty(true);
      } else {
        reset();
        await cache.invalidateQueries({ queryKey: ["config", scopeKey] });
      }
    } catch (e) {
      if (e instanceof VerificationCancelled) return;
      const status = e instanceof Error ? e.message : "";
      if (op === "cancelrotation") {
        error(
          zh
            ? "轮换状态已变化或无法取消，请核对最新凭据。"
            : "Unable to cancel. Check the latest rotation status.",
        );
        await data.refetch();
        return;
      }
      error(
        failureText(
          e,
          zh,
          status === "409"
            ? t.conflict
            : status === "422"
              ? lang === "zh"
                ? "配置无变化或字段校验失败，请检查类型、必填项和关联字段"
                : "No change or invalid field. Check types and required values."
              : t.failure,
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  const refreshing = data.isFetching || affected.isFetching;
  function refresh() {
    error("");
    void data.refetch();
    if (tab === "current" && page?.proposed) void affected.refetch();
  }
  if (!access || data.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {t.failure}
          {access && (
            <Button variant="outline" disabled={refreshing} onClick={refresh}>
              {zh ? "重试" : "Retry"}
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  if (!page)
    return <Spinner className="mx-auto my-10" aria-label={t.loading} />;
  const successor =
    rotation && page.items?.find((row) => row.key === rotation.next);
  const predecessor =
    rotation && page.items?.find((row) => row.key === rotation.old);
  const section = tab === "schema" ? "current" : tab;
  const title = tabs.find((x) => x[0] === section)!;
  const note = opinion.id === page.pending ? opinion.text : "";
  const voting = page.review && (!page.plan || page.plan.state === "review");
  const decision = (approve: boolean) =>
    page.plan && voting && approve
      ? zh
        ? "审核通过并启动计划"
        : "Approve plan"
      : page.plan && !voting
        ? page.plan.state === "canary"
          ? approve
            ? zh
              ? "全量发布"
              : "Promote"
            : zh
              ? "撤回灰度"
              : "Revert canary"
          : zh
            ? "取消计划"
            : "Cancel plan"
        : voting
          ? approve
            ? zh
              ? "审核通过并激活"
              : "Approve and activate"
            : page.proposed?.mine
              ? zh
                ? "撤回申请"
                : "Withdraw"
              : zh
                ? "驳回申请"
                : "Reject"
          : approve
            ? t.activate
            : t.discard;
  const canWrite = target.capabilities.includes("publish") && !page.pending;
  const req = {
    cluster_id: cid,
    expected_release_id: base === undefined ? page.current : base,
  };
  const current = page.values ?? {};
  const prepare = (rollback_of?: string) =>
    act("preview", {
      ...req,
      managed,
      request_id: crypto.randomUUID(),
      reason: rollback_of ? "Rollback " + rollback_of : reason,
      ...(rollback_of
        ? { rollback_of }
        : managed && base === null
          ? {
              document: changes,
              strategy: "merge",
              base_contract: page.contract,
            }
          : { changes }),
    });
  const tooling = canWrite && managed && !!page.rules;
  const editing = busy || base !== undefined;
  const submitDocument: React.ComponentProps<typeof ConfigEditor>["submit"] = (
    edit,
    reason,
    original,
  ) =>
    act("preview", {
      cluster_id: cid,
      managed: true,
      expected_release_id: original.current,
      request_id: crypto.randomUUID(),
      base_contract: original.contract,
      reason,
      ...edit,
    });
  let recordAction;
  if (tab === "schema" && admin && tooling) {
    recordAction = (row: Record<string, unknown>) => {
      const [group, name] = String(row.field).split(".");
      if (!page.rules?.[group]?.fields[name]?.editable) return null;
      return (
        <Button
          variant="outline"
          size="sm"
          disabled={editing}
          onClick={() => openTool({ kind: "field", group, name })}
        >
          <PencilLine data-icon="inline-start" />
          {zh ? "编辑字段" : "Edit field"}
        </Button>
      );
    };
  }
  if (tab === "clients" && target.capabilities.includes("issue")) {
    recordAction = (row: Record<string, unknown>) => {
      if (row.revoked || Date.parse(String(row.expires)) <= Date.now())
        return null;
      const description = [
        target.project,
        target.environment,
        target.application,
        target.cluster,
        row.instance,
        row.key,
      ].join(" / ");
      return (
        <div className="flex flex-wrap gap-2 justify-end">
          {row.pickup_until != null && row.pending === "switching" && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                confirmAction(
                  description +
                    (zh
                      ? "\n取消这次自动轮换？当前凭据不受影响。"
                      : "\nCancel this request? The current key remains valid."),
                  () =>
                    act("cancelrotation", {
                      deployment,
                      scope: target.scope,
                      instance: row.instance,
                      public_id: row.key,
                      next: row.next,
                    }),
                  zh ? "取消轮换" : "Cancel rotation",
                )
              }
            >
              {zh ? "取消轮换" : "Cancel rotation"}
            </Button>
          )}
          {!row.overlap && !row.pending && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                setCredential({
                  op: "rotate",
                  instance: String(row.instance),
                  key: String(row.key),
                  automatic: row.automatic === true,
                })
              }
            >
              {row.automatic
                ? zh
                  ? "自动轮换"
                  : "Auto-rotate"
                : zh
                  ? "手动轮换"
                  : "Rotate manually"}
            </Button>
          )}
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={() =>
              confirmAction(
                description +
                  (row.pending
                    ? zh
                      ? "\n自动轮换尚未完成。撤销旧凭据也会撤销待确认的新凭据，实例可能停止同步。仅在紧急情况下操作。"
                      : "\nRotation is pending. Revoking the old key also revokes its pending replacement and can stop synchronization."
                    : !row.overlap
                      ? zh
                        ? "\n撤销后，使用此凭据的实例将无法继续同步。"
                        : "\nInstances using this key will stop syncing."
                      : zh
                        ? "\n撤销后，使用此凭据的实例将无法继续同步。手动轮换时，请在“运行实例 → 查看详情”核对新凭据 ID，确认心跳正常并再等 35 秒，让旧请求结束。"
                        : "\nInstances using this key will stop syncing. For rotation, verify the new key ID and heartbeat in Instances → View details, then allow 35 seconds for old requests to finish."),
                () =>
                  act("revoke", {
                    op: "revoke",
                    cluster_id: cid,
                    instance: row.instance,
                    public_id: row.key,
                  }),
                zh ? "撤销机器凭据？" : "Revoke credential?",
              )
            }
          >
            {lang === "zh" ? "撤销" : "Revoke"}
          </Button>
        </div>
      );
    };
  }
  if (
    tab === "history" &&
    canWrite &&
    target.capabilities.includes("rollback")
  ) {
    recordAction = (row: Record<string, unknown>) => {
      if (row.event !== "activated" || row.id === page.current) return null;
      if (managed && row.contract !== page.contract.version) {
        return (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0}>
                  <Button variant="outline" size="sm" disabled>
                    {t.restore}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {lang === "zh"
                  ? "应用协议已变更，请先迁移配置"
                  : "Application protocol migration required"}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        );
      }
      return (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => prepare(String(row.id))}
        >
          {t.restore}
        </Button>
      );
    };
  }
  if (tab === "history") {
    const restore = recordAction;
    recordAction = (row: Record<string, unknown>) => {
      const selected = String(row.version);
      const current = page.version ?? String(page.items?.[0]?.version);
      const other = page.items?.find((r) => r.version !== selected);
      const left =
        selected === current ? String(other?.version ?? selected) : selected;
      return (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setCompare([left, current])}
          >
            {zh ? "版本对比" : "Compare"}
          </Button>
          {restore?.(row)}
        </div>
      );
    };
  }
  const facts = [
    {
      label: page.version
        ? t.current
        : lang === "zh"
          ? "当前发布 ID"
          : "Release ID",
      icon: GitBranch,
      value: page.version
        ? "v" + page.version
        : page.current
          ? "#" + page.current
          : "—",
    },
    { label: t.environment, icon: FileCode2, value: target.environment },
    { label: t.pending, icon: Clock3, value: page.pending ?? "—" },
  ];
  return (
    <section className="workspace-panel">
      {confirmation}
      {credential && (
        <CredentialDialog
          action={credential}
          target={target}
          deployment={deployment}
          zh={zh}
          close={() => setCredential(undefined)}
          registered={(key) => {
            const auto = credential.op === "rotate" && credential.automatic;
            setRotation(
              auto
                ? { next: key, old: credential.key, submitted: Date.now() }
                : undefined,
            );
            setIssued(
              auto
                ? undefined
                : {
                    key,
                    previous:
                      credential.op === "rotate" ? credential.key : undefined,
                  },
            );
            setCredential(undefined);
            setAttention(false);
            filterBy("");
            cursor([]);
            error("");
            void cache.invalidateQueries({ queryKey: ["config", scopeKey] });
          }}
        />
      )}
      <div className="title flex-wrap">
        <div className="grid gap-1">
          <h1>{title[zh ? 1 : 2]}</h1>
          <p className="text-sm text-muted-foreground">
            {descriptions[section][zh ? 0 : 1]}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {tab === "clients" && target.capabilities.includes("issue") && (
            <EnrollmentDialog
              target={target}
              deployment={deployment}
              zh={zh}
              page={page}
              refresh={() => data.refetch()}
            />
          )}
          {tab === "clients" &&
            page.renewal &&
            target.capabilities.includes("issue") && (
              <RenewalPolicy
                policy={page.renewal}
                target={target}
                zh={zh}
                deployment={deployment}
                refresh={() => data.refetch()}
              />
            )}
          {tab === "audit" && (
            <AuditFilters zh={zh} value={filters} apply={applyFilters} />
          )}
          {tab === "clients" && target.capabilities.includes("issue") && (
            <Button
              size="lg"
              disabled={busy}
              onClick={() => setCredential({ op: "issue" })}
            >
              <KeyRound data-icon="inline-start" />
              {zh ? "签发凭据" : "Issue credential"}
            </Button>
          )}
          <Button
            variant="outline"
            size="lg"
            aria-label={lang === "zh" ? "刷新" : "Refresh"}
            disabled={busy || refreshing}
            onClick={() => {
              if (base === undefined && !sourceDirty) refresh();
              else
                confirmAction(t.abandon, () => {
                  reset();
                  refresh();
                });
            }}
          >
            {refreshing ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RotateCw data-icon="inline-start" />
            )}
            {lang === "zh" ? "刷新" : "Refresh"}
          </Button>
        </div>
      </div>
      {compare && (
        <VersionComparison
          pair={compare}
          scopeKey={scopeKey}
          cluster={cid}
          managed={managed}
          csrf={csrf}
          zh={zh}
          close={() => setCompare(undefined)}
        />
      )}
      {tab === "audit" && Object.values(filters).some(Boolean) && (
        <div className="flex flex-wrap items-center gap-2">
          {[
            filters.action && recordLabel(filters.action, zh),
            filters.actor,
            filters.keyword,
            filters.start && "≥ " + localTime(filters.start / 1000),
            filters.end && "< " + localTime(filters.end / 1000),
          ].map((text, i) =>
            text ? (
              <Badge
                variant="secondary"
                className="max-w-full truncate"
                key={i}
              >
                {text}
              </Badge>
            ) : null,
          )}
          <Button variant="ghost" size="sm" onClick={() => applyFilters({})}>
            {zh ? "清空筛选" : "Clear filters"}
          </Button>
        </div>
      )}
      {(tab === "instances" || tab === "clients") && (
        <Monitoring
          tab={tab}
          page={page}
          zh={zh}
          only={attention}
          action={() => {
            setAttention(!attention);
            filterBy("");
            cursor([]);
          }}
        />
      )}
      {rotation && before.length === 0 && (
        <Alert>
          <AlertDescription>
            {successor &&
            !successor.pending &&
            !successor.revoked &&
            Date.parse(String(successor.expires)) > Date.now()
              ? zh
                ? "自动轮换完成，旧凭据已撤销。新凭据 ID "
                : "Rotation complete. Previous key revoked. New key ID "
              : data.dataUpdatedAt > rotation.submitted &&
                  (successor?.revoked ||
                    (predecessor &&
                      predecessor.next !== rotation.next &&
                      !successor))
                ? zh
                  ? "本次轮换已取消或超时，请核对凭据后重试。目标凭据 ID "
                  : "Request cancelled or expired. Check credentials before retrying. Target key ID "
                : zh
                  ? "已提交自动轮换，点击刷新查看进度。目标凭据 ID "
                  : "Rotation submitted. Refresh to check progress. Target key ID "}
            {rotation.next}
          </AlertDescription>
        </Alert>
      )}
      {issued && (
        <Alert>
          <AlertDescription>
            {zh
              ? "已登记凭据 " +
                issued.key +
                "，请核对 .secret 文件已下载。若下载失败，请撤销该凭据后重试。"
              : "Registered " +
                issued.key +
                ". Verify the .secret download. Revoke this key if the download failed."}
            {issued.previous &&
              (zh
                ? "在“运行实例 → 查看详情”核对新凭据 ID 和心跳，再等 35 秒后撤销旧凭据 " +
                  issued.previous +
                  "。"
                : " Verify the new key ID and heartbeat in Instances → View details. Wait 35 seconds before revoking " +
                  issued.previous +
                  ".")}
          </AlertDescription>
        </Alert>
      )}
      <ItemGroup className="facts">
        {facts.map(({ label, icon: Icon, value }) => (
          <Item key={label} role="listitem">
            <ItemMedia>
              <Icon aria-hidden />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemDescription>{label}</ItemDescription>
              <ItemTitle className="line-clamp-none">
                <b>{value}</b>
              </ItemTitle>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
      {section === "current" && (
        <Tabs
          value={view}
          onValueChange={(v) => navigate(v as "current" | "source" | "schema")}
        >
          <TabsList className="w-full sm:w-fit">
            <TabsTrigger value="current">
              {zh ? "表单视图" : "Form"}
            </TabsTrigger>
            <TabsTrigger value="source">
              {zh ? "源码视图" : "Source"}
            </TabsTrigger>
            <TabsTrigger value="schema">
              {zh ? "字段管理" : "Fields"}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      )}
      {(view === "current" || (tab === "schema" && admin && tooling)) && (
        <div className="flex flex-wrap items-center gap-2">
          {view === "current" && canWrite && (
            <EnvironmentSync
              sources={sources}
              target={target}
              zh={zh}
              admin={admin}
              csrf={csrf}
              deployment={deployment}
              scopeKey={scopeKey}
              current={page.current}
              disabled={editing}
              preview={(payload) => void act("preview", payload)}
            />
          )}
          {tooling && admin && (
            <>
              <Button
                disabled={editing}
                onClick={() => openTool({ kind: "field" })}
              >
                <Plus data-icon="inline-start" />
                {zh ? "新增字段" : "Add field"}
              </Button>
              <Button
                disabled={editing}
                variant="outline"
                onClick={() => openTool({ kind: "field", group: "+" })}
              >
                <FolderPlus data-icon="inline-start" />
                {zh ? "新增配置集" : "Add group"}
              </Button>
              {view === "current" &&
                page.field_order &&
                (groups.length > 1 || groups[0]?.names.length > 1) && (
                  <FieldOrder
                    groups={groups}
                    paths={page.field_order}
                    zh={zh}
                    disabled={editing || !!candidate}
                    save={async (expected_order, field_order) => {
                      await write("config/reorder", {
                        deployment,
                        scope: target.scope,
                        cluster_id: cid,
                        expected_order,
                        field_order,
                      });
                      await cache.invalidateQueries({
                        queryKey: ["config", scopeKey],
                      });
                    }}
                  />
                )}
            </>
          )}
          {tab === "current" && (
            <>
              {tooling && (
                <>
                  <Button
                    variant="outline"
                    disabled={editing}
                    onClick={() => openTool({ kind: "import" })}
                  >
                    <Upload data-icon="inline-start" />
                    {zh ? "导入配置" : "Import configuration"}
                  </Button>
                </>
              )}
              <Button
                variant="outline"
                disabled={busy || !page.current}
                onClick={() => openTool({ kind: "export" })}
              >
                <Download data-icon="inline-start" />
                {zh ? "导出配置" : "Export configuration"}
              </Button>
              {base !== undefined && tooling && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => confirmAction(t.abandon, reset)}
                >
                  {zh ? "撤销表单修改" : "Discard form edits"}
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {tab === "current" && managed && !page.current && !page.pending && (
        <Alert>
          <AlertDescription>
            {zh
              ? "尚未发布。填写必填值或导入配置后预览。需要受保护字段的首次发布请使用受信 CLI。"
              : "No release yet. Fill required fields or import a document. Use the trusted CLI for required protected values."}
          </AlertDescription>
        </Alert>
      )}
      {message && !candidate && !tool && view !== "source" && (
        <Alert variant="destructive">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
      {page.proposed && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              {voting
                ? zh
                  ? "待审核"
                  : "Review pending"
                : page.plan
                  ? zh
                    ? "发布计划"
                    : "Delivery plan"
                  : t.pending}{" "}
              · v{page.version ?? "—"} → v{page.proposed.version}
              <PolicyBadge mode={page.proposed.mode} zh={zh} />
              {page.proposed.compatibility === "compatible" && (
                <Badge variant="secondary">
                  {zh ? "兼容性检查通过" : "Compatible"}
                </Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 wrap-anywhere">
            <FieldDescription>
              {[
                target.project,
                target.environment,
                target.application,
                target.cluster,
              ].join(" / ")}{" "}
              · {page.proposed.author} · {localTime(page.proposed.time)}
            </FieldDescription>
            <p>{page.proposed.reason}</p>
            {page.plan && (
              <PlanStatus
                plan={page.plan}
                version={page.proposed.version}
                items={affected.data?.items}
                zh={zh}
              />
            )}
            {page.proposed.compatibility !== "compatible" && (
              <Alert variant="destructive">
                <AlertDescription>
                  {problemText(page.proposed.compatibility, zh) ?? t.failure}
                </AlertDescription>
              </Alert>
            )}
            <FieldDescription>
              {zh ? "关联实例" : "Affected instances"} ·{" "}
              {affected.isError ? (
                t.unavailable
              ) : !affected.data ? (
                t.loading
              ) : (
                <>
                  {affected.data.items?.length ?? 0}
                  {affected.data.items
                    ?.slice(0, 5)
                    .map(
                      (row) =>
                        " · " +
                        String(row.instance) +
                        " (" +
                        recordLabel(String(row.status), zh) +
                        ")",
                    )}
                  {(affected.data.items?.length ?? 0) > 5 &&
                    (zh ? " · 更多请查看运行实例" : " · See Instances for all")}
                </>
              )}
            </FieldDescription>
            <StructureSummary changes={page.proposed.structure} zh={zh} />
            <ItemGroup className="gap-2">
              {page.proposed.changes.map((change) =>
                change.redacted ? (
                  <Item key={change.path} variant="outline">
                    <ItemContent>
                      <ItemTitle>{change.path}</ItemTitle>
                      <ItemDescription>
                        {zh
                          ? "受保护字段已变更，内容已脱敏"
                          : "Protected field changed. Values hidden."}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ) : (
                  <ChangeDiff
                    key={change.path}
                    path={change.path}
                    before={JSON.stringify(change.before)}
                    after={JSON.stringify(change.after)}
                  />
                ),
              )}
            </ItemGroup>
          </CardContent>
          {view === "current" &&
            page.pending &&
            (target.capabilities.includes("activate") ||
              ((page.review || page.plan) &&
                page.proposed.mine &&
                target.capabilities.includes("publish"))) && (
              <CardFooter className="flex-wrap justify-end gap-2">
                {voting && (
                  <Field>
                    <FieldLabel htmlFor="review-note">
                      {zh ? "审核意见" : "Review comment"}
                    </FieldLabel>
                    <Textarea
                      id="review-note"
                      value={note}
                      maxLength={240}
                      onChange={(e) =>
                        comment({ id: page.pending!, text: e.target.value })
                      }
                    />
                    {page.proposed.mine && (
                      <FieldDescription>
                        {zh
                          ? "不能审核自己的发布申请，请交由其他审核人员处理。"
                          : "Another reviewer must approve this request."}
                      </FieldDescription>
                    )}
                  </Field>
                )}
                {page.proposed.mode === "coordinated" && (
                  <Field orientation="horizontal">
                    <Checkbox
                      id="drain"
                      checked={drain}
                      onCheckedChange={(checked) =>
                        setDrainedId(
                          checked === true
                            ? (page.pending ?? undefined)
                            : undefined,
                        )
                      }
                    />
                    <FieldLabel htmlFor="drain">{t.drain}</FieldLabel>
                  </Field>
                )}
                {(page.plan && ["scheduled", "failed"].includes(page.plan.state)
                  ? ["cancel"]
                  : ["cancel", "activate"]
                ).map((op, i) => (
                  <Button
                    key={op}
                    variant={i ? "default" : "outline"}
                    disabled={
                      busy ||
                      (voting && !note.trim()) ||
                      (i === 1 &&
                        ((page.proposed?.mode === "coordinated" && !drain) ||
                          (voting && page.proposed?.mine) ||
                          (page.review &&
                            page.plan?.state === "canary" &&
                            !target.capabilities.includes("activate")) ||
                          page.proposed?.compatibility !== "compatible"))
                    }
                    onClick={() =>
                      confirmAction(
                        decision(i === 1) +
                          " · v" +
                          page.proposed?.version +
                          " · " +
                          page.proposed?.reason +
                          "？",
                        () =>
                          act(op, {
                            ...req,
                            request_id: crypto.randomUUID(),
                            pending_id: page.pending,
                            drained: drain,
                            withdraw:
                              op === "cancel" &&
                              !target.capabilities.includes("activate")
                                ? true
                                : undefined,
                            comment: voting ? note.trim() : undefined,
                            ...(page.plan
                              ? {
                                  scope: target.scope,
                                  deployment,
                                  plan_state: page.plan.state,
                                  promote:
                                    op === "activate" &&
                                    !target.capabilities.includes("activate"),
                                }
                              : {}),
                          }),
                      )
                    }
                  >
                    {decision(i === 1)}
                  </Button>
                ))}
              </CardFooter>
            )}
        </Card>
      )}
      {view === "source" ? (
        <Card>
          <CardContent>
            <ConfigEditor
              key={revision + "-" + page.current}
              page={page}
              target={target}
              tool={{ kind: "source" }}
              admin={admin}
              zh={zh}
              busy={busy}
              message={message}
              reviewing={!!candidate}
              close={() => navigate("current")}
              submit={submitDocument}
              inline={{
                readOnly: !tooling,
                dirty: () => {
                  markSource(true);
                  dirty(true);
                },
              }}
            />
          </CardContent>
        </Card>
      ) : tab === "current" ? (
        <>
          <ConfigurationFields
            page={page}
            reveal={
              form && page.current
                ? async (group, key, identity, column) => {
                    const result = await api<{ value: string | null }>(
                      "config/current",
                      {
                        cluster_id: cid,
                        scope: target.scope,
                        deployment,
                        managed: true,
                        form: true,
                        expected_release_id: page.current,
                        reveal: { group, key, identity, column },
                      },
                      csrf,
                    );
                    return result.value;
                  }
                : undefined
            }
            changes={changes}
            disabled={!canWrite || !!candidate || busy}
            definitions={groups}
            zh={lang === "zh"}
            change={(group, name, value) => {
              const next = { ...changes };
              const fields = { ...changes[group] };
              if (value === undefined) delete fields[name];
              else fields[name] = value;
              if (Object.keys(fields).length) next[group] = fields;
              else delete next[group];
              const has = !!Object.keys(next).length;
              if (!has) baseline(undefined);
              else if (base === undefined) baseline(page.current);
              dirty(has);
              edit(next);
            }}
          />
          {canWrite && (
            <Card className="publish-bar" size="sm">
              <CardContent className="flex items-center gap-3">
                <InputGroup>
                  <InputGroupInput
                    aria-label={t.reason}
                    placeholder={t.reason}
                    value={reason}
                    disabled={!!candidate}
                    maxLength={240}
                    onChange={(e) => explain(e.target.value)}
                  />
                  <InputGroupAddon>
                    <PencilLine />
                  </InputGroupAddon>
                </InputGroup>
                <Button
                  size="lg"
                  disabled={
                    !reason.trim() ||
                    busy ||
                    !Object.keys(changes).length ||
                    !!candidate
                  }
                  onClick={() => prepare()}
                >
                  {t.preview}
                  <ArrowRight data-icon="inline-end" />
                </Button>
              </CardContent>
            </Card>
          )}
        </>
      ) : (
        <Card>
          <Records
            tab={tab}
            managed={managed}
            page={
              tab === "instances" && attention && page.items
                ? { ...page, items: page.items.filter((item) => item.alert) }
                : page
            }
            lang={lang}
            filter={filter}
            onFilter={filterBy}
            action={recordAction}
          />
          {(tab === "history" ||
            tab === "audit" ||
            tab === "clients" ||
            (tab === "instances" && (page.has_more || before.length > 0))) && (
            <CardFooter className="justify-end">
              <ButtonGroup>
                <Button
                  variant="outline"
                  disabled={!before.length}
                  onClick={() => cursor(before.slice(0, -1))}
                >
                  <ChevronLeft data-icon="inline-start" />
                  {t.prev}
                </Button>
                <Button
                  variant="outline"
                  disabled={!page.has_more}
                  onClick={() =>
                    cursor([
                      ...before,
                      String(
                        tab === "instances"
                          ? page.next
                          : page.items?.at(-1)?.[
                              tab === "clients" ? "key" : "id"
                            ],
                      ),
                    ])
                  }
                >
                  {t.next}
                  <ChevronRight data-icon="inline-end" />
                </Button>
              </ButtonGroup>
            </CardFooter>
          )}
        </Card>
      )}
      {(tool || candidate) && (
        <Dialog open onOpenChange={back}>
          <DialogContent
            className="max-h-[85dvh] overflow-y-auto wrap-anywhere sm:max-w-xl"
            showCloseButton={false}
            onInteractOutside={(e) => e.preventDefault()}
          >
            {tool && (
              <div className={candidate ? "hidden" : "grid min-w-0 gap-4"}>
                {(tab === "schema" && editor.isError) ||
                (source &&
                  (source.current !== page.current ||
                    source.contract.digest !== page.contract.digest ||
                    (!source.rules && tool.kind !== "export"))) ? (
                  <>
                    <DialogTitle>{t.conflict}</DialogTitle>
                    <DialogDescription>
                      {zh
                        ? "配置已变更，请刷新后重新编辑。"
                        : "Refresh before editing the latest release."}
                    </DialogDescription>
                    <Button onClick={back}>{t.cancel}</Button>
                  </>
                ) : !source ? (
                  <DialogHeader>
                    <DialogTitle>{t.loading}</DialogTitle>
                    <DialogDescription>
                      <Spinner />
                    </DialogDescription>
                  </DialogHeader>
                ) : (
                  <ConfigEditor
                    page={source}
                    target={target}
                    tool={tool}
                    admin={admin}
                    zh={zh}
                    busy={busy}
                    message={message}
                    reviewing={!!candidate}
                    close={back}
                    submit={submitDocument}
                  />
                )}
              </div>
            )}
            {candidate && (
              <>
                <DialogHeader>
                  <DialogTitle>
                    {t.preview}{" "}
                    <PolicyBadge
                      mode={candidate.result.mode}
                      zh={lang === "zh"}
                    />
                  </DialogTitle>
                  <DialogDescription>
                    {[
                      target.project,
                      target.environment,
                      target.application,
                      target.cluster,
                    ].join(" / ")}
                  </DialogDescription>
                </DialogHeader>
                <p>
                  #{candidate.data.expected_release_id ?? "—"} ·{" "}
                  {candidate.data.reason}
                </p>
                {candidate.data.rollback_of && !candidate.data.managed && (
                  <Alert>
                    <AlertDescription>
                      {lang === "zh"
                        ? "受保护字段沿用当前值"
                        : "Protected fields keep current values"}
                    </AlertDescription>
                  </Alert>
                )}
                {candidate.result.mode !== "hot" && (
                  <Alert>
                    <AlertDescription>
                      {lang === "zh"
                        ? candidate.result.mode === "coordinated"
                          ? "先发布候选，排空旧实例与任务后激活，再重启并检查运行实例。"
                          : "重启实例后生效，请核对 applied 版本。"
                        : "Restart required. Drain before coordinated activation and verify applied versions."}
                    </AlertDescription>
                  </Alert>
                )}
                <Separator />
                <StructureSummary
                  changes={candidate.result.structure}
                  zh={zh}
                />
                {candidate.result.paths
                  .filter((path) => path.includes("."))
                  .map((path) => {
                    const [set, k] = path.split(".");
                    const secret = candidate.result.secrets?.[set]?.[k];
                    if (
                      !secret &&
                      candidate.result.before[set]?.[k] ===
                        candidate.result.after[set]?.[k]
                    )
                      return null;
                    return (
                      <ChangeDiff
                        key={path}
                        path={path}
                        before={
                          secret
                            ? (page.secrets?.[set]?.[k]?.destination ?? "••••")
                            : JSON.stringify(candidate.result.before[set]?.[k])
                        }
                        after={
                          secret
                            ? (secret.destination ??
                              (secret.configured
                                ? lang === "zh"
                                  ? "已替换（隐藏）"
                                  : "Replaced (hidden)"
                                : "null"))
                            : JSON.stringify(candidate.result.after[set]?.[k])
                        }
                      />
                    );
                  })}
                {message && (
                  <Alert variant="destructive">
                    <AlertDescription>{message}</AlertDescription>
                  </Alert>
                )}
                <DeliveryFooter
                  zh={zh}
                  scopeKey={scopeKey}
                  cid={cid}
                  csrf={csrf}
                  busy={busy}
                  review={!!candidate.result.review}
                  enabled={
                    !!candidate.data.changes &&
                    !!page.current &&
                    candidate.result.mode === "hot"
                  }
                  confirmed={candidate.data.delivery?.strategy}
                  back={back}
                  preview={(strategy) =>
                    void act("preview", {
                      ...candidate.data,
                      delivery: strategy
                        ? { strategy, deployment, scope: target.scope }
                        : undefined,
                    })
                  }
                  submit={() =>
                    void act("publish", {
                      ...candidate.data,
                      preview_token: candidate.result.preview_token,
                    })
                  }
                />
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
