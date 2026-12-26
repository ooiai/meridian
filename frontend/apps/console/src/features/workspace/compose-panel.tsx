import { TerminalButton } from "./terminal-panel";
import { AgentDialog } from "./agent-dialog";
import { PageHeader } from "./page-header";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Layers,
  Server,
  Boxes,
  ShieldCheck,
  Plus,
  RefreshCw,
  FileCheck2,
  History,
  Undo2,
  Rocket,
} from "lucide-react";
import { api, type Session } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/shared/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@/shared/ui/empty";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { Spinner } from "@/shared/ui/spinner";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/shared/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { ComposeFiles, type Files } from "./compose-files";
import "./compose.css";
import { ComposeLaunch } from "./compose-launch";
import { mountLines } from "./compose-mounts";
import type { Changes } from "./compose-secrets";
import { useConfirmation } from "./confirmation";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";

export type Host = {
  bound?: boolean;
  agent?: boolean;
  launch_key?: string;
  id: string;
  revision: string;
  name: string;
  online: boolean;
  projects: string[] | Record<string, Info>;
  managed: { name: string; key: string; base: string }[];
};
type Job = {
  id: string;
  action: "import" | "preview" | "deploy" | "rollback";
  target: string | null;
  services: string[];
  changes?: { added: string[]; updated: string[]; removed: string[] } | null;
  state: "ok" | "failed" | "running" | "queued" | "expired";
  time: string;
  detail: string;
  actor: string;
};
type Snapshot = {
  input_key?: string;
  review: Files | null;
  base: string | null;
  document: Files | null;
  history: Job[];
};
type Props = { session: Session; scopeKey: string; zh: boolean };

