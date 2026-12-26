import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck, KeyRound } from "lucide-react";
import { api, ApiError, type Session } from "@/shared/api";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { Checkbox } from "@/shared/ui/checkbox";
import { Spinner } from "@/shared/ui/spinner";
import { FilePicker } from "./file-picker";
import { PasswordInput } from "./password-input";
import { VerificationCancelled } from "./password-dialog";
import { useWrite } from "./protected-writes";
import { hostError } from "./docker-host-dialog";

type Credential = {
  id: string;
  name: string;
  username: string;
  revision: string;
  kind: "password" | "key";
  uses: number;
};
export type Machine = {
  id: string;
  name: string;
  ip?: string;
  port?: number;
  revision: string;
  ssh_revision: string;
  address?: string;
  username?: string;
  pin?: string;
  credential?: string;
  agent: boolean;
  bound: boolean;
  online: boolean;
  managed: boolean;
  projects?: number;
  checked?: string;
  stage?: string;
  version?: string;
  task?: string;
};
export type Catalog = {
  hosts: Machine[];
  credentials: Credential[];
  origins: string[];
  terminal_key: string;
  input_key: string;
};
export function useServerCatalog(
  session: Session,
  scopeKey: string,
  enabled = true,
) {
  const { deployment } = session;
  return useQuery({
    queryKey: ["config", scopeKey, "servers", deployment],
    enabled,
    gcTime: 0,
    queryFn: ({ signal }) =>
      api<Catalog>("config/servers", { deployment }, session.csrf, signal),
  });
}

export type DialogMode =
  | { action: "settings" }
  | { action: "credential"; item?: Credential }
  | {
      action: "save" | "install" | "update" | "restart" | "uninstall";
      host?: Machine;
    };
const stages: Record<string, [string, string]> = {
  checking: [
    "检查 Docker、Compose 和系统服务",
    "Checking Docker, Compose and systemd",
  ],
  uploading: ["在目标机执行操作", "Applying changes on the server"],
  discovering: ["等待 Agent 上线并发现项目", "Waiting for Agent and inventory"],
  done: ["已完成", "Completed"],
  exists: [
    "已有安装或归属不一致，未覆盖文件。",
    "Existing installation or ownership mismatch.",
  ],
  callback: [
    "目标机无法通过 HTTPS 访问接入地址，请检查路由和证书。",
    "Check HTTPS reachability and certificate trust from the target.",
  ],
  platform: [
    "需要兼容的 Linux、Bash、curl、OpenSSL 和 sha256sum。",
    "Check Linux, Bash, curl, OpenSSL and sha256sum.",
  ],
  docker: [
    "需要本机 Docker、Compose 插件及访问权限。",
    "Check Docker, Compose and permissions.",
  ],
  systemd: [
    "systemd 用户服务不可用，请检查用户会话。",
    "Check the systemd user session.",
  ],
  binary: [
    "缺少匹配架构的程序或校验失败。",
    "Missing or invalid binary for target architecture.",
  ],
  register: [
    "Agent 注册失败，请检查机器入口。",
    "Registration failed. Check the machine endpoint.",
  ],
  linger: [
    "请为 SSH 账号启用 systemd linger 后重试。",
    "Enable systemd linger for this account and retry.",
  ],
  service: [
    "系统服务操作失败，请检查目标机服务状态。",
    "Check the remote systemd service.",
  ],
  offline: [
    "Agent 未在规定时间内上线，请检查目标机并刷新。",
    "Agent did not report in time. Check it and refresh.",
  ],
  timeout: [
    "操作超时，请核对目标机状态。",
    "Operation timed out. Check the target.",
  ],
  failed: [
    "远程操作未完成，请核对服务器状态。",
    "Check the remote server before retrying.",
  ],
  ssh_changed: [
    "SSH 主机指纹已变化，已阻止认证。请通过可信渠道核对。",
    "Host key changed. Authentication blocked.",
  ],
  ssh_unreachable: [
    "SSH 连接失败，请检查地址、端口及网络。",
    "SSH unavailable. Check address, port and routing.",
  ],
  ssh_auth: ["SSH 认证失败，请核对账号及凭据。", "SSH authentication failed."],
  ssh_key: [
    "无法读取私钥，请检查格式和口令。",
    "Check private key format and passphrase.",
  ],
  ssh_pty: [
    "无法分配交互终端，请检查 PTY 权限。",
    "PTY unavailable. Check server policy.",
  ],
  ssh_shell: [
    "无法启动 Shell，请检查登录 Shell 和账号限制。",
    "Cannot start shell. Check the login shell and account restrictions.",
  ],
  ssh_timeout: [
    "终端握手超时，请检查服务器负载。",
    "Terminal handshake timed out.",
  ],
  ssh_endpoint: [
    "请先配置 Agent 接入地址。",
    "Configure Agent endpoints first.",
  ],
  resource_in_use: ["凭据仍被服务器引用。", "Credential still in use."],
  invalid: [
    "请检查输入内容和接入地址格式。",
    "Check input and endpoint format.",
  ],
};
export function statusText(stage: string, zh: boolean) {
  return stages[stage]?.[zh ? 0 : 1] ?? stage;
}
export function sshError(e: unknown, zh: boolean) {
  return e instanceof ApiError && stages[e.code]
    ? statusText(e.code, zh)
    : hostError(e, zh);
}
export function running(stage?: string) {
  return !!stage && ["checking", "uploading", "discovering"].includes(stage);
}

