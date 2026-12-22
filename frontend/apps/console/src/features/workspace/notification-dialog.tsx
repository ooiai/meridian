import { Alert, AlertDescription } from "@/shared/ui/alert";
import { problemText } from "./messages";
import { useState, type FormEvent } from "react";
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
  FieldLabel,
  FieldDescription,
  FieldGroup,
  FieldSet,
  FieldLegend,
  FieldError,
} from "@/shared/ui/field";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectGroup,
  SelectItem,
} from "@/shared/ui/select";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";
import { recordLabel } from "./records";

export const kinds = {
  email: ["邮件", "Email"],
  dingtalk: ["钉钉", "DingTalk"],
  wecom: ["企业微信", "WeCom"],
  webhook: ["Webhook", "Webhook"],
};
type Kind = keyof typeof kinds;
type Base = { id: string; name: string; enabled: boolean };
export type Channel = Base & {
  kind: Kind;
  host: string;
  port: number;
  starttls: boolean;
  username: string;
  sender: string;
  recipient: string;
  has_secret: boolean;
};
export type Rule = Base & {
  events: string[];
  channels: string[];
  recovery: boolean;
  minutes: number;
};
export type Editor = { revision: string } & (
  { type: "channel"; value?: Channel } | { type: "rule"; value?: Rule }
);
const events = [
  "renewal_failed",
  "missing",
  "offline",
  "identity_conflict",
  "unauthorized",
  "validation_failed",
  "apply_failed",
  "incompatible",
  "stale",
  "out_of_sync",
  "pending_restart",
];
export function eventLabel(id: string, zh: boolean) {
  const labels: Record<string, string[]> = {
    soon: [
      "凭据 7 天内到期（含已过期）",
      "Credentials due within 7 days or expired",
    ],
    urgent: [
      "凭据 24 小时内到期（含已过期）",
      "Credentials due within 24h or expired",
    ],
    expired: ["凭据已过期", "Expired credentials"],
  };
  return labels[id]?.[zh ? 0 : 1] ?? recordLabel(id, zh);
}
export function NotificationDialog({
  zh,
  editor,
  channels,
  close,
  busy,
  error,
  save,
  affected,
}: {
  zh: boolean;
  editor: Editor;
  channels: Channel[];
  close: () => void;
  busy: boolean;
  error: string;
  affected: string[];
  save: (item: object, confirmImpact?: boolean) => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const channel = editor.type === "channel" ? editor.value : undefined;
  const rule = editor.type === "rule" ? editor.value : undefined;
  const [kind, setKind] = useState<Kind>(channel?.kind ?? "email");
  const [enabled, setEnabled] = useState(editor.value?.enabled ?? true);
  const [validation, invalid] = useState("");
  const [starttls, setStarttls] = useState(channel?.starttls ?? false);
  const title =
    editor.type === "channel"
      ? channel
        ? t("编辑渠道", "Edit channel")
        : t("添加渠道", "Add channel")
      : rule
        ? t("编辑规则", "Edit rule")
        : t("新建规则", "New rule");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const common = {
      id: editor.value?.id ?? "",
      name: field("name"),
      enabled,
    };
    invalid("");
    if (editor.type === "rule") {
      const selected = form.getAll("events"),
        destinations = form.getAll("channels");
      if (!selected.length || !destinations.length) {
        invalid(
          t(
            "请至少选择一个触发条件和一个通知渠道。",
            "Choose at least one event and one channel.",
          ),
        );
        return;
      }
      if (
        enabled &&
        !channels.some((c) => c.enabled && destinations.includes(c.id))
      ) {
        invalid(problemText("no_active_channel", zh));
        return;
      }
      save({
        ...common,
        events: selected,
        channels: destinations,
        recovery: form.has("recovery"),
        minutes: Number(field("minutes")),
      });
    } else {
      const secret = String(form.get("secret") ?? "");
      const data =
        kind === "email"
          ? {
              host: field("host"),
              username: field("username"),
              sender: field("sender"),
              recipient: field("recipient"),
              port: Number(field("port")),
              starttls,
            }
          : { url: field("url") };
      save({ ...common, kind, ...data, secret }, form.has("confirm_impact"));
    }
  }
  function check(name: string, id: string, label: string, on?: boolean) {
    const key = name + "-" + id;
    return (
      <Field key={key} orientation="horizontal" className="gap-2">
        <Checkbox id={key} name={name} value={id} defaultChecked={on} />
        <FieldLabel className="min-w-0 wrap-anywhere font-normal" htmlFor={key}>
          {label}
        </FieldLabel>
      </Field>
    );
  }
  const keep = t("留空沿用原值", "Leave blank to keep");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {editor.type === "rule"
              ? t(
                  "任一条件匹配即可触发。全部恢复后可再发一条通知。",
                  "Any match triggers the rule. Recovery follows when all matches clear.",
                )
              : t(
                  "仅用于当前集群。保存后可试发，密码和地址不会回显。",
                  "This cluster only. Save to test. Passwords and webhook URLs stay hidden.",
                )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={submit}
          autoComplete="off"
          className="flex flex-col gap-5"
        >
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="notification-name">
                {editor.type === "channel"
                  ? t("渠道名称", "Channel name")
                  : t("规则名称", "Rule name")}
              </FieldLabel>
              <Input
                required
                maxLength={60}
                id="notification-name"
                name="name"
                defaultValue={editor.value?.name}
              />
            </Field>
            {editor.type === "channel" ? (
              <>
                <Field>
                  <FieldLabel htmlFor="kind">
                    {t("渠道类型", "Channel type")}
                  </FieldLabel>
                  <Select
                    value={kind}
                    disabled={!!channel}
                    onValueChange={(v) => setKind(v as Kind)}
                  >
                    <SelectTrigger className="w-full" id="kind">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {Object.entries(kinds).map(([id, labels]) => (
                          <SelectItem key={id} value={id}>
                            {labels[zh ? 0 : 1]}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                {kind === "email" ? (
                  <div key={kind} className="grid gap-4 sm:grid-cols-2">
                    <Field className="sm:col-span-2">
                      <FieldLabel htmlFor="host">
                        {t("SMTP 服务器", "SMTP host")}
                      </FieldLabel>
                      <Input
                        id="host"
                        name="host"
                        required
                        defaultValue={channel?.host}
                        placeholder="smtp.example.org"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="tls">
                        {t("加密方式", "Encryption")}
                      </FieldLabel>
                      <Select
                        value={starttls ? "starttls" : "tls"}
                        onValueChange={(v) => setStarttls(v === "starttls")}
                      >
                        <SelectTrigger className="w-full" id="tls">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="tls">TLS</SelectItem>
                            <SelectItem value="starttls">STARTTLS</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="port">
                        {t("端口", "Port")}
                      </FieldLabel>
                      <Input
                        key={String(starttls)}
                        id="port"
                        name="port"
                        type="number"
                        required
                        min={1}
                        max={65535}
                        defaultValue={
                          channel?.starttls === starttls
                            ? channel.port
                            : starttls
                              ? 587
                              : 465
                        }
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="sender">
                        {t("发件邮箱", "From")}
                      </FieldLabel>
                      <Input
                        id="sender"
                        name="sender"
                        required
                        type="email"
                        defaultValue={channel?.sender}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="recipient">
                        {t("收件邮箱", "To")}
                      </FieldLabel>
                      <Input
                        id="recipient"
                        name="recipient"
                        required
                        type="email"
                        defaultValue={channel?.recipient}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="smtp-user">
                        {t("SMTP 账号", "SMTP username")}
                      </FieldLabel>
                      <Input
                        id="smtp-user"
                        name="username"
                        defaultValue={channel?.username}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="smtp-secret">
                        {t("密码或授权码", "Password or app password")}
                      </FieldLabel>
                      <Input
                        id="smtp-secret"
                        name="secret"
                        type="password"
                        autoComplete="new-password"
                        placeholder={channel?.has_secret ? keep : undefined}
                      />
                    </Field>
                    <FieldDescription className="sm:col-span-2">
                      {t(
                        "无需认证时账号和密码均留空。修改服务器、端口、加密方式或账号后需重新输入密码。",
                        "Leave both empty for anonymous SMTP. Re-enter password after connection or account changes.",
                      )}
                    </FieldDescription>
                  </div>
                ) : (
                  <FieldGroup key={kind} className="gap-4">
                    <Field>
                      <FieldLabel htmlFor="url">
                        {kind === "webhook"
                          ? t("Webhook 地址", "Webhook URL")
                          : t(
                              "群机器人 Webhook 地址",
                              "Group robot webhook URL",
                            )}
                      </FieldLabel>
                      <Input
                        id="url"
                        name="url"
                        type="password"
                        autoComplete="new-password"
                        required={!channel}
                        placeholder={channel ? keep : "https://…"}
                      />
                      <FieldDescription>
                        {kind === "webhook"
                          ? t(
                              "使用 HTTPS 域名接收 JSON POST 请求。",
                              "Receive JSON POST requests at an HTTPS domain.",
                            )
                          : t(
                              "请粘贴完整的机器人地址，包含访问令牌。",
                              "Paste the full robot URL including its token.",
                            )}
                      </FieldDescription>
                    </Field>
                    {kind === "dingtalk" && (
                      <Field>
                        <FieldLabel htmlFor="sign">
                          {t("加签密钥（可选）", "Signing secret (optional)")}
                        </FieldLabel>
                        <Input
                          type="password"
                          id="sign"
                          name="secret"
                          autoComplete="new-password"
                          placeholder={channel?.has_secret ? keep : undefined}
                        />
                        <FieldDescription>
                          {t(
                            "机器人如启用关键词，可设置 Meridian。",
                            "For keyword checks, allow Meridian.",
                          )}
                        </FieldDescription>
                      </Field>
                    )}
                  </FieldGroup>
                )}
              </>
            ) : (
              <>
                <FieldSet className="gap-2">
                  <FieldLegend>
                    {t("凭据到期", "Credential expiry")}
                  </FieldLegend>
                  <FieldDescription>
                    {t(
                      "勾选较早的提醒会覆盖后续更紧急的阶段，升级时再次通知。",
                      "Earlier thresholds include later stages and alert again on escalation.",
                    )}
                  </FieldDescription>
                  {["soon", "urgent", "expired"].map((e) =>
                    check(
                      "events",
                      e,
                      eventLabel(e, zh),
                      rule?.events.includes(e),
                    ),
                  )}
                </FieldSet>
                <FieldSet className="gap-2">
                  <FieldLegend>{t("实例异常", "Instance alerts")}</FieldLegend>
                  <div className="grid grid-cols-2 gap-2">
                    {events.map((e) =>
                      check(
                        "events",
                        e,
                        eventLabel(e, zh),
                        rule?.events.includes(e),
                      ),
                    )}
                  </div>
                </FieldSet>
                <FieldSet className="gap-2">
                  <FieldLegend>{t("通知渠道", "Channels")}</FieldLegend>
                  {channels.map((c) =>
                    check(
                      "channels",
                      c.id,
                      c.name +
                        (c.enabled ? "" : t("（已停用）", " (disabled)")),
                      rule?.channels.includes(c.id),
                    ),
                  )}
                </FieldSet>
                <Field>
                  <FieldLabel htmlFor="minutes">
                    {t("重复提醒间隔（分钟）", "Repeat interval (minutes)")}
                  </FieldLabel>
                  <Input
                    type="number"
                    name="minutes"
                    id="minutes"
                    required
                    min={0}
                    max={10080}
                    defaultValue={rule?.minutes ?? 60}
                  />
                  <FieldDescription>
                    {t(
                      "填 0 关闭重复提醒。异常列表变化时会重新通知。",
                      "0 disables repeats. Changes to the alert list trigger a new notification.",
                    )}
                  </FieldDescription>
                </Field>
                {check(
                  "recovery",
                  "yes",
                  t("恢复后通知", "Notify on recovery"),
                  rule?.recovery ?? true,
                )}
              </>
            )}
            <Field orientation="horizontal">
              <Checkbox
                id="enabled-yes"
                checked={enabled}
                onCheckedChange={(v) => setEnabled(v === true)}
              />
              <FieldLabel htmlFor="enabled-yes">
                {editor.type === "rule"
                  ? t("启用规则", "Enable rule")
                  : t("启用渠道", "Enable channel")}
              </FieldLabel>
            </Field>
            {channel?.enabled && !enabled && affected.length > 0 && (
              <>
                <Alert variant="destructive">
                  <AlertDescription className="wrap-anywhere">
                    {t("停用将影响以下规则", "Disabling affects these rules")} ·{" "}
                    {affected.join("、")}
                  </AlertDescription>
                </Alert>
                <Field orientation="horizontal">
                  <Checkbox
                    id="confirm-impact"
                    name="confirm_impact"
                    required
                  />
                  <FieldLabel htmlFor="confirm-impact">
                    {t(
                      "已了解影响，确认停用",
                      "I understand the impact and confirm disabling",
                    )}
                  </FieldLabel>
                </Field>
              </>
            )}
          </FieldGroup>
          {(validation || error) && (
            <FieldError>{validation || error}</FieldError>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={close}
            >
              {t("取消", "Cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner />}
              {t("保存", "Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
