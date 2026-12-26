import { createContext, useContext, useEffect, useRef, useState } from "react";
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
  Search,
  Pencil,
  FilePenLine,
  CopyPlus,
  Columns2,
  PanelsTopLeft,
  ChevronRight,
  Activity,
} from "lucide-react";
import { api, ApiError, type Session } from "@/shared/api";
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
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@/shared/ui/field";
import { Checkbox } from "@/shared/ui/checkbox";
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
import { Textarea } from "@/shared/ui/textarea";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  ContextMenuShortcut,
} from "@/shared/ui/context-menu";
import { TerminalFind, TerminalKeys } from "./terminal-controls";
import { beginChannel, type Grant } from "./terminal-channel";
import { TerminalScreen, type TabSession } from "./terminal-screen";
import {
  SshDialog,
  LoginFields,
  sealed,
  sshError,
  type Machine,
  useServerCatalog,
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

type Pending = { host: Machine; replace?: number };
export function TerminalPanel({
  scopeKey,
  active,
  session,
  zh,
  request,
  consume,
}: {
  scopeKey: string;
  active: boolean;
  session: Session;
  zh: boolean;
  request?: { id: string };
  consume: () => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const mobile = useIsMobile(1024);
  const [tabs, setTabs] = useState<TabSession[]>([]);
  const [selected, select] = useState(0);
  const [pair, split] = useState<[number, number]>();
  const divided = !!pair && !mobile;
  const next = useRef(0);
  const [size, font] = useState(14);
  const [finding, find] = useState(false);
  const [naming, rename] = useState<TabSession>();
  const [fresh, newSession] = useState(false);
  const dragged = useRef<number | undefined>(undefined);
  const [tools, menu] = useState(false);
  const prefs = "meridian.terminal.fontSize";
  useEffect(() => {
    const n = Number(localStorage.getItem(prefs));
    if (n >= 10 && n <= 24) font(n);
  }, []);
  const changeSize = (n: number) => {
    font(n);
    localStorage.setItem(prefs, String(n));
  };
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
  const query = useServerCatalog(session, scopeKey, active);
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
  const status = (id: number, state: Partial<TabSession>) =>
    setTabs((prev) =>
      prev.map((tab) => (tab.id === id ? { ...tab, ...state } : tab)),
    );
  const labels: Record<string, string> = {
    connecting: t("正在连接", "Connecting"),
    connected: t("已连接", "Connected"),
    shutdown: t("服务正在重启", "Server restarting"),
    shell: t("Shell 启动失败", "Shell failed"),
    congestion: t("传输积压，请重新连接", "Stream overloaded"),
    timeout: t("SSH 握手超时", "SSH timed out"),
    disconnected: t("网络连接中断", "Network disconnected"),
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
    // Selecting a third session replaces only the focused pane.
    if (pair && !pair.includes(id))
      split(pair[0] === selected ? [id, pair[1]] : [pair[0], id]);
    select(id);
    find(false);
    menu(false);
    control("");
    fail("");
  }
  function close(tab: TabSession) {
    setTabs((all) => all.filter((item) => item.id !== tab.id));
    control("");
    if (tabs.length === 1) maximize(false);
    if (pair?.includes(tab.id)) {
      split(undefined);
      if (visible?.id === tab.id)
        choose(pair[0] === tab.id ? pair[1] : pair[0]);
      return;
    }
    if (visible?.id === tab.id) {
      const index = tabs.findIndex((item) => item.id === tab.id);
      choose((tabs[index - 1] ?? tabs[index + 1])?.id ?? 0);
    }
  }
  function paste(tab: TabSession, text: string) {
    if (!text) return;
    if (text.length > 200000) {
      fail(t("粘贴内容过长，请分段粘贴。", "Paste smaller chunks."));
      return;
    }
    if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text)) review({ tab, text });
    else tab.terminal.current?.paste(text);
  }
  function showHosts(create = true) {
    newSession(create);
    filter("");
    list(true);
  }
  async function connect(
    { host, replace }: Pending,
    fields?: FormData,
    attempt = 0,
  ) {
    if (waiting || !data) return;
    wait(true);
    fail("");
    let pendingWorker: Worker | undefined;
    try {
      let catalog = data;
      let secret = fields ? await sealed(fields, data.input_key) : undefined;
      if (fields?.has("remember")) {
        const saved = await write<{
          credential?: string;
          ssh_revision: string;
        }>("config/ssh", {
          op: "save",
          deployment,
          host: host.id,
          name: host.name,
          ip: host.ip,
          port: host.port,
          pin: host.pin,
          revision: host.revision,
          ssh_revision: host.ssh_revision,
          sealed: secret,
          save_credential: true,
        });
        secret = undefined;
        prompt(undefined);
        const updated = await query.refetch();
        const current = updated.data?.hosts.find((item) => item.id === host.id);
        if (
          !updated.isSuccess ||
          !current ||
          !saved.credential ||
          current.credential !== saved.credential ||
          current.ssh_revision !== saved.ssh_revision ||
          current.revision !== host.revision
        ) {
          return fail(
            t(
              "连接信息已变化，请刷新服务器列表后重试。",
              "Refresh the server list before connecting.",
            ),
          );
        }
        host = current;
        catalog = updated.data;
      }
      const credential = catalog.credentials.find(
        (c) => c.id === host.credential,
      );
      const prior = tabs.find((it) => it.id === replace);
      const issue = async (key: string) => {
        const channel = await beginChannel(key, host.id);
        pendingWorker = channel.worker;
        const body = {
          handshake: channel.handshake,
          terminal_key: key,
          deployment,
          host: host.id,
          revision: host.revision,
          ssh_revision: host.ssh_revision,
          credential_revision: credential?.revision,
          sealed: secret,
        };
        const grant = attempt
          ? await api<Grant>("config/terminal", body, session.csrf)
          : await write<Grant>("config/terminal", body);
        return { grant, worker: channel.worker };
      };
      // A backend restart replaces its Noise identity. Retry only an explicit
      // pre-grant key mismatch, keeping the original host and credential revisions.
      const { grant, worker } = await issue(catalog.terminal_key).catch(
        async (error) => {
          if (
            !(error instanceof ApiError) ||
            error.code !== "terminal_key_changed"
          )
            throw error;
          pendingWorker?.terminate();
          const next = await query.refetch();
          if (
            !next.isSuccess ||
            !next.data?.terminal_key ||
            next.data.terminal_key === catalog.terminal_key
          )
            throw error;
          return issue(next.data.terminal_key);
        },
      );
      const tab: TabSession = {
        id: replace ?? ++next.current,
        title: prior?.title,
        flow: grant.flow,
        metrics: grant.metrics,
        attempt,
        search: { current: null },
        host,
        ticket: grant.id,
        grant,
        worker,
        status: "connecting",
        terminal: { current: null },
      };
      if (!grant.handshake || !grant.id) throw new Error("terminal handshake");
      pendingWorker = undefined;
      setTabs((all) =>
        replace
          ? all.map((prev) => (prev.id === replace ? tab : prev))
          : [...all, tab],
      );
      if (!attempt) {
        choose(tab.id);
        if (mobile) maximize(true);
      }
      prompt(undefined);
    } catch (e) {
      if (attempt && replace) {
        const transient = !(e instanceof ApiError) || Number(e.message) >= 500;
        status(replace, { attempt: transient ? attempt : 2 });
        if (transient && attempt < 2) return;
      }
      if (!(e instanceof VerificationCancelled)) fail(sshError(e, zh));
    } finally {
      pendingWorker?.terminate();
      wait(false);
    }
  }
  function open(id: string, replace?: number, create = false) {
    list(false);
    fail("");
    const existing = tabs.find(
      (it) =>
        it.host.id === id && ["connecting", "connected"].includes(it.status),
    );
    if (!replace && !create && existing) {
      choose(existing.id);
      if (mobile) maximize(true);
      existing.terminal.current?.focus();
      return;
    }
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
  const live = tabs.some((it) =>
    ["connecting", "connected"].includes(it.status),
  );
  useEffect(() => {
    if (!live) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [live]);
  const retry = !!(
    active &&
    visible?.host.credential &&
    visible.attempt < 2 &&
    ["disconnected", "shutdown"].includes(visible.status)
  );
  useEffect(() => {
    if (!retry || !visible || waiting) return;
    const timer = window.setTimeout(
      () =>
        void connect(
          { host: visible.host, replace: visible.id },
          undefined,
          visible.attempt + 1,
        ),
      visible.attempt ? 5000 : 2000,
    );
    return () => clearTimeout(timer);
  }, [retry, visible?.id, visible?.ticket, visible?.attempt, waiting]);
  useEffect(() => {
    if (active)
      panel.current
        ?.querySelector('[role="tab"][aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, visible?.id]);
  const handled = useRef<typeof request>(undefined);
  useEffect(() => {
    if (!active) {
      list(false);
      rename(undefined);
      menu(false);
      find(false);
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
            onClick={() => open(h.id, undefined, sheet && fresh)}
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
  const title = (tab: TabSession) =>
    tab.title || tab.host.name + " · " + tab.id;
  const switchLabel = t("会话管理", "Manage sessions");
  const latency = (tab: TabSession) => {
    if (!tab.sample || tab.status !== "connected") return null;
    const label = t(
      "浏览器到 Meridian 往返延迟",
      "Browser to Meridian round trip",
    );
    return (
      <Badge
        variant="outline"
        title={label}
        aria-label={label + " " + tab.sample.rtt_ms + " ms"}
      >
        <Activity data-icon="inline-start" />
        {tab.sample.rtt_ms} ms
      </Badge>
    );
  };
  const disconnect = (tab: TabSession) =>
    ["connected", "connecting"].includes(tab.status)
      ? review({ tab })
      : close(tab);
  async function copy() {
    const text = term?.getSelection();
    if (!text)
      return fail(t("请先选择终端文本。", "Select terminal text first."));
    try {
      await navigator.clipboard.writeText(text);
      fail("");
    } catch {
      fail(t("复制失败", "Copy failed"));
    }
  }
  async function fromClipboard() {
    if (!visible || !connected) return;
    try {
      paste(visible, await navigator.clipboard.readText());
    } catch {
      review({ tab: visible, text: "" });
    }
  }
  function reorder(id: number) {
    const from = tabs.findIndex((it) => it.id === dragged.current);
    const to = tabs.findIndex((it) => it.id === id);
    if (from < 0 || from === to) return;
    const ordered = [...tabs];
    ordered.splice(to, 0, ...ordered.splice(from, 1));
    setTabs(ordered);
  }
  const handleKey = (key: string) => (key === "c" ? void copy() : find(true));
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
          onClick={() => (mobile ? showHosts(false) : expand(!expanded))}
        >
          <PanelLeft />
        </Button>
        <h1 className="mr-auto truncate font-semibold">
          {t("SSH 终端", "SSH Terminal")}
        </h1>
        {waiting && <Spinner />}
        {visible && !mobile && (
          <Button
            size="sm"
            variant={divided ? "secondary" : "outline"}
            aria-pressed={divided}
            disabled={tabs.length < 2}
            title={
              tabs.length < 2
                ? t("请先新建第二个连接", "Open a second session first")
                : undefined
            }
            onClick={() => {
              const other = tabs.find((tab) => tab.id !== visible.id);
              if (divided || !other) split(undefined);
              else
                split(
                  tabs[0] === visible
                    ? [visible.id, other.id]
                    : [other.id, visible.id],
                );
              term?.focus();
            }}
          >
            <Columns2 data-icon="inline-start" />
            {divided
              ? t("退出分屏", "Exit split")
              : t("左右分屏", "Split view")}
          </Button>
        )}
        {visible && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("搜索终端输出", "Find in terminal")}
            onClick={() => find(!finding)}
          >
            <Search />
          </Button>
        )}
        <Button size="sm" disabled={waiting} onClick={() => showHosts()}>
          <Plus data-icon="inline-start" />
          {t("新建连接", "New session")}
        </Button>
        {visible && (
          <Popover open={tools} onOpenChange={menu}>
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
                  onClick={() => changeSize(Math.max(10, size - 1))}
                >
                  <Minus />
                </Button>
                {size}px
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("增大字号", "Larger font")}
                  onClick={() => changeSize(Math.min(24, size + 1))}
                >
                  <Plus />
                </Button>
              </div>
              <Button
                variant="ghost"
                className="justify-start"
                onClick={() => {
                  menu(false);
                  rename(visible);
                }}
              >
                <Pencil data-icon="inline-start" />
                {t("重命名标签", "Rename tab")}
              </Button>
              <Button
                variant="ghost"
                className="justify-start"
                onClick={() => {
                  menu(false);
                  open(visible.host.id, undefined, true);
                }}
              >
                <CopyPlus data-icon="inline-start" />
                {t("新建同主机连接", "New session on this host")}
              </Button>
              <Button
                variant="ghost"
                className="justify-start"
                disabled={!term}
                onClick={() => {
                  menu(false);
                  void copy();
                }}
              >
                <Copy data-icon="inline-start" />
                {t("复制选区", "Copy selection")}
              </Button>
              <Button
                variant="ghost"
                className="justify-start"
                disabled={!connected}
                onClick={() => {
                  menu(false);
                  void fromClipboard();
                }}
              >
                <ClipboardPaste data-icon="inline-start" />
                {t("粘贴", "Paste")}
              </Button>
              <Button
                variant="ghost"
                className="justify-start"
                disabled={!connected}
                onClick={() => {
                  menu(false);
                  review({ tab: visible, text: "" });
                }}
              >
                <FilePenLine data-icon="inline-start" />
                {t("编辑命令", "Compose input")}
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
                onClick={() => {
                  menu(false);
                  disconnect(visible);
                }}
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
                      <div
                        key={tab.id}
                        className="flex h-full shrink-0 items-center"
                        draggable
                        onDragStart={(e) => {
                          dragged.current = tab.id;
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", "");
                        }}
                        onDragOver={(e) => {
                          if (dragged.current) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          reorder(tab.id);
                        }}
                        onDragEnd={() => (dragged.current = undefined)}
                      >
                        <TabsTrigger
                          onDoubleClick={() => rename(tab)}
                          title={hostLabel(tab.host)}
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
                          <span className="truncate">{title(tab)}</span>
                        </TabsTrigger>
                        <Button
                          disabled={waiting}
                          size="icon-xs"
                          variant="ghost"
                          aria-label={
                            visible.id === tab.id
                              ? t("关闭当前终端", "Close current terminal")
                              : t("关闭 ", "Close ") + title(tab)
                          }
                          onClick={() => disconnect(tab)}
                        >
                          <X />
                        </Button>
                      </div>
                    ))}
                  </TabsList>
                  {mobile && tabs.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("下一会话", "Next session")}
                      onClick={() =>
                        choose(
                          tabs[(tabs.indexOf(visible) + 1) % tabs.length].id,
                        )
                      }
                    >
                      <ChevronRight />
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={switchLabel}
                    onClick={() => showHosts(false)}
                  >
                    <PanelsTopLeft data-icon="inline-start" />
                    {mobile ? tabs.length : switchLabel + " · " + tabs.length}
                  </Button>
                </div>
              </Tabs>
              {finding && (
                <TerminalFind
                  tab={visible}
                  key={visible.id}
                  zh={zh}
                  close={() => find(false)}
                />
              )}
              {visible.warning && (
                <Alert>
                  <AlertDescription>
                    {t(
                      "空闲会话将在两分钟内断开。继续输入可保持连接。",
                      "Idle session ends in under two minutes. Type to stay connected.",
                    )}
                  </AlertDescription>
                </Alert>
              )}
              <ContextMenu>
                <ContextMenuTrigger asChild disabled={mobile}>
                  <div className="flex min-h-0 flex-1 overflow-hidden bg-sidebar select-text">
                    {tabs.map((tab) => {
                      const current = visible.id === tab.id;
                      const shown =
                        active &&
                        (current || (divided && pair.includes(tab.id)));
                      const activate = () => {
                        if (!current && shown) choose(tab.id);
                      };
                      return (
                        <div
                          key={tab.id}
                          hidden={!shown}
                          onPointerDownCapture={activate}
                          onFocusCapture={activate}
                          className={cn(
                            "flex min-w-0 flex-1 flex-col",
                            divided &&
                              pair[1] === tab.id &&
                              "order-last border-l",
                          )}
                        >
                          {divided && shown && (
                            <Button
                              variant={current ? "secondary" : "ghost"}
                              className={cn(
                                "justify-start rounded-none",
                                !current && "bg-muted text-muted-foreground",
                              )}
                              aria-pressed={current}
                              onClick={() => {
                                activate();
                                tab.terminal.current?.focus();
                              }}
                            >
                              <SquareTerminal data-icon="inline-start" />
                              <span className="truncate">{title(tab)}</span>
                              <span className="truncate text-xs font-normal">
                                {hostLabel(tab.host)}
                              </span>
                              <Badge
                                className="ml-auto"
                                variant={current ? "default" : "outline"}
                              >
                                {tab.status !== "connected"
                                  ? labels[tab.status]
                                  : tab.warning
                                    ? t("即将断开", "Idle warning")
                                    : current
                                      ? t("当前输入", "Active")
                                      : t("切换", "Focus")}
                              </Badge>
                            </Button>
                          )}
                          <div className="min-h-0 flex-1 p-2">
                            <TerminalScreen
                              tab={tab}
                              shown={shown}
                              selected={active && current}
                              modifier={modifier}
                              release={() => control("")}
                              size={size}
                              status={status}
                              paste={paste}
                              shortcut={handleKey}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent
                  onCloseAutoFocus={(e) => e.preventDefault()}
                >
                  <ContextMenuGroup>
                    <ContextMenuItem onSelect={() => void copy()}>
                      <Copy />
                      {t("复制选区", "Copy selection")}
                      <ContextMenuShortcut>Ctrl ⇧ C</ContextMenuShortcut>
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!connected}
                      onSelect={() => void fromClipboard()}
                    >
                      <ClipboardPaste />
                      {t("粘贴", "Paste")}
                      <ContextMenuShortcut>Ctrl ⇧ V</ContextMenuShortcut>
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!connected}
                      onSelect={() => review({ tab: visible, text: "" })}
                    >
                      <FilePenLine />
                      {t("编辑命令", "Compose input")}
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => find(true)}>
                      <Search />
                      {t("搜索终端输出", "Find in terminal")}
                      <ContextMenuShortcut>Ctrl ⇧ F</ContextMenuShortcut>
                    </ContextMenuItem>
                  </ContextMenuGroup>
                  <ContextMenuSeparator />
                  <ContextMenuGroup>
                    <ContextMenuItem onSelect={() => rename(visible)}>
                      <Pencil />
                      {t("重命名标签", "Rename tab")}
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => term?.clear()}>
                      <Eraser />
                      {t("清屏", "Clear")}
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => disconnect(visible)}>
                      <LogOut />
                      {t("关闭会话", "Close session")}
                    </ContextMenuItem>
                  </ContextMenuGroup>
                </ContextMenuContent>
              </ContextMenu>
              {mobile && connected && (
                <TerminalKeys
                  term={term}
                  zh={zh}
                  modifier={modifier}
                  control={control}
                />
              )}
              <div className="flex min-w-0 items-center gap-2 p-2">
                <Badge variant={connected ? "secondary" : "outline"}>
                  {labels[visible.status] ?? t("连接已断开", "Disconnected")}
                </Badge>
                <span className="min-w-0 flex-1 truncate font-mono text-xs">
                  {hostLabel(visible.host)}
                </span>
                {latency(visible)}
                {retry && (
                  <span role="status" className="text-xs text-muted-foreground">
                    {t("将新建会话", "New shell")} {visible.attempt + 1}/2
                  </span>
                )}
                {connected ? (
                  <span className="text-xs text-muted-foreground">
                    {visible.dimensions}{" "}
                    <span className="max-sm:hidden"> · UTF-8</span>
                  </span>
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
                <Button variant="outline" onClick={() => showHosts()}>
                  {t("选择服务器", "Choose server")}
                </Button>
              </EmptyContent>
            </Empty>
          )}
        </div>
      </div>
      <Sheet open={sheet} onOpenChange={list}>
        <SheetContent
          side={mobile ? "bottom" : "left"}
          className="max-h-[85dvh] overflow-y-auto"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <SheetHeader>
            <SheetTitle>
              {fresh ? t("新建连接", "New session") : switchLabel}
            </SheetTitle>
            <SheetDescription>
              {fresh
                ? t(
                    "选择服务器打开独立会话。",
                    "Select a server to open a new session.",
                  )
                : t(
                    "管理本页会话。延迟表示浏览器与 Meridian 之间的往返时间。",
                    "Sessions on this page. Latency measures the round trip to Meridian.",
                  )}
            </SheetDescription>
          </SheetHeader>
          {!fresh && tabs.length > 0 && (
            <div className="flex max-h-[40dvh] shrink-0 flex-col gap-1 overflow-y-auto px-3">
              {tabs.map((tab) => (
                <div key={tab.id} className="flex items-center gap-1">
                  <Button
                    variant={tab.id === visible?.id ? "secondary" : "ghost"}
                    className="h-auto min-w-0 flex-1 justify-start py-2"
                    onClick={() => {
                      choose(tab.id);
                      list(false);
                      tab.terminal.current?.focus();
                    }}
                  >
                    <span className="grid min-w-0 flex-1 gap-1 text-left">
                      <span className="truncate">{title(tab)}</span>
                      <span className="truncate text-xs font-normal text-muted-foreground">
                        {hostLabel(tab.host)}
                      </span>
                      <span className="flex items-center gap-1 text-xs">
                        {tab.warning
                          ? t("即将断开", "Idle warning")
                          : labels[tab.status]}
                        {tab.sample && tab.status === "connected" && (
                          <span
                            className="font-mono font-normal"
                            title={t(
                              "连接时长（分:秒）",
                              "Connected (min:sec)",
                            )}
                          >
                            {Math.floor(tab.sample.seconds / 60)}:
                            {String(tab.sample.seconds % 60).padStart(2, "0")}
                          </span>
                        )}
                        {latency(tab)}
                      </span>
                    </span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={waiting}
                    aria-label={t("关闭会话 ", "Close session ") + title(tab)}
                    onClick={() => {
                      list(false);
                      disconnect(tab);
                    }}
                  >
                    <X />
                  </Button>
                </div>
              ))}
            </div>
          )}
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
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{pending.host.name}</DialogTitle>
              <DialogDescription>{hostLabel(pending.host)}</DialogDescription>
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
                <Field>
                  <Field orientation="horizontal">
                    <Checkbox
                      id="remember-ssh"
                      name="remember"
                      defaultChecked
                    />
                    <FieldLabel htmlFor="remember-ssh">
                      {t(
                        "加密保存并绑定到此服务器",
                        "Save encrypted credential and link to this server",
                      )}
                    </FieldLabel>
                  </Field>
                  <FieldDescription>
                    {t(
                      "保存后平台管理员可直接连接。取消勾选则仅本次使用。",
                      "Platform administrators can reconnect with this credential. Uncheck to use it once.",
                    )}
                  </FieldDescription>
                </Field>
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
      {naming && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) rename(undefined);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("重命名标签", "Rename tab")}</DialogTitle>
              <DialogDescription>{hostLabel(naming.host)}</DialogDescription>
            </DialogHeader>
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                status(naming.id, {
                  title: String(
                    new FormData(e.currentTarget).get("title"),
                  ).trim(),
                });
                rename(undefined);
              }}
            >
              <Input
                aria-label={t("标签名称", "Tab name")}
                name="title"
                maxLength={48}
                autoFocus
                defaultValue={title(naming)}
              />
              <DialogFooter>
                <Button>{t("保存", "Save")}</Button>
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
          <AlertDialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirm.text !== undefined
                  ? t("检查并编辑终端输入", "Review terminal input")
                  : t("关闭终端会话？", "Close terminal session?")}
              </AlertDialogTitle>
              <AlertDialogDescription className="break-all">
                {title(confirm.tab)} · {hostLabel(confirm.tab.host)} ·{" "}
                {confirm.text !== undefined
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
            {confirm.text !== undefined && (
              <>
                <Textarea
                  autoFocus
                  aria-label={t("终端输入", "Terminal input")}
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={200000}
                  className="h-36 max-h-[32dvh] font-mono"
                  value={confirm.text}
                  onChange={(e) => review({ ...confirm, text: e.target.value })}
                />
                <span className="text-xs text-muted-foreground">
                  {/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(confirm.text) &&
                    t("含控制字符 · ", "Control characters · ")}
                  {confirm.text.split(/\r\n|\r|\n/).length} {t("行", "lines")} ·{" "}
                  {confirm.text.length} {t("字符", "characters")}
                </span>
              </>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>{t("取消", "Cancel")}</AlertDialogCancel>
              <AlertDialogAction
                disabled={
                  confirm.text !== undefined &&
                  (!confirm.text ||
                    visible?.ticket !== confirm.tab.ticket ||
                    !connected)
                }
                onClick={() => {
                  if (confirm.text !== undefined) {
                    confirm.tab.terminal.current?.paste(confirm.text);
                    confirm.tab.terminal.current?.focus();
                  } else close(confirm.tab);
                }}
              >
                {confirm.text !== undefined
                  ? t("发送到终端", "Send to terminal")
                  : t("确认", "Confirm")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}
