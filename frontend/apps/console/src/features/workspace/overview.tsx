import { useQuery } from "@tanstack/react-query";
import { ArrowRight, GitBranch, Radio, Clock3, RotateCw } from "lucide-react";
import {
  api,
  type Page,
  type Session,
  type Target,
  type Tab,
} from "@/shared/api";
import { Spinner } from "@/shared/ui/spinner";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardAction,
  CardDescription,
} from "@/shared/ui/card";
import { Empty, EmptyTitle } from "@/shared/ui/empty";
import {
  Item,
  ItemGroup,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemMedia,
} from "@/shared/ui/item";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { labels } from "./messages";
import { localTime, recordLabel } from "./records";
import { Monitoring } from "./monitoring";
import { PolicyBadge } from "./fields";

export function Overview({
  session,
  target,
  scopeKey,
  lang,
  select,
  refreshAccess,
}: {
  session: Session;
  target?: Target;
  scopeKey: string;
  lang: "zh" | "en";
  refreshAccess: () => void;
  select: (id: string, tab: Tab) => void;
}) {
  const zh = lang === "zh",
    t = labels[lang];
  const id = target?.scope.cluster ?? "";
  const canRead = target?.capabilities.includes("read") ?? false;
  const query = (kind: "history" | "instances" | "clients") => ({
    queryKey: ["config", scopeKey, "overview", kind],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api<Page>(
        "config/" + kind,
        { cluster_id: id, summary: true },
        session.csrf,
        signal,
      ),
    enabled: canRead,
  });
  const credentials = useQuery(query("clients"));
  const history = useQuery(query("history"));
  const instances = useQuery(query("instances"));
  const refreshing =
    credentials.isFetching || history.isFetching || instances.isFetching;
  const current = history.data?.version;
  const items = instances.data?.items;
  const active =
    instances.data?.stats?.active ??
    items?.filter((r) => r.status === "active" && r.applied === current).length;
  const facts = [
    {
      label: t.current,
      value: current
        ? "v" + current
        : history.data
          ? zh
            ? "未发布"
            : "Unpublished"
          : "—",
      icon: GitBranch,
    },
    {
      label: zh ? "已应用当前版本" : "On current version",
      value: items
        ? active + " / " + (instances.data?.stats?.total ?? items.length)
        : "—",
      icon: Radio,
    },
    {
      label: t.pending,
      value: history.data?.pending ? "#" + history.data.pending : "—",
      icon: Clock3,
    },
  ];
  const empty = (text: string) => (
    <Empty>
      <EmptyTitle>{text}</EmptyTitle>
    </Empty>
  );
  const more = (tab: Tab, label: string) => (
    <Button size="sm" variant="outline" onClick={() => select(id, tab)}>
      {label}
      <ArrowRight data-icon="inline-end" />
    </Button>
  );
  return (
    <section className="workspace-panel">
      <div className="title flex-wrap">
        <h1>{zh ? "工作台" : "Overview"}</h1>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={zh ? "刷新" : "Refresh"}
            disabled={refreshing}
            onClick={() => {
              refreshAccess();
              if (!canRead) return;
              void credentials.refetch();
              void history.refetch();
              void instances.refetch();
            }}
          >
            {refreshing ? <Spinner /> : <RotateCw />}
          </Button>
          {canRead ? (
            <Button onClick={() => select(id, "current")}>
              {zh ? "管理配置" : "Configure"}
              <ArrowRight data-icon="inline-end" />
            </Button>
          ) : (
            session.admin &&
            more("projects", zh ? "管理项目" : "Manage projects")
          )}
        </div>
      </div>
      {!canRead ? (
        empty(
          !target
            ? t.unassigned
            : zh
              ? "当前集群未授予配置读取权限"
              : "No configuration read access",
        )
      ) : (
        <>
          <ItemGroup className="facts">
            {facts.map(({ label, value, icon: Icon }) => (
              <Item key={label} role="listitem">
                <ItemMedia>
                  <Icon />
                </ItemMedia>
                <ItemContent>
                  <ItemDescription>{label}</ItemDescription>
                  <ItemTitle>
                    <b>{value}</b>
                  </ItemTitle>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
          {credentials.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {zh ? "凭据到期信息暂不可用" : "Credential status unavailable"}
              </AlertDescription>
            </Alert>
          ) : (
            <Monitoring
              tab="clients"
              page={credentials.data}
              zh={zh}
              action={() => select(id, "clients")}
            />
          )}
          {!instances.isError && (
            <Monitoring
              tab="instances"
              page={instances.data}
              zh={zh}
              action={() => select(id, "instances")}
            />
          )}
          {history.data?.pending && (
            <Alert>
              <AlertDescription>
                {zh
                  ? "有候选版本等待激活，请在配置管理中核对变更。"
                  : "Review the pending release in Configuration."}
              </AlertDescription>
            </Alert>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{zh ? "实例状态" : "Instance health"}</CardTitle>
                <CardDescription>
                  {zh ? "优先显示未同步的实例" : "Out-of-sync instances first"}
                </CardDescription>
                <CardAction>
                  {more("instances", zh ? "全部实例" : "All instances")}
                </CardAction>
              </CardHeader>
              <CardContent>
                {instances.isError || items === null ? (
                  empty(t.unavailable)
                ) : !items?.length ? (
                  empty(
                    instances.isPending
                      ? t.loading
                      : zh
                        ? "暂无实例上报心跳"
                        : "No heartbeats yet",
                  )
                ) : (
                  <ItemGroup>
                    {[...items]
                      .sort(
                        (a, b) =>
                          Number(
                            a.status === "active" && a.applied === current,
                          ) -
                          Number(
                            b.status === "active" && b.applied === current,
                          ),
                      )
                      .slice(0, 5)
                      .map((r) => (
                        <Item
                          key={String(r.instance) + r.run_id}
                          size="sm"
                          className="px-0"
                        >
                          <ItemContent className="min-w-0 wrap-anywhere">
                            <ItemTitle>{String(r.instance)}</ItemTitle>
                            <ItemDescription>
                              {zh ? "已应用 " : "Applied "}
                              {r.applied ? "v" + r.applied : "—"} ·{" "}
                              {localTime(r.time)}
                            </ItemDescription>
                          </ItemContent>
                          <Badge
                            variant={
                              r.status === "active" && r.applied === current
                                ? "secondary"
                                : "outline"
                            }
                          >
                            {recordLabel(String(r.alert ?? r.status), zh)}
                          </Badge>
                        </Item>
                      ))}
                  </ItemGroup>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>{zh ? "最近发布" : "Recent releases"}</CardTitle>
                <CardDescription>
                  {zh
                    ? "最近 5 次发布及变更原因"
                    : "Latest five releases and reasons"}
                </CardDescription>
                <CardAction>
                  {more("history", zh ? "全部版本" : "All releases")}
                </CardAction>
              </CardHeader>
              <CardContent>
                {history.isError ? (
                  empty(t.failure)
                ) : !history.data?.items?.length ? (
                  empty(
                    history.isPending
                      ? t.loading
                      : zh
                        ? "还没有发布记录"
                        : "No releases yet",
                  )
                ) : (
                  <ItemGroup>
                    {history.data.items.slice(0, 5).map((r) => (
                      <Item key={String(r.id)} size="sm" className="px-0">
                        <ItemContent className="min-w-0 wrap-anywhere">
                          <ItemTitle>
                            v{String(r.version)} · {String(r.reason)}
                          </ItemTitle>
                          <ItemDescription>
                            {localTime(r.time)} ·{" "}
                            {recordLabel(String(r.event), zh)}
                          </ItemDescription>
                        </ItemContent>
                        <PolicyBadge mode={String(r.mode)} zh={zh} />
                      </Item>
                    ))}
                  </ItemGroup>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </section>
  );
}
