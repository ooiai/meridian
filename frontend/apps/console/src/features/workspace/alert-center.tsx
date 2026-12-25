import { PageHeader } from "./page-header";
import { ScopeSummary } from "./scope-picker";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Session, type Target, type Page } from "@/shared/api";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import {
  Dialog,
  DialogTrigger,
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
  FieldError,
} from "@/shared/ui/field";
import {
  ItemGroup,
  Item,
  ItemContent,
  ItemTitle,
  ItemActions,
  ItemDescription,
} from "@/shared/ui/item";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@/shared/ui/empty";
import { Card, CardContent } from "@/shared/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { Spinner } from "@/shared/ui/spinner";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import { failureText } from "./messages";
import { recordLabel, localTime } from "./records";
import { useConfirmation } from "./confirmation";

export function RenewalPolicy({
  policy,
  target,
  zh,
  deployment,
  refresh,
}: {
  policy: NonNullable<Page["renewal"]>;
  target: Target;
  zh: boolean;
  deployment: string;
  refresh: () => Promise<unknown>;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [open, setOpen] = useState(false),
    [error, fail] = useState(""),
    [busy, setBusy] = useState(false);
  const write = useWrite();
  const { confirmation, confirmAction } = useConfirmation(zh);
  const [revision, setRevision] = useState(policy.revision);
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) {
          setRevision(policy.revision);
          fail("");
          setOpen(v);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="lg" variant="outline">
          {t("自动续期", "Auto-renewal")} ·{" "}
          {policy.enabled ? t("已启用", "On") : t("未启用", "Off")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("凭据自动续期", "Automatic renewal")}</DialogTitle>
          <DialogDescription>
            <ScopeSummary target={target} zh={zh} />
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const enabled = f.has("enabled"),
              lead = Number(f.get("lead")),
              hours = Number(f.get("hours"));
            confirmAction(
              enabled
                ? t(
                    "为本集群启用续期并恢复已暂停的自动续期？",
                    "Enable renewal and resume paused keys in this cluster?",
                  )
                : t(
                    "关闭自动续期？执行中的轮换将继续。",
                    "Disable renewal? In-flight rotations will continue.",
                  ),
              async () => {
                setBusy(true);
                fail("");
                try {
                  await write("config/renewal", {
                    scope: target.scope,
                    deployment,
                    revision,
                    enabled,
                    lead,
                    hours,
                  });
                  setOpen(false);
                  await refresh();
                } catch (e) {
                  if (!(e instanceof VerificationCancelled))
                    fail(
                      failureText(
                        e,
                        zh,
                        t(
                          "策略已变化或权限已失效，请刷新。",
                          "Check the policy and permissions.",
                        ),
                      ),
                    );
                } finally {
                  setBusy(false);
                }
              },
            );
          }}
        >
          <FieldGroup>
            <Field orientation="horizontal">
              <Checkbox
                name="enabled"
                id="renew"
                defaultChecked={policy.enabled}
              />
              <FieldLabel htmlFor="renew">
                {t("到期前自动轮换", "Rotate before expiry")}
              </FieldLabel>
            </Field>
            <Field>
              <FieldLabel htmlFor="lead">
                {t("提前小时数", "Lead time in hours")}
              </FieldLabel>
              <Input
                id="lead"
                name="lead"
                type="number"
                min="1"
                max="359"
                required
                defaultValue={policy.lead}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="lifetime">
                {t("新凭据有效小时数", "New lifetime in hours")}
              </FieldLabel>
              <Input
                id="lifetime"
                name="hours"
                type="number"
                min="2"
                max="720"
                required
                defaultValue={policy.hours}
              />
              <FieldDescription>
                {t(
                  "有效期至少为提前时间的两倍。仅自动轮换在线且支持换证的实例。须保持策略设置人的读取和凭据权限，失败请查看告警中心。",
                  "Lifetime must be at least twice the lead time. Requires a live, rotation-capable client and continued read and issue access for the operator. See Alerts for failures.",
                )}
              </FieldDescription>
            </Field>
            {error && <FieldError>{error}</FieldError>}
            <DialogFooter>
              <Button disabled={busy}>{t("保存策略", "Save policy")}</Button>
            </DialogFooter>
          </FieldGroup>
        </form>
        {confirmation}
      </DialogContent>
    </Dialog>
  );
}

