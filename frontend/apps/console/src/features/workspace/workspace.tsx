import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Empty, EmptyTitle } from "@/shared/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Avatar, AvatarFallback } from "@/shared/ui/avatar";
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbSeparator,
  BreadcrumbPage,
} from "@/shared/ui/breadcrumb";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/shared/ui/input-group";
import { Separator } from "@/shared/ui/separator";
import { Label } from "@/shared/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { Spinner } from "@/shared/ui/spinner";
import { useConfirmation } from "./confirmation";
import { Panel } from "./panel";
import { labels } from "./messages";
import { tabs } from "./navigation";
import { Administration } from "./administration";
import { useState, useEffect, useRef, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Orbit,
  UsersRound,
  type LucideIcon,
  LogOut,
  ArrowRight,
  Server,
  UserRound,
  LockKeyhole,
  Globe2,
} from "lucide-react";
import { api, channel, type Tab, type Session } from "../../shared/api";
export type Props = {
  cluster?: string;
  tab: Tab;
  select: (cluster: string, tab: Tab) => void;
};
function Brand() {
  return (
    <div className="brand">
      <Orbit size={32} strokeWidth={1.8} />
      <span className="group-data-[collapsible=icon]:hidden">Meridian</span>
    </div>
  );
}

function WorkspaceMenuItem({
  icon: Icon,
  label,
  active,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { isMobile, state, setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="h-10 gap-3 px-3"
        isActive={active}
        aria-current={active ? "page" : undefined}
        disabled={disabled}
        tooltip={!isMobile && state === "collapsed" ? label : undefined}
        onClick={() => {
          setOpenMobile(false);
          onClick();
        }}
      >
        <Icon />
        <span>{label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function Workspace(props: Props) {
  const [lang, language] = useState<"zh" | "en">("zh");
  const t = labels[lang];
  const cache = useQueryClient();
  const auth = useQuery({
    queryKey: ["session"],
    queryFn: ({ signal }) => api<Session>("auth/session", {}, "", signal),
    refetchInterval: 30000,
  });
  const [failure, setFailure] = useState<
    "loginFailed" | "wrongOrigin" | "tooMany" | "serviceError" | "sessionError"
  >();
  const forbidden = auth.isError && auth.error.message === "403";
  useEffect(() => {
    if (
      forbidden &&
      location.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
    ) {
      // A preview proxy can assign any loopback port. Never forward credentials
      // through it or share the application's localhost cookie namespace.
      const url = new URL("http://meridian.localhost:8608/");
      url.search = location.search;
      location.replace(url);
    }
  }, [forbidden]);
  const [setup, show] = useState(false);
  const { confirmAction, confirmation, dismiss } = useConfirmation(
    lang === "zh",
  );
  const dirty = useRef(false);
  const s = auth.data;
  const target =
    s?.items.find((r) => r.scope.cluster === props.cluster) ?? s?.items[0];
  const key = [
    s?.login,
    s?.csrf.slice(0, 8),
    target?.scope.cluster,
    target?.epoch,
  ].join("/");
  useEffect(() => {
    const clear = () => {
      cache.clear();
      void auth.refetch();
    };
    const bc = new BroadcastChannel(channel);
    bc.onmessage = clear;
    window.addEventListener(channel, clear);
    return () => {
      bc.close();
      window.removeEventListener(channel, clear);
    };
  }, [cache]);
  useEffect(() => {
    show(false);
    dismiss();
    dirty.current = false;
    cache.removeQueries({
      predicate: (q) => q.queryKey[0] === "config" && q.queryKey[1] !== key,
    });
  }, [key, cache, dismiss]);
  useEffect(() => {
    if (auth.isError) cache.removeQueries({ queryKey: ["config"] });
  }, [auth.isError, cache]);
  async function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await api(
        "auth/signin",
        Object.fromEntries(new FormData(event.currentTarget)),
      );
      setFailure(undefined);
      cache.clear();
      const session = await auth.refetch();
      if (session.isSuccess) notify();
      else
        setFailure(
          session.error?.message === "401" ? "sessionError" : "serviceError",
        );
    } catch (error) {
      const status = error instanceof Error ? error.message : "";
      if (status === "401") setFailure("loginFailed");
      else if (status === "403") setFailure("wrongOrigin");
      else if (status === "429") setFailure("tooMany");
      else setFailure("serviceError");
    }
  }
  function notify() {
    const bc = new BroadcastChannel(channel);
    bc.postMessage("change");
    bc.close();
  }
  async function exit() {
    try {
      await api("auth/logout", {}, s?.csrf);
    } finally {
      cache.clear();
      notify();
      void auth.refetch();
    }
  }
  const switchTo = (id: string, tab: Tab) => {
    const navigate = () => {
      dirty.current = false;
      props.select(id, tab);
    };
    if (dirty.current) confirmAction(t.abandon, navigate);
    else navigate();
  };
  const locale = lang === "zh" ? "EN" : "中文";
  const toggleLanguage = () => language(lang === "zh" ? "en" : "zh");
  if (auth.isPending)
    return (
      <main className="grid min-h-dvh place-items-center">
        <Spinner aria-label={t.loading} />
      </main>
    );
  const loginError = forbidden
    ? t.wrongOrigin
    : failure
      ? t[failure]
      : auth.isError && auth.error.message !== "401"
        ? t.serviceError
        : undefined;
  if (!s || auth.isError)
    return (
      <div className="login">
        <div className="art">
          <Brand />
          <svg
            className="globe"
            viewBox="-260 -260 520 520"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
          >
            <circle r="244" strokeDasharray="1 7" />
            <circle r="211" opacity=".23" />
            <g transform="rotate(-26)" strokeWidth=".8">
              <circle r="172" />
              {Array.from({ length: 9 }, (_, i) => (
                <ellipse key={i} rx={(i + 1) * 17} ry="172" opacity=".46" />
              ))}
              {[-150, -120, -80, -40, 0, 40, 80, 120, 150].map((y) => (
                <ellipse
                  key={y}
                  cy={y}
                  rx={Math.sqrt(172 ** 2 - y ** 2)}
                  ry="13"
                  opacity=".38"
                />
              ))}
              <path d="M0 -211V211" />
            </g>
            <g transform="rotate(-24)">
              <ellipse rx="252" ry="66" />
              <circle cx="252" r="5" fill="currentColor" />
              <circle cx="-202" cy="39.5" r="4" fill="currentColor" />
            </g>
          </svg>
          <p>MERIDIAN &nbsp; / &nbsp; CONFIGURATION MANAGEMENT</p>
        </div>
        <form onSubmit={enter}>
          <Button
            type="button"
            variant="ghost"
            className="justify-self-end"
            onClick={toggleLanguage}
          >
            <Globe2 data-icon="inline-start" />
            {locale}
          </Button>
          <div className="flex flex-col gap-2">
            <h1>{t.title}</h1>
            <p className="text-sm text-muted-foreground">
              {lang === "zh"
                ? "使用管理账号进入配置工作空间"
                : "Use your management account to access the workspace."}
            </p>
          </div>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="login">{t.account}</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="login"
                  name="login"
                  required
                  autoComplete="username"
                  placeholder={
                    lang === "zh" ? "请输入账号" : "Enter your account"
                  }
                />
                <InputGroupAddon>
                  <UserRound />
                </InputGroupAddon>
              </InputGroup>
            </Field>
            <Field>
              <FieldLabel htmlFor="password">{t.password}</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="password"
                  placeholder={
                    lang === "zh" ? "请输入密码" : "Enter your password"
                  }
                  type="password"
                  required
                  name="password"
                  autoComplete="current-password"
                />
                <InputGroupAddon>
                  <LockKeyhole />
                </InputGroupAddon>
              </InputGroup>
            </Field>
            {loginError && (
              <Alert variant="destructive">
                <AlertDescription>{loginError}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" size="lg" disabled={forbidden}>
              {t.signin}
              <ArrowRight data-icon="inline-end" />
            </Button>
          </FieldGroup>
        </form>
      </div>
    );
  return (
    <SidebarProvider>
      <TooltipProvider>
        <Sidebar collapsible="icon">
          <SidebarHeader className="flex-row items-center justify-between px-5 py-5 group-data-[collapsible=icon]:px-2">
            <Brand />
            <SidebarTrigger
              className="md:hidden"
              aria-label={lang === "zh" ? "关闭侧边栏" : "Close sidebar"}
            />
          </SidebarHeader>
          <SidebarContent>
            <SidebarGroup className="px-3 group-data-[collapsible=icon]:px-2">
              <SidebarGroupLabel>{t.workspace}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu className="gap-1" aria-label={t.workspace}>
                  {tabs.map(([id, cn, en, Icon]) => (
                    <WorkspaceMenuItem
                      key={id}
                      icon={Icon}
                      label={lang === "zh" ? cn : en}
                      active={id === props.tab}
                      disabled={
                        !target ||
                        !target.capabilities.includes(
                          id === "audit" ? "audit" : "read",
                        )
                      }
                      onClick={() => switchTo(target!.scope.cluster, id)}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            {s.admin && (
              <SidebarGroup className="px-3 group-data-[collapsible=icon]:px-2">
                <SidebarGroupLabel>
                  {lang === "zh" ? "管理" : "Administration"}
                </SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    <WorkspaceMenuItem
                      icon={UsersRound}
                      label={lang === "zh" ? "项目与授权" : "Projects & grants"}
                      onClick={() => show(true)}
                    />
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            )}
          </SidebarContent>
          <SidebarFooter className="px-3 pb-4 group-data-[collapsible=icon]:px-2">
            <SidebarMenu className="gap-1">
              <WorkspaceMenuItem
                icon={Globe2}
                label={locale}
                onClick={toggleLanguage}
              />
            </SidebarMenu>
            <SidebarSeparator className="mx-0" />
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  size="lg"
                  className="group-data-[collapsible=icon]:justify-center"
                  onClick={exit}
                  aria-label={s.login + " · " + t.signout}
                  tooltip={t.signout}
                >
                  <Avatar className="group-data-[collapsible=icon]:hidden">
                    <AvatarFallback>
                      {s.login.slice(0, 1).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <span className="flex-1 truncate group-data-[collapsible=icon]:hidden">
                    {s.login}
                  </span>
                  <LogOut />
                  <span className="group-data-[collapsible=icon]:hidden">
                    {t.signout}
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </Sidebar>
      </TooltipProvider>
      <SidebarInset className="min-w-0">
        {confirmation}
        {setup && s.admin && (
          <Administration
            session={s}
            target={target}
            zh={lang === "zh"}
            close={() => show(false)}
            done={async () => {
              show(false);
              await auth.refetch();
              notify();
            }}
          />
        )}
        <header className="workspace-bar">
          <SidebarTrigger
            aria-label={lang === "zh" ? "切换侧边栏" : "Toggle sidebar"}
          />
          <Separator orientation="vertical" className="my-auto h-5" />
          <Breadcrumb aria-label={t.workspace}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <Server aria-hidden size={15} />
                {s.deployment}
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{t.workspace}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          <div className="scope-picker">
            <Label htmlFor="scope" className="max-lg:sr-only">
              {t.scope}
            </Label>
            <Select
              value={target?.scope.cluster ?? ""}
              disabled={!target}
              onValueChange={(id) => switchTo(id, "current")}
            >
              <SelectTrigger id="scope" className="max-w-full min-w-0">
                <SelectValue placeholder={t.unassigned} />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectGroup>
                  {s.items.map((r) => (
                    <SelectItem
                      key={r.scope.cluster}
                      value={r.scope.cluster}
                      data-cluster={r.scope.cluster}
                    >
                      {[
                        r.project,
                        r.environment,
                        r.application,
                        r.cluster,
                      ].join(" / ")}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {target?.production && (
              <Badge variant="destructive">{t.production}</Badge>
            )}
          </div>
        </header>
        {target ? (
          <Panel
            key={key + props.tab}
            {...props}
            target={target}
            csrf={s.csrf}
            lang={lang}
            scopeKey={key}
            dirty={(value) => (dirty.current = value)}
          />
        ) : (
          <Empty>
            <EmptyTitle>{t.unassigned}</EmptyTitle>
          </Empty>
        )}
      </SidebarInset>
    </SidebarProvider>
  );
}
