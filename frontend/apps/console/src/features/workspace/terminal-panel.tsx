import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ClipboardPaste,
  Copy,
  Minus,
  Plus,
  SquareTerminal,
  Server,
  Maximize,
  Minimize,
  RotateCw,
  X,
  PanelLeft,
  Ellipsis,
  Eraser,
  LogOut,
} from "lucide-react";
import { api, type Session } from "@/shared/api";
import { cn } from "@/shared/utils";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { Button } from "@/shared/ui/button";
import { Badge } from "@/shared/ui/badge";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyMedia,
  EmptyDescription,
  EmptyContent,
} from "@/shared/ui/empty";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogContent,
  AlertDialogFooter,
} from "@/shared/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/shared/ui/dialog";
import { FieldGroup } from "@/shared/ui/field";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/shared/ui/sheet";
import { Popover, PopoverTrigger, PopoverContent } from "@/shared/ui/popover";
import { Input } from "@/shared/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { Spinner } from "@/shared/ui/spinner";
import { TerminalScreen, type TabSession } from "./terminal-screen";
import {
  SshDialog,
  LoginFields,
  sealed,
  sshError,
  type Machine,
  type Catalog,
} from "./ssh-dialog";
import { VerificationCancelled } from "./password-dialog";
import { useWrite } from "./protected-writes";

export const LaunchTerminal = createContext<(id: string) => void>(() => {});
export function TerminalButton({ id, zh }: { id: string; zh: boolean }) {
  const launch = useContext(LaunchTerminal);
  return (
    <Button variant="outline" size="sm" onClick={() => launch(id)}>
      <SquareTerminal data-icon="inline-start" />
      {zh ? "终端" : "Terminal"}
    </Button>
  );
}

