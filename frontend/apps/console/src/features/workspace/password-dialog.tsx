import { useId, useState, type FormEvent } from "react";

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

export class VerificationCancelled extends Error {}

export function PasswordDialog({
  mode,
  login,
  zh,
  close,
  save,
}: {
  mode: "create" | "reset" | "verify" | "change";
  login?: string;
  zh: boolean;
  close: () => void;
  save: (data: FormData) => Promise<void>;
}) {
  const id = useId();
  const create = mode === "create",
    verify = mode === "verify",
    change = mode === "change";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = (cn: string, en: string) => (zh ? cn : en);
  const title = create
    ? t("新建成员", "New member")
    : verify
      ? t("验证身份", "Verify your identity")
      : change
        ? t("修改密码", "Change password")
        : t("重置密码", "Reset password");
  const description = create
    ? t(
        "创建普通控制台账号，默认无集群权限。创建后可在权限详情中添加授权。",
        "Create a member without cluster access, then assign permissions.",
      )
    : verify
      ? t(
          "距上次验证已超过 15 分钟。输入当前密码后继续刚才的操作，取消会保留已填内容。",
          "More than 15 minutes have passed. Verify to continue, or cancel to keep your edits.",
        )
      : change
        ? t(
            "新密码生效后，其他会话将失效。使用命令行时请同步更新对应的口令文件。",
            "Other sessions will end. Update any password file used for CLI access.",
          )
        : t(
            "重置后，该成员需要使用新密码重新登录。授权和账号状态保持不变。",
            "This signs the member out. Access grants and account status stay unchanged.",
          );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("password"));
    const bytes = new TextEncoder().encode(password).length;
    if (!verify && (bytes < 14 || bytes > 256 || !password.trim())) {
      setError(
        t(
          "密码应为 14 至 256 字节，不能全为空格。",
          "Use 14–256 bytes, not all whitespace.",
        ),
      );
      return;
    }
    if (!verify && password !== data.get("confirm")) {
      setError(t("两次输入的密码不一致。", "Passwords do not match."));
      return;
    }
    if (change && password === data.get("current")) {
      setError(t("新密码不能与当前密码相同。", "Choose a different password."));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await save(data);
      form.reset();
    } catch (e) {
      if (e instanceof VerificationCancelled) return;
      const status = e instanceof Error ? e.message : "";
      setError(
        status === "409"
          ? create
            ? t("账号已存在，请更换名称。", "Account already exists.")
            : t(
                "账号信息已变更，请刷新后重试。",
                "Account changed. Refresh and retry.",
              )
          : status === "422" && (verify || change)
            ? t("当前密码不正确。", "Current password is incorrect.")
            : status === "429"
              ? t(
                  "尝试过于频繁，请稍后重试。",
                  "Too many attempts. Try again later.",
                )
              : t(
                  "操作失败，请检查输入内容、权限和网络。",
                  "Check your input, privileges and connection.",
                ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!busy) close();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto"
        onInteractOutside={(e) => e.preventDefault()}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {login && (
              <strong className="block text-foreground">{login}</strong>
            )}
            {description}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <FieldGroup className="gap-4">
            {create && (
              <Field>
                <FieldLabel htmlFor={id + "-login"}>
                  {t("成员账号", "Account")}
                </FieldLabel>
                <Input
                  id={id + "-login"}
                  name="login"
                  autoComplete="off"
                  required
                  maxLength={63}
                  pattern="[a-z][a-z0-9\-]{0,62}"
                  disabled={busy}
                />
                <FieldDescription>
                  {t(
                    "以小写字母开头，可用小写字母、数字和短横线，最多 63 位。",
                    "Start with a lowercase letter. Use lowercase letters, digits and hyphens, up to 63 characters.",
                  )}
                </FieldDescription>
              </Field>
            )}
            {(verify || change) && (
              <Field>
                <FieldLabel htmlFor={id + "-current"}>
                  {t("当前密码", "Current password")}
                </FieldLabel>
                <Input
                  type="password"
                  name="current"
                  id={id + "-current"}
                  required
                  autoComplete="current-password"
                  disabled={busy}
                />
              </Field>
            )}
            {!verify && (
              <>
                <Field>
                  <FieldLabel htmlFor={id + "-password"}>
                    {create
                      ? t("登录密码", "Password")
                      : t("新密码", "New password")}
                  </FieldLabel>
                  <Input
                    id={id + "-password"}
                    name="password"
                    type="password"
                    required
                    autoComplete="new-password"
                    maxLength={256}
                    disabled={busy}
                  />
                  <FieldDescription>
                    {change
                      ? t("14 至 256 字节。", "14–256 bytes.")
                      : t(
                          "14 至 256 字节。请通过安全渠道交付密码。",
                          "14–256 bytes. Deliver the password through a secure channel.",
                        )}
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor={id + "-confirm"}>
                    {t("确认密码", "Confirm password")}
                  </FieldLabel>
                  <Input
                    id={id + "-confirm"}
                    name="confirm"
                    type="password"
                    required
                    autoComplete="new-password"
                    maxLength={256}
                    disabled={busy}
                  />
                </Field>
              </>
            )}
          </FieldGroup>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={busy}
            >
              {t("取消", "Cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner data-icon="inline-start" />}
              {create
                ? t("创建成员", "Create member")
                : verify
                  ? t("验证并继续", "Verify and continue")
                  : change
                    ? t("保存新密码", "Save password")
                    : t("确认重置", "Reset password")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
