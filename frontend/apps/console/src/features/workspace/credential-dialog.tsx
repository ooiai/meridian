import { scopeMessage, ScopeSummary } from "./scope-picker";
import { useState, type FormEvent } from "react";
import { Download, RefreshCw } from "lucide-react";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import type { Target } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/shared/ui/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Spinner } from "@/shared/ui/spinner";
import { useConfirmation } from "./confirmation";
import { download } from "./document";

export type CredentialAction =
  | { op: "issue" }
  | { op: "rotate"; instance: string; key: string; automatic: boolean };

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function credentialMaterial(prefix = "") {
  const secret = prefix + hex(crypto.getRandomValues(new Uint8Array(32)));
  const digest = hex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)),
    ),
  );
  return { secret, digest };
}

export function CredentialDialog({
  action,
  deployment,
  target,
  zh,
  close,
  registered,
}: {
  action: CredentialAction;
  deployment: string;
  target: Target;
  zh: boolean;
  close: () => void;
  registered: (key: string) => void;
}) {
  const write = useWrite();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { confirmation, confirmAction } = useConfirmation(zh);
  const t = (cn: string, en: string) => (zh ? cn : en);
  const rotate = action.op === "rotate";
  const automatic = rotate && action.automatic;
  const title = automatic
    ? t("自动轮换凭据", "Automatic rotation")
    : rotate
      ? t("轮换凭据", "Rotate credential")
      : t("签发凭据", "Issue credential");
  const secure = automatic || (window.isSecureContext && !!crypto.subtle);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const instance = String(form.get("instance"));
    const hours = Number(form.get("hours"));
    confirmAction(
      scopeMessage(
        target,
        zh,
        [
          instance + " · " + hours + t(" 小时", " hours"),
          automatic
            ? t(
                "实例将生成新密钥并验证配置读取。收到新凭据心跳后，系统自动撤销旧凭据。",
                "The instance generates a key and verifies configuration access. A heartbeat with the new key retires the old one.",
              )
            : rotate
              ? t(
                  "旧凭据仍有效。请先部署新文件，核验实例心跳后撤销旧凭据。",
                  "Keep the previous key until the new file is deployed and heartbeats are verified.",
                )
              : t(
                  "请妥善保存下载的文件，关闭后无法重新下载。",
                  "Keep the downloaded file safe. It cannot be downloaded again.",
                ),
        ].join("\n"),
      ),
      async () => {
        setBusy(true);
        setError("");
        try {
          const payload = {
            deployment,
            scope: target.scope,
            instance,
            hours,
            public_id: rotate ? action.key : undefined,
          };
          if (automatic) {
            const result = await write<{ public_id: string }>(
              "config/rotate",
              payload,
            );
            registered(result.public_id);
            return;
          }
          // The SDK reads a hex token. Only its digest crosses the management API.
          const { secret, digest } = await credentialMaterial();
          const { public_id } = await write<{ public_id: string }>(
            "config/register",
            {
              ...payload,
              op: action.op,
              digest,
            },
          );
          download(instance + "-" + public_id, secret, "secret");
          registered(public_id);
        } catch (e) {
          if (e instanceof VerificationCancelled) return;
          const status = e instanceof Error ? e.message : "";
          setError(
            status === "428"
              ? t("请重新登录后操作。", "Sign in again to continue.")
              : automatic
                ? t(
                    "请刷新列表，检查实例心跳、轮换状态和操作权限。",
                    "Refresh and check heartbeat, rotation status and access.",
                  )
                : status === "409"
                  ? t(
                      "实例已有有效凭据或轮换状态已变化。请刷新列表，核对有效凭据后再操作。",
                      "An active key already exists or rotation has changed. Refresh and check current keys.",
                    )
                  : t(
                      "操作未完成。请刷新核对凭据列表，若未收到文件，先撤销本次新增的凭据。",
                      "Refresh and review credentials. Revoke any newly registered key if the file was not received.",
                    ),
          );
        } finally {
          setBusy(false);
        }
      },
      title,
    );
  }
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!busy) close();
      }}
    >
      <DialogContent
        onInteractOutside={(e) => e.preventDefault()}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 wrap-anywhere">
            {deployment}
            <ScopeSummary target={target} zh={zh} />
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="credential-instance">
                {t("实例标识", "Instance ID")}
              </FieldLabel>
              <Input
                id="credential-instance"
                name="instance"
                required
                maxLength={63}
                pattern="[a-z][a-z0-9\-]{0,62}"
                readOnly={rotate || busy}
                defaultValue={rotate ? action.instance : ""}
                autoComplete="off"
              />
              <FieldDescription>
                {rotate
                  ? t("原凭据 ID", "Current key ID") + " · " + action.key
                  : t(
                      "标识当前集群内的一个副本，与档案中的 instance 保持一致。以小写字母开头，允许小写字母、数字和短横线。",
                      "Use the profile's instance ID, unique within this cluster. Start with a lowercase letter, then lowercase letters, digits or hyphens.",
                    )}
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="credential-hours">
                {t("有效期（小时）", "Validity (hours)")}
              </FieldLabel>
              <Input
                id="credential-hours"
                name="hours"
                type="number"
                min={1}
                max={720}
                defaultValue={24}
                required
                readOnly={busy}
              />
              <FieldDescription>
                {t(
                  "1 至 720 小时，最长 30 天。",
                  "1–720 hours, up to 30 days.",
                )}
              </FieldDescription>
            </Field>
          </FieldGroup>
          <Alert>
            <AlertDescription>
              {automatic
                ? t(
                    "无需下载或替换文件。可关闭页面，稍后在凭据列表查看结果。实例在 10 分钟内未接收任务时，请重新发起。",
                    "No download needed. You can leave this page. Retry if the instance does not pick up the request in 10 minutes.",
                  )
                : t(
                    "密钥在本机生成，仅下载一次 .secret 文件。请将其安全部署到应用的 credential_file 路径，限制为运行账号可读。",
                    "A .secret file is generated locally once. Install it at credential_file with access limited to the application user.",
                  )}
            </AlertDescription>
          </Alert>
          {(!secure || error) && (
            <Alert variant="destructive">
              <AlertDescription>
                {!secure
                  ? t(
                      "请通过 HTTPS 或本机专用地址打开控制台。",
                      "Use HTTPS or the local console origin.",
                    )
                  : error}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={close}
            >
              {t("取消", "Cancel")}
            </Button>
            <Button type="submit" disabled={busy || !secure}>
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : automatic ? (
                <RefreshCw data-icon="inline-start" />
              ) : (
                <Download data-icon="inline-start" />
              )}
              {automatic
                ? t("开始自动轮换", "Start rotation")
                : rotate
                  ? t("轮换并下载", "Rotate & download")
                  : t("签发并下载", "Issue & download")}
            </Button>
          </DialogFooter>
        </form>
        {confirmation}
      </DialogContent>
    </Dialog>
  );
}
