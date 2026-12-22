import { ResourceManager, RoleManager } from "./resource-manager";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArchiveRestore,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Plus,
  RotateCw,
  Search,
  UsersRound,
  UserPlus,
  FolderKanban,
} from "lucide-react";
import { api, type Session, type Tab, type Target } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/shared/ui/dialog";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/shared/ui/item";
import {
  Card,
  CardContent,
  CardHeader,
  CardFooter,
  CardDescription,
} from "@/shared/ui/card";
import { Empty, EmptyTitle } from "@/shared/ui/empty";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@/shared/ui/input-group";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/shared/ui/table";
import { Spinner } from "@/shared/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { PasswordDialog, VerificationCancelled } from "./password-dialog";
import { useWrite } from "./protected-writes";
import { BatchGrant } from "./batch-grant";
import { Administration, capabilities } from "./administration";
import { useConfirmation } from "./confirmation";
import { localTime, recordLabel } from "./records";

export type ResourceInfo = {
  id: string;
  name: string;
  display_name: string;
  description: string;
  enabled: boolean;
  archived?: boolean;
  production?: boolean;
};
export type Project = ResourceInfo & {
  owner?: string;
  id: string;
  name: string;
  epoch: string;
  enabled: boolean;
  created: string;
};
type Member = {
  id: string;
  login: string;
  admin: boolean;
  epoch: string;
  enabled: boolean;
  created: string;
};
type Cluster = Omit<Target, "capabilities"> & {
  archived: boolean;
  active: boolean;
  display_name: string;
  description: string;
  credentials: number;
  enabled: boolean;
  version: string | null;
  pending: boolean;
};
type Grant = {
  login: string;
  cluster: string;
  capabilities: string[];
  expires: string | null;
  expired: boolean;
};
export type DirectoryData = {
  projects: Project[];
  environments: (ResourceInfo & { project: string })[];
  applications: (ResourceInfo & { project: string })[];
  templates: {
    id: string;
    revision: string;
    name: string;
    capabilities: string[];
  }[];
  members: Member[];
  clusters: Cluster[];
  grants: Grant[];
};
export type Task =
  | { kind: "create"; project?: Project }
  | { kind: "grant"; login?: string; cluster?: string };
const pathOf = (c: Cluster) =>
  [c.project, c.environment, c.application, c.cluster].join(" / ");

type Row = { id: string; search: string; cells: ReactNode[] };
type AccountEvent = {
  id: string;
  action: string;
  actor: string | null;
  time: string;
};

