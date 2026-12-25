import { useState } from "react";
import { FileCheck2, Rocket } from "lucide-react";
import { api, type Session } from "@/shared/api";
import { Alert, AlertDescription, AlertTitle } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/shared/ui/card";
import {
  FieldGroup,
  Field,
  FieldLabel,
  FieldDescription,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Spinner } from "@/shared/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { ComposeFiles } from "./compose-files";
import { ComposeDirectory, type DirectoryRequest } from "./compose-directory";
import { mountLines } from "./compose-mounts";
import type { Changes } from "./compose-secrets";
import type { Host } from "./compose-panel";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";

type Source = {
  ticket: string;
  document: {
    files: { name: string; text: string }[];
    env: string;
    secrets: string[];
  };
};
type Review = {
  approval: string;
  services: string[];
  document: Source["document"];
};
type Result = {
  detail: string;
  state?: string;
  id?: string;
};
type Props = {
  session: Session;
  host: Host;
  zh: boolean;
  lock: (v: boolean) => void;
  close: (name?: string) => void;
};

export function ComposeLaunch({ session, host, zh, lock, close }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const write = useWrite();
  const [mode, setMode] = useState("new");
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [yaml, setYaml] = useState("");
  const [env, setEnv] = useState("");
  const [secrets, setSecrets] = useState<Changes>({});
  const [source, setSource] = useState<Source>();
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const importing = mode === "existing";
  const folder = path.trim().replace(/\/+$/, "");
  const context = {
    deployment: session.deployment,
    host: host.id,
    revision: host.revision,
  };
  const browse: DirectoryRequest = (request) =>
    write("config/composeaction", { ...context, op: "browse", request });
  const conflict =
    Object.hasOwn(host.projects, name) ||
    host.managed.some((p) => p.name === name);
  const valid = /^[a-z0-9][a-z0-9_-]{0,127}$/.test(name) && !conflict;
  const ready = valid && folder.startsWith("/") && host.online;
  const locked = busy || !!pending || !!review;
  const original = source?.document;
  const file =
    importing && !original
      ? undefined
      : { name: original?.files[0].name ?? "compose.yml", text: yaml };
  function loadSource(next?: Source) {
    setSource(next);
    setYaml(next?.document.files[0].text ?? "");
    setEnv(next?.document.env ?? "");
    setSecrets({});
  }
  function reset() {
    setError("");
    setReview(undefined);
    if (importing) loadSource();
  }
  const errors: Record<string, string> = {
    occupied: t(
      "项目、目录、容器、网络或数据卷已存在。请检查名称和目录。",
      "Project, directory, container, network or volume already in use.",
    ),
    missing: t(
      "目录中没有标准 Compose 文件。",
      "No standard Compose file found.",
    ),
    port: t("宿主机端口被占用或不可用。", "Host port busy or unavailable."),
    unsupported: t(
      "仅支持单个标准 Compose 文件。请检查覆盖文件及不支持的配置项。",
      "Check for override files or unsupported Compose options.",
    ),
    mount: t(
      "目录不可用，请检查路径、权限和挂载限制。",
      "Check paths, permissions and mount restrictions.",
    ),
    secret: t(
      "请通过「敏感变量」填写密钥，并在 YAML 中引用。",
      "Set secrets in Secrets and reference them in YAML.",
    ),
    drift: t(
      "文件或项目已变化，请重新读取。",
      "Files or project changed. Reload the directory.",
    ),
    pull: t(
      "镜像拉取失败，请核对镜像名称及仓库访问权限。",
      "Image pull failed. Check image and registry access.",
    ),
    launch_failed: t(
      "启动失败，已清理本次容器和配置文件，保留数据卷。",
      "Startup failed. New containers and configuration removed. Volumes retained.",
    ),
    restored: t(
      "部署失败，已恢复原始配置，保留挂载数据。",
      "Deployment failed. Original configuration restored. Mounted data retained.",
    ),
    recovery_required: t(
      "清理未完成，请检查服务器，勿重复部署。",
      "Cleanup incomplete. Inspect the server before retrying.",
    ),
    unavailable: t(
      "无法访问目录或 Docker，请检查 Agent。",
      "Directory or Docker unavailable. Check the agent.",
    ),
  };
  async function run(op: "inspect" | "validate" | "launch" | "status") {
    setBusy(true);
    lock(true);
    setError("");

    const body = { ...context, project: name, request: { path: folder }, op };
    try {
      const res =
        op === "status"
          ? await api<Result>(
              "config/compose",
              { ...context, project: name, launch_id: pending },
              session.csrf,
            )
          : await write<Result>(
              "config/composeaction",
              op === "inspect"
                ? body
                : {
                    ...body,
                    ticket: source?.ticket,
                    document: { files: [file], env },
                    secrets,
                    approval: review?.approval,
                  },
            );
      if (res.state === "ok") {
        close(name);
        return;
      }
      if (res.state === "running" || res.state === "queued") {
        setPending(res.id);
        return;
      }
      setPending(undefined);
      setReview(undefined);
      if (res.detail === "inspected") loadSource(res as Result & Source);
      else if (res.detail === "validated") setReview(res as Result & Review);
      else if (res.state === "expired")
        setError(
          t(
            "结果未知，请重新发现并核对服务器。",
            "Result unknown. Rediscover and verify.",
          ),
        );
      else
        setError(
          errors[res.detail] ??
            t(
              "校验失败，请检查配置语法、环境变量及文件权限。",
              "Check syntax, environment and permissions.",
            ),
        );
    } catch (e) {
      if (!(e instanceof VerificationCancelled))
        setError(
          e instanceof Error && e.message === "409"
            ? t(
                "项目已存在或服务器状态已变化，请刷新。",
                "Project exists or host changed. Refresh.",
              )
            : e instanceof Error && e.message === "422"
              ? t(
                  "请检查输入，敏感值请通过「敏感变量」填写。",
                  "Check inputs. Use Secrets for sensitive values.",
                )
              : t(
                  "无法确认结果，请检查 Agent 并重新发现项目。",
                  "Result unknown. Check agent and rediscover projects.",
                ),
        );
    } finally {
      setBusy(false);
      lock(false);
    }
  }
  return (
    <Card className="compose-workbench">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 break-all">
          {review ? (
            <>
              <Badge variant="secondary">
                {t("部署预览", "Deployment preview")}
              </Badge>
              {name}
            </>
          ) : (
            t("新建 Compose 项目", "New Compose project")
          )}
        </CardTitle>
        <CardDescription>
          {host.name} ·{" "}
          {review ? (
            <span className="break-all font-mono">{folder}</span>
          ) : (
            t(
              "首次部署只拉取缺失镜像，成功后自动接管。",
              "Pull missing images and manage the project after deployment.",
            )
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        {!review && (
          <>
            <Tabs
              value={mode}
              onValueChange={(v) => {
                reset();
                loadSource();
                setMode(v);
              }}
            >
              <TabsList>
                <TabsTrigger value="new" disabled={locked}>
                  {t("新建项目", "New project")}
                </TabsTrigger>
                <TabsTrigger value="existing" disabled={locked}>
                  {t("从已有目录导入", "Import directory")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <FieldGroup className="grid items-start gap-4 md:grid-cols-[1fr_2fr]">
              <Field data-invalid={!!name && !valid}>
                <FieldLabel htmlFor="compose-name">
                  {t("项目名称", "Project name")}
                </FieldLabel>
                <Input
                  id="compose-name"
                  placeholder="aiyf"
                  value={name}
                  maxLength={128}
                  aria-invalid={!!name && !valid}
                  disabled={locked}
                  onChange={(e) => {
                    reset();
                    setName(e.target.value);
                  }}
                />
                <FieldDescription>
                  {conflict
                    ? t("该服务器已存在同名项目。", "Name in use.")
                    : t(
                        "小写字母、数字、短横线或下划线，以字母或数字开头。",
                        "Lowercase letters, digits, - or _. Start with a letter or digit.",
                      )}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="compose-path">
                  {t("项目目录", "Project directory")}
                </FieldLabel>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    className="min-w-40 flex-1"
                    id="compose-path"
                    value={path}
                    placeholder="/opt/aiyf"
                    disabled={locked}
                    onChange={(e) => {
                      reset();
                      setPath(e.target.value);
                    }}
                  />
                  <ComposeDirectory
                    zh={zh}
                    source={folder || "/"}
                    request={browse}
                    disabled={locked}
                    select={(p) => {
                      reset();
                      setPath(p);
                    }}
                  />
                  {importing && (
                    <Button
                      variant="outline"
                      disabled={!ready || locked}
                      onClick={() => void run("inspect")}
                    >
                      {t("读取配置", "Read files")}
                    </Button>
                  )}
                </div>
                <FieldDescription>
                  {importing
                    ? t(
                        "读取一份 Compose 文件和可选的 .env。可在部署前编辑，校验不会覆盖原文件。",
                        "Edit a Compose file and optional .env before deployment. Validation preserves original files.",
                      )
                    : t(
                        "请选择空目录。部署时可在已有父目录下新建最后一级。",
                        "Select an empty directory. Deployment can create its last component.",
                      )}
                </FieldDescription>
              </Field>
            </FieldGroup>
          </>
        )}
        {review && (
          <LaunchReview
            zh={zh}
            original={original}
            review={review}
            changes={secrets}
          />
        )}
        {file && (
          <ComposeFiles
            key={mode}
            zh={zh}
            doc={review?.document ?? { files: [file], env }}
            baseline={original}
            labels={
              review
                ? [t("原始文件", "Original"), t("待部署文件", "Proposed")]
                : undefined
            }
            changes={secrets}
            publicKey={host.launch_key}
            directory={browse}
            disabled={locked}
            onChange={(value) => {
              setError("");
              setYaml(value.files[0].text);
              setEnv(value.env);
            }}
            onSecrets={(value) => {
              setError("");
              setSecrets(value);
            }}
          />
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {pending && (
          <Alert>
            <AlertDescription>
              #{pending} ·{" "}
              {t(
                "部署中，可刷新查看结果。离开不会取消部署。",
                "Deploying. Refresh for status. Leaving will not cancel.",
              )}
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
      <CardFooter className="compose-actions">
        <Button
          variant="ghost"
          className="mr-auto"
          disabled={busy}
          onClick={() => close()}
        >
          {t("返回项目列表", "Back to projects")}
        </Button>
        {pending ? (
          <Button disabled={busy} onClick={() => void run("status")}>
            {t("刷新结果", "Refresh result")}
          </Button>
        ) : !review ? (
          <Button
            disabled={busy || !ready || !file?.text.trim()}
            onClick={() => void run("validate")}
          >
            {busy ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <FileCheck2 data-icon="inline-start" />
            )}
            {t("校验并预览", "Validate and preview")}
          </Button>
        ) : (
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setReview(undefined);
                setError("");
              }}
            >
              {t("继续编辑", "Edit draft")}
            </Button>
            <Button
              disabled={busy || !ready || !file?.text.trim()}
              onClick={() => void run("launch")}
            >
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Rocket data-icon="inline-start" />
              )}
              {importing
                ? t("导入并部署", "Import and deploy")
                : t("创建并部署", "Create and deploy")}
            </Button>
          </>
        )}
      </CardFooter>
    </Card>
  );
}

function LaunchReview({
  original,
  review,
  changes,
  zh,
}: {
  original?: Source["document"];
  review: Review;
  changes: Changes;
  zh: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const next = review.document;
  const before = mountLines(original?.files ?? []);
  const after = mountLines(next.files);
  const summary = [
    ...before
      .filter((m) => !after.includes(m))
      .map((m) => t("移除挂载", "Remove mount") + " · " + m),
    ...after
      .filter((m) => !before.includes(m))
      .map((m) => t("新增挂载", "Add mount") + " · " + m),
    ...Object.keys(changes).map(
      (k) =>
        (changes[k] === null
          ? t("删除敏感变量", "Remove secret")
          : original?.secrets.includes(k)
            ? t("更新敏感变量", "Update secret")
            : t("新增敏感变量", "Add secret")) +
        " · " +
        k,
    ),
  ];
  return (
    <Alert className="border-emerald-200 bg-emerald-50/50">
      <FileCheck2 className="text-emerald-700" />
      <AlertTitle className="break-all">
        {t("校验通过，将启动服务", "Validated services")} ·{" "}
        {review.services.join(", ")}
      </AlertTitle>
      {!!summary.length && (
        <AlertDescription className="grid min-w-0 gap-1 wrap-anywhere">
          {summary.map((line, i) => (
            <span key={i}>{line}</span>
          ))}
        </AlertDescription>
      )}
    </Alert>
  );
}
