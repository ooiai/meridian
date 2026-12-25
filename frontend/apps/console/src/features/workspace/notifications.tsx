import { PageHeader, PageSkeleton } from "./page-header";
import { ScopeSummary } from "./scope-picker";
import { failureText } from "./messages";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BellRing,
  Mail,
  MessageCircle,
  Webhook,
  Plus,
  Send,
} from "lucide-react";
import { api, type Target, type Session } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/shared/ui/card";
import { Empty, EmptyTitle, EmptyDescription } from "@/shared/ui/empty";
import {
  Item,
  ItemContent,
  ItemTitle,
  ItemMedia,
  ItemActions,
  ItemDescription,
  ItemGroup,
} from "@/shared/ui/item";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { useConfirmation } from "./confirmation";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import { localTime } from "./records";
import {
  NotificationDialog,
  eventLabel,
  kinds,
  type Channel,
  type Rule,
  type Editor,
} from "./notification-dialog";

type Delivery = {
  channel: string;
  kind: Channel["kind"];
  rule: string;
  event: string;
  result: string;
  time: number;
};
type Settings = {
  revision: string;
  channels: Channel[];
  rules: Rule[];
  history: Delivery[];
};
const icons = {
  email: Mail,
  dingtalk: MessageCircle,
  wecom: MessageCircle,
  webhook: Webhook,
};
const messages: Record<string, string[]> = {
  alert: ["告警", "Alert"],
  test: ["测试", "Test"],
  recovery: ["恢复", "Recovery"],
  reminder: ["重复提醒", "Reminder"],
  sent: ["发送成功", "Sent"],
  rejected: ["接收端拒绝", "Rejected"],
  blocked: ["地址受限", "Address blocked"],
  failed: ["连接或认证失败", "Connection or authentication failed"],
  timeout: ["发送超时", "Timed out"],
};
export function Notifications({
  scopeKey,
  session,
  target,
  zh,
}: {
  scopeKey: string;
  session: Session;
  target: Target;
  zh: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const columns = [
    t("发送时间", "Sent at"),
    t("通知渠道", "Channel"),
    t("规则", "Rule"),
    t("类型", "Event"),
    t("结果", "Result"),
  ];
  const label = (key: string) => messages[key]?.[zh ? 0 : 1] ?? key;
  const { confirmation, confirmAction } = useConfirmation(zh);
  const write = useWrite();
  const [editor, edit] = useState<Editor>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [tab, setTab] = useState("channel");
  const context = { scope: target.scope, deployment: session.deployment };
  const query = useQuery({
    queryKey: ["config", scopeKey, "notifications"],
    queryFn: ({ signal }) =>
      api<Settings>("config/notifications", context, session.csrf, signal),
  });
  const settings = query.data;
  if (query.isPending) return <PageSkeleton />;
  if (!settings || query.isError)
    return (
      <section className="workspace-panel">
        <Alert variant="destructive">
          <AlertDescription>
            {t("无法加载通知配置。", "Could not load settings.")}
            <Button variant="outline" onClick={() => void query.refetch()}>
              {t("重试", "Retry")}
            </Button>
          </AlertDescription>
        </Alert>
      </section>
    );
  const { channels, rules, history, revision } = settings;
  const reset = () => {
    setError("");
    setSuccess("");
  };
  const open = (value: Editor | undefined) => {
    reset();
    edit(value);
  };
  async function change(op: string, item: object, confirmImpact = false) {
    setBusy(true);
    reset();
    try {
      const data = await write<{ result?: string }>("config/notify", {
        ...context,
        op,
        item,
        confirm_impact: confirmImpact,
        revision: editor?.revision ?? revision,
      });
      edit(undefined);
      if (data.result && data.result !== "sent") setError(label(data.result));
      else
        setSuccess(
          data.result
            ? label(data.result)
            : op.startsWith("save")
              ? t("已保存", "Saved")
              : t("已删除", "Deleted"),
        );
      await query.refetch();
    } catch (e) {
      if (e instanceof VerificationCancelled) return;
      if (e instanceof Error && e.message === "409") {
        edit(undefined);
        setError(
          t(
            "配置已更新，请核对最新内容后重试。",
            "Settings changed. Review the latest version and retry.",
          ),
        );
        await query.refetch();
      } else
        setError(
          failureText(
            e,
            zh,
            e instanceof Error && e.message === "422"
              ? t(
                  "请检查名称是否重复、渠道地址和认证信息是否完整。",
                  "Check for duplicate names, endpoint and credentials.",
                )
              : t("操作失败，请稍后重试。", "Operation failed. Try again."),
          ),
        );
    } finally {
      setBusy(false);
    }
  }
  const activeCount = (rule: Rule) =>
    channels.filter((c) => c.enabled && rule.channels.includes(c.id)).length;
  const blocked = rules.filter((r) => r.enabled && !activeCount(r));
  const status = (enabled: boolean) => (
    <Badge variant={enabled ? "secondary" : "outline"}>
      {enabled ? t("启用中", "Enabled") : t("已停用", "Disabled")}
    </Badge>
  );
  function actions(row: Editor & { value: Rule | Channel }) {
    const { type, value } = row;
    const referenced =
      type === "channel" && rules.some((r) => r.channels.includes(value.id));
    return (
      <ItemActions className="flex-wrap">
        {type === "channel" && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              confirmAction(
                t("向该渠道发送一条测试消息", "Send a test message to") +
                  " · " +
                  value.name,
                () => void change("test-channel", { id: value.id }),
                t("确认试发", "Send test?"),
              )
            }
          >
            <Send data-icon="inline-start" />
            {t("试发", "Test")}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => open(row)}
        >
          {t("编辑", "Edit")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive"
          disabled={busy || referenced}
          onClick={() =>
            confirmAction(
              value.name +
                t(" 将被删除，无法撤销。", " will be permanently deleted."),
              () => void change("delete-" + type, { id: value.id }),
              t("确认删除", "Confirm deletion"),
            )
          }
        >
          {t("删除", "Delete")}
        </Button>
      </ItemActions>
    );
  }
  const empty = (title: string, description: string) => (
    <Empty>
      <EmptyTitle>{title}</EmptyTitle>
      <EmptyDescription>{description}</EmptyDescription>
    </Empty>
  );
  const newButton =
    tab === "history" ? null : (
      <Button
        disabled={busy}
        onClick={() =>
          open({
            revision,
            type: tab === "channel" || !channels.length ? "channel" : "rule",
          })
        }
      >
        <Plus data-icon="inline-start" />
        {tab === "channel" || !channels.length
          ? t("添加渠道", "Add channel")
          : t("新建规则", "New rule")}
      </Button>
    );
  return (
    <section className="workspace-panel">
      <PageHeader
        section="notifications"
        zh={zh}
        refreshing={busy || query.isFetching}
        onRefresh={() => void query.refetch()}
      >
        {newButton}
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="wrap-anywhere">
            <ScopeSummary target={target} zh={zh} />
          </CardTitle>
          <CardDescription>
            {t(
              "先添加并试发渠道，再为实例异常或凭据到期设置规则。关闭控制台后仍会通知。",
              "Add and test a channel, then create rules for instance issues or credential expiry. Delivery continues when the console is closed.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {blocked.length > 0 && (
            <Alert variant="destructive">
              <AlertDescription className="wrap-anywhere">
                {t(
                  "以下规则无法发送通知，请启用或更换渠道",
                  "Enable or replace channels for blocked rules",
                )}{" "}
                · {blocked.map((r) => r.name).join("、")}
              </AlertDescription>
            </Alert>
          )}
          {!editor && (error || success) && (
            <Alert variant={error ? "destructive" : "default"}>
              <AlertDescription>{error || success}</AlertDescription>
            </Alert>
          )}
          <Tabs
            value={tab}
            onValueChange={(v) => {
              reset();
              setTab(v);
            }}
            className="gap-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <TabsList>
                <TabsTrigger value="channel">
                  {t("通知渠道", "Channels")} {channels.length}
                </TabsTrigger>
                <TabsTrigger value="rule">
                  {t("告警规则", "Rules")} {rules.length}
                </TabsTrigger>
                <TabsTrigger value="history">
                  {t("发送记录", "History")}
                </TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="channel">
              <ItemGroup className="gap-3">
                {channels.map((c) => {
                  const Icon = icons[c.kind];
                  const refs = rules.filter((r) => r.channels.includes(c.id));
                  return (
                    <Item key={c.id} variant="outline">
                      <ItemMedia variant="icon">
                        <Icon />
                      </ItemMedia>
                      <ItemContent className="min-w-36">
                        <ItemTitle className="flex-wrap wrap-anywhere">
                          {c.name}
                          {status(c.enabled)}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none wrap-anywhere">
                          {kinds[c.kind][zh ? 0 : 1]}
                          {c.kind === "email" ? " · " + c.recipient : ""} ·{" "}
                          {refs.length
                            ? t("关联规则", "Used by") +
                              "  " +
                              refs.map((r) => r.name).join(", ")
                            : t("未关联规则", "No rules")}
                        </ItemDescription>
                      </ItemContent>
                      {actions({ revision, type: "channel", value: c })}
                    </Item>
                  );
                })}
              </ItemGroup>
              {!channels.length &&
                empty(
                  t("尚未添加通知渠道", "No channels yet"),
                  t(
                    "支持邮件、钉钉、企业微信和 Webhook。",
                    "Supports email, DingTalk, WeCom and webhooks.",
                  ),
                )}
            </TabsContent>
            <TabsContent value="rule">
              <ItemGroup className="gap-3">
                {rules.map((r) => {
                  const destinations = channels.filter((c) =>
                    r.channels.includes(c.id),
                  );
                  return (
                    <Item key={r.id} variant="outline">
                      <ItemMedia variant="icon">
                        <BellRing />
                      </ItemMedia>
                      <ItemContent className="min-w-36">
                        <ItemTitle className="flex-wrap wrap-anywhere">
                          {r.name}
                          {!r.enabled ? (
                            status(false)
                          ) : !activeCount(r) ? (
                            <Badge variant="destructive">
                              {t("无可用通知渠道", "No active channels")}
                            </Badge>
                          ) : activeCount(r) < r.channels.length ? (
                            <Badge variant="outline">
                              {t("部分渠道不可用", "Some channels disabled")}
                            </Badge>
                          ) : (
                            <Badge variant="secondary">
                              {t("正常运行", "Active")}
                            </Badge>
                          )}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none wrap-anywhere">
                          {r.events.map((e) => eventLabel(e, zh)).join(" · ")} →{" "}
                          {destinations
                            .map(
                              (c) =>
                                c.name +
                                (c.enabled ? "" : t("（停用）", " (off)")),
                            )
                            .join(", ")}
                        </ItemDescription>
                        <ItemDescription className="line-clamp-none">
                          {r.minutes
                            ? t(
                                "每 " + r.minutes + " 分钟提醒",
                                "Every " + r.minutes + " min",
                              )
                            : t("不重复", "No repeats")}{" "}
                          ·{" "}
                          {r.recovery
                            ? t("恢复后通知", "Notify on recovery")
                            : t("恢复后静默", "Silent on recovery")}
                        </ItemDescription>
                      </ItemContent>
                      {actions({ revision, type: "rule", value: r })}
                    </Item>
                  );
                })}
              </ItemGroup>
              {!rules.length &&
                empty(
                  t("尚未设置告警规则", "No rules yet"),
                  channels.length
                    ? t(
                        "选择触发条件、通知渠道和重复间隔。",
                        "Choose events, channels and repeat interval.",
                      )
                    : t("请先添加通知渠道。", "Add a channel first."),
                )}
            </TabsContent>
            <TabsContent value="history">
              {!history.length ? (
                empty(
                  t("暂无发送记录", "No deliveries yet"),
                  t(
                    "这里会保留最近 50 次试发和自动通知结果。",
                    "The last 50 tests and deliveries will appear here.",
                  ),
                )
              ) : (
                <div className="@container/records">
                  <Table className="records">
                    <TableHeader>
                      <TableRow>
                        {columns.map((h) => (
                          <TableHead key={h}>{h}</TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {history.map((row, i) => (
                        <TableRow key={i}>
                          <TableCell data-label={columns[0]}>
                            {localTime(row.time)}
                          </TableCell>
                          <TableCell data-label={columns[1]}>
                            {row.channel} · {kinds[row.kind][zh ? 0 : 1]}
                          </TableCell>
                          <TableCell data-label={columns[2]}>
                            {row.rule || "—"}
                          </TableCell>
                          <TableCell data-label={columns[3]}>
                            {label(row.event)}
                          </TableCell>
                          <TableCell data-label={columns[4]}>
                            <Badge
                              variant={
                                row.result === "sent"
                                  ? "secondary"
                                  : "destructive"
                              }
                            >
                              {label(row.result)}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
      {editor && (
        <NotificationDialog
          editor={editor}
          zh={zh}
          channels={channels}
          close={() => open(undefined)}
          busy={busy}
          error={error}
          affected={rules
            .filter(
              (r) =>
                editor.type === "channel" &&
                r.enabled &&
                r.channels.includes(editor.value?.id ?? ""),
            )
            .map(
              (r) =>
                r.name +
                (activeCount(r) === 1
                  ? t("（将无法发送）", " (delivery stops)")
                  : ""),
            )}
          save={(item, confirmImpact) =>
            void change("save-" + editor.type, item, confirmImpact)
          }
        />
      )}
      {confirmation}
    </section>
  );
}
