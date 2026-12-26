import { useEffect, useRef, type MutableRefObject } from "react";
import type { SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import type { Machine } from "./ssh-dialog";

export type TabSession = {
  id: number;
  host: Machine;
  ticket: string;
  grant: import("./terminal-channel").Grant;
  worker: Worker;
  title?: string;
  flow?: boolean;
  metrics?: boolean;
  sample?: { rtt_ms: number; seconds: number };
  attempt: number;
  warning?: boolean;
  dimensions?: string;
  search: MutableRefObject<SearchAddon | null>;
  status: string;
  terminal: MutableRefObject<Terminal | null>;
};

export function TerminalScreen({
  tab,
  shown,
  selected,
  size,
  modifier,
  release,
  shortcut,
  status,
  paste,
}: {
  tab: TabSession;
  shown: boolean;
  selected: boolean;
  size: number;
  modifier: string;
  release: () => void;
  shortcut: (key: string) => void;
  status: (id: number, state: Partial<TabSession>) => void;
  paste: (tab: TabSession, text: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef({
    selected,
    modifier,
    release,
    size,
    status,
    paste,
    shortcut,
  });
  latest.current = {
    selected,
    modifier,
    release,
    size,
    status,
    paste,
    shortcut,
  };
  const currentTicket = useRef(tab.ticket);
  currentTicket.current = tab.ticket;
  const previous = useRef("");
  const fit = useRef<() => void>(() => {});
  useEffect(() => {
    const el = root.current!;
    let stopped = false;
    let cleanup = () => {};
    async function start() {
      const [{ Terminal }, { FitAddon }, { SearchAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
        import("@xterm/addon-search"),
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
      const search = new SearchAddon();
      term.loadAddon(search);
      tab.search.current = search;
      term.open(el);
      if (previous.current) {
        term.write(previous.current);
        previous.current = "";
      }
      let ready = false;
      const sock = new WebSocket(
        location.origin.replace(/^http/, "ws") + "/apiv1/config/terminal",
      );
      sock.binaryType = "arraybuffer";
      const worker = tab.worker;
      let outstanding = 0;
      const send = (plain: string | Uint8Array) => {
        outstanding += plain.length;
        worker.postMessage({ plain });
      };
      const report = (state: string) => {
        if (!stopped)
          latest.current.status(tab.id, { status: state, warning: false });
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
      const measure = () =>
        latest.current.status(tab.id, {
          dimensions: term.cols + " × " + term.rows,
        });
      measure();
      term.onResize(() => {
        measure();
        if (ready && sock.readyState === 1) send(JSON.stringify(dimensions()));
      });
      const write = (data: Uint8Array<ArrayBuffer>) => {
        if (!ready || sock.readyState !== 1) return;
        if (outstanding + sock.bufferedAmount + data.length > 1024 * 1024) {
          ended = true;
          report("congestion");
          sock.close();
          return;
        }
        for (let i = 0; i < data.length; i += 32768)
          send(data.subarray(i, i + 32768));
      };
      // Reflow after a search or pane resize can leave xterm above the prompt.
      // Wait for viewport layout, and never pull a reader out of scrollback.
      let followInput = false;
      let scrollFrame = 0;
      const reading = () => {
        followInput = false;
      };
      el.addEventListener("wheel", reading, { passive: true });
      el.addEventListener("pointerdown", reading, true);
      term.onSelectionChange(() => {
        if (term.hasSelection()) reading();
      });
      term.onWriteParsed(() => {
        const buffer = term.buffer.active;
        if (!followInput || scrollFrame || buffer.viewportY === buffer.baseY)
          return;
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = 0;
          if (followInput && latest.current.selected && !term.hasSelection())
            term.scrollToBottom();
        });
      });
      const encoder = new TextEncoder();
      term.onData((text) => {
        const { modifier, release, selected } = latest.current;
        if (selected) followInput = true;
        if (selected && modifier) release();
        if (selected && modifier === "Alt") text = "\x1b" + text;
        if (selected && modifier === "Ctrl" && /^[A-Za-z]$/.test(text))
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
        const key = e.key.toLowerCase();
        if (e.shiftKey && key === "pageup") reading();
        if (
          e.isComposing ||
          !(e.metaKey || (e.ctrlKey && e.shiftKey)) ||
          !["c", "v", "f"].includes(key)
        )
          return true;
        if (key === "v") return false; // Native paste event is intercepted above.
        e.preventDefault();
        if (e.type === "keydown") latest.current.shortcut(key);
        return false;
      });
      sock.onopen = () => {
        if (!stopped)
          worker.postMessage({
            grant: tab.grant,
            hello: {
              size: dimensions(),
              flow: tab.flow,
              metrics: tab.metrics,
            },
          });
      };
      let ended = false,
        queue = 0,
        parsed = 0;
      const receive = (data: string | Uint8Array<ArrayBuffer>) => {
        if (stopped) return;
        if (typeof data === "string") {
          if (ready && tab.metrics && data.startsWith("{")) {
            const sample = JSON.parse(data);
            if (
              Number.isSafeInteger(sample.rtt_ms) &&
              Number.isSafeInteger(sample.seconds)
            )
              latest.current.status(tab.id, { sample });
            return;
          }
          if (data === "idle_warning") {
            latest.current.status(tab.id, { warning: true });
            return;
          }
          const wasReady = ready;
          ready = data === "connected";
          ended = !ready;
          report(data);
          if (ready && !wasReady) {
            send(JSON.stringify(dimensions()));
            if (latest.current.selected) term.focus();
          } else if (data === "forbidden") term.reset();
          return;
        }
        if (!ready) return;
        queue += data.byteLength;
        if (queue > 4 * 1024 * 1024) {
          ended = true;
          report("congestion");
          sock.close();
          return;
        }
        term.write(data, () => {
          queue -= data.byteLength;
          if (ready && !stopped && tab.flow && sock.readyState === 1) {
            parsed += data.byteLength;
            if (parsed >= 65536) {
              send(JSON.stringify({ ack: parsed }));
              parsed = 0;
            }
          }
        });
      };
      const finish = () => {
        ready = false;
        worker.terminate();
        if (!ended) report("disconnected");
      };
      const abort = () => {
        sock.close();
        finish();
      };
      worker.onerror = abort;
      worker.onmessage = ({ data }) => {
        if (stopped) return;
        if (data.error) return abort();
        if (data.closed) return finish();
        if (data.packet) {
          outstanding = Math.max(0, outstanding - data.consumed);
          if (sock.readyState === 1) sock.send(data.packet);
        } else receive(data.plain);
      };
      sock.onmessage = ({ data }) => {
        if (!(data instanceof ArrayBuffer) || data.byteLength > 65535)
          return abort();
        worker.postMessage({ packet: data }, [data]);
      };
      // Drain the authenticated close reason before reporting a broken link.
      sock.onclose = () => worker.postMessage({ close: true });
      const close = () => sock.close();
      window.addEventListener("pagehide", close);
      cleanup = () => {
        window.removeEventListener("pagehide", close);
        el.removeEventListener("paste", intercept, true);
        observer.disconnect();
        cancelAnimationFrame(scrollFrame);
        el.removeEventListener("pointerdown", reading, true);
        el.removeEventListener("wheel", reading);
        sock.close();
        // Carry visible text only into the next shell. Never replay escape sequences or input.
        if (currentTicket.current !== tab.ticket) {
          const buffer = term.buffer.normal;
          const lines = [];
          for (let i = 0; i < buffer.length; i++)
            lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
          previous.current =
            lines
              .join("\r\n")
              .trimEnd()
              .replace(/[\x00-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "") +
            "\r\n──────────────\r\n";
        }
        term.dispose();
        tab.search.current = null;
        tab.terminal.current = null;
      };
    }
    void start().catch(() => {
      tab.worker.terminate();
      if (!stopped) latest.current.status(tab.id, { status: "disconnected" });
    });
    return () => {
      stopped = true;
      tab.worker.terminate();
      cleanup();
    };
  }, [tab.ticket]);
  useEffect(() => {
    const term = tab.terminal.current;
    if (!term || !shown) return;
    term.options.fontSize = size;
    fit.current();
    if (selected) term.focus();
  }, [shown, selected, size, tab.terminal]);
  return (
    <div
      ref={root}
      className="size-full min-w-0 overflow-hidden"
      hidden={!shown}
    />
  );
}
