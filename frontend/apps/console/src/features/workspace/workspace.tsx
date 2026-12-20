import { Panel } from "./panel";
import { labels } from "./messages";
import { tabs } from "./navigation";
import { Administration } from "./administration";
import { useState, useEffect, useRef, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Orbit,
  KeyRound,
  LogOut,
  ArrowRight,
  ChevronRight,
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
      <Orbit size={30} strokeWidth={1.8} />
      Meridian
    </div>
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
    dirty.current = false;
    cache.removeQueries({
      predicate: (q) => q.queryKey[0] === "config" && q.queryKey[1] !== key,
    });
  }, [key, cache]);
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
    if (!dirty.current || confirm(t.abandon)) {
      dirty.current = false;
      props.select(id, tab);
    }
  };
  const locale = (
    <button
      className="ghost"
      onClick={() => language(lang === "zh" ? "en" : "zh")}
    >
      <Globe2 size={16} />
      {lang === "zh" ? "EN" : "中文"}
    </button>
  );
  if (auth.isPending) return <main>{t.loading}…</main>;
  if (!s || auth.isError)
    return (
      <div className="login">
        <div className="art">
          <Brand />
          <div className="orb" />
          <p>
            CONFIGURATION
            <br />
            MANAGEMENT
          </p>
        </div>
        <form onSubmit={enter}>
          {locale}
          <h1>{t.title}</h1>
          <label>
            {t.account}
            <input name="login" required autoComplete="username" />
          </label>
          <label>
            {t.password}
            <input
              type="password"
              required
              name="password"
              autoComplete="current-password"
            />
          </label>
          {forbidden ? (
            <p role="alert">{t.wrongOrigin}</p>
          ) : failure ? (
            <p role="alert">{t[failure]}</p>
          ) : auth.isError && auth.error.message !== "401" ? (
            <p role="alert">{t.serviceError}</p>
          ) : null}
          <button className="primary" disabled={forbidden}>
            {t.signin}
            <ArrowRight size={18} />
          </button>
        </form>
      </div>
    );
  return (
    <div className="shell">
      <aside>
        <Brand />
        <small>{t.workspace}</small>
        {tabs.map(([id, cn, en, Icon]) => (
          <button
            key={id}
            className={id === props.tab ? "selected" : ""}
            disabled={
              !target ||
              !target.capabilities.includes(id === "audit" ? "audit" : "read")
            }
            onClick={() => switchTo(target!.scope.cluster, id)}
          >
            <Icon size={18} />
            {lang === "zh" ? cn : en}
          </button>
        ))}
        {s.admin && (
          <button onClick={() => show(true)}>
            <KeyRound size={18} />
            {lang === "zh" ? "项目与授权" : "Projects & grants"}
          </button>
        )}
        <footer>
          {locale}
          <button onClick={exit}>
            <LogOut size={16} />
            {s.login} · {t.signout}
          </button>
        </footer>
      </aside>
      <main>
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
        <header>
          <span>{s.deployment}</span>
          <ChevronRight size={15} />
          <label>
            {t.scope}
            <select
              value={target?.scope.cluster ?? ""}
              onChange={(e) => switchTo(e.target.value, "current")}
            >
              {s.items.map((r) => (
                <option key={r.scope.cluster} value={r.scope.cluster}>
                  {[r.project, r.environment, r.application, r.cluster].join(
                    " / ",
                  )}
                </option>
              ))}
            </select>
          </label>
          {target?.production && <strong>{t.production}</strong>}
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
          <h2>{t.unassigned}</h2>
        )}
      </main>
    </div>
  );
}
