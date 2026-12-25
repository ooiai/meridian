import { useEffect, useRef, type MutableRefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import type { Machine } from "./ssh-dialog";

export type TabSession = {
  id: number;
  host: Machine;
  ticket: string;
  status: string;
  terminal: MutableRefObject<Terminal | null>;
};

export function TerminalScreen({
  tab,
  shown,
  size,
  modifier,
  release,
  status,
  paste,
}: {
  tab: TabSession;
  shown: boolean;
  size: number;
  modifier: string;
  release: () => void;
  status: (id: number, state: string) => void;
  paste: (tab: TabSession, text: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef({ shown, modifier, release, size, status, paste });
  latest.current = { shown, modifier, release, size, status, paste };
  const fit = useRef<() => void>(() => {});
  useEffect(() => {
    const el = root.current!;
    let stopped = false;
    let cleanup = () => {};
    async function start() {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
        import("@xterm/xterm/css/xterm.css"),
      ]);
      if (stopped) return;
      const term = new Terminal({
        fontSize: latest.current.size,
        fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
        cursorBlink: true,
        scrollback: 3000,
        allowProposedApi: false,
        allowTransparency: false,
        theme: {
          background: getComputedStyle(el).getPropertyValue("--sidebar").trim(),
          foreground: "#e6edf4",
          cursor: "#ffffff",
        },
      });
      tab.terminal.current = term;
      const sizing = new FitAddon();
      term.loadAddon(sizing);
      term.open(el);
      let ready = false;
      const sock = new WebSocket(
        location.origin.replace(/^http/, "ws") + "/apiv1/config/terminal",
      );
      sock.binaryType = "arraybuffer";
      const report = (state: string) => {
        if (!stopped) latest.current.status(tab.id, state);
      };
      const dimensions = () => ({
        cols: Math.min(500, term.cols),
        rows: Math.min(250, term.rows),
      });
      const resize = () => {
        if (el.clientWidth && el.clientHeight) sizing.fit();
      };
      fit.current = resize;
      resize();
      const observer = new ResizeObserver(resize);
      observer.observe(el);
      term.onResize(() => {
        if (ready && sock.readyState === 1)
          sock.send(JSON.stringify(dimensions()));
      });
      const write = (data: Uint8Array<ArrayBuffer>) => {
        if (!ready || sock.readyState !== 1) return;
        if (sock.bufferedAmount + data.length > 1024 * 1024) {
          sock.close();
          return;
        }
        for (let i = 0; i < data.length; i += 32768)
          sock.send(data.subarray(i, i + 32768));
      };
      const encoder = new TextEncoder();
      term.onData((text) => {
        const { modifier, release, shown } = latest.current;
        if (shown && modifier) release();
        if (shown && modifier === "Alt") text = "\x1b" + text;
        if (shown && modifier === "Ctrl" && /^[A-Za-z]$/.test(text))
          text = String.fromCharCode(text.toUpperCase().charCodeAt(0) - 64);
        write(encoder.encode(text));
      });
      term.onBinary((text) =>
        write(Uint8Array.from(text, (c) => c.charCodeAt(0))),
      );
      const intercept = (e: ClipboardEvent) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        const text = e.clipboardData?.getData("text/plain");
        if (text) latest.current.paste(tab, text);
      };
      el.addEventListener("paste", intercept, true);
      term.attachCustomKeyEventHandler((e) => {
        if (
          (e.metaKey || (e.ctrlKey && e.shiftKey)) &&
          e.key.toLowerCase() === "c" &&
          term.hasSelection()
        )
          return false;
        return true;
      });
      sock.onopen = () =>
        sock.send(JSON.stringify({ ticket: tab.ticket, size: dimensions() }));
      let ended = false,
        queue = 0;
      sock.onmessage = ({ data }) => {
        if (stopped) return;
        if (typeof data === "string") {
          ready = data === "connected";
          ended = !ready;
          report(data);
          if (ready) {
            sock.send(JSON.stringify(dimensions()));
            if (latest.current.shown) term.focus();
          } else if (data === "forbidden") term.reset();
          return;
        }
        if (!ready) return;
        queue += data.byteLength;
        if (queue > 4 * 1024 * 1024) {
          sock.close();
          return;
        }
        term.write(new Uint8Array(data), () => {
          queue -= data.byteLength;
        });
      };
      sock.onclose = () => {
        ready = false;
        if (!ended) report("disconnected");
      };
      const close = () => sock.close();
      window.addEventListener("pagehide", close);
      cleanup = () => {
        window.removeEventListener("pagehide", close);
        el.removeEventListener("paste", intercept, true);
        observer.disconnect();
        sock.close();
        term.dispose();
        tab.terminal.current = null;
      };
    }
    void start().catch(() => {
      if (!stopped) latest.current.status(tab.id, "disconnected");
    });
    return () => {
      stopped = true;
      cleanup();
    };
  }, [tab.id]);
  useEffect(() => {
    const term = tab.terminal.current;
    if (!term || !shown) return;
    term.options.fontSize = size;
    fit.current();
    term.focus();
  }, [shown, size, tab.terminal]);
  return (
    <div
      ref={root}
      className="size-full min-w-0 overflow-hidden"
      hidden={!shown}
    />
  );
}