const keys = [
  ["Esc", "\x1b"],
  ["Tab", "\t"],
  ["Ctrl", ""],
  ["Alt", ""],
  ["/", "/"],
  ["-", "-"],
  ["|", "|"],
  ["~", "~"],
  ["←", "\x1b[D"],
  ["↑", "\x1b[A"],
  ["↓", "\x1b[B"],
  ["→", "\x1b[C"],
];
type Pending = { host: Machine; replace?: number };
export function TerminalPanel({
  active,
  session,
  zh,
  request,
  consume,
}: {
  active: boolean;
  session: Session;
  zh: boolean;
  request?: { id: string };
  consume: () => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const mobile = useIsMobile();
  const [tabs, setTabs] = useState<TabSession[]>([]);
  const [selected, select] = useState(0);
  const next = useRef(0);
  const [size, font] = useState(14);
  const [modifier, control] = useState("");
  const [expanded, expand] = useState(true);
  const [full, maximize] = useState(false);
  const [sheet, list] = useState(false);
  const [search, filter] = useState("");
  const [setup, edit] = useState<Machine>();
  const [pending, prompt] = useState<Pending>();
  const [waiting, wait] = useState(false);
  const [error, fail] = useState("");
  const [confirm, review] = useState<{ tab: TabSession; text?: string }>();
  const panel = useRef<HTMLElement>(null);
  const write = useWrite();
  const { deployment } = session;
  const query = useQuery({
    queryKey: ["terminal", deployment, session.login, session.csrf.slice(0, 8)],
    enabled: active,
    gcTime: 0,
    queryFn: ({ signal }) =>
      api<Catalog>("config/servers", { deployment }, session.csrf, signal),
  });
  const data = query.data;
  const visible = tabs.find((tab) => tab.id === selected) ?? tabs.at(-1);
  const connected = visible?.status === "connected";
  const fullscreen = active && full;
  const hostLabel = (h: Machine) =>
    h.ip
      ? h.username +
        "@" +
        (h.ip.includes(":") ? "[" + h.ip + "]" : h.ip) +
        ":" +
        h.port
      : t("配置 SSH 连接", "Set up SSH");
  const hosts =
    data?.hosts.filter((h) =>
      [h.name, h.ip, h.username]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
    ) ?? [];
  const status = (id: number, state: string) =>
    setTabs((prev) =>
      prev.map((tab) => (tab.id === id ? { ...tab, status: state } : tab)),
    );
  const labels: Record<string, string> = {
    connecting: t("正在连接", "Connecting"),
    connected: t("已连接", "Connected"),
    ended: t("会话已结束", "Session ended"),
    idle: t("空闲超时", "Idle timeout"),
    forbidden: t("授权已失效", "Access revoked"),
    pty: t("服务器拒绝交互终端", "PTY denied"),
    ssh_changed: t("主机指纹已变更", "Host key changed"),
    ssh_key: t("私钥或口令错误", "Invalid key or passphrase"),
    ssh_auth: t("SSH 认证失败", "SSH authentication failed"),
    ssh_unreachable: t("服务器不可达", "Unreachable"),
  };
  function choose(id: number) {
    select(id);
    control("");
    fail("");
  }
  function close(tab: TabSession) {
    setTabs((all) => all.filter((item) => item.id !== tab.id));
    control("");
    if (tabs.length === 1) maximize(false);
  }
  function paste(tab: TabSession, text: string) {
    if (!text) return;
    if (text.length > 200000) {
      fail(t("粘贴内容过长，请分段粘贴。", "Paste smaller chunks."));
      return;
    }
    if (/[\r\n\x1b]/.test(text)) review({ tab, text });
    else tab.terminal.current?.paste(text);
  }
  function showHosts() {
    filter("");
    list(true);
  }
  async function connect({ host, replace }: Pending, fields?: FormData) {
    if (waiting || !data) return;
    wait(true);
    fail("");
    try {
      const credential = data.credentials.find((c) => c.id === host.credential);
      const { ticket } = await write<{ ticket: string }>("config/terminal", {
        deployment,
        host: host.id,
        revision: host.revision,
        ssh_revision: host.ssh_revision,
        credential_revision: credential?.revision,
        sealed: fields ? await sealed(fields, data.input_key) : undefined,
      });
      const tab: TabSession = {
        id: ++next.current,
        host,
        ticket,
        status: "connecting",
        terminal: { current: null },
      };
      setTabs((all) =>
        replace
          ? all.map((prev) => (prev.id === replace ? tab : prev))
          : [...all, tab],
      );
      choose(tab.id);
      if (mobile) maximize(true);
      prompt(undefined);
    } catch (e) {
      if (!(e instanceof VerificationCancelled)) fail(sshError(e, zh));
    } finally {
      wait(false);
    }
  }
  function open(id: string, replace?: number) {
    list(false);
    fail("");
    const host = data?.hosts.find((h) => h.id === id);
    if (!host)
      return fail(t("连接信息已变化，请刷新。", "Refresh server list."));
    if (!host.ip || !host.pin) return edit(host);
    if (!replace && tabs.length >= 8)
      return fail(
        t(
          "最多打开 8 个终端，请先关闭一个。",
          "Close a tab before opening another.",
        ),
      );
    if (host.credential) void connect({ host, replace });
    else prompt({ host, replace });
  }
  const handled = useRef<typeof request>(undefined);
  useEffect(() => {
    if (!active) {
      list(false);
      prompt(undefined);
      edit(undefined);
      review(undefined);
      maximize(false);
      control("");
      return;
    }
    if (request && handled.current !== request && !query.isFetching && data) {
      handled.current = request;
      consume();
      open(request.id);
    }
  }, [active, request, data, query.isFetching]);
  useEffect(() => {
    if (!fullscreen) return;
    const viewport = window.visualViewport;
    const fit = () => {
      const el = panel.current;
      if (!el) return;
      el.style.setProperty(
        "--screen-height",
        (viewport?.height ?? innerHeight) + "px",
      );
      el.style.setProperty(
        "--screen-offset",
        (viewport?.offsetTop ?? 0) + "px",
      );
    };
    fit();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
    };
  }, [fullscreen]);
  if (!active && !tabs.length) return null;
  const serverList = (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <div className="flex items-center gap-1">
        <Input
          aria-label={t("搜索服务器", "Search servers")}
          placeholder={t("搜索服务器", "Search servers")}
          value={search}
          onChange={(e) => filter(e.target.value)}
        />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t("刷新服务器", "Refresh servers")}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {query.isFetching ? <Spinner /> : <RotateCw />}
        </Button>
      </div>
      <div className="flex min-h-0 flex-col gap-1 overflow-auto">
        {hosts.map((h) => (
          <Button
            variant={visible?.host.id === h.id ? "secondary" : "ghost"}
            key={h.id}
            disabled={waiting}
            className="h-auto justify-start py-3"
            onClick={() => open(h.id)}
          >
            <Server data-icon="inline-start" />
            <span className="grid min-w-0 flex-1 gap-1 text-left">
              <span className="truncate">{h.name}</span>
              <span className="truncate text-xs font-normal text-muted-foreground">
                {hostLabel(h)}
              </span>
            </span>
            {tabs.some(
              (a) => a.host.id === h.id && a.status === "connected",
            ) && <span className="size-2 rounded-full bg-primary" />}
          </Button>
        ))}
        {!hosts.length && !query.isFetching && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {t("没有匹配的服务器", "No servers found")}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </div>
  );
  const err =
    error ||
    (query.isError ? t("无法获取服务器列表", "Server list unavailable") : "");
  const notice = err && (
    <Alert variant="destructive">
      <AlertDescription>{err}</AlertDescription>
    </Alert>
  );
  const term = visible?.terminal.current;
  return (
    <section
      ref={panel}
      className={cn("terminal-panel", fullscreen && "terminal-expanded")}
      hidden={!active}
      aria-label={t("SSH 终端", "SSH Terminal")}
    >
      <div className="flex min-w-0 items-center gap-2 border-b p-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("切换服务器列表", "Toggle servers")}
          onClick={() => (mobile ? showHosts() : expand(!expanded))}
        >
          <PanelLeft />
        </Button>
        <h1 className="mr-auto truncate font-semibold">
          {t("SSH 终端", "SSH Terminal")}
        </h1>
        {waiting && <Spinner />}
        <Button size="sm" disabled={waiting} onClick={showHosts}>
          <Plus data-icon="inline-start" />
          {t("新建连接", "New session")}
        </Button>
        {visible && (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                aria-label={t("终端工具", "Terminal tools")}
                size="icon-sm"
                variant="ghost"
              >
                <Ellipsis />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="grid w-52 gap-1">
              <div className="flex items-center justify-between">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("减小字号", "Smaller font")}
                  onClick={() => font(Math.max(10, size - 1))}
                >
                  <Minus />
                </Button>
                {size}px
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("增大字号", "Larger font")}
                  onClick={() => font(Math.min(24, size + 1))}
                >
                  <Plus />
                </Button>
              </div>
              <Button
                className="justify-start"
                variant="ghost"
                disabled={!term}
                onClick={async () => {
                  const text = term?.getSelection();
                  if (!text)
                    return fail(
                      t("请先选择终端文本。", "Select terminal text first."),
                    );
                  try {
                    await navigator.clipboard.writeText(text);
                  } catch {
                    fail(t("复制失败", "Copy failed"));
                  }
                }}
              >
                <Copy data-icon="inline-start" />
                {t("复制选区", "Copy selection")}
              </Button>
              <Button
                className="justify-start"
                variant="ghost"
                disabled={!connected}
                onClick={async () => {
                  try {
                    paste(visible, await navigator.clipboard.readText());
                  } catch {
                    fail(t("无法读取剪贴板", "Clipboard unavailable"));
                  }
                }}
              >
                <ClipboardPaste data-icon="inline-start" />
                {t("粘贴", "Paste")}
              </Button>
              <Button
                className="justify-start"
                variant="ghost"
                onClick={() => term?.clear()}
              >
                <Eraser data-icon="inline-start" />
                {t("清屏", "Clear")}
              </Button>
              <Button
                variant="ghost"
                className="justify-start"
                onClick={() => review({ tab: visible })}
              >
                <LogOut data-icon="inline-start" />
                {t("关闭会话", "Close session")}
              </Button>
            </PopoverContent>
          </Popover>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={
            fullscreen
              ? t("退出全屏", "Exit full screen")
              : t("全屏", "Full screen")
          }
          onClick={() => {
            maximize(!fullscreen);
          }}
        >
          {fullscreen ? <Minimize /> : <Maximize />}
        </Button>
      </div>
      {!pending && notice}
      <div className="flex min-h-0 flex-1">
        {!mobile && expanded && (
          <aside className="flex w-56 flex-col border-r xl:w-64">
            {serverList}
          </aside>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {visible ? (
            <>
              <Tabs
                value={String(visible.id)}
                onValueChange={(id) => choose(Number(id))}
                className="min-w-0"
              >
                <div className="flex min-w-0 items-center gap-1 border-b p-1">
                  <TabsList
                    variant="line"
                    className="min-w-0 flex-1 justify-start overflow-x-auto"
                  >
                    {tabs.map((tab) => (
                      <TabsTrigger
                        className="max-w-52 shrink-0 grow-0"
                        key={tab.id}
                        value={String(tab.id)}
                      >
                        <span
                          className={cn(
                            "size-2 shrink-0 rounded-full",
                            tab.status === "connected"
                              ? "bg-primary"
                              : "bg-muted-foreground",
                          )}
                        />
                        <span className="truncate">
                          {tab.host.name} · {tab.id}
                        </span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("关闭当前终端", "Close current terminal")}
                    disabled={waiting}
                    onClick={() =>
                      connected || visible.status === "connecting"
                        ? review({ tab: visible })
                        : close(visible)
                    }
                  >
                    <X />
                  </Button>
                </div>
              </Tabs>
              <div className="min-h-0 flex-1 overflow-hidden bg-sidebar p-2">
                {tabs.map((tab) => (
                  <TerminalScreen
                    tab={tab}
                    key={tab.id}
                    shown={active && visible.id === tab.id}
                    modifier={modifier}
                    release={() => control("")}
                    size={size}
                    status={status}
                    paste={paste}
                  />
                ))}
              </div>
              {mobile && connected && (
                <div className="flex gap-1 overflow-x-auto border-b p-1">
                  {keys.map(([name, value]) => (
                    <Button
                      key={name}
                      size="sm"
                      aria-pressed={!value ? modifier === name : undefined}
                      variant={modifier === name ? "default" : "ghost"}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (!value) control(modifier === name ? "" : name);
                        else term?.input(value, true);
                        term?.focus();
                      }}
                    >
                      {name}
                    </Button>
                  ))}
                </div>
              )}
              <div className="flex min-w-0 items-center gap-2 p-2">
                <Badge variant={connected ? "secondary" : "outline"}>
                  {labels[visible.status] ?? t("连接已断开", "Disconnected")}
                </Badge>
                <span className="min-w-0 flex-1 truncate font-mono text-xs">
                  {hostLabel(visible.host)}
                </span>
                {connected ? (
                  <span className="text-xs text-muted-foreground">UTF-8</span>
                ) : visible.status === "connecting" ? (
                  <Spinner />
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={waiting}
                    onClick={() => open(visible.host.id, visible.id)}
                  >
                    <RotateCw data-icon="inline-start" />
                    {t("重新连接", "Reconnect")}
                  </Button>
                )}
              </div>
            </>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SquareTerminal />
                </EmptyMedia>
                <EmptyTitle>
                  {t("选择服务器开始连接", "Choose a server")}
                </EmptyTitle>
                <EmptyDescription>
                  {t(
                    "使用已绑定的 SSH 凭据，或仅为本次连接输入密码或私钥。",
                    "Use a saved SSH credential or authenticate for this session only.",
                  )}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="outline" onClick={showHosts}>
                  {t("选择服务器", "Choose server")}
                </Button>
              </EmptyContent>
            </Empty>
          )}
        </div>
      </div>
      <Sheet open={sheet} onOpenChange={list}>
        <SheetContent side="left">
          <SheetHeader>
            <SheetTitle>{t("新建连接", "New session")}</SheetTitle>
            <SheetDescription>
              {t(
                "选择服务器打开独立会话。",
                "Select a server to open a new session.",
              )}
            </SheetDescription>
          </SheetHeader>
          {serverList}
        </SheetContent>
      </Sheet>
      {setup && data && (
        <SshDialog
          mode={{ action: "save", host: setup }}
          data={data}
          session={session}
          zh={zh}
          close={() => edit(undefined)}
          refresh={async () => {
            await query.refetch();
          }}
        />
      )}
      {pending && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !waiting) prompt(undefined);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{pending.host.name}</DialogTitle>
              <DialogDescription>
                {hostLabel(pending.host)} ·{" "}
                {t("仅用于本次连接", "This session only")}
              </DialogDescription>
            </DialogHeader>
            <form
              autoComplete="off"
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void connect(pending, new FormData(e.currentTarget));
              }}
            >
              <FieldGroup>
                <LoginFields zh={zh} item={pending.host} fixedUser />
              </FieldGroup>
              {notice}
              <DialogFooter>
                <Button disabled={waiting}>
                  {waiting && <Spinner />}
                  {t("连接", "Connect")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {confirm && (
        <AlertDialog
          open
          onOpenChange={(v) => {
            if (!v) review(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirm.text
                  ? t(
                      "确认粘贴多行或控制字符？",
                      "Paste multiple lines or control characters?",
                    )
                  : t("关闭终端会话？", "Close terminal session?")}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirm.tab.host.name} ·{" "}
                {confirm.text
                  ? t(
                      "粘贴的内容可能立即执行。",
                      "Pasted commands may run immediately.",
                    )
                  : t(
                      "关闭后，前台任务可能中止。",
                      "Foreground tasks may stop.",
                    )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("取消", "Cancel")}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() =>
                  confirm.text
                    ? confirm.tab.terminal.current?.paste(confirm.text)
                    : close(confirm.tab)
                }
              >
                {t("确认", "Confirm")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}
