import { PageHeader, PageSkeleton } from "./page-header";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Archive,
  CalendarClock,
  Radio,
  TriangleAlert,
} from "lucide-react";
import { api, type Session } from "@/shared/api";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardDescription,
  CardFooter,
} from "@/shared/ui/card";
import {
  ItemGroup,
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
  ItemMedia,
} from "@/shared/ui/item";
import { Empty, EmptyTitle } from "@/shared/ui/empty";
import {
  Table,
  TableHead,
  TableHeader,
  TableBody,
  TableRow,
  TableCell,
} from "@/shared/ui/table";
import { useConfirmation } from "./confirmation";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import { localTime } from "./records";
type Job = {
  id: string;
  created: string;
  actor: string | null;
  state: "queued" | "running" | "failed" | "verified";
  archive: string | null;
  bytes: number | null;
  releases: number | null;
};
type System = {
  metrics: Record<string, number>;
  jobs: Job[];
  sso: boolean;
  scrape: boolean;
};

export function Operations({
  session,
  scopeKey,
  zh,
}: {
  session: Session;
  scopeKey: string;
  zh: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const columns = [
    t("提交时间", "Submitted"),
    t("发起人", "By"),
    t("状态", "State"),
    t("备份文件", "Archive"),
    t("大小", "Size"),
    t("发布版本数", "Releases"),
  ];
  const { confirmation, confirmAction } = useConfirmation(zh);
  const write = useWrite();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const context = { deployment: session.deployment };
  const query = useQuery({
    queryKey: ["config", scopeKey, "operations"],
    queryFn: ({ signal }) =>
      api<System>("config/operations", context, session.csrf, signal),
  });
  if (query.isPending) return <PageSkeleton />;
  if (query.isError)
    return (
      <section className="workspace-panel">
        <Alert variant="destructive">
          <AlertDescription>
            {t(
              "系统状态暂不可用，请检查管理服务和数据库。",
              "Check the management API and database.",
            )}
            <Button variant="outline" onClick={() => void query.refetch()}>
              {t("重试", "Retry")}
            </Button>
          </AlertDescription>
        </Alert>
      </section>
    );
  const { metrics: m, jobs, sso, scrape } = query.data;
  const states = {
    queued: t("等待执行", "Queued"),
    running: t("恢复验证中", "Verifying"),
    failed: t("执行失败", "Failed"),
    verified: t("恢复验证通过", "Verified"),
  };
  async function queue() {
    setBusy(true);
    setError(false);
    try {
      await write("config/backup", context);
      await query.refetch();
    } catch (e) {
      if (!(e instanceof VerificationCancelled)) setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="workspace-panel">
      {confirmation}
      <PageHeader
        section="operations"
        zh={zh}
        refreshing={busy || query.isFetching}
        onRefresh={() => void query.refetch()}
      />
      <ItemGroup className="health-stats grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          {
            icon: Radio,
            label: t("长轮询连接", "Long polls"),
            value: [m.long_polls, m.long_poll_limit]
              .filter((n) => n != null)
              .join(" / "),
          },
          {
            icon: CalendarClock,
            label: t("定时发布", "Scheduled"),
            value: m.scheduled,
          },
          {
            icon: Activity,
            label: t("灰度发布", "Canaries"),
            value: m.canaries,
          },
          {
            icon: TriangleAlert,
            label: t("全局未恢复告警", "Open incidents across clusters"),
            value: m.open_alerts,
          },
        ].map(({ icon: Icon, label, value }) => (
          <Item variant="outline" key={label}>
            <ItemMedia variant="icon">
              <Icon />
            </ItemMedia>
            <ItemContent>
              <ItemDescription>{label}</ItemDescription>
              <ItemTitle>{value}</ItemTitle>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
      <Card>
        <CardHeader>
          <CardTitle>{t("配置同步", "Configuration sync")}</CardTitle>
          <CardDescription>
            {t(
              "延迟从版本生效算到在线实例首次确认应用。平均值与失败次数从当前服务进程启动时累计。",
              "Delay runs from activation to the first acknowledgement from an online instance. Averages and failures cover the current server process lifetime.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ItemGroup className="grid gap-3 md:grid-cols-3">
            {[
              {
                label: t("平均同步延迟", "Mean sync delay"),
                value: m.sync_delay_ms_count
                  ? `${Math.round(m.sync_delay_ms_sum / m.sync_delay_ms_count)} ms`
                  : t("暂无样本", "No samples"),
              },
              {
                label: t("凭据轮换请求失败", "Failed rotation requests"),
                value: m.rotation_failures_total,
              },
              {
                label: t(
                  "轮换超过 10 分钟未完成",
                  "Rotations pending over 10 minutes",
                ),
                value: m.rotation_overdue,
              },
            ].map(({ label, value }) => (
              <Item key={label} variant="muted">
                <ItemContent>
                  <ItemDescription>{label}</ItemDescription>
                  <ItemTitle>{value}</ItemTitle>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        </CardContent>
      </Card>
      {!!m.failed_plans && (
        <Alert variant="destructive">
          <AlertDescription>
            {t("执行失败的发布计划", "Blocked plans")} · {m.failed_plans}
          </AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("服务健康", "Service health")}</CardTitle>
            <CardDescription>
              {t(
                "点击刷新查看当前部署的最新状态。",
                "Refresh to check the current deployment.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ItemGroup>
              {[
                ["PostgreSQL", "postgres_up"],
                ["Redis", "redis_up"],
                [t("发布调度", "Scheduler"), "scheduler_up"],
                [t("告警调度", "Notifications"), "notifications_up"],
              ].map(([name, key]) => (
                <Item key={key} size="sm">
                  <ItemContent>
                    <ItemTitle>{name}</ItemTitle>
                  </ItemContent>
                  <Badge variant={m[key] ? "secondary" : "destructive"}>
                    {m[key] ? t("正常", "Healthy") : t("异常", "Unavailable")}
                  </Badge>
                </Item>
              ))}
            </ItemGroup>
          </CardContent>
          <CardFooter>
            <CardDescription>
              {t("数据库连接", "Database connections")} {m.db_connections} ·{" "}
              {t("空闲", "Idle")} {m.db_idle}
            </CardDescription>
          </CardFooter>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("运维接入", "Integrations")}</CardTitle>
            <CardDescription>
              {t(
                "外部接入在服务端配置。",
                "Integrations are configured on the server.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ItemGroup>
              {[
                { label: "Prometheus", on: scrape },
                { label: t("企业单点登录", "Single sign-on"), on: sso },
                { label: t("备份服务", "Backup worker"), on: !!m.worker_up },
              ].map(({ label, on }) => (
                <Item key={label} size="sm">
                  <ItemContent>
                    <ItemTitle>{label}</ItemTitle>
                  </ItemContent>
                  <Badge variant={on ? "secondary" : "outline"}>
                    {on
                      ? t("已启用", "Enabled")
                      : t("未启用或离线", "Disabled or offline")}
                  </Badge>
                </Item>
              ))}
            </ItemGroup>
          </CardContent>
          <CardFooter>
            <CardDescription>
              {t("最近通过恢复验证", "Last verified backup")}
              {m.last_backup ? " · " + localTime(m.last_backup) : null}
            </CardDescription>
          </CardFooter>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>
            {t("备份与恢复演练", "Backups and restore drills")}
          </CardTitle>
          <CardDescription>
            {t(
              "备份加密保存，在独立数据库恢复并验证撤权。正式恢复由运维人员在受信主机执行。",
              "Encrypted archives are verified in a separate database. Restore on a trusted host.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {error && (
            <Alert variant="destructive">
              <AlertDescription>
                {t(
                  "提交失败，请检查备份服务及进行中的任务。",
                  "Check the backup worker and pending jobs.",
                )}
              </AlertDescription>
            </Alert>
          )}
          {jobs.length ? (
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
                  {jobs.map((j) => (
                    <TableRow key={j.id}>
                      <TableCell data-label={columns[0]}>
                        {localTime(j.created)}
                      </TableCell>
                      <TableCell data-label={columns[1]}>
                        {j.actor ?? t("自动任务", "Automatic")}
                      </TableCell>
                      <TableCell data-label={columns[2]}>
                        <Badge
                          variant={
                            j.state === "failed" ? "destructive" : "secondary"
                          }
                        >
                          {states[j.state]}
                        </Badge>
                      </TableCell>
                      <TableCell data-label={columns[3]}>{j.archive}</TableCell>
                      <TableCell data-label={columns[4]}>
                        {j.bytes != null
                          ? Math.ceil(j.bytes / 1024) + " KiB"
                          : null}
                      </TableCell>
                      <TableCell data-label={columns[5]}>
                        {j.releases}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <Empty>
              <EmptyTitle>{t("暂无备份记录", "No backups yet")}</EmptyTitle>
            </Empty>
          )}
        </CardContent>
        <CardFooter className="flex flex-wrap justify-between gap-3">
          <CardDescription>
            {m.worker_up
              ? t("最近 20 条任务", "Latest 20 jobs")
              : t(
                  "请在受信主机启动备份服务。",
                  "Start the backup worker on a trusted host.",
                )}
          </CardDescription>
          <Button
            disabled={
              busy ||
              !m.worker_up ||
              jobs.some((j) => j.state === "queued" || j.state === "running")
            }
            onClick={() =>
              confirmAction(
                t(
                  "提交一次加密备份并在临时数据库验证恢复？",
                  "Create an encrypted backup and verify restoration?",
                ),
                queue,
              )
            }
          >
            <Archive data-icon="inline-start" />
            {t("备份并验证", "Backup and verify")}
          </Button>
        </CardFooter>
      </Card>
    </section>
  );
}