export function LoginFields({
  fixedUser = false,
  zh,
  item,
}: {
  zh: boolean;
  fixedUser?: boolean;
  item?: { username?: string; kind?: string };
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [kind, setKind] = useState(item?.kind ?? "password");
  const [fileName, setFileName] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      <Field>
        <FieldLabel htmlFor="ssh-user">
          {t("SSH 用户名", "SSH username")}
        </FieldLabel>
        <Input
          id="ssh-user"
          readOnly={fixedUser}
          autoComplete="off"
          required
          name="username"
          maxLength={64}
          defaultValue={item?.username ?? ""}
        />
      </Field>
      <Tabs
        value={kind}
        onValueChange={(value) => {
          setKind(value);
          setFileName("");
        }}
      >
        <TabsList className="w-full">
          <TabsTrigger value="password">
            {t("密码登录", "Password")}
          </TabsTrigger>
          <TabsTrigger value="key">{t("私钥登录", "Private key")}</TabsTrigger>
        </TabsList>
      </Tabs>
      {kind === "password" ? (
        <Field>
          <FieldLabel htmlFor="ssh-password">
            {t("SSH 密码", "SSH password")}
          </FieldLabel>
          <PasswordInput
            id="ssh-password"
            name="password"
            zh={zh}
            required
            autoComplete="new-password"
          />
        </Field>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor="ssh-key">
              {t("SSH 私钥", "SSH private key")}
            </FieldLabel>
            <FilePicker
              id="ssh-key-file"
              zh={zh}
              fileName={fileName}
              onFile={async (file) => {
                const field = area.current;
                if (!field) return;
                const text = file.size <= 65536 ? await file.text() : "";
                if (area.current !== field) return;
                field.value = text;
                setFileName(text ? file.name : "");
              }}
            />
            <Textarea
              ref={area}
              onChange={() => setFileName("")}
              required
              id="ssh-key"
              name="key"
              maxLength={65536}
              autoComplete="off"
              spellCheck={false}
              placeholder={t(
                "粘贴私钥或选择文件（最大 64 KB）",
                "Paste or import a private key (64 KB max)",
              )}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="ssh-passphrase">
              {t("私钥口令（可选）", "Passphrase (optional)")}
            </FieldLabel>
            <PasswordInput
              id="ssh-passphrase"
              name="passphrase"
              zh={zh}
              autoComplete="new-password"
            />
          </Field>
        </>
      )}
    </>
  );
}

export async function sealed(form: FormData, key: string) {
  const { default: sodium } = await import("libsodium-wrappers");
  await sodium.ready;
  const kind = form.has("key") ? "key" : "password";
  const payload = {
    username: form.get("username"),
    kind,
    secret: form.get(kind),
    passphrase: form.get("passphrase"),
  };
  return sodium.to_hex(
    sodium.crypto_box_seal(JSON.stringify(payload), sodium.from_hex(key)),
  );
}

