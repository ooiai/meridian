import { TerminalButton } from "./terminal-panel";
import { useState } from "react";
import { Plus, Settings2, Server, KeyRound, Ellipsis } from "lucide-react";
import { type Session } from "@/shared/api";
import { Button } from "@/shared/ui/button";
import { Badge } from "@/shared/ui/badge";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/shared/ui/card";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@/shared/ui/empty";
import { Popover, PopoverTrigger, PopoverContent } from "@/shared/ui/popover";
import { Skeleton } from "@/shared/ui/skeleton";
import { Input } from "@/shared/ui/input";
import {
  SshDialog,
  useServerCatalog,
  type DialogMode,
  statusText,
  running,
  sshError,
} from "./ssh-dialog";
import { PageHeader } from "./page-header";
import { useConfirmation } from "./confirmation";
import { VerificationCancelled } from "./password-dialog";
import { useWrite } from "./protected-writes";
import { AgentDialog } from "./agent-dialog";

export function ServerPanel({
  section,
  session,
  scopeKey,
  zh,
}: {
  section: "servers" | "ssh";
  session: Session;
  scopeKey: string;
  zh: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const hosts = section === "servers";
  const [dialog, show] = useState<DialogMode>();
  const [manual, setManual] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const { confirmAction, confirmation } = useConfirmation(zh);
  const write = useWrite();
  const deployment = session.deployment;
  const query = useServerCatalog(session, scopeKey);
  const data = query.data;
  async function refresh() {
    setError("");
    await query.refetch();
  }
  function remove(id: string, revision: string, name: string) {
    confirmAction(
      name +
        " · " +
        (hosts
          ? t(
              "删除连接会撤销 Agent 绑定，不会卸载目标机程序或移除容器。",
              "Disconnect and revoke the binding. The remote program and containers remain.",
            )
          : t("删除后无法恢复。", "Deletion is permanent.")),
      async () => {
        setBusy(true);
        try {
          await write(
            hosts ? "config/dockerhost" : "config/ssh",
            hosts
              ? { deployment, op: "delete", host: id, revision }
              : {
                  deployment,
                  op: "delete_credential",
                  credential: id,
                  revision,
                },
          );
          await refresh();
        } catch (e) {
          if (!(e instanceof VerificationCancelled)) setError(sshError(e, zh));
        } finally {
          setBusy(false);
        }
      },
      hosts
        ? t("删除服务器？", "Delete server?")
        : t("删除凭据？", "Delete credential?"),
    );
  }
  const matches = (text: string) =>
    text.toLowerCase().includes(filter.trim().toLowerCase());
  const servers =
    data?.hosts.filter((h) =>
      matches([h.name, h.ip, h.address, h.username].join(" ")),
    ) ?? [];
  const creds =
    data?.credentials.filter((c) => matches(c.name + " " + c.username)) ?? [];
  const count = hosts ? servers.length : creds.length;
  const disabled = busy || query.isFetching || !data;
  return (
    <section className="workspace-panel">
      {confirmation}
      {dialog && data && (
        <SshDialog
          mode={dialog}
          session={session}
          data={data}
          zh={zh}
          close={() => show(undefined)}
          refresh={refresh}
        />
      )}
      {manual && (
        <AgentDialog
          host={null}
          session={session}
          deployment={deployment}
          zh={zh}
          close={() => setManual(false)}
          saved={async () => {
            setManual(false);
            await refresh();
          }}
        />
      )}
      <PageHeader
        section={section}
        zh={zh}
        refreshing={busy || query.isFetching}
        onRefresh={() => void refresh()}
      >
        {hosts && (
          <>
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => show({ action: "settings" })}
            >
              <Settings2 data-icon="inline-start" />
              {t("接入地址", "Endpoints")}
            </Button>
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => setManual(true)}
            >
              {t("手动安装", "Manual install")}
            </Button>
          </>
        )}
        <Button
          disabled={disabled}
          onClick={() => show({ action: hosts ? "install" : "credential" })}
        >
          <Plus data-icon="inline-start" />
          {hosts
            ? t("添加服务器", "Add server")
            : t("新增 SSH 凭据", "New SSH credential")}
        </Button>
      </PageHeader>
      {(error || query.isError) && (
        <Alert variant="destructive">
          <AlertDescription>
            {error ||
              t("加载失败，请刷新重试。", "Failed to load. Refresh to retry.")}
          </AlertDescription>
        </Alert>
      )}
      {query.isPending ? (
        <Skeleton className="h-40" />
      ) : (
        data && (
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                {hosts ? <Server /> : <KeyRound />}
                {hosts
                  ? t("已接入服务器", "Server inventory")
                  : t("凭据库", "Credential library")}
                <Badge variant="secondary">{count}</Badge>
              </CardTitle>
              <CardDescription>
                {hosts
                  ? t(
                      "Docker 和 Compose 共用服务器。SSH 用于安装维护，Agent 负责日常管理。",
                      "Docker and Compose share this inventory. SSH handles setup and Agent handles daily operations.",
                    )
                  : t(
                      "已保存的凭据可供多台服务器使用。更新时需重新输入密钥或密码。",
                      "Share credentials across servers. Enter a new secret when updating.",
                    )}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex min-w-0 flex-col gap-3">
              <Input
                aria-label={t("搜索", "Search")}
                placeholder={
                  hosts
                    ? t("搜索名称、IP 或账号", "Search names, IPs or users")
                    : t("搜索名称或账号", "Search names or users")
                }
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {!count && (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>
                      {filter
                        ? t("没有匹配项", "No matches")
                        : hosts
                          ? t("尚未添加服务器", "No servers yet")
                          : t("尚未保存凭据", "No stored credentials")}
                    </EmptyTitle>
                    {!filter && (
                      <EmptyDescription>
                        {hosts
                          ? t(
                              "添加服务器后，使用 SSH 安装或手动安装 Agent。",
                              "Connect a server using SSH or manual installation.",
                            )
                          : t(
                              "可保存 SSH 密码或私钥，也可以接入时使用临时凭据。",
                              "Save a password or key, or connect with temporary credentials.",
                            )}
                      </EmptyDescription>
                    )}
                  </EmptyHeader>
                </Empty>
              )}
              <div className="divide-y">
                {hosts
                  ? servers.map((h) => (
                      <div
                        key={h.id}
                        className="flex min-w-0 flex-wrap items-center gap-3 py-4"
                      >
                        <div className="grid min-w-0 flex-1 gap-1 max-sm:basis-full">
                          <strong className="wrap-anywhere">{h.name}</strong>
                          <span className="wrap-anywhere text-sm text-muted-foreground">
                            {h.ip
                              ? h.username +
                                "@" +
                                (h.ip.includes(":") ? "[" + h.ip + "]" : h.ip) +
                                ":" +
                                h.port
                              : h.address || t("手动接入", "Manual connection")}
                          </span>
                          {h.checked && (
                            <span className="text-xs text-muted-foreground">
                              {t("SSH 上次验证 ", "SSH last verified ") +
                                new Date(h.checked).toLocaleString(
                                  zh ? "zh-CN" : "en",
                                )}
                            </span>
                          )}
                          {h.stage && h.stage !== "done" && (
                            <span className="text-sm">
                              {statusText(h.stage, zh)}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {h.ip && (
                            <Badge
                              variant={h.credential ? "secondary" : "outline"}
                            >
                              <KeyRound data-icon="inline-start" />
                              {h.credential
                                ? t("已绑定凭据", "Credential linked")
                                : t("临时凭据", "Temporary credentials")}
                            </Badge>
                          )}
                          {h.address && (
                            <Badge variant="outline">Docker TLS</Badge>
                          )}
                          <Badge variant={h.online ? "default" : "secondary"}>
                            {h.online
                              ? t("Agent 在线", "Agent online")
                              : h.bound
                                ? t("Agent 离线", "Agent offline")
                                : t("待安装", "Pending")}
                          </Badge>
                          {h.bound && (
                            <Badge variant="outline">
                              Compose · {h.projects ?? 0}
                            </Badge>
                          )}
                          {h.version && (
                            <Badge variant="outline">v{h.version}</Badge>
                          )}
                        </div>
                        <div className="ml-auto flex flex-wrap items-center gap-2">
                          <TerminalButton id={h.id} zh={zh} />
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={disabled || running(h.stage)}
                            onClick={() =>
                              show({
                                action: h.bound ? "save" : "install",
                                host: h,
                              })
                            }
                          >
                            {h.bound
                              ? t("编辑连接", "Edit connection")
                              : t("安装 Agent", "Install Agent")}
                          </Button>
                          <Popover>
                            <PopoverTrigger asChild>
                              <Button
                                aria-label={
                                  t("更多操作", "More actions") + " " + h.name
                                }
                                variant="ghost"
                                size="icon"
                                disabled={disabled || running(h.stage)}
                              >
                                <Ellipsis />
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent
                              align="end"
                              className="grid w-44 gap-1"
                            >
                              {!h.bound && (
                                <Button
                                  variant="ghost"
                                  onClick={() =>
                                    show({ action: "save", host: h })
                                  }
                                >
                                  {t("编辑连接", "Edit connection")}
                                </Button>
                              )}
                              {h.managed &&
                                (
                                  ["restart", "update", "uninstall"] as const
                                ).map((action, i) => (
                                  <Button
                                    key={action}
                                    variant="ghost"
                                    onClick={() => show({ action, host: h })}
                                  >
                                    {zh
                                      ? [
                                          "重启 Agent",
                                          "更新 Agent",
                                          "卸载 Agent",
                                        ][i]
                                      : [
                                          "Restart Agent",
                                          "Update Agent",
                                          "Uninstall Agent",
                                        ][i]}
                                  </Button>
                                ))}
                              <Button
                                variant="destructive"
                                onClick={() => remove(h.id, h.revision, h.name)}
                              >
                                {t("删除服务器", "Delete server")}
                              </Button>
                            </PopoverContent>
                          </Popover>
                        </div>
                      </div>
                    ))
                  : creds.map((c) => (
                      <div
                        key={c.id}
                        className="flex min-w-0 flex-wrap items-center gap-3 py-4"
                      >
                        <div className="grid min-w-0 flex-1 gap-1 max-sm:basis-full">
                          <strong className="wrap-anywhere">{c.name}</strong>
                          <span className="wrap-anywhere text-muted-foreground">
                            {c.username}
                          </span>
                        </div>
                        <Badge variant="outline">
                          {c.kind === "key"
                            ? t("私钥", "Private key")
                            : t("密码", "Password")}
                        </Badge>
                        <Badge variant="secondary">
                          {t("引用 ", "In use ") + c.uses}
                        </Badge>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled}
                          onClick={() =>
                            show({ action: "credential", item: c })
                          }
                        >
                          {t("更新", "Update")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={disabled || !!c.uses}
                          onClick={() => remove(c.id, c.revision, c.name)}
                        >
                          {t("删除", "Delete")}
                        </Button>
                      </div>
                    ))}
              </div>
            </CardContent>
          </Card>
        )
      )}
    </section>
  );
}
