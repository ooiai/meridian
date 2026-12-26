import { scopeMessage, ScopeSummary } from "./scope-picker";
import { useState } from "react";
import { Download, Network } from "lucide-react";
import type { Page, Target } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
} from "@/shared/ui/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Separator } from "@/shared/ui/separator";
import { Spinner } from "@/shared/ui/spinner";
import { useConfirmation } from "./confirmation";
import { credentialMaterial } from "./credential-dialog";
import { download } from "./document";
import { failureText } from "./messages";
import { VerificationCancelled } from "./password-dialog";
import { useWrite } from "./protected-writes";
import { localTime } from "./records";

export function EnrollmentDialog({
  page,
  target,
  deployment,
  zh,
  refresh,
}: {
  page: Page;
  target: Target;
  deployment: string;
  zh: boolean;
  refresh: () => Promise<unknown>;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const { confirmation, confirmAction } = useConfirmation(zh);
  const write = useWrite();
  const token = page.enrollment;
  const active = token?.status === "active";
  const states = {
    active: t("可注册", "Active"),
    expired: t("已过期", "Expired"),
    revoked: t("已撤销", "Revoked"),
    full: t("名额已用完", "Full"),
  };
  const secure = window.isSecureContext && !!crypto.subtle;
  function change(policy?: {
    capacity: number;
    minutes: number;
    credential_hours: number;
  }) {
    confirmAction(
      scopeMessage(
        target,
        zh,
        policy
          ? t(
              `允许 ${policy.capacity} 个新实例在 ${policy.minutes} 分钟内注册。令牌只下载一次，请通过部署系统安全分发。`,
              `Allow ${policy.capacity} new instances for ${policy.minutes} minutes. Distribute the one-time download securely.`,
            )
          : t(
              "撤销后无法再注册新实例，已接入的实例继续运行。",
              "Stop new registrations. Existing instances keep their credentials.",
            ),
      ),
      async () => {
        setBusy(true);
        fail("");
        try {
          const base = { deployment, scope: target.scope };
          if (policy) {
            const { secret, digest } = await credentialMaterial("mrj_");
            await write("config/enrollment", {
              ...base,
              op: "issue",
              digest,
              policy,
            });
            download("meridian", secret, "secret");
          } else {
            await write("config/enrollment", {
              ...base,
              op: "revoke",
              id: token?.id,
            });
          }
          await refresh();
        } catch (e) {
          if (!(e instanceof VerificationCancelled))
            fail(
              failureText(
                e,
                zh,
                t(
                  "请刷新确认令牌状态。若下载丢失，请撤销并重新签发。",
                  "Refresh to check status. Revoke and reissue if the download was lost.",
                ),
              ),
            );
        } finally {
          setBusy(false);
        }
      },
      policy
        ? t("签发注册令牌", "Issue registration token")
        : t("撤销注册令牌", "Revoke registration token"),
    );
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) {
          fail("");
          setOpen(v);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="lg">
          <Network data-icon="inline-start" />
          {t("自动注册", "Auto-enrollment")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("集群自动注册", "Cluster enrollment")}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 wrap-anywhere">
            {deployment}
            <ScopeSummary target={target} zh={zh} />
          </DialogDescription>
        </DialogHeader>
        {token && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant={active ? "default" : "secondary"}>
              {states[token.status]}
            </Badge>
            <span>
              {t("已注册", "Used")} {token.used} / {token.capacity}
            </span>
            <span className="text-muted-foreground">
              {t("到期", "Expires")} {localTime(token.expires)}
            </span>
          </div>
        )}
        {!page.current ? (
          <Alert>
            <AlertDescription>
              {t("请先发布首版配置。", "Publish the initial release first.")}
            </AlertDescription>
          </Alert>
        ) : (
          <>
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                fail("");
                const raw = String(
                  new FormData(e.currentTarget).get("endpoint"),
                ).trim();
                const endpoint = URL.parse(raw);
                if (
                  !endpoint ||
                  endpoint.pathname !== "/" ||
                  endpoint.username ||
                  endpoint.password ||
                  endpoint.search ||
                  endpoint.hash ||
                  !(
                    endpoint.protocol === "https:" ||
                    (!target.production &&
                      endpoint.protocol === "http:" &&
                      ["127.0.0.1", "localhost", "[::1]"].includes(
                        endpoint.hostname,
                      ))
                  )
                ) {
                  fail(
                    t(
                      "请输入 HTTPS 机器入口，不含路径、参数或账号。",
                      "Enter an HTTPS machine origin without a path, parameters or credentials.",
                    ),
                  );
                  return;
                }
                download(
                  "meridian",
                  JSON.stringify(
                    {
                      enrollment: {
                        endpoint: endpoint.origin,
                        deployment,
                        scope: target.scope,
                        contract: {
                          ...(page.enrollment_contract ?? page.contract),
                          // SDK 0.1.15 reads only version and digest here.
                          // Bind the display labels to the downloaded scope.
                          display: {
                            deployment,
                            scope: target.scope,
                            names: {
                              project: target.project,
                              environment: target.environment,
                              application: target.application,
                              cluster: target.cluster,
                            },
                          },
                        },
                        token_file: "/run/secrets/meridian.secret",
                        state_dir: "/var/lib/meridian",
                      },
                    },
                    null,
                    2,
                  ),
                  "json",
                );
              }}
            >
              <Field>
                <FieldLabel htmlFor="machine-origin">
                  {t("机器 API 地址", "Machine API origin")}
                </FieldLabel>
                <Input
                  id="machine-origin"
                  name="endpoint"
                  type="url"
                  required
                  placeholder="https://config-api.example.com"
                  autoComplete="off"
                />
                <FieldDescription>
                  {t(
                    "所有副本共用启动配置和短期令牌。每台机器需独立持久化 /var/lib/meridian。",
                    "Use the same profile and short-lived token on all replicas. Persist /var/lib/meridian separately on each host.",
                  )}
                </FieldDescription>
              </Field>
              <Button type="submit" variant="outline">
                <Download data-icon="inline-start" />
                {t("下载共享启动配置", "Download shared profile")}
              </Button>
            </form>
            <Separator />
            {active ? (
              <Field>
                <FieldDescription>
                  {t(
                    "将令牌挂载到 /run/secrets/meridian.secret。注册完成后可移除，重启会复用本机身份。",
                    "Mount the token at /run/secrets/meridian.secret. Remove it after enrollment. Restarts reuse local identity.",
                  )}
                </FieldDescription>
                <Button
                  disabled={busy}
                  variant="destructive"
                  onClick={() => change()}
                >
                  {t("撤销注册令牌", "Revoke registration token")}
                </Button>
              </Field>
            ) : (
              <form
                className="flex flex-col gap-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  change({
                    capacity: Number(data.get("capacity")),
                    minutes: Number(data.get("minutes")),
                    credential_hours: Number(data.get("hours")),
                  });
                }}
              >
                <FieldGroup className="grid gap-3 sm:grid-cols-3">
                  {(
                    [
                      ["capacity", t("注册名额", "Instances"), 5, 1000],
                      ["minutes", t("令牌有效期（分）", "Token (min)"), 30, 60],
                      ["hours", t("凭据有效期（时）", "Key (hours)"), 720, 720],
                    ] as const
                  ).map(([name, label, value, max]) => (
                    <Field key={name}>
                      <FieldLabel htmlFor={"enroll-" + name}>
                        {label}
                      </FieldLabel>
                      <Input
                        type="number"
                        id={"enroll-" + name}
                        name={name}
                        required
                        min={1}
                        max={max}
                        defaultValue={value}
                        disabled={busy}
                      />
                    </Field>
                  ))}
                </FieldGroup>
                <DialogFooter>
                  <Button type="submit" disabled={busy || !secure}>
                    {busy && <Spinner />}
                    {t("签发注册令牌", "Issue registration token")}
                  </Button>
                </DialogFooter>
              </form>
            )}
          </>
        )}
        {(error || !secure) && (
          <Alert variant="destructive">
            <AlertDescription>
              {error ||
                t("签发令牌需要 HTTPS。", "Use HTTPS to issue a token.")}
            </AlertDescription>
          </Alert>
        )}
        {confirmation}
      </DialogContent>
    </Dialog>
  );
}
