import { PageHeader, MoreActions, PageSkeleton } from "./page-header";
import { scopeMessage, scopePath, ScopeSummary } from "./scope-picker";
import { ConfigDiff, previewChanges } from "./config-diff";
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
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  KeyRound,
  Upload,
  Download,
  FolderPlus,
  GitBranch,
  FileCode2,
  Clock3,
  PencilLine,
  Save,
  ChevronLeft,
  ChevronRight,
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
import { descriptions } from "./navigation";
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
type FormDraft = { changes: Fields; reason: string };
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
  const pendingCard = useRef<HTMLDivElement>(null);
  const [saved, markSaved] = useState(false);
  const [draftError, setDraftError] = useState("");
  const draftKey = [
    "config",
    scopeKey,
    "draft",
    page?.current,
    page?.contract.digest,
  ];
  const draftRequest = {
    cluster_id: cid,
    deployment,
    scope: target.scope,
    epoch: target.epoch,
    managed,
    expected_release_id: page?.current,
  };
  const draft = useQuery({
    queryKey: draftKey,
    enabled:
      view === "current" &&
      !!page &&
      !page.pending &&
      access &&
      target.capabilities.includes("publish"),
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      api<FormDraft | null>(
        "config/draft",
        { ...draftRequest, op: "load" },
        csrf,
        signal,
      ),
  });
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
  async function storeDraft(next: FormDraft | null) {
    setBusy(true);
    error("");
    setDraftError("");
    try {
      await api(
        "config/draft",
        {
          ...draftRequest,
          expected_release_id: base === undefined ? page?.current : base,
          op: next ? "save" : "delete",
          ...next,
        },
        csrf,
      );
      cache.setQueryData(draftKey, next);
      markSaved(!!next);
      dirty(false);
    } catch (e) {
      setDraftError(
        failureText(
          e,
          zh,
          e instanceof Error && e.message === "409"
            ? t.conflict
            : zh
              ? "草稿操作失败，请保留页面并重试。"
              : "Draft operation failed. Keep the page open and retry.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  function openTool(next?: Tool) {
    error("");
    setTool(next);
    dirty((base !== undefined && !saved) || (!!next && next.kind !== "export"));
  }
  function back() {
    if (busy) return;
    error("");
    if (candidate) {
      preview(undefined);
      dirty(sourceDirty || (base !== undefined && !saved) || !!tool);
    } else openTool();
  }
  function reset() {
    markSaved(false);
    setDraftError("");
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
        // Refetch the release first. The draft query is scoped to its base release.
        await cache.invalidateQueries({
          queryKey: ["config", scopeKey],
          predicate: (query) => query.queryKey[2] !== "draft",
        });
        if (op === "publish") {
          requestAnimationFrame(() =>
            pendingCard.current?.scrollIntoView({ block: "start" }),
          );
        }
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
      <section className="workspace-panel">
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
      </section>
    );
  if (!page) return <PageSkeleton />;
  const successor =
    rotation && page.items?.find((row) => row.key === rotation.next);
  const predecessor =
    rotation && page.items?.find((row) => row.key === rotation.old);
  const section = tab === "schema" ? "current" : tab;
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
          : {
              changes,
              ...(form && { form, scope: target.scope, deployment }),
            }),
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
      const description = (warning: string) =>
        scopeMessage(target, zh, [row.instance, row.key].join(" / ") + warning);
      return (
        <div className="flex flex-wrap gap-2 justify-end">
          {row.pickup_until != null && row.pending === "switching" && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                confirmAction(
                  description(
                    zh
                      ? "\n取消这次自动轮换？当前凭据不受影响。"
                      : "\nCancel this request? The current key remains valid.",
                  ),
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
                description(
                  row.pending
                    ? zh
                      ? "\n自动轮换尚未完成。撤销旧凭据也会撤销待确认的新凭据，实例可能停止同步。仅在紧急情况下操作。"
                      : "\nRotation is pending. Revoking the old key also revokes its pending replacement and can stop synchronization."
                    : !row.overlap
                      ? zh
                        ? "\n撤销后，使用此凭据的实例将无法继续同步。"
                        : "\nInstances using this key will stop syncing."
                      : zh
                        ? "\n撤销后，使用此凭据的实例将无法继续同步。手动轮换时，请在“运行实例 → 查看详情”核对新凭据 ID，确认心跳正常并再等 35 秒，让旧请求结束。"
                        : "\nInstances using this key will stop syncing. For rotation, verify the new key ID and heartbeat in Instances → View details, then allow 35 seconds for old requests to finish.",
                ),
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
          : "",
    },
    { label: t.environment, icon: FileCode2, value: target.environment },
    { label: t.pending, icon: Clock3, value: page.pending },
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
      <PageHeader
        section={section}
        zh={zh}
        description={
          <>
            {(tab === "instances" || tab === "clients") && (
              <div className="font-medium text-foreground">
                {scopePath(target)} · {zh ? "集群 ID" : "Cluster ID"}{" "}
                {target.scope.cluster}
              </div>
            )}
            {descriptions[section][zh ? 0 : 1]}
          </>
        }
        refreshing={busy || refreshing}
        onRefresh={() => {
          if (base === undefined && !sourceDirty) refresh();
          else
            confirmAction(t.abandon, () => {
              reset();
              refresh();
            });
        }}
      >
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
      </PageHeader>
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
      <ItemGroup className="facts panel-facts">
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
        <div className="config-actions flex flex-wrap items-center gap-2">
          {tooling && admin && (
            <Button
              disabled={editing}
              onClick={() => openTool({ kind: "field" })}
            >
              <Plus data-icon="inline-start" />
              {zh ? "新增字段" : "Add field"}
            </Button>
          )}
          <MoreActions zh={zh}>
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
                  <Button
                    variant="outline"
                    disabled={editing}
                    onClick={() => openTool({ kind: "import" })}
                  >
                    <Upload data-icon="inline-start" />
                    {zh ? "导入配置" : "Import configuration"}
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={busy || !page.current}
                  onClick={() => openTool({ kind: "export" })}
                >
                  <Download data-icon="inline-start" />
                  {zh ? "导出配置" : "Export configuration"}
                </Button>
              </>
            )}
          </MoreActions>
          {tab === "current" && base !== undefined && tooling && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => confirmAction(t.abandon, reset)}
            >
              {zh ? "撤销表单修改" : "Discard form edits"}
            </Button>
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
        <Card ref={pendingCard} className="scroll-mt-4">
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
              · {page.version && `v${page.version} → `}v{page.proposed.version}
              <PolicyBadge mode={page.proposed.mode} zh={zh} />
              {page.proposed.compatibility === "compatible" && (
                <Badge variant="secondary">
                  {zh ? "兼容性检查通过" : "Compatible"}
                </Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 wrap-anywhere">
            <FieldDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <ScopeSummary target={target} zh={zh} />
              <span>
                {page.proposed.author} · {localTime(page.proposed.time)}
              </span>
            </FieldDescription>
            <p>{page.proposed.reason}</p>
            {view === "current" && page.proposed.mode === "coordinated" && (
              <Alert>
                <AlertDescription>
                  {zh
                    ? `修改已保存到 v${page.proposed.version}，激活后生效。`
                    : `Changes saved to v${page.proposed.version}. Activate to apply.`}
                  {page.version &&
                    (zh
                      ? `下方只读表单仍显示当前版本 v${page.version}。`
                      : ` The read-only form still shows v${page.version}.`)}
                </AlertDescription>
              </Alert>
            )}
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
            <ConfigDiff
              zh={zh}
              labels={
                zh ? ["当前版本", "待激活版本"] : ["Current", "Candidate"]
              }
              changes={page.proposed.changes}
              currentSecrets={page.secrets}
              nextSecrets={page.proposed.secrets}
              structure={page.proposed.structure}
            />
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
          {canWrite && draft.isError && (
            <Alert variant="destructive">
              <AlertDescription>
                {zh
                  ? "未能读取已保存的草稿。"
                  : "Unable to load the saved draft."}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void draft.refetch()}
                  disabled={draft.isFetching}
                >
                  {zh ? "重新读取" : "Retry"}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {canWrite && draft.data && base === undefined && (
            <Alert>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span className="mr-auto">
                  {zh
                    ? "有一份本次登录保存的草稿，尚未发布。"
                    : "You have an unpublished draft from this session."}
                </span>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    edit(draft.data!.changes);
                    explain(draft.data!.reason);
                    baseline(page.current);
                    markSaved(true);
                  }}
                >
                  {zh ? "恢复草稿" : "Restore draft"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    confirmAction(
                      zh ? "删除已保存的草稿？" : "Delete the saved draft?",
                      () => void storeDraft(null),
                    )
                  }
                >
                  {zh ? "删除草稿" : "Delete draft"}
                </Button>
              </AlertDescription>
            </Alert>
          )}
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
              markSaved(false);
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
            <Card
              data-dirty={base !== undefined}
              className="publish-bar"
              size="sm"
            >
              <CardContent className="flex items-center gap-3 max-sm:flex-wrap">
                {base !== undefined && (
                  <Badge variant="secondary" className="max-sm:hidden">
                    {Object.values(changes).reduce(
                      (n, fields) => n + Object.keys(fields).length,
                      0,
                    )}{" "}
                    {zh ? "项修改" : "changes"}
                  </Badge>
                )}
                <InputGroup className="min-w-0 sm:flex-1">
                  <InputGroupInput
                    aria-label={t.reason}
                    placeholder={t.reason}
                    value={reason}
                    disabled={!!candidate || busy}
                    maxLength={240}
                    onChange={(e) => {
                      explain(e.target.value);
                      if (base !== undefined) {
                        markSaved(false);
                        dirty(true);
                      }
                    }}
                  />
                  <InputGroupAddon>
                    <PencilLine />
                  </InputGroupAddon>
                </InputGroup>
                <Button
                  variant="outline"
                  size="lg"
                  className="max-sm:flex-1"
                  disabled={
                    busy ||
                    !!candidate ||
                    base === undefined ||
                    saved ||
                    draft.isFetching
                  }
                  onClick={() => void storeDraft({ changes, reason })}
                >
                  <Save data-icon="inline-start" />
                  {saved
                    ? zh
                      ? "草稿已保存"
                      : "Draft saved"
                    : zh
                      ? "保存草稿"
                      : "Save draft"}
                </Button>
                <Button
                  size="lg"
                  className="max-sm:flex-1"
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
              {draftError && (
                <CardContent role="alert" className="text-sm text-destructive">
                  {draftError}
                </CardContent>
              )}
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
            className={
              !candidate && tool?.kind === "field"
                ? "max-h-[85dvh] overflow-y-auto wrap-anywhere sm:max-w-xl"
                : "config-dialog"
            }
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
                    <ScopeSummary target={target} zh={zh} />
                  </DialogDescription>
                </DialogHeader>
                <p>
                  {candidate.data.expected_release_id &&
                    `#${candidate.data.expected_release_id} · `}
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
                <ConfigDiff
                  zh={zh}
                  labels={
                    zh ? ["当前版本", "待发布版本"] : ["Current", "Proposed"]
                  }
                  changes={previewChanges(candidate.result, page.secrets)}
                  currentSecrets={page.secrets}
                  nextSecrets={candidate.result.secrets}
                  structure={candidate.result.structure}
                />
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
