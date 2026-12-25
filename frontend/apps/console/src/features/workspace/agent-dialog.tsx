import { api, type Session } from "@/shared/api";
import { SshDialog, type Catalog } from "./ssh-dialog";
import { useRef, useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/shared/ui/field";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/shared/ui/dialog";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import { hostError, type Host } from "./docker-host-dialog";

export type Server = Pick<Host, "id" | "name" | "revision" | "agent" | "bound">;
type Invitation = { id: string; ticket: string; engine: boolean };

function endpoint(value: string) {
  if (
    !/^(https:\/\/[a-z0-9.-]+(:\d+)?|http:\/\/127\.0\.0\.1:\d+)\/?$/i.test(
      value,
    )
  )
    return "";
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}

export function AgentDialog({
  host,
  session,
  rename = false,
  zh,
  deployment,
  close,
  saved,
  tls,
}: {
  session: Session;
  host: Server | null;
  rename?: boolean;
  zh: boolean;
  deployment: string;
  close: () => void;
  saved: (id: string) => Promise<void>;
  tls?: () => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const write = useWrite();
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<Invitation>();
  const [error, setError] = useState("");
  const [name, setName] = useState(host?.name ?? "");
  const [url, setUrl] = useState("");
  const [copied, setCopied] = useState("");
  const remoteId = useRef<string | undefined>(undefined);
  const [remote, setRemote] = useState<Catalog>();
  async function startRemote() {
    setBusy(true);
    try {
      setRemote(
        await api<Catalog>("config/servers", { deployment }, session.csrf),
      );
    } catch (e) {
      setError(hostError(e, zh));
    } finally {
      setBusy(false);
    }
  }
  if (remote)
    return (
      <SshDialog
        mode={{
          action: "install",
          host: remote.hosts.find((h) => h.id === host?.id),
        }}
        session={session}
        zh={zh}
        data={remote}
        close={() => {
          if (remoteId.current) void saved(remoteId.current);
          else close();
        }}
        refresh={async (id) => {
          remoteId.current = id;
        }}
      />
    );
  const base = endpoint(url.trim());
  const command =
    base && invite
      ? `curl -qfsS '${base}/internal/v1/compose/install' | bash -s -- '${base}' ${invite.engine}`
      : "";
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (invite) {
        await saved(invite.id);
        return;
      }
      const result = await write<Invitation>("config/dockerhost", {
        deployment,
        op: rename ? "rename" : host ? "invite" : "agent",
        host: host?.id,
        revision: host?.revision,
        name: name.trim(),
      });
      if (rename) await saved(result.id);
      else setInvite(result);
    } catch (e) {
      if (!(e instanceof VerificationCancelled)) setError(hostError(e, zh));
    } finally {
      setBusy(false);
    }
  }
  function copy(label: string, value: string) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!value}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(label);
            setError("");
          } catch {
            setError(
              t(
                "无法访问剪贴板，请在安全浏览器环境中重试。",
                "Clipboard unavailable. Retry in a secure browser context.",
              ),
            );
          }
        }}
      >
        <Copy />
        {copied === label ? t("已复制", "Copied") : label}
      </Button>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          if (invite) void submit();
          else close();
        }
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>
            {rename
              ? t("编辑服务器", "Edit server")
              : host || invite
                ? t("安装 Agent", "Install Agent")
                : t("添加服务器", "Add server")}
          </DialogTitle>
          <DialogDescription>
            {rename
              ? t("仅修改显示名称。", "Change the display name only.")
              : host && !host.agent
                ? t(
                    "保留 Docker 证书连接，Agent 仅管理此服务器的 Compose 项目。",
                    "Keep Docker over mTLS. Agent handles Compose only.",
                  )
                : t(
                    "Agent 主动连接 Meridian，可管理本机全部 Docker 容器及 Compose 项目。",
                    "Agent connects outbound and manages all local containers and Compose projects.",
                  )}
          </DialogDescription>
        </DialogHeader>
        {!invite && !rename && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void startRemote()}
          >
            {t("通过 SSH 自动安装", "Install over SSH")}
          </Button>
        )}
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field>
            <FieldLabel htmlFor="agent-name">
              {t("服务器名称", "Server name")}
            </FieldLabel>
            <Input
              id="agent-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={64}
              required
              readOnly={!!invite || (!!host && !rename)}
              disabled={busy}
            />
          </Field>
          {!rename && (
            <Field>
              <FieldLabel htmlFor="agent-url">
                {t("Meridian 接入地址", "Meridian endpoint")}
              </FieldLabel>
              <Input
                id="agent-url"
                type="url"
                placeholder="https://meridian.example.com"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setCopied("");
                }}
                required={!invite}
              />
              <FieldDescription>
                {t(
                  "填写目标机可访问的 Agent HTTPS 入口（IP 或域名）。本机或 SSH 隧道可用 http://127.0.0.1:6622。",
                  "Use the Agent HTTPS endpoint reachable from the target. For local access or an SSH tunnel use http://127.0.0.1:6622.",
                )}
              </FieldDescription>
            </Field>
          )}
          {invite ? (
            <Field>
              <FieldLabel>
                {t(
                  "在目标机执行，再按提示粘贴注册码",
                  "Run on the target, then paste the code when prompted",
                )}
              </FieldLabel>
              <code className="break-all rounded-md bg-muted p-3 text-xs">
                {command || t("请检查接入地址", "Check the endpoint")}
              </code>
              <div className="flex flex-wrap gap-2">
                {copy(t("复制安装命令", "Copy install command"), command)}
                {copy(t("复制注册码", "Copy registration code"), invite.ticket)}
              </div>
              <FieldDescription>
                {t(
                  "注册码仅可使用一次，10 分钟有效。使用有 Docker 和项目目录权限的 Linux 账号运行，需 systemd 用户服务。",
                  "Single use, expires in 10 minutes. Run with a Linux systemd user account with Docker and project access.",
                )}
              </FieldDescription>
            </Field>
          ) : (
            host &&
            !rename && (
              <FieldDescription>
                {t(
                  "生成后之前的注册码立即失效。",
                  "Generating a code invalidates the previous one.",
                )}
              </FieldDescription>
            )
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            {!host && !invite && tls && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={tls}
              >
                {t("使用 Docker 证书", "Use Docker mTLS")}
              </Button>
            )}
            <Button
              disabled={busy || !name.trim() || (!rename && !invite && !base)}
            >
              {rename
                ? t("保存", "Save")
                : invite
                  ? t("完成并刷新", "Done and refresh")
                  : t("生成安装命令", "Generate install command")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
