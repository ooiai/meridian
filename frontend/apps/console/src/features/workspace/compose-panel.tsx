import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Layers,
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
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/shared/ui/tabs";
import { Textarea } from "@/shared/ui/textarea";
import { useConfirmation } from "./confirmation";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";

type Host = {
  id: string;
  revision: string;
  name: string;
  online: boolean;
  projects: string[];
};
type Files = { files: { name: string; text: string }[]; env: string };
type Job = {
  id: string;
  action: "import" | "preview" | "deploy" | "rollback";
  target: string | null;
  services: string[];
  state: "ok" | "failed" | "running" | "queued" | "expired";
  time: string;
  detail: string;
  actor: string;
};
type Snapshot = {
  review: Files | null;
  base: string | null;
  document: Files | null;
  history: Job[];
};
type Props = { session: Session; scopeKey: string; zh: boolean };

export function ComposePanel(props: Props) {
  const { session, scopeKey, zh } = props;
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [selected, select] = useState("");
  const [project, choose] = useState("");
  const { deployment } = session;
  const query = useQuery({
    queryKey: ["config", scopeKey, "compose", deployment],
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
  const name = host?.projects.includes(project) ? project : host?.projects[0];
  return (
    <section className="workspace-panel">
      <div className="title flex-wrap">
        <Layers />
        <h1>{t("Compose 编排", "Compose projects")}</h1>
        <Badge variant="outline">{deployment}</Badge>
        <Button
          variant="outline"
          className="ml-auto"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw data-icon="inline-start" />
          {t("刷新服务器", "Refresh hosts")}
        </Button>
      </div>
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
                "在 Docker 管理中添加服务器，再绑定该主机的 Agent。",
                "Add a server in Docker management and bind its agent.",
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center gap-3">
              <Select
                value={host.id}
                onValueChange={(id) => {
                  select(id);
                  choose("");
                }}
              >
                <SelectTrigger
                  className="w-full sm:w-56"
                  aria-label={t("服务器", "Server")}
                >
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
              <Badge variant={host.online ? "secondary" : "outline"}>
                {host.online
                  ? t("Agent 在线", "Agent online")
                  : t("Agent 离线", "Agent offline")}
              </Badge>
              {name ? (
                <Select value={name} onValueChange={choose}>
                  <SelectTrigger
                    className="w-full sm:w-64"
                    aria-label={t("Compose 项目", "Compose project")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {host.projects.map((p) => (
                        <SelectItem key={p} value={p}>
                          {p}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              ) : (
                <span className="text-sm text-muted-foreground">
                  {t(
                    "请绑定 Agent 并在服务器上授权已有项目目录。",
                    "Bind an agent and allow existing project directories on this host.",
                  )}
                </span>
              )}
            </CardContent>
          </Card>
          {name && (
            <Project
              key={[scopeKey, host.id, host.revision, name].join("/")}
              {...props}
              host={host}
              name={name}
            />
          )}
        </>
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
}: Props & { host: Host; name: string }) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const write = useWrite();
  const { confirmation, confirmAction } = useConfirmation(zh);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<{ base: string | null; value: Files }>();
  const [preview, setPreview] = useState<string>();
  const context = {
    deployment: session.deployment,
    host: host.id,
    revision: host.revision,
    project: name,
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
  const changed =
    !!doc &&
    !!document &&
    (doc.env !== document.env ||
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
        document: op === "preview" && !target ? doc : undefined,
        preview: op === "deploy" ? ready?.id : undefined,
      });
      if (op === "preview") setPreview(result.id);
      await query.refetch();
    } catch (e) {
      if (!(e instanceof VerificationCancelled))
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
  const impact = ready?.services.length
    ? t("将更新服务 ", "Services to update ") + ready.services.join(", ")
    : t(
        "仅更新文件，容器无需重建。",
        "File changes only. No container recreation.",
      );
  return (
    <>
      {confirmation}
      <Card className="min-w-0">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>{name}</CardTitle>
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
                      "重新读取服务器文件作为新版本。未部署的编辑将丢失。",
                      "Read server files into a new version and discard edits.",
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
              "接管仅读取文件。请勿在 YAML 中填写密钥。环境文件仅支持已授权的普通变量，每行写入 KEY=value。",
              "Import is read-only. Keep secrets out of YAML. In .env, use one approved public KEY=value per line.",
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
                    "保存初始版本，保留原容器和数据卷。",
                    "Capture the initial version and preserve containers and volumes.",
                  )}
                </EmptyDescription>
              </EmptyHeader>
              <Button disabled={disabled} onClick={() => void run("import")}>
                {t("只读接管", "Import files")}
              </Button>
            </Empty>
          ) : (
            <>
              <Tabs
                defaultValue={doc.files[0].name}
                key={base}
                className="min-w-0 gap-3"
              >
                <div className="overflow-x-auto">
                  <TabsList>
                    {[...doc.files.map((f) => f.name), ".env"].map((n) => (
                      <TabsTrigger key={n} value={n}>
                        {n}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>
                {[...doc.files, { name: ".env", text: doc.env }].map(
                  (file, i) => (
                    <TabsContent
                      key={file.name}
                      value={file.name}
                      className={ready ? "grid gap-3 md:grid-cols-2" : ""}
                    >
                      {ready && document && (
                        <div className="flex min-w-0 flex-col gap-2">
                          <Badge variant="outline">
                            {t("当前版本", "Current")} #{base}
                          </Badge>
                          <Textarea
                            aria-label={
                              t("当前文件 ", "Current file ") + file.name
                            }
                            className="h-80 field-sizing-fixed resize-y bg-muted font-mono text-sm leading-6"
                            readOnly
                            spellCheck={false}
                            value={document.files[i]?.text ?? document.env}
                          />
                        </div>
                      )}
                      <div className="flex min-w-0 flex-col gap-2">
                        {ready && (
                          <Badge variant="secondary">
                            {ready.target
                              ? t("回滚版本 #", "Restore #") + ready.target
                              : t("待部署", "Proposed")}
                          </Badge>
                        )}
                        <Textarea
                          aria-label={file.name}
                          value={file.text}
                          className="h-80 field-sizing-fixed resize-y font-mono text-sm leading-6"
                          spellCheck={false}
                          autoComplete="off"
                          readOnly={busy || pending || !!ready?.target}
                          onChange={(e) => {
                            const text = e.target.value;
                            edit(
                              file.name === ".env"
                                ? { ...doc, env: text }
                                : {
                                    ...doc,
                                    files: doc.files.map((f, j) =>
                                      i === j ? { ...f, text } : f,
                                    ),
                                  },
                            );
                          }}
                        />
                      </div>
                    </TabsContent>
                  ),
                )}
              </Tabs>
              {ready && (
                <Alert>
                  <FileCheck2 />
                  <AlertDescription>
                    {ready.target
                      ? t("回滚到版本 ", "Restore version ") +
                        "#" +
                        ready.target +
                        " · "
                      : t("校验通过 · ", "Validated · ")}
                    {impact}
                  </AlertDescription>
                </Alert>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="ghost"
                  disabled={busy || (!changed && !preview)}
                  onClick={() => {
                    setDraft(undefined);
                    setPreview(undefined);
                  }}
                >
                  {ready?.target
                    ? t("取消回滚", "Cancel rollback")
                    : t("放弃编辑", "Discard")}
                </Button>
                <Button
                  variant="outline"
                  disabled={disabled || !changed || !!ready}
                  onClick={() => void run("preview")}
                >
                  <FileCheck2 data-icon="inline-start" />
                  {t("校验并预览", "Validate & preview")}
                </Button>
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
              <History />
              {t("版本与执行记录", "Versions and activity")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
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