type Incident = {
  id: string;
  event: string;
  instance: string;
  ack: string | null;
  ack_at: string | null;
  muted: string | null;
  resolved: string | null;
  opened: string;
  updated: string;
  seconds: number;
  escalated: boolean;
};
export function AlertCenter({
  target,
  session,
  scopeKey,
  zh,
}: {
  target: Target;
  session: Session;
  scopeKey: string;
  zh: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [tab, view] = useState("active"),
    [cursor, page] = useState<string[]>([]),
    [error, fail] = useState(""),
    [busy, setBusy] = useState(false);
  const write = useWrite();
  const { confirmation, confirmAction } = useConfirmation(zh);
  const context = { deployment: session.deployment, scope: target.scope };
  const closed = tab === "closed";
  const query = useQuery({
    queryKey: ["config", scopeKey, "alerts", tab, cursor.at(-1)],
    queryFn: ({ signal }) =>
      api<{ items: Incident[]; checked: string | null; more: boolean }>(
        "config/alerts",
        { ...context, before: cursor.at(-1), resolved: closed },
        session.csrf,
        signal,
      ),
  });
  const manage = session.admin || target.capabilities.includes("issue");
  const data = query.data;
  function change(item: Incident, op: string, label: string) {
    confirmAction(
      label +
        " · " +
        item.instance +
        " · " +
        recordLabel(item.event, zh) +
        "？",
      async () => {
        setBusy(true);
        fail("");
        try {
          await write("config/incident", {
            ...context,
            id: item.id,
            event: item.event,
            op,
            minutes: op === "mute" ? 60 : 0,
          });
          await query.refetch();
        } catch (e) {
          if (!(e instanceof VerificationCancelled))
            fail(
              failureText(
                e,
                zh,
                t("记录已更新，请重新核对。", "Check the current incident."),
              ),
            );
        } finally {
          setBusy(false);
        }
      },
    );
  }
  return (
    <section className="workspace-panel">
      <PageHeader
        section="alerts"
        zh={zh}
        refreshing={busy || query.isFetching}
        onRefresh={() => void query.refetch()}
        description={
          <>
            {t("最近检查", "Last scan")} {localTime(data?.checked)}
          </>
        }
      />
      <Card>
        <CardContent className="flex min-w-0 flex-col gap-4">
          <Tabs
            value={tab}
            onValueChange={(v) => {
              view(v);
              page([]);
              fail("");
            }}
          >
            <TabsList>
              <TabsTrigger value="active">
                {t("当前告警", "Active")}
              </TabsTrigger>
              <TabsTrigger value="closed">
                {t("恢复记录", "Resolved")}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <FieldDescription>
            {t(
              "确认表示已接手，静默暂停对应通知。未确认满一小时会升级，异常解除后自动归档。",
              "Acknowledge to take ownership. Mute pauses matching notifications. Unacknowledged incidents escalate after one hour and close automatically on recovery.",
            )}
          </FieldDescription>
          {(error || query.isError) && (
            <Alert variant="destructive">
              <AlertDescription>
                {error || t("告警数据暂不可用。", "Alerts unavailable.")}
              </AlertDescription>
            </Alert>
          )}
          {query.isPending ? (
            <Spinner />
          ) : (
            data &&
            !query.isError &&
            (!data.items.length ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {closed
                      ? t("暂无恢复记录", "No recoveries")
                      : t("暂无当前告警", "No current alerts")}
                  </EmptyTitle>
                  <EmptyDescription>
                    {t(
                      "检查覆盖实例状态、凭据到期及续期异常。",
                      "Monitoring instances, credential expiry and renewal failures.",
                    )}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ItemGroup className="gap-3">
                {data.items.map((item) => {
                  const mute = item.muted
                    ? t("取消静默", "Resume")
                    : t("静默 1 小时", "Mute 1 hour");
                  const ack = t("确认处理", "Acknowledge");
                  return (
                    <Item key={item.id} variant="outline" className="flex-wrap">
                      <ItemContent className="min-w-0">
                        <ItemTitle className="flex-wrap wrap-anywhere">
                          {item.instance}
                          <Badge
                            variant={
                              closed || item.event === "soon"
                                ? "secondary"
                                : "destructive"
                            }
                          >
                            {recordLabel(item.event, zh)}
                          </Badge>
                          {item.escalated && (
                            <Badge variant="destructive">
                              {t("已升级", "Escalated")}
                            </Badge>
                          )}
                          {item.ack && (
                            <Badge variant="outline">
                              {t("已确认", "Acknowledged")} · {item.ack}
                            </Badge>
                          )}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none">
                          {localTime(item.opened)} →{" "}
                          {closed
                            ? localTime(item.resolved)
                            : t("持续中", "Ongoing")}{" "}
                          · {Math.floor(item.seconds / 60)} {t("分", "min")}{" "}
                          {item.seconds % 60} {t("秒", "s")}
                          {item.muted &&
                            !closed &&
                            " · " +
                              t("静默至 ", "Muted until ") +
                              localTime(item.muted)}
                          {item.ack_at &&
                            " · " +
                              t("确认于 ", "Acknowledged ") +
                              localTime(item.ack_at)}
                        </ItemDescription>
                      </ItemContent>
                      {!closed && manage && (
                        <ItemActions className="flex-wrap">
                          {!item.ack && (
                            <Button
                              size="sm"
                              disabled={busy}
                              onClick={() => change(item, "ack", ack)}
                            >
                              {ack}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              change(item, item.muted ? "resume" : "mute", mute)
                            }
                          >
                            {mute}
                          </Button>
                        </ItemActions>
                      )}
                    </Item>
                  );
                })}
              </ItemGroup>
            ))
          )}
          {(cursor.length > 0 || data?.more) && (
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={!cursor.length}
                onClick={() => page(cursor.slice(0, -1))}
              >
                {t("上一页", "Previous")}
              </Button>
              <Button
                disabled={!data?.more}
                onClick={() => page([...cursor, data!.items.at(-1)!.id])}
              >
                {t("下一页", "Next")}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
      {confirmation}
    </section>
  );
}