type Info = {
  key: string;
  total: number;
  running: number;
  blocked: boolean;
  protected: boolean;
};
type Item = Info & { name: string; base?: string; missing?: boolean };
function projects(host: Host): Item[] {
  const found: Item[] = Array.isArray(host.projects)
    ? host.projects.map((name) => ({
        name,
        key: "",
        total: 0,
        running: 0,
        blocked: false,
        protected: false,
      }))
    : Object.entries(host.projects).map(([name, info]) => ({ ...info, name }));
  for (const managed of host.managed) {
    const entry = found.find(
      (i) => i.name === managed.name && i.key === managed.key,
    );
    if (entry) entry.base = managed.base;
    else
      found.push({
        ...managed,
        missing: true,
        total: 0,
        running: 0,
        blocked: true,
        protected: false,
      });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

export function ComposePanel(props: Props) {
  const { session, scopeKey, zh } = props;
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [creating, setCreating] = useState(false);
  const [launched, setLaunched] = useState("");
  const [selected, select] = useState("");
  const [install, setInstall] = useState<Host | null>();
  const [opened, open] = useState<Item>();
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { deployment } = session;
  const write = useWrite();
  const { confirmation, confirmAction } = useConfirmation(zh);
  const query = useQuery({
    queryKey: ["config", scopeKey, "compose", deployment],
    gcTime: 0,
    queryFn: ({ signal }) =>
      api<{ hosts: Host[] }>(
        "config/compose",
        { deployment },
        session.csrf,
        signal,
      ),
  });
  const hosts = query.data?.hosts ?? [];
  const host = hosts.find((h) => h.id === selected) ?? hosts[0];
  const list = host ? projects(host) : [];
  const disabled = busy || query.isFetching;
  const rows = list.filter(
    (p) => filter === "all" || (filter === "managed") === !!p.base,
  );
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      if (host?.online && !Array.isArray(host.projects))
        await api(
          "config/compose",
          { deployment, host: host.id, revision: host.revision, scan: true },
          session.csrf,
        );
    } catch {
      setError(
        t(
          "发现请求未完成，请检查 Agent 后重试。",
          "Scan failed. Check the agent and retry.",
        ),
      );
    } finally {
      await query.refetch();
      setBusy(false);
    }
  }
  async function change(item: Item, op: "import" | "release") {
    setBusy(true);
    setError("");
    try {
      await write("config/composeaction", {
        deployment,
        host: host.id,
        revision: host.revision,
        project: item.name,
        key: item.key,
        base: item.base ?? null,
        op,
      });
      await query.refetch();
      if (op === "import") open(item);
    } catch (e) {
      if (!(e instanceof VerificationCancelled))
        setError(
          t(
            "项目已变化或正在执行操作，请重新发现。",
            "Project changed or busy. Refresh the inventory.",
          ),
        );
    } finally {
      setBusy(false);
    }
  }
  const labels = [
    ["all", t("全部项目", "All projects"), list.length],
    ["managed", t("已接管", "Managed"), list.filter((p) => p.base).length],
    ["available", t("未接管", "Unmanaged"), list.filter((p) => !p.base).length],
  ] as const;
  return (
    <section className="workspace-panel compose-workspace">
      {confirmation}
      {install !== undefined && (
        <AgentDialog
          session={session}
          host={install}
          deployment={deployment}
          zh={zh}
          close={() => setInstall(undefined)}
          saved={async (id) => {
            await query.refetch();
            select(id);
            setFilter("all");
            setLaunched("");
            setInstall(undefined);
          }}
        />
      )}
      <PageHeader section="compose" zh={zh}>
        {opened && host ? (
          <>
            <Badge variant="outline">{host.name}</Badge>
            <Button
              variant="outline"
              className="ml-auto"
              onClick={() => {
                open(undefined);
                void query.refetch();
              }}
            >
              {t("返回项目列表", "Back to projects")}
            </Button>
          </>
        ) : (
          <>
            {host && (
              <Select
                value={host.id}
                disabled={disabled}
                onValueChange={(id) => {
                  select(id);
                  setLaunched("");
                  setFilter("all");
                  setError("");
                }}
              >
                <SelectTrigger
                  className="min-w-0 max-sm:flex-1 sm:w-56"
                  aria-label={t("服务器", "Server")}
                >
                  <Server className="text-muted-foreground" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {hosts.map((h) => (
                      <SelectItem key={h.id} value={h.id}>
                        {h.name} · #{h.id}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
            {host && (
              <Badge variant="outline" className="gap-1.5 bg-card py-1.5">
                <span
                  className={
                    host.online
                      ? "size-2 rounded-full bg-emerald-500"
                      : "size-2 rounded-full bg-muted-foreground"
                  }
                />
                {host.online
                  ? t("Agent 在线", "Agent online")
                  : host.bound === false
                    ? t("待安装 Agent", "Pending installation")
                    : t("Agent 离线", "Agent offline")}
              </Badge>
            )}
            {!creating && (
              <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
                {host && <TerminalButton id={host.id} zh={zh} />}
                <Button
                  variant="outline"
                  disabled={disabled || !query.isSuccess}
                  onClick={() => setInstall(null)}
                >
                  <Plus />
                  {t("添加服务器", "Add server")}
                </Button>
                {host?.bound === false && (
                  <Button
                    variant="outline"
                    disabled={disabled}
                    onClick={() => setInstall(host)}
                  >
                    {t("安装 Agent", "Install Agent")}
                  </Button>
                )}
                <Button
                  className="max-sm:flex-1"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => void refresh()}
                >
                  {disabled ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <RefreshCw data-icon="inline-start" />
                  )}
                  {t("重新发现", "Discover")}
                </Button>
                <Button
                  className="max-sm:flex-1"
                  disabled={disabled || !host?.online || !host.launch_key}
                  onClick={() => {
                    setCreating(true);
                    setError("");
                    setLaunched("");
                  }}
                >
                  <Plus data-icon="inline-start" />
                  {t("新建项目", "New project")}
                </Button>
              </div>
            )}
          </>
        )}
      </PageHeader>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {launched && !opened && (
        <Alert>
          <AlertDescription>
            {launched} · {t("部署成功，已接管", "Deployed and managed")}
          </AlertDescription>
        </Alert>
      )}
      {query.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : query.isError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("无法获取服务器。", "Unable to load hosts.")}
          </AlertDescription>
        </Alert>
      ) : !host ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t("尚未添加服务器", "No servers yet")}</EmptyTitle>
            <EmptyDescription>
              {t(
                "添加服务器，在目标机安装 Agent，完成后点击重新发现。",
                "Add a server, install Agent on the target and click Discover.",
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : creating ? (
        <ComposeLaunch
          key={JSON.stringify([scopeKey, host.id, host.revision])}
          host={host}
          session={session}
          zh={zh}
          lock={setBusy}
          close={(name) => {
            setCreating(false);
            setBusy(false);
            if (name) {
              setLaunched(name);
              setFilter("all");
            }
            void query.refetch();
          }}
        />
      ) : opened ? (
        <Project
          {...props}
          host={host}
          name={opened.name}
          identity={opened.key}
        />
      ) : (
        <Card className="min-w-0">
          <CardHeader className="gap-2">
            <CardTitle className="flex flex-wrap items-center gap-2">
              <Boxes className="size-5 text-primary" />
              {t("服务器项目", "Compose inventory")}
              <Badge variant="secondary" className="ml-auto tabular-nums">
                {list.reduce((sum, p) => sum + p.running, 0)} /{" "}
                {list.reduce((sum, p) => sum + p.total, 0)}{" "}
                {t("容器运行中", "containers running")}
              </Badge>
            </CardTitle>
            <CardDescription>
              {t(
                "发现仅读取 Docker 标签。接管后可管理配置，解除接管保留容器、文件和数据卷。",
                "Discovery reads Docker labels. Releasing a project preserves containers, files and volumes.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Tabs value={filter} onValueChange={setFilter}>
              <TabsList className="max-sm:w-full">
                {labels.map(([id, title, count]) => (
                  <TabsTrigger key={id} value={id}>
                    {title}{" "}
                    <span className="text-xs tabular-nums">{count}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {!rows.length ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {t("没有匹配项目", "No matching projects")}
                  </EmptyTitle>
                  <EmptyDescription>
                    {t(
                      "检查 Agent 连接，或点击重新发现。",
                      "Check the agent or refresh discovery.",
                    )}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <Table className="compose-inventory">
                <TableHeader>
                  <TableRow>
                    {[
                      t("项目名称", "Project"),
                      t("运行状态", "Status"),
                      t("运行容器", "Containers"),
                      t("管理状态", "Management"),
                      t("操作", "Actions"),
                    ].map((label) => (
                      <TableHead key={label}>{label}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((item) => {
                    const unavailable = item.blocked || item.protected;
                    const status = item.missing
                      ? t("未发现", "Missing")
                      : !item.total
                        ? null
                        : item.running === item.total
                          ? t("运行中", "Running")
                          : item.running === 0
                            ? t("已停止", "Stopped")
                            : t("部分运行", "Partial");
                    return (
                      <TableRow key={item.name + ":" + item.key}>
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-2">
                            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-primary">
                              {item.protected ? (
                                <ShieldCheck className="size-4" />
                              ) : (
                                <Layers className="size-4" />
                              )}
                            </span>
                            <span className="break-all whitespace-normal">
                              {item.name}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          {status && (
                            <Badge
                              variant="outline"
                              className={
                                item.total && item.running === item.total
                                  ? "status-running"
                                  : item.running
                                    ? "bg-amber-50 text-amber-800"
                                    : "text-muted-foreground"
                              }
                            >
                              {status}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {item.total
                            ? item.running + " / " + item.total
                            : null}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {item.protected
                            ? t("系统保护", "Protected")
                            : item.base
                              ? t("已接管", "Managed") + " #" + item.base
                              : item.blocked
                                ? t("路径异常", "Invalid paths")
                                : t("未接管", "Unmanaged")}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            {item.base ? (
                              <>
                                {!unavailable && (
                                  <Button
                                    size="sm"
                                    disabled={disabled}
                                    onClick={() => open(item)}
                                  >
                                    {t("管理", "Manage")}
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={disabled}
                                  onClick={() =>
                                    confirmAction(
                                      t(
                                        "仅解除管理关系。历史保留，重新接管时将创建新的基线。不会停止容器或修改文件。",
                                        "Release management only. History is retained. Containers and files stay untouched.",
                                      ),
                                      () => void change(item, "release"),
                                      t("解除接管 ", "Release ") +
                                        item.name +
                                        "？",
                                    )
                                  }
                                >
                                  {t("解除接管", "Release")}
                                </Button>
                              </>
                            ) : unavailable ? (
                              <Badge variant="outline">
                                {item.protected
                                  ? t("仅查看", "Read only")
                                  : t("请检查项目路径", "Check paths")}
                              </Badge>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={disabled || !host.online}
                                onClick={() =>
                                  confirmAction(
                                    t(
                                      "将配置和 .env（含敏感变量）加密保存为初始版本。不会改写文件、启动或重建容器。",
                                      "Encrypt and save the configuration and .env including secrets. Files and containers stay untouched.",
                                    ),
                                    () => void change(item, "import"),
                                    t("接管 ", "Adopt ") +
                                      host.name +
                                      " / " +
                                      item.name +
                                      "？",
                                  )
                                }
                              >
                                {t("接管", "Adopt")}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
function Project({
  session,
  scopeKey,
  zh,
  host,
  name,
  identity,
}: Props & { host: Host; name: string; identity: string }) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const write = useWrite();
  const { confirmation, confirmAction } = useConfirmation(zh);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<{ base: string | null; value: Files }>();
  const [edits, setEdits] = useState<{
    base: string | null;
    changes: Changes;
  }>();
  const [preview, setPreview] = useState<string>();
  const context = {
    deployment: session.deployment,
    host: host.id,
    revision: host.revision,
    project: name,
    key: identity,
  };
  const query = useQuery({
    queryKey: ["config", scopeKey, "compose", context],
    gcTime: 0,
    queryFn: ({ signal }) =>
      api<Snapshot>("config/compose", context, session.csrf, signal),
  });
  const { base, document, review, history = [] } = query.data ?? {};
  const current = history[0];
  const pending = current?.state === "running" || current?.state === "queued";
  const ready =
    review &&
    preview &&
    current?.id === preview &&
    current.state === "ok" &&
    current.action === "preview"
      ? current
      : null;
  const disabled =
    busy || query.isFetching || !host.online || pending || !query.isSuccess;
  const doc =
    ready && review
      ? review
      : draft && draft.base === base
        ? draft.value
        : document;
  const changes = edits && edits.base === base ? edits.changes : {};
  const added = ready
    ? review?.secrets?.filter((k) => !document?.secrets?.includes(k))
    : Object.keys(changes).filter(
        (k) => changes[k] !== null && !document?.secrets?.includes(k),
      );
  const removed = ready
    ? document?.secrets?.filter((k) => !review?.secrets?.includes(k))
    : Object.keys(changes).filter((k) => changes[k] === null);
  const updated = ready
    ? review?.updated
    : Object.keys(changes).filter(
        (k) => changes[k] !== null && document?.secrets?.includes(k),
      );
  const secretDiff = [
    ...(added ?? []).map((k) => "+ " + k),
    ...(removed ?? []).map((k) => "− " + k),
    ...(updated ?? []).map((k) => "↻ " + k),
  ];
  const originalMounts = ready && document ? mountLines(document.files) : [];
  const proposed = ready && doc ? mountLines(doc.files) : [];
  const mountDiff = [
    ...originalMounts.filter((m) => !proposed.includes(m)).map((m) => "− " + m),
    ...proposed.filter((m) => !originalMounts.includes(m)).map((m) => "+ " + m),
  ];
  const changed =
    !!doc &&
    !!document &&
    (Object.keys(changes).length > 0 ||
      doc.env !== document.env ||
      doc.files.some((f, i) => f.text !== document.files[i]?.text));
  const actions = {
    import: t("接管", "Import"),
    preview: t("预览", "Preview"),
    deploy: t("部署", "Deploy"),
    rollback: t("回滚", "Rollback"),
  };
  const states = {
    ok: t("成功", "Succeeded"),
    failed: t("失败", "Failed"),
    running: t("执行中", "Running"),
    queued: t("等待 Agent", "Queued"),
    expired: t("结果未知", "Unknown"),
  };
  const details: Record<string, string> = {
    stopped: t(
      "项目含未运行的容器，仅支持查看。请按原方式启动后重新校验。",
      "Stopped containers. Start the project before deployment.",
    ),
    secret: t(
      "请在「敏感变量」中更新密钥。含受保护行的 YAML 只读。",
      "Update secrets in the Secrets tab. Protected YAML is read-only.",
    ),
    mount: t(
      "请使用项目子目录或命名卷。检查目录权限及创建选项，禁止越界路径和软链接。",
      "Check directory permissions and creation options. Use project subdirectories or named volumes.",
    ),
    unsupported: t(
      "此项目的配置暂不支持在线编辑。容器和文件均未修改。",
      "Unsupported configuration. Files and containers are unchanged.",
    ),
    drift: t(
      "文件、容器或项目路径已变化。核对服务器后重新接管。",
      "Files, containers or paths changed. Verify and re-import.",
    ),
    invalid: t(
      "配置校验失败。请检查 Compose 语法、允许的选项及文件权限。",
      "Check Compose syntax, allowed options and file permissions.",
    ),
    unavailable: t("无法访问项目或 Docker。", "Project or Docker unavailable."),
    restored: t(
      "部署失败，已恢复原文件和服务。",
      "Deploy failed. Original files and services restored.",
    ),
    recovery_required: t(
      "恢复未完成，请立即核对服务器。",
      "Recovery incomplete. Inspect the server immediately.",
    ),
  };
  async function run(op: string, target?: string) {
    setBusy(true);
    setError("");
    setPreview(undefined);
    try {
      const result = await write<{ id: string }>("config/composeaction", {
        ...context,
        base,
        op,
        target,
        document:
          op === "preview" && !target && doc
            ? {
                files: doc.files,
                env: doc.env
                  .split("\n")
                  .filter(
                    (line) =>
                      !Object.hasOwn(changes, line.split("=")[0].trim()),
                  )
                  .join("\n"),
              }
            : undefined,
        secrets: op === "preview" && !target ? changes : undefined,
        preview: op === "deploy" ? ready?.id : undefined,
      });
      if (op === "preview") setPreview(result.id);
      else {
        setEdits(undefined);
        setDraft(undefined);
      }
      await query.refetch();
    } catch (e) {
      if (e instanceof Error && ["400", "422"].includes(e.message)) {
        setError(
          t(
            "检查挂载与变量格式。敏感值请通过「敏感变量」输入。",
            "Check mounts and variables. Use Secrets for sensitive values.",
          ),
        );
      } else if (!(e instanceof VerificationCancelled))
        setError(
          t(
            "操作未确认。请刷新记录，核对版本及 Agent 状态。",
            "Operation unconfirmed. Refresh and verify the version and agent.",
          ),
        );
    } finally {
      setBusy(false);
    }
  }
  function edit(value: Files) {
    setDraft({ base: base ?? null, value });
    setPreview(undefined);
    setError("");
  }
  const message =
    error ||
    (query.isError
      ? t("读取项目失败。", "Unable to load project.")
      : current?.state === "failed"
        ? details[current.detail]
        : current?.state === "expired"
          ? t(
              "任务超时，请先核对服务器状态。",
              "Task expired. Verify the server before retrying.",
            )
          : "");
  const delta = ready?.changes;
  const impact =
    delta && ready?.services.length
      ? [
          delta.added.length && t("新增服务 ", "Add ") + delta.added.join(", "),
          delta.updated.length &&
            t("将更新服务 ", "Services to update ") + delta.updated.join(", "),
          delta.removed.length &&
            t("删除服务 ", "Remove ") +
              delta.removed.join(", ") +
              t(
                "（容器可写层将丢失，保留卷和挂载目录）",
                " (writable layer lost, volumes and bind mounts retained)",
              ),
        ]
          .filter(Boolean)
          .join(" · ")
      : ready?.services.length
        ? t("将更新服务 ", "Services to update ") + ready.services.join(", ")
        : t(
            "仅更新文件，容器无需重建。",
            "File changes only. No container recreation.",
          );
  return (
    <>
      {confirmation}
      <Card className="compose-workbench">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="break-all">{name}</CardTitle>
            {base && (
              <Badge variant="secondary">
                {t("当前版本", "Current")} #{base}
              </Badge>
            )}
            <Button
              className="ml-auto"
              variant="outline"
              disabled={busy || query.isFetching}
              onClick={() => {
                setError("");
                void query.refetch();
              }}
            >
              <RefreshCw data-icon="inline-start" />
              {t("刷新记录", "Refresh")}
            </Button>
            {base && (
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() =>
                  confirmAction(
                    t(
                      "重新读取并加密保存配置和 .env（含敏感变量）。未部署的编辑将丢失。",
                      "Encrypt a new version including .env secrets and discard edits.",
                    ),
                    () => void run("import"),
                  )
                }
              >
                {t("重新接管", "Re-import")}
              </Button>
            )}
          </div>
          <CardDescription>
            {t(
              "普通变量在 .env 中编辑，密钥在「敏感变量」中管理。保存到草稿后，需预览并确认部署才会生效。",
              "Edit public variables in .env and private values in Secrets. Preview and deploy to apply drafts.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {message && (
            <Alert variant="destructive">
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          )}
          {(pending || busy) && (
            <Alert>
              <Spinner />
              <AlertDescription>
                {t(
                  "任务执行中，稍后点击刷新记录查看结果。",
                  "Working. Refresh to check the result.",
                )}
              </AlertDescription>
            </Alert>
          )}
          {query.isPending ? (
            <Skeleton className="h-36" />
          ) : !doc ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  {t("接管已有项目", "Import existing project")}
                </EmptyTitle>
                <EmptyDescription>
                  {t(
                    "加密保存配置和 .env（含敏感变量），保留原容器和数据卷。",
                    "Encrypt the configuration and .env secrets. Preserve containers and volumes.",
                  )}
                </EmptyDescription>
              </EmptyHeader>
              <Button disabled={disabled} onClick={() => void run("import")}>
                {t("只读接管", "Import files")}
              </Button>
            </Empty>
          ) : (
            <>
              {ready && (
                <Alert className="border-emerald-200 bg-emerald-50/50">
                  <FileCheck2 className="text-emerald-700" />
                  <AlertDescription className="grid min-w-0 gap-1 wrap-anywhere">
                    {ready.target
                      ? t("回滚到版本 ", "Restore version ") +
                        "#" +
                        ready.target +
                        " · "
                      : t("校验通过 · ", "Validated · ")}
                    {impact}
                    {!!mountDiff.length && (
                      <>
                        <strong>
                          {t(
                            "挂载变更 · 不迁移数据",
                            "Mount changes · no data migration",
                          )}
                        </strong>
                        {mountDiff.map((m, i) => (
                          <code className="break-all" key={i}>
                            {m}
                          </code>
                        ))}
                      </>
                    )}
                    {!!secretDiff.length && (
                      <strong>
                        {t("敏感变量", "Secrets")} · {secretDiff.join("  ")}
                      </strong>
                    )}
                  </AlertDescription>
                </Alert>
              )}
              <ComposeFiles
                key={base}
                zh={zh}
                doc={doc}
                baseline={document ?? undefined}
                labels={
                  ready
                    ? [
                        t("当前文件", "Current file"),
                        ready.target
                          ? t("回滚版本 #", "Restore #") + ready.target
                          : t("待部署文件", "Proposed"),
                      ]
                    : undefined
                }
                disabled={disabled}
                publicKey={query.data?.input_key}
                directory={(request) =>
                  write("config/composeaction", {
                    ...context,
                    base,
                    op: "directory",
                    request,
                  })
                }
                changes={
                  ready
                    ? Object.fromEntries([
                        ...(removed ?? []).map((k) => [k, null]),
                        ...[...(added ?? []), ...(updated ?? [])].map((k) => [
                          k,
                          "",
                        ]),
                      ])
                    : changes
                }
                onChange={edit}
                onSecrets={(next) => {
                  setEdits({ base: base ?? null, changes: next });
                  setPreview(undefined);
                  setError("");
                }}
              />
              <div className="compose-actions">
                <Button
                  variant="ghost"
                  disabled={busy || (!changed && !preview)}
                  onClick={() => {
                    setDraft(undefined);
                    setEdits(undefined);
                    setPreview(undefined);
                  }}
                >
                  {ready?.target
                    ? t("取消回滚", "Cancel rollback")
                    : t("放弃编辑", "Discard")}
                </Button>
                {ready ? (
                  !ready.target && (
                    <Button
                      variant="outline"
                      disabled={disabled}
                      onClick={() => setPreview(undefined)}
                    >
                      {t("继续编辑", "Edit draft")}
                    </Button>
                  )
                ) : (
                  <Button
                    variant="outline"
                    disabled={disabled || !changed}
                    onClick={() => void run("preview")}
                  >
                    <FileCheck2 data-icon="inline-start" />
                    {t("校验并预览", "Validate & preview")}
                  </Button>
                )}
                <Button
                  disabled={disabled || !ready}
                  onClick={() =>
                    ready &&
                    confirmAction(
                      host.name +
                        " / " +
                        name +
                        " · " +
                        (ready.target
                          ? t("回滚到 #", "Restore #") + ready.target
                          : t("部署预览 #", "Deploy preview #") + ready.id) +
                        "\n" +
                        impact +
                        (mountDiff.length
                          ? "\n" +
                            t(
                              "挂载将切换，原数据不会迁移。",
                              "Mounts will change. Data will not move.",
                            )
                          : "") +
                        (secretDiff.length
                          ? "\n" +
                            t("敏感变量", "Secrets") +
                            " · " +
                            secretDiff.join("  ")
                          : "") +
                        "\n" +
                        t(
                          "受影响服务可能短暂中断。数据卷不会回滚。",
                          "Affected services may restart. Volumes will not be rolled back.",
                        ),
                      () => void run("deploy"),
                      ready.target
                        ? t("确认回滚", "Confirm rollback")
                        : t("确认部署", "Confirm deploy"),
                    )
                  }
                >
                  <Rocket data-icon="inline-start" />
                  {ready?.target
                    ? t("执行回滚", "Apply rollback")
                    : t("部署", "Deploy")}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      {history.length > 0 && (
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <History className="size-5 text-primary" />
              {t("版本与执行记录", "Versions and activity")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table className="compose-history">
              <TableHeader>
                <TableRow>
                  {[
                    t("编号", "ID"),
                    t("时间", "Time"),
                    t("操作", "Action"),
                    t("执行人", "Actor"),
                    t("结果", "Result"),
                    t("操作", "Actions"),
                  ].map((label, i) => (
                    <TableHead key={i}>{label}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((j) => (
                  <TableRow key={j.id}>
                    <TableCell>#{j.id}</TableCell>
                    <TableCell>
                      {new Date(j.time).toLocaleString(zh ? "zh-CN" : "en-US")}
                    </TableCell>
                    <TableCell>
                      {actions[j.action]} {j.target && "→ #" + j.target}
                    </TableCell>
                    <TableCell>#{j.actor}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          j.state === "failed" ? "destructive" : "secondary"
                        }
                      >
                        {states[j.state]}
                      </Badge>{" "}
                      {j.services.join(", ")} {details[j.detail]}
                    </TableCell>
                    <TableCell>
                      {j.action !== "preview" &&
                        j.state === "ok" &&
                        j.id !== base && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={disabled}
                            onClick={() => void run("preview", j.id)}
                          >
                            <Undo2 data-icon="inline-start" />
                            {t("预览回滚", "Preview rollback")}
                          </Button>
                        )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </>
  );
}
