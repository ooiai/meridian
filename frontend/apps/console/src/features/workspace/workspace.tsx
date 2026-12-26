import { TerminalPanel, LaunchTerminal } from "./terminal-panel";
import { ServerPanel } from "./server-panel";
import { ComposePanel } from "./compose-panel";
import { DockerPanel } from "./docker-panel";
import { Operations } from "./operations";
import { AlertCenter } from "./alert-center";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Empty, EmptyTitle } from "@/shared/ui/empty";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/shared/ui/field";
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
import { ScopePicker } from "./scope-picker";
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
import { useBlocker } from "@tanstack/react-router";
import { Confirmation, useConfirmation } from "./confirmation";
import { Panel } from "./panel";
import { labels } from "./messages";
import { tabs, sections } from "./navigation";
import { ProtectedWrites } from "./protected-writes";
import { LoginSlider } from "./login-slider";
import { PasswordInput, currentPassword } from "./password-input";
import { PasswordDialog } from "./password-dialog";
import { Directory } from "./directory";
import { Overview } from "./overview";
import { Notifications } from "./notifications";
import { useState, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { brandIcon } from "@/shared/brand";
import {
  type LucideIcon,
  LogOut,
  ArrowRight,
  Server,
  UserRound,
  LockKeyhole,
  Globe2,
} from "lucide-react";
import {
  api,
  ApiError,
  accessDenied,
  channel,
  type Tab,
  type Session,
} from "../../shared/api";
export type Props = {
  cluster?: string;
  tab: Tab;
  detail?: string;
  select: (cluster: string, tab: Tab, detail?: string) => void;
};
function Brand() {
  return (
    <div className="brand">
      {brandIcon()}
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
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();
  const item = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!active || (isMobile && !openMobile)) return;
    const frame = requestAnimationFrame(() =>
      item.current?.scrollIntoView({ block: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [active, isMobile, openMobile]);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="h-10 gap-3 px-3"
        ref={item}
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
  });
  const [failure, setFailure] = useState<
    | "loginFailed"
    | "accountInvalid"
    | "sliderFailed"
    | "passwordMin"
    | "wrongOrigin"
    | "tooMany"
    | "serviceError"
    | "sessionError"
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
  const providers = useQuery({
    queryKey: ["providers"],
    enabled: auth.isError && !forbidden,
    queryFn: ({ signal }) =>
      api<{ sso: boolean; slider: boolean; password_key?: string | null }>(
        "auth/providers",
        {},
        "",
        signal,
      ).then((config) => {
        if (typeof config.slider !== "boolean")
          throw Error("invalid login settings");
        return config;
      }),
    retry: false,
  });
  const [busy, begin] = useState(false);
  const loginForm = useRef<HTMLFormElement>(null);
  const [pending, setPending] = useState<{
    method: "signin" | "sso";
    login: string;
  }>();
  const blocked = forbidden || busy || !providers.isSuccess;
  function credentialsChanged() {
    setPending(undefined);
    setFailure(undefined);
  }
  const [password, setPassword] = useState<"edit" | "saved">();
  const [terminalRequest, requestTerminal] = useState<{ id: string }>();
  const [logoutFailed, setLogoutFailed] = useState(false);
  const { confirmAction, confirmation, dismiss } = useConfirmation(
    lang === "zh",
  );
  const dirty = useRef(false);
  const blocker = useBlocker({
    shouldBlockFn: () => dirty.current,
    enableBeforeUnload: () => dirty.current,
    withResolver: true,
  });
  const broadcast = useRef<BroadcastChannel | null>(null);
  const [denied, setDenied] = useState(false);
  const s = auth.data;
  const target = props.cluster
    ? s?.items.find((r) => r.scope.cluster === props.cluster)
    : s?.items[0];
  const key = [
    s?.login,
    s?.admin,
    s?.owner,
    s?.csrf.slice(0, 8),
    target?.scope.cluster,
    target?.epoch,
    target?.capabilities.join(","),
  ].join("/");
  useEffect(() => {
    const deny = () => {
      requestTerminal(undefined);
      // Unmount protected content before rechecking access. Never replay a denied request.
      dirty.current = false;
      setPassword(undefined);
      setDenied(true);
      void auth.refetch({ cancelRefetch: false });
    };
    const clear = () => {
      requestTerminal(undefined);
      setPending(undefined);
      setDenied(false);
      cache.clear();
      void auth.refetch();
    };
    const bc = new BroadcastChannel(channel);
    broadcast.current = bc;
    bc.onmessage = clear;
    window.addEventListener(channel, clear);
    window.addEventListener(accessDenied, deny);
    return () => {
      bc.close();
      window.removeEventListener(channel, clear);
      window.removeEventListener(accessDenied, deny);
    };
  }, [cache]);
  useEffect(() => {
    setLogoutFailed(false);
    setPassword(undefined);
    dismiss();
    dirty.current = false;
    cache.removeQueries({
      predicate: (q) => q.queryKey[0] === "config" && q.queryKey[1] !== key,
    });
  }, [key, cache, dismiss, props.tab]);
  useEffect(() => {
    if (auth.isError || denied) cache.removeQueries({ queryKey: ["config"] });
  }, [auth.isError, denied, cache]);
  useEffect(() => {
    setDenied(false);
  }, [props.cluster, props.tab, props.detail, auth.isError]);
  async function enter(method: "signin" | "sso", proof?: string) {
    if (blocked || !loginForm.current) return;
    const form = new FormData(loginForm.current);
    const login = method === "signin" ? String(form.get("login")) : "";
    const raw = String(form.get("password"));
    if (method === "signin") {
      if (!/^[a-z][a-z0-9-]{0,62}$/.test(login)) {
        setFailure("accountInvalid");
        return;
      }
      if (raw.length < 8 && new TextEncoder().encode(raw).length < 14) {
        setFailure("passwordMin");
        return;
      }
    }
    setFailure(undefined);
    if (providers.data.slider && !proof) {
      setPending({ method, login });
      return;
    }
    begin(true);
    try {
      if (method === "sso") {
        const { url } = await api<{ url: string }>(
          "auth/start",
          proof ? { login, proof } : {},
        );
        location.assign(url);
        return;
      }
      await api("auth/signin", {
        login,
        password: await currentPassword(raw, providers.data.password_key),
        proof,
      });
      cache.clear();
      const session = await auth.refetch();
      if (session.isSuccess) notify();
      else
        setFailure(
          session.error?.message === "401" ? "sessionError" : "serviceError",
        );
    } catch (error) {
      const status = error instanceof Error ? error.message : "";
      if (error instanceof ApiError && error.code === "slider_invalid") {
        setFailure("sliderFailed");
        void providers.refetch();
      } else if (status === "401" && method === "signin")
        setFailure("loginFailed");
      else if (status === "403") setFailure("wrongOrigin");
      else if (status === "429") setFailure("tooMany");
      else setFailure("serviceError");
    } finally {
      setPending(undefined);
      begin(false);
    }
  }
  function notify() {
    broadcast.current?.postMessage("change");
  }
  async function exit() {
    try {
      await api("auth/logout", {}, s?.csrf);
    } catch (error) {
      if (!(error instanceof Error && error.message === "401")) {
        setLogoutFailed(true);
        return;
      }
    }
    cache.clear();
    notify();
    void auth.refetch();
  }
  const active =
    props.tab === "schema" || props.tab === "source" ? "current" : props.tab;
  const global =
    active === "projects" ||
    active === "members" ||
    active === "operations" ||
    active === "servers" ||
    active === "ssh" ||
    active === "terminal" ||
    active === "docker" ||
    active === "compose";
  const switchTo = (id: string, tab: Tab) => {
    if (tab === props.tab && !props.detail && id === target?.scope.cluster)
      return;
    props.select(id, tab);
  };
  const locale = lang === "zh" ? "EN" : "中文";
  const toggleLanguage = () => language(lang === "zh" ? "en" : "zh");
  if (auth.isPending)
    return (
      <main className="grid min-h-dvh place-items-center">
        <Spinner aria-label={t.loading} />
      </main>
    );
  const credentialError =
    failure === "loginFailed" || failure === "passwordMin";
  const loginError = forbidden
    ? t.wrongOrigin
    : failure
      ? t[failure]
      : providers.isError || (auth.isError && auth.error.message !== "401")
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
        <form
          ref={loginForm}
          onSubmit={(event) => {
            event.preventDefault();
            void enter("signin");
          }}
        >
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
            <Field data-invalid={failure === "accountInvalid" || undefined}>
              <FieldLabel htmlFor="login">{t.account}</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="login"
                  name="login"
                  onChange={credentialsChanged}
                  disabled={busy}
                  aria-invalid={failure === "accountInvalid" || undefined}
                  aria-describedby={
                    failure === "accountInvalid" ? "account-error" : undefined
                  }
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
              {failure === "accountInvalid" && (
                <FieldError id="account-error">{loginError}</FieldError>
              )}
            </Field>
            <Field data-invalid={credentialError || undefined}>
              <FieldLabel htmlFor="password">{t.password}</FieldLabel>
              <PasswordInput
                login
                zh={lang === "zh"}
                id="password"
                onChange={credentialsChanged}
                aria-invalid={credentialError || undefined}
                aria-describedby={credentialError ? "signin-error" : undefined}
                placeholder={
                  lang === "zh" ? "请输入密码" : "Enter your password"
                }
                disabled={busy}
                required
                name="password"
                autoComplete="current-password"
              />
              {credentialError && (
                <FieldError id="signin-error">{loginError}</FieldError>
              )}
            </Field>
            {pending && providers.data?.slider && (
              <LoginSlider
                key={pending.method}
                login={pending.login}
                zh={lang === "zh"}
                verified={busy}
                onProof={(proof) => void enter(pending.method, proof)}
              />
            )}
            {!loginError &&
              new URLSearchParams(location.search).get("sso") === "failed" && (
                <Alert variant="destructive">
                  <AlertDescription>
                    {lang === "zh"
                      ? "企业登录未完成，请重试或检查账号绑定。"
                      : "Sign-in failed. Retry or check your account mapping."}
                  </AlertDescription>
                </Alert>
              )}
            {loginError && !credentialError && failure !== "accountInvalid" && (
              <Alert variant="destructive">
                <AlertDescription>{loginError}</AlertDescription>
              </Alert>
            )}
            {providers.isError && (
              <Button
                type="button"
                variant="outline"
                onClick={() => void providers.refetch()}
              >
                {lang === "zh"
                  ? "重新获取登录设置"
                  : "Retry loading sign-in settings"}
              </Button>
            )}
            <Button
              type="submit"
              size="lg"
              disabled={blocked || pending?.method === "signin"}
            >
              {t.signin}
              {busy ? (
                <Spinner data-icon="inline-end" />
              ) : (
                <ArrowRight data-icon="inline-end" />
              )}
            </Button>
            {providers.data?.sso && (
              <Button
                type="button"
                size="lg"
                variant="outline"
                disabled={blocked || pending?.method === "sso"}
                onClick={() => void enter("sso")}
              >
                {lang === "zh" ? "企业单点登录" : "Single sign-on"}
              </Button>
            )}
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
              className="lg:hidden"
              aria-label={lang === "zh" ? "关闭侧边栏" : "Close sidebar"}
            />
          </SidebarHeader>
          <SidebarContent>
            {sections.map(([cn, en, ids]) => {
              const visible = tabs.filter(
                ([id]) =>
                  ids.some((key) => key === id) &&
                  (s.admin ||
                    (s.owner && (id === "members" || id === "projects")) ||
                    (id !== "projects" &&
                      id !== "members" &&
                      id !== "servers" &&
                      id !== "ssh" &&
                      id !== "terminal" &&
                      id !== "docker" &&
                      id !== "compose" &&
                      id !== "operations" &&
                      id !== "notifications")),
              );
              if (!visible.length) return null;
              const heading = lang === "zh" ? cn : en;
              return (
                <SidebarGroup
                  key={en}
                  className="px-3 py-1 group-data-[collapsible=icon]:px-2"
                >
                  {heading && (
                    <SidebarGroupLabel className="pointer-events-none">
                      {heading}
                    </SidebarGroupLabel>
                  )}
                  <SidebarGroupContent>
                    <SidebarMenu
                      className="gap-1"
                      aria-label={heading || t.workspace}
                    >
                      {visible.map(([id, zh, label, Icon]) => (
                        <WorkspaceMenuItem
                          key={id}
                          icon={Icon}
                          label={lang === "zh" ? zh : label}
                          active={id === active}
                          disabled={
                            id !== "overview" &&
                            id !== "servers" &&
                            id !== "ssh" &&
                            id !== "terminal" &&
                            id !== "docker" &&
                            id !== "compose" &&
                            id !== "operations" &&
                            id !== "projects" &&
                            id !== "members" &&
                            !target?.capabilities.includes(
                              id === "audit" ? "audit" : "read",
                            )
                          }
                          onClick={() =>
                            switchTo(target?.scope.cluster ?? "", id)
                          }
                        />
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              );
            })}
          </SidebarContent>
          <SidebarFooter className="px-3 pb-4 group-data-[collapsible=icon]:px-2">
            <SidebarMenu className="account-tools gap-1">
              <WorkspaceMenuItem
                icon={LockKeyhole}
                label={lang === "zh" ? "修改密码" : "Change password"}
                onClick={() => setPassword("edit")}
              />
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
                  onClick={() =>
                    confirmAction(
                      (lang === "zh"
                        ? "确认退出账号 " + s.login + "？"
                        : "Sign out of " + s.login + "?") +
                        (dirty.current
                          ? lang === "zh"
                            ? "未发布的修改将丢失。"
                            : " Unpublished edits will be lost."
                          : ""),
                      exit,
                      lang === "zh" ? "退出登录" : "Sign out",
                    )
                  }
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
        {blocker.status === "blocked" && (
          <Confirmation
            zh={lang === "zh"}
            message={t.abandon}
            proceed={blocker.proceed}
            dismiss={blocker.reset}
          />
        )}
        {password === "edit" && (
          <PasswordDialog
            mode="change"
            passwordKey={s.password_key}
            login={s.login}
            zh={lang === "zh"}
            close={() => setPassword(undefined)}
            save={async (data) => {
              await api(
                "auth/password",
                {
                  current: data.current,
                  password: data.password,
                },
                s.csrf,
              );
              setPassword("saved");
            }}
          />
        )}
        {password === "saved" && (
          <Alert>
            <AlertDescription className="flex items-center justify-between">
              {lang === "zh"
                ? "密码已修改，其他会话已失效。"
                : "Password updated. Other sessions have ended."}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setPassword(undefined)}
              >
                {lang === "zh" ? "知道了" : "Dismiss"}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {logoutFailed && (
          <Alert variant="destructive">
            <AlertDescription>
              {lang === "zh"
                ? "退出失败，请重试"
                : "Sign out failed. Try again."}
            </AlertDescription>
          </Alert>
        )}
        <header className="workspace-bar" data-global={global}>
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
                <BreadcrumbPage>
                  {tabs.find(([id]) => id === active)?.[lang === "zh" ? 1 : 2]}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          {!global && (
            <ScopePicker
              key={[s.deployment, s.login, s.csrf.slice(0, 8)].join("/")}
              items={s.items}
              target={target}
              lang={lang}
              onSelect={(id) => switchTo(id, !target ? "overview" : props.tab)}
            />
          )}
        </header>
        {s.admin && !denied && (
          <ProtectedWrites
            key={s.csrf + s.deployment}
            session={s}
            zh={lang === "zh"}
          >
            <TerminalPanel
              scopeKey={key}
              active={active === "terminal"}
              session={s}
              zh={lang === "zh"}
              request={terminalRequest}
              consume={() => requestTerminal(undefined)}
            />
          </ProtectedWrites>
        )}
        <ProtectedWrites
          key={JSON.stringify([key, props.tab, props.detail])}
          session={s}
          zh={lang === "zh"}
        >
          {denied ? (
            <Empty>
              <EmptyTitle>
                {lang === "zh"
                  ? "当前操作权限不足，请核对访问权限。"
                  : "Access denied. Check your permissions."}
              </EmptyTitle>
              <Button
                variant="outline"
                disabled={auth.isFetching}
                onClick={() => setDenied(false)}
              >
                {lang === "zh" ? "重试" : "Retry"}
              </Button>
            </Empty>
          ) : props.tab === "terminal" ||
            props.tab === "operations" ||
            props.tab === "servers" ||
            props.tab === "ssh" ||
            props.tab === "docker" ||
            props.tab === "compose" ? (
            s.admin ? (
              <LaunchTerminal.Provider
                value={(id) => {
                  requestTerminal({ id });
                  switchTo(target?.scope.cluster ?? "", "terminal");
                }}
              >
                {props.tab === "terminal" ? null : props.tab === "servers" ||
                  props.tab === "ssh" ? (
                  <ServerPanel
                    key={key + props.tab}
                    section={props.tab}
                    session={s}
                    zh={lang === "zh"}
                    scopeKey={key}
                  />
                ) : props.tab === "compose" ? (
                  <ComposePanel session={s} scopeKey={key} zh={lang === "zh"} />
                ) : props.tab === "docker" ? (
                  <DockerPanel session={s} scopeKey={key} zh={lang === "zh"} />
                ) : (
                  <Operations session={s} scopeKey={key} zh={lang === "zh"} />
                )}
              </LaunchTerminal.Provider>
            ) : (
              <Empty>
                <EmptyTitle>
                  {lang === "zh"
                    ? "需要平台管理员权限"
                    : "Administrator access required"}
                </EmptyTitle>
              </Empty>
            )
          ) : props.tab === "projects" || props.tab === "members" ? (
            s.admin || s.owner ? (
              <Directory
                key={s.login + s.csrf.slice(0, 8) + props.tab + props.detail}
                detail={props.detail}
                open={(detail) =>
                  props.select(
                    target?.scope.cluster ?? "",
                    props.tab,
                    detail || undefined,
                  )
                }
                scopeKey={key}
                tab={props.tab}
                session={s}
                target={target}
                zh={lang === "zh"}
                select={switchTo}
                changed={async () => {
                  await auth.refetch();
                  notify();
                }}
              />
            ) : (
              <Empty>
                <EmptyTitle>
                  {lang === "zh"
                    ? "需要平台管理员权限"
                    : "Administrator access required"}
                </EmptyTitle>
              </Empty>
            )
          ) : props.cluster && !target ? (
            <Empty>
              <EmptyTitle>
                {lang === "zh"
                  ? "该集群不存在或访问权限已失效"
                  : "Cluster unavailable or access revoked"}
              </EmptyTitle>
              {s.items.length > 0 && (
                <p>
                  {lang === "zh"
                    ? "请从顶部重新选择有权访问的集群。"
                    : "Select an available cluster above."}
                </p>
              )}
            </Empty>
          ) : props.tab === "alerts" ? (
            target?.capabilities.includes("read") ? (
              <AlertCenter
                key={key}
                scopeKey={key}
                session={s}
                target={target}
                zh={lang === "zh"}
              />
            ) : (
              <Empty>
                <EmptyTitle>{t.unassigned}</EmptyTitle>
              </Empty>
            )
          ) : props.tab === "notifications" ? (
            s.admin && target?.capabilities.includes("read") ? (
              <Notifications
                scopeKey={key}
                session={s}
                target={target}
                zh={lang === "zh"}
              />
            ) : (
              <Empty>
                <EmptyTitle>
                  {lang === "zh"
                    ? "需要平台管理员和集群读取权限"
                    : "Administrator and cluster read access required"}
                </EmptyTitle>
              </Empty>
            )
          ) : props.tab === "overview" ? (
            <Overview
              key={key}
              scopeKey={key}
              session={s}
              target={target}
              lang={lang}
              select={switchTo}
              refreshAccess={() => void auth.refetch()}
            />
          ) : target ? (
            <Panel
              key={key + props.tab}
              tab={props.tab}
              navigate={(tab) => switchTo(target.scope.cluster, tab)}
              target={target}
              sources={s.items}
              deployment={s.deployment}
              admin={s.admin}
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
        </ProtectedWrites>
      </SidebarInset>
    </SidebarProvider>
  );
}