function AccountActivity({
  member,
  scopeKey,
  csrf,
  zh,
}: {
  member: Member;
  scopeKey: string;
  csrf: string;
  zh: boolean;
}) {
  const [open, setOpen] = useState(false);
  const events = useQuery({
    queryKey: ["config", scopeKey, "accountactivity", member.id, member.epoch],
    enabled: open,
    gcTime: 0,
    queryFn: ({ signal }) =>
      api<{ items: AccountEvent[] }>(
        "config/accountactivity",
        { member_id: member.id },
        csrf,
        signal,
      ),
  });
  const title = zh ? "账号操作记录" : "Account activity";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="link">
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {member.login} ·{" "}
            {zh ? "最近 10 次账号变更" : "Last 10 account changes"}
          </DialogDescription>
        </DialogHeader>
        {events.isError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {zh
                ? "无法读取账号记录，请重新打开。"
                : "Reopen to retry loading activity."}
            </AlertDescription>
          </Alert>
        ) : !events.data ? (
          <Spinner className="mx-auto" />
        ) : events.data.items.length ? (
          <ItemGroup>
            {events.data.items.map((event) => (
              <Item key={event.id} size="sm" variant="outline">
                <ItemContent>
                  <ItemTitle>{recordLabel(event.action, zh)}</ItemTitle>
                  <ItemDescription className="line-clamp-none wrap-anywhere">
                    {event.actor && event.actor + " · "}
                    {localTime(event.time)}
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        ) : (
          <Empty>
            <EmptyTitle>{zh ? "暂无记录" : "No records"}</EmptyTitle>
          </Empty>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Directory({
  tab,
  detail,
  open,
  scopeKey,
  session,
  target,
  zh,
  select,
  changed,
}: {
  tab: "projects" | "members";
  detail?: string;
  open: (id: string) => void;
  scopeKey: string;
  session: Session;
  target?: Target;
  zh: boolean;
  select: (id: string, tab: Tab) => void;
  changed: () => Promise<void>;
}) {
  const projects = tab === "projects";
  const write = useWrite();
  const [account, setAccount] = useState<"create" | Member>();

  const [batch, setBatch] = useState(false);
  const [task, setTask] = useState<Task>();
  const [search, filter] = useState("");
  const [archived, setArchived] = useState(false);
  const [page, turn] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"ok" | "error">();
  const { confirmAction, confirmation } = useConfirmation(zh);
  const query = useQuery({
    queryKey: ["config", scopeKey, "directory"],
    queryFn: ({ signal }) =>
      api<DirectoryData>("config/directory", {}, session.csrf, signal),
    refetchInterval: task || account || batch ? false : 30000,
    refetchOnWindowFocus: !task && !account && !batch,
  });
  const data = query.data;
  const t = (cn: string, en: string) => (zh ? cn : en);
  async function done() {
    setBatch(false);
    setTask(undefined);
    setStatus("ok");
    await Promise.all([query.refetch(), changed()]);
  }
  function change(message: string, payload: object, path = "config/provision") {
    confirmAction(message, async () => {
      setBusy(true);
      try {
        await write(path, payload);
        await done();
      } catch (e) {
        if (e instanceof VerificationCancelled) return;
        setStatus("error");
        await query.refetch();
      } finally {
        setBusy(false);
      }
    });
  }
  if (query.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {t("无法读取管理目录。", "Could not load directory.")}
          <Button variant="outline" onClick={() => query.refetch()}>
            {t("重试", "Retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  if (!data) return <Spinner className="mx-auto my-10" />;
  const project = projects
    ? data.projects.find((p) => p.id === detail)
    : undefined;
  const member = !projects
    ? data.members.find((m) => m.id === detail)
    : undefined;
  const showArchiveFilter = projects && !project && session.admin;
  const archivedCount = showArchiveFilter
    ? data.projects.filter((p) => p.archived).length
    : 0;
  const memberAction = (m: Member, op: string) => ({
    op,
    member_id: m.id,
    login: m.login,
    expected_epoch: m.epoch,
  });
  const clusters = new Map(data.clusters.map((c) => [c.scope.cluster, c]));
  const enabledUsers = new Set(
    data.members.filter((m) => m.enabled).map((m) => m.login),
  );
  const active = data.grants.filter(
    (g) =>
      !g.expired &&
      enabledUsers.has(g.login) &&
      clusters.get(g.cluster)?.enabled,
  );
  const canGrant =
    enabledUsers.size > 0 && data.clusters.some((c) => c.enabled);
  const role = (m: Member) =>
    m.admin
      ? t("平台管理员", "Administrator")
      : data.projects.some((p) => p.owner === m.id)
        ? t("项目管理员", "Project owner")
        : t("普通成员", "Member");
  const grant = (login?: string, cluster?: string) =>
    setTask({ kind: "grant", login, cluster });
  const view = (id: string) => (
    <Button size="sm" variant="outline" onClick={() => open(id)}>
      {projects ? t("查看集群", "Clusters") : t("权限详情", "Access")}
      <ChevronRight data-icon="inline-end" />
    </Button>
  );
  const action = t("操作", "Actions"),
    state = t("状态", "Status"),
    created = t("创建时间", "Created"),
    count = t("有效成员", "Active members");
  let headers: string[], rows: Row[];
  if (project) {
    headers = [
      t("环境", "Environment"),
      t("应用", "Application"),
      t("集群", "Cluster"),
      t("当前版本", "Version"),
      count,
      action,
    ];
    rows = data.clusters
      .filter((c) => c.scope.project === project.id)
      .map((c) => {
        const id = c.scope.cluster;
        const access = session.items
          .find((item) => item.scope.cluster === id)
          ?.capabilities.includes("read");
        const members = active
          .filter((g) => g.cluster === id)
          .map((g) => g.login);
        return {
          id,
          search: pathOf(c) + " " + members.join(" "),
          cells: [
            <Badge variant={c.production ? "destructive" : "secondary"}>
              {c.environment}
              {c.production ? t(" · 生产", " · Production") : ""}
            </Badge>,
            c.application,
            <div className="flex flex-wrap gap-1">
              {c.display_name && c.display_name + " · "}
              {c.cluster}
              {!c.enabled && (
                <Badge variant="outline">
                  {c.archived
                    ? t("已归档", "Archived")
                    : t("已停用", "Disabled")}
                </Badge>
              )}
              {c.review && (
                <Badge variant="secondary">
                  {t("需审核", "Review required")}
                </Badge>
              )}
            </div>,
            <div className="flex flex-wrap gap-2">
              {c.version ? "v" + c.version : t("未发布", "Unpublished")}
              {c.pending && (
                <Badge variant="outline">{t("待激活", "Pending")}</Badge>
              )}
            </div>,
            members.join("、") || "—",
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!c.enabled}
                onClick={() => grant(undefined, id)}
              >
                {t("授权", "Grant")}
              </Button>
              <Button
                size="sm"
                disabled={!access || !c.enabled}
                onClick={() => select(id, "current")}
              >
                {t("配置", "Configure")}
                <ArrowUpRight data-icon="inline-end" />
              </Button>
            </div>,
          ],
        };
      });
  } else if (member) {
    headers = [
      t("项目 / 环境 / 应用 / 集群", "Project / Environment / App / Cluster"),
      t("权限", "Permissions"),
      t("到期时间", "Expires"),
      state,
      action,
    ];
    rows = data.grants
      .filter((g) => g.login === member.login)
      .map((g) => {
        const c = clusters.get(g.cluster)!;
        const access = g.capabilities.map(
          (code) =>
            capabilities.find((cap) => cap[0] === code)?.[zh ? 1 : 2] ?? code,
        );
        return {
          id: g.cluster,
          search: pathOf(c) + " " + access.join(" "),
          cells: [
            pathOf(c),
            <div className="flex flex-wrap gap-1">
              {access.map((a) => (
                <Badge variant="secondary" key={a}>
                  {a}
                </Badge>
              ))}
            </div>,
            g.expires ? localTime(g.expires) : t("长期", "Permanent"),
            <Badge variant="outline">
              {g.expired
                ? t("已过期", "Expired")
                : !member.enabled || !c.enabled
                  ? t("已停用", "Disabled")
                  : t("有效", "Active")}
            </Badge>,
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!member.enabled || !c.enabled}
                onClick={() => grant(member.login, g.cluster)}
              >
                {g.expired ? t("续期", "Renew") : t("编辑", "Edit")}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  change(
                    pathOf(c) +
                      "\n" +
                      t(
                        "撤销 " + member.login + " 在该集群的全部权限？",
                        "Revoke all cluster access for " + member.login + "?",
                      ),
                    {
                      op: "grant",
                      login: member.login,
                      project: c.project,
                      project_id: c.scope.project,
                      expected_epoch: c.epoch,
                      cluster_id: g.cluster,
                      capabilities: [],
                      hours: 1,
                    },
                  )
                }
              >
                {t("撤销", "Revoke")}
              </Button>
            </div>,
          ],
        };
      });
  } else if (projects) {
    headers = [
      t("项目", "Project"),
      state,
      t("环境", "Environments"),
      t("应用", "Apps"),
      t("集群", "Clusters"),
      count,
      created,
      action,
    ];
    const visible = data.projects.filter(
      (p) => !!p.archived === (showArchiveFilter && archived),
    );
    rows = visible.map((p) => {
      const list = data.clusters.filter((c) => c.scope.project === p.id);
      const members = new Set(
        active
          .filter((g) => clusters.get(g.cluster)?.scope.project === p.id)
          .map((g) => g.login),
      );
      return {
        id: p.id,
        search: [
          p.name,
          p.display_name,
          p.description,
          ...list.map(pathOf),
          ...members,
        ].join(" "),
        cells: [
          <strong>
            {p.display_name ? p.display_name + " · " : ""}
            {p.name}
          </strong>,
          <Badge variant={p.enabled ? "secondary" : "outline"}>
            {p.archived
              ? t("已归档", "Archived")
              : p.enabled
                ? t("启用", "Enabled")
                : t("冻结", "Frozen")}
          </Badge>,
          data.environments?.filter((e) => e.project === p.id).length,
          data.applications?.filter((a) => a.project === p.id).length,
          list.length,
          members.size,
          localTime(p.created),
          p.archived && session.admin ? (
            <div className="flex flex-wrap justify-end gap-2">
              {view(p.id)}
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  change(
                    t(
                      `恢复项目「${p.name}」？仍有效的授权将重新生效。`,
                      `Restore project “${p.name}”? Valid grants will resume.`,
                    ),
                    {
                      deployment: session.deployment,
                      op: "restore",
                      kind: "project",
                      project_id: p.id,
                      id: p.id,
                      expected_epoch: p.epoch,
                      confirm_impact: true,
                    },
                    "config/resource",
                  )
                }
              >
                <ArchiveRestore data-icon="inline-start" />
                {t("恢复归档", "Restore")}
              </Button>
            </div>
          ) : (
            view(p.id)
          ),
        ],
      };
    });
  } else {
    headers = [
      t("成员账号", "Account"),
      t("身份", "Role"),
      state,
      t("授权项目", "Projects"),
      t("有效集群", "Active clusters"),
      created,
      action,
    ];
    rows = data.members.map((m) => {
      const list = active
        .filter((g) => g.login === m.login)
        .map((g) => clusters.get(g.cluster)!);
      const owned = data.projects.filter((p) => p.owner === m.id && p.enabled);
      const names = [
        ...new Set([
          ...list.map((c) => c.project),
          ...owned.map((p) => p.name),
        ]),
      ];
      return {
        id: m.login,
        search: [m.login, role(m), ...names].join(" "),
        cells: [
          <strong>{m.login}</strong>,
          role(m),
          <Badge variant={names.length ? "secondary" : "outline"}>
            {!m.enabled
              ? t("停用", "Disabled")
              : names.length
                ? t("已授权", "Granted")
                : t("未授权", "Unassigned")}
          </Badge>,
          names.join("、") || "—",
          list.length,
          localTime(m.created),
          view(m.id),
        ],
      };
    });
  }
  const matches = rows.filter((r) =>
    r.search.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const last = Math.max(0, Math.ceil(matches.length / 12) - 1);
  const offset = Math.min(page, last);
  const title = projects
    ? t("项目管理", "Projects")
    : t("成员与权限", "Members & access");
  const description = project
    ? t(
        "按环境、应用和集群管理配置与授权。",
        "Manage configuration and grants by cluster.",
      )
    : member
      ? t(
          "按集群查看权限和有效期。编辑会替换该集群的全部授权。",
          "Changes replace the complete grant on one cluster.",
        )
      : projects
        ? t(
            "管理本部署的项目、环境、应用和集群。冻结项目会暂停所有集群的配置访问。",
            "Manage projects and their clusters. Freezing stops configuration access across the project.",
          )
        : t(
            "创建控制台账号，查看每位成员能访问的项目和集群。点击权限详情可授权、续期或撤销。",
            "Create accounts, review project access and manage cluster grants from the access details.",
          );
  const placeholder = projects
    ? t(
        "搜索项目、环境、应用、集群或成员",
        "Search project, environment, app, cluster or member",
      )
    : member
      ? t("搜索授权范围或权限", "Search scope or permission")
      : t("搜索账号、身份或项目", "Search account, role or project");
  return (
    <section className="workspace-panel">
      {confirmation}
      {account && (
        <PasswordDialog
          mode={account === "create" ? "create" : "reset"}
          login={account === "create" ? undefined : account.login}
          zh={zh}
          close={() => setAccount(undefined)}
          save={async (data) => {
            const password = data.get("password");
            if (account === "create") {
              const result = await write<{ id: string }>("auth/member", {
                login: data.get("login"),
                password,
              });
              await query.refetch();
              setAccount(undefined);
              open(result.id);
            } else {
              await write("auth/manage", {
                ...memberAction(account, "reset-password"),
                password,
              });
              setAccount(undefined);
              await done();
            }
          }}
        />
      )}
      {batch && (
        <BatchGrant
          directory={data}
          session={session}
          target={target}
          done={done}
          close={() => setBatch(false)}
          zh={zh}
        />
      )}
      {task && (
        <Administration
          task={task}
          directory={data}
          session={session}
          target={target}
          zh={zh}
          close={() => setTask(undefined)}
          done={done}
        />
      )}
      {(project || member) && (
        <Button
          className="self-start"
          variant="ghost"
          size="sm"
          onClick={() => open("")}
        >
          <ArrowLeft data-icon="inline-start" />
          {title}
        </Button>
      )}
      <div className="title flex-wrap">
        <h1 className="wrap-anywhere">
          {project?.name ?? member?.login ?? title}
        </h1>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={t("刷新", "Refresh")}
            disabled={query.isFetching}
            onClick={() => query.refetch()}
          >
            <RotateCw />
          </Button>
          {project && (
            <ResourceManager
              project={project}
              data={data}
              session={session}
              zh={zh}
              done={done}
            />
          )}
          {!projects && !member && session.admin && (
            <RoleManager data={data} session={session} zh={zh} done={done} />
          )}
          {project && session.admin && !project.archived && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                change(
                  project.name +
                    "\n" +
                    (project.enabled
                      ? t(
                          "冻结整个项目？所有集群将停止提供配置，已运行的实例可能保留旧值。",
                          "Freeze this project? Configuration access stops for every cluster.",
                        )
                      : t(
                          "解冻项目并恢复仍有效的授权？",
                          "Unfreeze this project and restore valid grants?",
                        )),
                  {
                    op: project.enabled ? "freeze" : "unfreeze",
                    project: project.name,
                    project_id: project.id,
                    expected_epoch: project.epoch,
                    login: session.login,
                  },
                )
              }
            >
              {project.enabled
                ? t("冻结项目", "Freeze")
                : t("解冻项目", "Unfreeze")}
            </Button>
          )}
          {session.admin &&
            member &&
            !member.admin &&
            member.login !== session.login && (
              <>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setAccount(member)}
                >
                  {t("重置密码", "Reset password")}
                </Button>
                <Button
                  variant={member.enabled ? "destructive" : "outline"}
                  disabled={busy}
                  onClick={() =>
                    change(
                      member.login +
                        "\n" +
                        (member.enabled
                          ? t(
                              "停用后立即结束所有会话并禁止登录，已有授权将保留。",
                              "Disable login and end all sessions? Grants will be retained.",
                            )
                          : t(
                              "重新启用后，未过期的授权将恢复。请先核对下方权限。",
                              "Re-enable login and restore unexpired grants? Review the permissions below first.",
                            )),
                      memberAction(
                        member,
                        member.enabled ? "disable" : "enable",
                      ),
                      "auth/manage",
                    )
                  }
                >
                  {member.enabled
                    ? t("停用账号", "Disable account")
                    : t("启用账号", "Enable account")}
                </Button>
              </>
            )}
          {!projects && !member && (
            <Button
              variant="outline"
              disabled={!canGrant}
              onClick={() => setBatch(true)}
            >
              {t("批量权限", "Bulk access")}
            </Button>
          )}
          {session.admin && !projects && !member && (
            <Button onClick={() => setAccount("create")}>
              <UserPlus data-icon="inline-start" />
              {t("新建成员", "New member")}
            </Button>
          )}
          {projects ? (
            <Button
              disabled={project ? !project.enabled : !session.admin}
              onClick={() => setTask({ kind: "create", project })}
            >
              <Plus data-icon="inline-start" />
              {project
                ? t("新增集群", "Add cluster")
                : t("新建项目", "New project")}
            </Button>
          ) : (
            <Button
              variant={member ? "default" : "outline"}
              disabled={!canGrant || (member && !member.enabled)}
              onClick={() => grant(member?.login)}
            >
              <Plus data-icon="inline-start" />
              {t("添加授权", "Grant access")}
            </Button>
          )}
        </div>
      </div>
      {member && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Badge variant="outline">{role(member)}</Badge>
          <Badge variant={member.enabled ? "secondary" : "destructive"}>
            {member.enabled ? t("已启用", "Enabled") : t("已停用", "Disabled")}
          </Badge>
          <span>
            {created} · {localTime(member.created)}
          </span>
          {session.admin && (
            <AccountActivity
              scopeKey={scopeKey}
              member={member}
              csrf={session.csrf}
              zh={zh}
            />
          )}
        </div>
      )}
      {status && (
        <Alert variant={status === "error" ? "destructive" : "default"}>
          <AlertDescription>
            {status === "ok"
              ? t("已保存，列表已更新。", "Changes saved.")
              : t(
                  "操作失败。请核对最新权限和登录有效期后重试。",
                  "Check permissions and recent sign-in, then retry.",
                )}
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader className="flex flex-col gap-4">
          <CardDescription>{description}</CardDescription>
          <div className="flex w-full flex-wrap items-center gap-3">
            {showArchiveFilter && (
              <Tabs
                value={archived ? "archived" : "current"}
                onValueChange={(value) => {
                  setArchived(value === "archived");
                  turn(0);
                  setStatus(undefined);
                }}
              >
                <TabsList
                  aria-label={t("项目归档状态", "Project archive status")}
                >
                  <TabsTrigger value="current">
                    {t("未归档", "Unarchived")}
                    <Badge variant="outline">
                      {data.projects.length - archivedCount}
                    </Badge>
                  </TabsTrigger>
                  <TabsTrigger value="archived">
                    {t("已归档", "Archived")}
                    <Badge variant="outline">{archivedCount}</Badge>
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            )}
            <InputGroup className="max-w-md flex-1 basis-56">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                aria-label={placeholder}
                placeholder={placeholder}
                value={search}
                onChange={(e) => {
                  filter(e.target.value);
                  turn(0);
                }}
              />
            </InputGroup>
            {(!showArchiveFilter || search.trim()) && (
              <Badge variant="outline">
                {projects ? <FolderKanban /> : <UsersRound />}
                {matches.length} / {rows.length}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="@container/records px-0">
          {matches.length ? (
            <Table className="records">
              <TableHeader>
                <TableRow>
                  {headers.map((h) => (
                    <TableHead key={h} className="last:text-right">
                      {h}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {matches.slice(offset * 12, offset * 12 + 12).map((r) => (
                  <TableRow key={r.id}>
                    {r.cells.map((cell, i) => (
                      <TableCell
                        key={headers[i]}
                        data-label={headers[i]}
                        className="max-w-xs whitespace-normal wrap-anywhere last:text-right"
                      >
                        {cell}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <Empty>
              <EmptyTitle>
                {search
                  ? t("没有匹配的记录", "No matching records")
                  : member
                    ? t("尚未分配集群权限", "No cluster grants")
                    : showArchiveFilter && archived
                      ? t("暂无已归档项目", "No archived projects")
                      : t("暂无记录", "No records")}
              </EmptyTitle>
            </Empty>
          )}
        </CardContent>
        {last > 0 && (
          <CardFooter className="justify-end gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={!offset}
              onClick={() => turn(offset - 1)}
            >
              {t("上一页", "Previous")}
            </Button>
            {offset + 1} / {last + 1}
            <Button
              variant="outline"
              size="sm"
              disabled={offset === last}
              onClick={() => turn(offset + 1)}
            >
              {t("下一页", "Next")}
            </Button>
          </CardFooter>
        )}
      </Card>
    </section>
  );
}
