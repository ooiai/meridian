import { TerminalButton } from "./terminal-panel";
import { AgentDialog } from "./agent-dialog";
import { Ellipsis } from "lucide-react";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { PageHeader, MoreActions } from "./page-header";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Play,
  Plus,
  Pencil,
  Cable,
  RotateCw,
  Square,
  Trash2,
} from "lucide-react";
import { api, type Session } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/shared/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@/shared/ui/empty";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { Spinner } from "@/shared/ui/spinner";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/shared/ui/table";
import { useConfirmation } from "./confirmation";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";

import { DockerHostDialog, hostError, type Host } from "./docker-host-dialog";

const icons = { start: Play, stop: Square, restart: RotateCw, remove: Trash2 };
type Action = keyof typeof icons;
type Row = {
  id: string;
  name: string;
  image: string;
  state: string;
  actions: Action[];
};

export function DockerPanel({
  session,
  scopeKey,
  zh,
}: {
  session: Session;
  scopeKey: string;
  zh: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const mobile = useIsMobile();
  const labels = {
    start: t("启动", "Start"),
    stop: t("停止", "Stop"),
    restart: t("重启", "Restart"),
    remove: t("清除", "Remove"),
  };
  const states: Record<string, string> = {
    running: "运行中",
    exited: "已停止",
    created: "已创建",
    paused: "已暂停",
    restarting: "重启中",
    dead: "异常",
    removing: "删除中",
  };
  const write = useWrite();
  const { confirmation, confirmAction } = useConfirmation(zh);
  const [agent, setAgent] = useState<Host | null>();
  const [editing, edit] = useState<Host | null>();
  const [selected, select] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  function resetFilters() {
    setSearch("");
    setStatus("all");
  }
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const deployment = session.deployment;
  const key = ["config", scopeKey, "docker", deployment];
  const hosts = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      api<{ hosts: Host[]; profiles: string[] }>(
        "config/docker",
        { deployment },
        session.csrf,
        signal,
      ),
  });
  const current =
    hosts.data?.hosts.find((h) => h.id === selected) ?? hosts.data?.hosts[0];
  const host = current?.id;
  const revision = current?.revision;
  const context = { deployment, host, revision };
  const list = useQuery({
    queryKey: [...key, host, revision],
    enabled: !!host && (!current?.agent || current.online),
    gcTime: 0,
    queryFn: ({ signal }) =>
      api<{ containers: Row[] }>(
        "config/docker",
        context,
        session.csrf,
        signal,
      ),
  });
  async function refresh() {
    const next = await hosts.refetch();
    if (
      next.isSuccess &&
      current &&
      next.data.hosts.some(
        (h) =>
          h.id === host && h.revision === revision && (!h.agent || h.online),
      )
    )
      await list.refetch();
  }
  async function changeServer(op: "test" | "delete") {
    if (!current) return;
    setBusy(op);
    setNotice(undefined);
    try {
      if (op === "test") {
        const { name, address, profile } = current;
        const { count } = await write<{ count: number }>("config/dockerhost", {
          deployment,
          op,
          item: { name, address, profile },
        });
        setNotice({
          error: false,
          text: t(
            "连接成功，受管容器 " + count + " 个。",
            "Connected. Managed containers: " + count,
          ),
        });
        await list.refetch();
      } else {
        await write("config/dockerhost", { ...context, op });
        resetFilters();
        select("");
        await hosts.refetch();
      }
    } catch (e) {
      if (!(e instanceof VerificationCancelled))
        setNotice({ error: true, text: hostError(e, zh) });
    } finally {
      setBusy("");
    }
  }
  async function run({ id, name, state }: Row, action: Action) {
    setBusy(id);
    setNotice(undefined);
    try {
      await write("config/dockeraction", {
        ...context,
        id,
        name,
        state,
        action,
      });
      setNotice({
        error: false,
        text: t(
          name + " 已" + labels[action] + "。",
          labels[action] + " completed for " + name + ".",
        ),
      });
    } catch (e) {
      if (e instanceof VerificationCancelled) return;
      setNotice({
        error: true,
        text:
          e instanceof Error && e.message === "409"
            ? t(
                "容器或状态已变化，请核对最新列表。",
                "Container changed. Check the latest list.",
              )
            : t(
                "无法确认操作结果，请核对容器状态后再操作。",
                "Result unconfirmed. Check the container before retrying.",
              ),
      });
    } finally {
      setBusy("");
    }
    await refresh();
  }
  function confirm(row: Row, action: Action) {
    const warning =
      action === "remove"
        ? t(
            "将永久删除容器及其可写层，保留镜像和卷。",
            "Permanently delete the container and its writable layer. Images and volumes are kept.",
          )
        : action === "start"
          ? t("将启动此容器。", "Start this container.")
          : t(
              "操作会中断该容器提供的服务。",
              "This interrupts service for this container.",
            );
    confirmAction(
      deployment +
        " / " +
        current?.name +
        " / " +
        row.name +
        " · " +
        row.id.slice(0, 12) +
        "\n" +
        warning,
      () => void run(row, action),
      t(
        "确认" + labels[action] + "容器？",
        "Confirm action: " + labels[action] + "?",
      ),
    );
  }
  const rows = list.data?.containers ?? [];
  const term = search.trim().toLowerCase();
  const filtered = status !== "all" || term !== "";
  const visible = rows.filter(
    (row) =>
      (status === "all" || row.state === status) &&
      [row.name, row.image, row.id].some((value) =>
        value.toLowerCase().includes(term),
      ),
  );
  const disabled = !!busy || list.isFetching || hosts.isFetching;
  const filter = t("搜索容器、镜像或 ID", "Search containers, images or IDs");
  const destructive = (action: Action) =>
    action === "stop" || action === "remove";
  function actionButton(row: Row, action: Action) {
    const Icon = icons[action];
    return (
      <Button
        key={action}
        size="sm"
        variant={action === "remove" ? "destructive" : "outline"}
        disabled={disabled}
        onClick={() => confirm(row, action)}
      >
        <Icon data-icon="inline-start" />
        {labels[action]}
      </Button>
    );
  }
  return (
    <section className="workspace-panel">
      {confirmation}
      {agent !== undefined && (
        <AgentDialog
          session={session}
          host={agent}
          deployment={deployment}
          zh={zh}
          rename={!!agent?.bound}
          close={() => setAgent(undefined)}
          saved={async (id) => {
            await hosts.refetch();
            select(id);
            resetFilters();
            setNotice(undefined);
            setAgent(undefined);
          }}
          tls={() => {
            setAgent(undefined);
            edit(null);
          }}
        />
      )}
      {editing !== undefined && hosts.data && (
        <DockerHostDialog
          host={editing}
          profiles={hosts.data.profiles}
          deployment={deployment}
          zh={zh}
          close={() => edit(undefined)}
          saved={async (id) => {
            await hosts.refetch();
            select(id);
            resetFilters();
            setNotice(undefined);
            edit(undefined);
          }}
        />
      )}
      <PageHeader
        section="docker"
        zh={zh}
        refreshing={disabled}
        onRefresh={() => {
          setNotice(undefined);
          void refresh();
        }}
      >
        <Button
          disabled={!hosts.isSuccess || !!busy}
          onClick={() => setAgent(null)}
        >
          <Plus data-icon="inline-start" />
          {t("添加服务器", "Add server")}
        </Button>
      </PageHeader>
      {hosts.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : hosts.isError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t(
              "服务器列表加载失败，请刷新。",
              "Could not load servers. Refresh to retry.",
            )}
          </AlertDescription>
        </Alert>
      ) : !current ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              {t("尚未接入 Docker 服务器", "No Docker servers connected")}
            </EmptyTitle>
            <EmptyDescription>
              {t(
                "通过 Agent 管理 Docker 和 Compose，或使用已有的 Docker 证书。",
                "Use Agent for Docker and Compose, or connect with an existing Docker certificate.",
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t("服务器容器", "Server containers")}</CardTitle>
            <CardDescription>
              {t(
                "仅显示授权给当前部署的容器。切换服务器、手动刷新或执行操作后更新状态。",
                "Only containers assigned to this deployment are shown. Status updates on server change, refresh or action.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="@container/inventory flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <Select
                value={host}
                disabled={!!busy}
                onValueChange={(value) => {
                  select(value);
                  resetFilters();
                  setNotice(undefined);
                }}
              >
                <SelectTrigger
                  aria-label={t("Docker 服务器", "Docker server")}
                  className="w-full sm:w-56"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {hosts.data.hosts.map(({ id, name }) => (
                      <SelectItem key={id} value={id}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <code className="wrap-anywhere text-muted-foreground">
                {current.agent
                  ? current.online
                    ? t("Agent 在线", "Agent online")
                    : current.bound
                      ? t("Agent 离线", "Agent offline")
                      : t("待安装 Agent", "Pending installation")
                  : current.address}
              </code>
              <div className="flex flex-wrap gap-2 sm:ml-auto">
                <TerminalButton id={current.id} zh={zh} />
                <MoreActions zh={zh}>
                  {current.bound === false && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      onClick={() => setAgent(current)}
                    >
                      {t("安装 Agent", "Install Agent")}
                    </Button>
                  )}
                  {!current.agent && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={disabled}
                        onClick={() => void changeServer("test")}
                      >
                        <Cable data-icon="inline-start" />
                        {t("测试连接", "Test connection")}
                      </Button>
                    </>
                  )}
                  {(!current.agent || current.bound) && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      onClick={() =>
                        current.agent ? setAgent(current) : edit(current)
                      }
                    >
                      <Pencil data-icon="inline-start" />
                      {t("编辑服务器", "Edit server")}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() =>
                      confirmAction(
                        current.name +
                          " · " +
                          (current.address || "Agent") +
                          "\n" +
                          t(
                            "只移除连接记录，远端容器和证书不受影响。",
                            "Only the connection record will be removed. Remote containers and certificates are unaffected.",
                          ),
                        () => void changeServer("delete"),
                        t("删除服务器？", "Delete server?"),
                      )
                    }
                  >
                    <Trash2 data-icon="inline-start" />
                    {t("删除服务器", "Delete server")}
                  </Button>
                </MoreActions>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Input
                aria-label={filter}
                placeholder={filter}
                className="min-w-0 max-sm:basis-full sm:max-w-xs sm:flex-1"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger
                  aria-label={t("容器状态", "Container status")}
                  className="min-w-0 max-sm:flex-1 sm:w-36"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">
                      {t("全部状态", "All states")}
                    </SelectItem>
                    {Object.entries(states).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {t(label, value)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {list.isSuccess && (
                <Badge variant="secondary">
                  {filtered ? t("匹配", "Matches") : t("运行中", "Running")}{" "}
                  {filtered
                    ? visible.length
                    : rows.filter((r) => r.state === "running").length}{" "}
                  / {rows.length}
                </Badge>
              )}
            </div>
            {notice && (
              <Alert variant={notice.error ? "destructive" : "default"}>
                <AlertDescription>{notice.text}</AlertDescription>
              </Alert>
            )}
            {current.agent && !current.online ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {current.bound
                      ? t(
                          "Agent 离线，请检查服务后刷新",
                          "Agent offline. Check the service and refresh.",
                        )
                      : t(
                          "安装 Agent 后刷新以查看容器",
                          "Install Agent and refresh to view containers",
                        )}
                  </EmptyTitle>
                </EmptyHeader>
              </Empty>
            ) : list.isPending ? (
              <Skeleton className="h-32 w-full" />
            ) : list.isError ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {t(
                    "读取容器失败，请测试连接或检查证书档案后刷新。",
                    "Check server connectivity, certificates and the Docker API, then refresh.",
                  )}
                </AlertDescription>
              </Alert>
            ) : visible.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {filtered
                      ? t("没有匹配的容器", "No matches")
                      : t("暂无受管容器", "No managed containers")}
                  </EmptyTitle>
                  {!filtered && (
                    <EmptyDescription>
                      {t("容器需带有标签 ", "Required container label: ")}
                      tech.digidoug.meridian.deployment={deployment}
                    </EmptyDescription>
                  )}
                </EmptyHeader>
              </Empty>
            ) : (
              <Table className="docker-inventory">
                <TableHeader>
                  <TableRow>
                    {[
                      t("容器", "Container"),
                      t("状态", "State"),
                      t("镜像", "Image"),
                      t("操作", "Actions"),
                    ].map((s) => (
                      <TableHead key={s}>{s}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>
                        <div className="font-medium">{row.name}</div>
                        <code className="text-muted-foreground">
                          {row.id.slice(0, 12)}
                        </code>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={
                            row.state === "running"
                              ? "status-running"
                              : undefined
                          }
                        >
                          {zh ? (states[row.state] ?? row.state) : row.state}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-72 whitespace-normal wrap-anywhere">
                        {row.image}
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-2">
                          {busy === row.id ? (
                            <Spinner />
                          ) : row.actions.length === 0 ? (
                            "—"
                          ) : (
                            row.actions
                              .filter(
                                (action) => !mobile || !destructive(action),
                              )
                              .map((action) => actionButton(row, action))
                          )}
                          {mobile &&
                            busy !== row.id &&
                            row.actions.some(destructive) && (
                              <Popover>
                                <PopoverTrigger asChild>
                                  <Button
                                    variant="outline"
                                    size="icon"
                                    disabled={disabled}
                                    aria-label={
                                      t("更多操作", "More actions") +
                                      " · " +
                                      row.name
                                    }
                                  >
                                    <Ellipsis />
                                  </Button>
                                </PopoverTrigger>
                                <PopoverContent
                                  align="end"
                                  className="grid w-40 gap-2 p-2"
                                >
                                  {row.actions
                                    .filter(destructive)
                                    .map((action) => actionButton(row, action))}
                                </PopoverContent>
                              </Popover>
                            )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
