import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TooltipProvider,
} from "@/shared/ui/tooltip";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";

import { Field, FieldLabel } from "@/shared/ui/field";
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
import { Records } from "./records";
import { useConfirmation } from "./confirmation";
import { ConfigurationFields, PolicyBadge } from "./fields";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Upload,
  Download,
  FilePenLine,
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
import { labels } from "./messages";
import { tabs } from "./navigation";
import type { Props } from "./workspace";
type Edit = {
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
  admin,
  csrf,
  tab,
  lang,
  scopeKey,
  dirty,
}: Props & {
  target: Target;
  admin: boolean;
  csrf: string;
  lang: "zh" | "en";
  scopeKey: string;
  dirty: (v: boolean) => void;
}) {
  const t = labels[lang],
    cache = useQueryClient();
  const { confirmAction, confirmation } = useConfirmation(lang === "zh");
  const [before, cursor] = useState<string[]>([]);
  const cid = target.scope.cluster;
  const [changes, edit] = useState<Fields>({});
  const [filter, filterBy] = useState("");
  const [reason, explain] = useState("");
  const [message, error] = useState("");
  const [busy, setBusy] = useState(false);
  const [candidate, preview] = useState<{ data: Edit; result: Preview }>();
  const [drain, setDrain] = useState(false);
  const [base, baseline] = useState<string | null | undefined>(undefined);
  const access = target.capabilities.includes(
    tab === "audit" ? "audit" : "read",
  );
  const managed = target.capabilities.includes("import");
  const [tool, setTool] = useState<Tool>();
  const data = useQuery({
    queryKey: ["config", scopeKey, tab, before.at(-1)],
    enabled: access,
    refetchOnWindowFocus: !tool && base === undefined,
    queryFn: ({ signal }) =>
      api<Page>(
        "config/" + tab,
        { cluster_id: cid, before: before.at(-1), managed },
        csrf,
        signal,
      ),
    refetchInterval: tab === "instances" ? 5000 : false,
  });
  const page = data.data;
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
    refetchOnWindowFocus: false,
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
    if (candidate) preview(undefined);
    else openTool();
  }
  function reset() {
    setTool(undefined);
    edit({});
    preview(undefined);
    explain("");
    dirty(false);
    baseline(undefined);
    setDrain(false);
  }
  async function act(op: string, payload: unknown) {
    setBusy(true);
    error("");
    try {
      const res = await api<Preview>("config/" + op, payload, csrf);
      if (op === "preview") {
        preview({ data: payload as Edit, result: res });
        dirty(true);
      } else {
        reset();
        await cache.invalidateQueries({ queryKey: ["config", scopeKey] });
      }
    } catch (e) {
      const status = e instanceof Error ? e.message : "";
      error(
        status === "409"
          ? t.conflict
          : status === "422"
            ? lang === "zh"
              ? "配置无变化、契约不兼容或字段校验失败，请检查类型、必填项和关联字段"
              : "No change, incompatible contract or invalid field. Check types and required values."
            : t.failure,
      );
    } finally {
      setBusy(false);
    }
  }
  if (!access || data.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>{t.failure}</AlertDescription>
      </Alert>
    );
  if (!page)
    return <Spinner className="mx-auto my-10" aria-label={t.loading} />;
  const title = tabs.find((x) => x[0] === tab)!;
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
  function refresh() {
    reset();
    void data.refetch();
  }
  const tooling = canWrite && managed && !!page.rules;
  const editing = busy || base !== undefined;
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
      if (row.revoked) return null;
      const description = [
        target.project,
        target.environment,
        target.application,
        target.cluster,
        row.instance,
        row.key,
      ].join(" / ");
      return (
        <Button
          variant="destructive"
          size="sm"
          disabled={busy}
          onClick={() =>
            confirmAction(
              (lang === "zh" ? "撤销机器凭据？" : "Revoke credential? ") +
                description,
              () =>
                act("revoke", {
                  op: "revoke",
                  cluster_id: cid,
                  instance: row.instance,
                  public_id: row.key,
                }),
            )
          }
        >
          {lang === "zh" ? "撤销" : "Revoke"}
        </Button>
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
                  ? "跨契约恢复需迁移"
                  : "Contract migration required"}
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
    { label: t.schema, icon: FileCode2, value: "v" + page.contract.version },
    { label: t.pending, icon: Clock3, value: page.pending ?? "—" },
  ];
  return (
    <section className="workspace-panel">
      {confirmation}
      <div className="title">
        <h1>{title[lang === "zh" ? 1 : 2]}</h1>
        <Button
          variant="outline"
          size="lg"
          aria-label={lang === "zh" ? "刷新" : "Refresh"}
          onClick={() => {
            if (base === undefined) refresh();
            else confirmAction(t.abandon, refresh);
          }}
        >
          <RotateCw data-icon="inline-start" />
          {lang === "zh" ? "刷新" : "Refresh"}
        </Button>
      </div>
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
      {(tab === "current" || (tab === "schema" && admin && tooling)) && (
        <div className="flex flex-wrap items-center gap-2">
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
                  <Button
                    variant="outline"
                    disabled={editing}
                    onClick={() => openTool({ kind: "source" })}
                  >
                    <FilePenLine data-icon="inline-start" />
                    {zh ? "编辑文本" : "Edit document"}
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
      {message && !candidate && !tool && (
        <Alert variant="destructive">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
      {page.proposed && (
        <Card>
          <CardHeader>
            <CardTitle>
              {t.pending} · #{page.pending}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <StructureSummary
              changes={page.proposed.structure}
              contract={page.proposed.contract}
              zh={zh}
            />
            {page.proposed.paths
              .filter((path) => path.includes("."))
              .map((path) => {
                const [group, key] = path.split(".");
                const proposed = page.proposed!;
                const secret = proposed.secrets[group]?.[key];
                return (
                  <ChangeDiff
                    key={path}
                    path={path}
                    before={
                      secret
                        ? (page.secrets?.[group]?.[key]?.destination ?? "••••")
                        : JSON.stringify(current[group]?.[key])
                    }
                    after={
                      secret
                        ? (secret.destination ??
                          (secret.configured ? "••••" : "null"))
                        : JSON.stringify(proposed.values[group]?.[key])
                    }
                  />
                );
              })}
          </CardContent>
        </Card>
      )}
      {page.pending && target.capabilities.includes("activate") && (
        <Card>
          <CardContent>
            <Field orientation="horizontal">
              <Checkbox
                id="drain"
                checked={drain}
                onCheckedChange={(checked) => setDrain(checked === true)}
              />
              <FieldLabel htmlFor="drain">{t.drain}</FieldLabel>
            </Field>
          </CardContent>
          <CardFooter className="justify-end gap-2">
            {["cancel", "activate"].map((op, i) => (
              <Button
                key={op}
                variant={i ? "default" : "outline"}
                disabled={busy || (!drain && i === 1)}
                onClick={() =>
                  act(op, {
                    ...req,
                    request_id: crypto.randomUUID(),
                    pending_id: page.pending,
                    drained: drain,
                  })
                }
              >
                {i ? t.activate : t.discard}
              </Button>
            ))}
          </CardFooter>
        </Card>
      )}
      {tab === "current" ? (
        <>
          <ConfigurationFields
            page={page}
            changes={changes}
            disabled={!canWrite || !!candidate || busy}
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
            page={page}
            lang={lang}
            filter={filter}
            onFilter={filterBy}
            action={recordAction}
          />
          {(tab === "history" || tab === "audit") && (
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
                  disabled={(page.items?.length ?? 0) < 50}
                  onClick={() =>
                    cursor([...before, String(page.items?.at(-1)?.id)])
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
                        ? "请刷新页面并确认当前发布与契约一致。"
                        : "Refresh and verify the active contract."}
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
                    submit={(edit, reason, original) =>
                      act("preview", {
                        cluster_id: cid,
                        managed: true,
                        expected_release_id: original.current,
                        request_id: crypto.randomUUID(),
                        base_contract: original.contract,
                        reason,
                        ...edit,
                      })
                    }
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
                {candidate.result.compatible === false && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {zh
                        ? "构建清单或在线实例尚未声明支持此契约。请确认应用兼容下方版本和摘要，更新构建清单后重新预览。"
                        : "Verify support for this version and digest in the build inventory and live instances, then preview again."}
                    </AlertDescription>
                  </Alert>
                )}
                <StructureSummary
                  changes={candidate.result.structure}
                  contract={candidate.result.contract}
                  zh={zh}
                />
                {candidate.result.paths
                  .filter((path) => path.includes("."))
                  .map((path) => {
                    const [set, k] = path.split(".");
                    const secret = candidate.result.secrets?.[set]?.[k];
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
                <DialogFooter>
                  <Button variant="outline" disabled={busy} onClick={back}>
                    {t.cancel}
                  </Button>
                  <Button
                    disabled={busy || candidate.result.compatible === false}
                    onClick={() =>
                      act("publish", {
                        ...candidate.data,
                        preview_token: candidate.result.preview_token,
                      })
                    }
                  >
                    {t.publish}
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