export function SshDialog({
  mode,
  data,
  session,
  zh,
  close,
  refresh,
}: {
  mode: DialogMode;
  data: Catalog;
  session: Session;
  zh: boolean;
  close: () => void;
  refresh: (id?: string) => Promise<void>;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const machine = "host" in mode ? mode.host : undefined;
  const item = mode.action === "credential" ? mode.item : undefined;
  const isHost = mode.action !== "credential" && mode.action !== "settings";
  const management = ["restart", "update", "uninstall"].includes(mode.action);
  const [cred, choose] = useState(
    machine?.credential ?? (management ? "temporary" : "save"),
  );
  const selected = data.credentials.find((c) => c.id === cred);
  const [pin, setPin] = useState(machine?.pin ?? "");
  const [confirmed, confirm] = useState(!!pin);
  const [error, setError] = useState("");
  const [probe, setProbe] = useState<string>();
  const steps = [
    t("网络连接", "Network"),
    t("主机指纹", "Host key"),
    t("身份认证", "Authentication"),
    t("分配 PTY", "Request PTY"),
    t("启动 Shell", "Start shell"),
  ];
  const failedAt: Record<string, number> = {
    ssh_unreachable: 0,
    ssh_changed: 1,
    ssh_auth: 2,
    ssh_key: 2,
    ssh_pty: 3,
    ssh_shell: 4,
  };
  const passed = probe === "ok" ? steps.length : failedAt[probe ?? ""];
  const [busy, setBusy] = useState(false);
  const [stage, report] = useState("");
  const [install, enable] = useState(mode.action === "install");
  const write = useWrite();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const labels = {
    settings: t("Agent 接入地址", "Agent endpoints"),
    credential: item
      ? t("更新 SSH 凭据", "Update SSH credential")
      : t("新增 SSH 凭据", "New SSH credential"),
    install: machine
      ? t("安装 Agent", "Install Agent")
      : t("添加服务器", "Add server"),
    save: t("编辑服务器", "Edit server"),
    restart: t("重启 Agent", "Restart Agent"),
    update: t("更新 Agent", "Update Agent"),
    uninstall: t("卸载 Agent", "Uninstall Agent"),
  };
  const op = mode.action === "install" && !install ? "save" : mode.action;
  const ctx = { deployment: session.deployment };
  async function submit(form: HTMLFormElement, action: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setProbe(undefined);
    try {
      const fields = new FormData(form);
      const ip = String(fields.get("ip") ?? "").trim(),
        port = Number(fields.get("port"));
      if (action === "fingerprint") {
        const result = await write<{ pin: string }>("config/ssh", {
          ...ctx,
          op: action,
          ip,
          port,
        });
        setPin(result.pin);
        confirm(false);
        return;
      }
      if (!form.reportValidity()) return;
      if (isHost && (!pin || !confirmed)) return;
      const body =
        action === "settings"
          ? {
              origins: fields
                .getAll("origin")
                .map((o) => String(o).trim().replace(/\/+$/, ""))
                .filter(Boolean),
            }
          : {
              name: String(fields.get("name")).trim(),
              ip,
              port,
              pin,
              host: machine?.id,
              revision: item?.revision ?? machine?.revision,
              ssh_revision: machine?.ssh_revision,
              credential: item?.id ?? selected?.id,
              credential_revision: selected?.revision,
              save_credential:
                (action === "save" || action === "install") && cred === "save"
                  ? true
                  : undefined,
              sealed: selected
                ? undefined
                : await sealed(fields, data.input_key),
            };
      const result = await write<{
        id?: string;
        stage?: string;
        shell?: boolean;
        task?: string;
      }>("config/ssh", { ...ctx, op: action, ...body });
      if (action === "test") {
        if (result.shell) setProbe("ok");
        else
          setError(
            t(
              "服务端未验证交互终端。",
              "Server did not verify terminal access.",
            ),
          );
        return;
      }
      if (result.task && result.id) {
        form.reset();
        controller.current = new AbortController();
        let step = result.stage;
        while (running(step)) {
          report(step!);
          const state = await api<{ stage: string }>(
            "config/servers",
            { ...ctx, host: result.id, wait: result.task, stage: step },
            session.csrf,
            controller.current.signal,
          );
          step = state.stage;
        }
        report(step ?? "failed");
        await refresh(result.id);
        return;
      }
      await refresh(result.id);
      close();
    } catch (e) {
      if (
        !controller.current?.signal.aborted &&
        !(e instanceof VerificationCancelled)
      ) {
        if (action === "test" && e instanceof ApiError) setProbe(e.code);
        setError(sshError(e, zh));
      }
    } finally {
      setBusy(false);
    }
  }
  function clearPin() {
    if (!machine?.pin) {
      setPin("");
      confirm(false);
    }
    setProbe(undefined);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && (!busy || stage)) close();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        showCloseButton={!busy || !!stage}
      >
        <DialogHeader>
          <DialogTitle>{labels[mode.action]}</DialogTitle>
          <DialogDescription>
            {mode.action === "settings"
              ? t(
                  "填写目标机信任的 HTTPS 机器入口。安装时优先尝试首选地址，建议内网优先。",
                  "Trusted HTTPS endpoints in installation order. Prefer the private network.",
                )
              : mode.action === "credential"
                ? t(
                    "凭据加密保存，保存后无法查看。更新会影响所有引用它的服务器。",
                    "Encrypted, write-only. Changes affect every linked server.",
                  )
                : management
                  ? machine?.name +
                    " · " +
                    t(
                      "仅操作本系统安装的 Agent，不操作业务容器。",
                      "Only the managed Agent is affected.",
                    )
                  : t(
                      "首次接入请从可信渠道核对主机指纹。测试连接不会保存凭据。",
                      "Verify the first host fingerprint out of band. Testing does not store credentials.",
                    )}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {stage ? (
          <>
            <Alert
              variant={
                running(stage) || stage === "done" ? "default" : "destructive"
              }
            >
              {busy && <Spinner />}
              <AlertDescription>{statusText(stage, zh)}</AlertDescription>
            </Alert>
            <DialogFooter>
              <Button onClick={close}>{t("关闭", "Close")}</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex min-w-0 flex-col gap-4"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(e.currentTarget, op);
            }}
            onInput={() => setProbe(undefined)}
          >
            <FieldGroup>
              {mode.action === "settings" ? (
                [
                  t(
                    "首选入口（内网或公网）",
                    "Primary endpoint (private or public)",
                  ),
                  t("备用入口（可选）", "Fallback endpoint (optional)"),
                ].map((label, i) => (
                  <Field key={label}>
                    <FieldLabel htmlFor={"origin-" + i}>{label}</FieldLabel>
                    <Input
                      type="url"
                      name="origin"
                      id={"origin-" + i}
                      defaultValue={data.origins[i] ?? ""}
                      placeholder={
                        i
                          ? "https://agent.example.com"
                          : "https://10.0.0.1:6623"
                      }
                    />
                  </Field>
                ))
              ) : (
                <>
                  <Field>
                    <FieldLabel htmlFor="ssh-name">
                      {isHost
                        ? t("服务器名称", "Server name")
                        : t("凭据名称", "Credential name")}
                    </FieldLabel>
                    <Input
                      name="name"
                      id="ssh-name"
                      defaultValue={machine?.name ?? item?.name}
                      required
                      maxLength={64}
                      readOnly={management}
                    />
                  </Field>
                  {isHost && (
                    <>
                      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] gap-3">
                        <Field>
                          <FieldLabel htmlFor="ssh-ip">
                            {t("服务器 IP", "Server IP")}
                          </FieldLabel>
                          <Input
                            required
                            id="ssh-ip"
                            name="ip"
                            defaultValue={machine?.ip ?? ""}
                            onChange={clearPin}
                            readOnly={management}
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor="ssh-port">
                            {t("SSH 端口", "SSH port")}
                          </FieldLabel>
                          <Input
                            required
                            id="ssh-port"
                            name="port"
                            type="number"
                            defaultValue={machine?.port ?? 22}
                            min={1}
                            max={65535}
                            onChange={clearPin}
                            readOnly={management}
                          />
                        </Field>
                      </div>
                      {pin ? (
                        <Field>
                          <FieldLabel>{t("主机指纹", "Host key")}</FieldLabel>
                          <code className="break-all text-xs">{pin}</code>
                          {!machine?.pin && (
                            <Field orientation="horizontal">
                              <Checkbox
                                id="ssh-trust"
                                checked={confirmed}
                                onCheckedChange={(v) => confirm(v === true)}
                              />
                              <FieldLabel htmlFor="ssh-trust">
                                {t(
                                  "已核对该服务器的主机指纹",
                                  "I verified this host key",
                                )}
                              </FieldLabel>
                            </Field>
                          )}
                        </Field>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={busy}
                          onClick={(e) =>
                            void submit(e.currentTarget.form!, "fingerprint")
                          }
                        >
                          <ShieldCheck data-icon="inline-start" />
                          {t("获取主机指纹", "Get host fingerprint")}
                        </Button>
                      )}
                      <Field>
                        <FieldLabel htmlFor="ssh-credential">
                          {t("SSH 凭据", "SSH credentials")}
                        </FieldLabel>
                        <Select
                          value={cred}
                          onValueChange={(v) => {
                            choose(v);
                            setProbe(undefined);
                          }}
                        >
                          <SelectTrigger className="w-full" id="ssh-credential">
                            <KeyRound />
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {!management && (
                                <SelectItem value="save">
                                  {t(
                                    "新凭据 · 加密保存并绑定",
                                    "New credential · Save and link",
                                  )}
                                </SelectItem>
                              )}
                              <SelectItem value="temporary">
                                {t("临时凭据", "Temporary credentials")}
                              </SelectItem>
                              {data.credentials.map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                  {c.name} · {c.username}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                        <FieldDescription>
                          {selected
                            ? t(
                                "直接使用已选凭据，无需重新输入。",
                                "Uses the selected credential without re-entry.",
                              )
                            : cred === "save"
                              ? t(
                                  "验证成功后加密存入凭据库，平台管理员可直接连接。",
                                  "After authentication, save to the encrypted library for platform administrators.",
                                )
                              : t(
                                  "仅本次使用，不保存密码或私钥。",
                                  "Use once without storing the password or key.",
                                )}
                        </FieldDescription>
                      </Field>
                    </>
                  )}
                  {!selected && <LoginFields zh={zh} item={item ?? machine} />}
                  {mode.action === "install" && (
                    <Field>
                      <Field orientation="horizontal">
                        <Checkbox
                          id="ssh-install"
                          checked={install}
                          onCheckedChange={(v) => enable(v === true)}
                        />
                        <FieldLabel htmlFor="ssh-install">
                          {t(
                            "自动安装 Agent 并发现 Docker 和 Compose",
                            "Install Agent and discover Docker and Compose",
                          )}
                        </FieldLabel>
                      </Field>
                      {install && (
                        <FieldDescription>
                          {data.origins.length
                            ? t(
                                "将启用用户服务并允许退出后继续运行（linger），Agent 可管理该账号可访问的 Docker。",
                                "Enables a persistent user service (linger) with this account’s Docker access.",
                              ) +
                              " " +
                              data.origins.join(" · ")
                            : t(
                                "请先在服务器列表配置 Agent 接入地址，或取消勾选仅保存 SSH 连接。",
                                "Set Agent endpoints first or uncheck to save SSH only.",
                              )}
                        </FieldDescription>
                      )}
                    </Field>
                  )}
                </>
              )}
            </FieldGroup>
            {passed !== undefined && (
              <Alert>
                <ShieldCheck />
                <AlertDescription aria-live="polite">
                  {probe === "ok" && t("SSH 连接成功", "SSH connected")}
                  <div className="flex flex-wrap gap-2">
                    {steps.map((label, i) => (
                      <Badge
                        key={label}
                        variant={
                          i < passed
                            ? "secondary"
                            : i === passed
                              ? "destructive"
                              : "outline"
                        }
                      >
                        {i < passed ? "✓ " : i === passed ? "× " : "– "}
                        {label}
                      </Badge>
                    ))}
                  </div>
                </AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              {isHost && !management && (
                <Button
                  type="button"
                  disabled={busy || !confirmed}
                  variant="outline"
                  onClick={(e) => void submit(e.currentTarget.form!, "test")}
                >
                  {t("测试连接", "Test connection")}
                </Button>
              )}
              <Button
                variant={op === "uninstall" ? "destructive" : "default"}
                disabled={
                  busy ||
                  (isHost && !confirmed) ||
                  (op === "install" && !data.origins.length)
                }
              >
                {busy && <Spinner data-icon="inline-start" />}
                {management
                  ? labels[mode.action]
                  : op === "install"
                    ? t("一键安装", "Install Agent")
                    : t("保存", "Save")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
