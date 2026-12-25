import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Keyboard, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import type { Terminal } from "@xterm/xterm";
import type { TabSession } from "./terminal-screen";

export function TerminalFind({
  tab,
  zh,
  close,
}: {
  tab: TabSession;
  zh: boolean;
  close: () => void;
}) {
  const [term, setTerm] = useState("");
  const [found, report] = useState(true);
  function find(text: string, reverse = false, incremental = false) {
    const engine = tab.search.current;
    if (!text) tab.terminal.current?.clearSelection();
    report(
      !text ||
        !!(reverse
          ? engine?.findPrevious(text)
          : engine?.findNext(text, { incremental })),
    );
  }
  function dismiss() {
    tab.terminal.current?.clearSelection();
    close();
    tab.terminal.current?.focus();
  }
  const label = zh ? "搜索终端输出" : "Search terminal output";
  return (
    <div className="flex min-w-0 items-center gap-1 border-b px-2 py-1">
      <Input
        autoFocus
        aria-label={label}
        placeholder={label}
        className="min-w-0 flex-1"
        value={term}
        onChange={(e) => {
          setTerm(e.target.value);
          find(e.target.value, false, true);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") dismiss();
          if (e.key === "Enter") find(term, e.shiftKey);
        }}
      />
      {!found && (
        <span role="status" className="text-xs text-muted-foreground">
          {zh ? "无匹配" : "No matches"}
        </span>
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={zh ? "上一处" : "Previous"}
        onClick={() => find(term, true)}
      >
        <ArrowUp />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={zh ? "下一处" : "Next"}
        onClick={() => find(term)}
      >
        <ArrowDown />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={zh ? "关闭搜索" : "Close search"}
        onClick={dismiss}
      >
        <X />
      </Button>
    </div>
  );
}

const keys = [
  ["Esc", "\x1b"],
  ["Tab", "\t"],
  ["Ctrl", ""],
  ["Alt", ""],
  ["←", "\x1b[D"],
  ["↑", "\x1b[A"],
  ["↓", "\x1b[B"],
  ["→", "\x1b[C"],
  ["^C", "\x03"],
  ["^D", "\x04"],
  ["^L", "\x0c"],
  ["^Z", "\x1a"],
  ["/", "/"],
  ["-", "-"],
  ["|", "|"],
  ["~", "~"],
];
export function TerminalKeys({
  term,
  zh,
  modifier,
  control,
}: {
  term: Terminal | null | undefined;
  zh: boolean;
  modifier: string;
  control: (m: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  const input = term?.textarea;
  useEffect(() => {
    const sync = () => setFocused(input === document.activeElement);
    sync();
    input?.addEventListener("focus", sync);
    input?.addEventListener("blur", sync);
    return () => {
      input?.removeEventListener("focus", sync);
      input?.removeEventListener("blur", sync);
    };
  }, [input]);
  const held = useRef(false);
  return (
    <div className="flex items-center gap-1 border-b p-1">
      <div className="grid min-w-0 flex-1 grid-cols-8 gap-0.5 sm:grid-cols-16">
        {keys.map(([name, value]) => (
          <Button
            key={name}
            size="sm"
            aria-label={name.startsWith("^") ? "Ctrl+" + name[1] : name}
            className="min-w-0 px-0"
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
      <Button
        variant="outline"
        size="icon"
        aria-label={
          focused
            ? zh
              ? "收起键盘"
              : "Hide keyboard"
            : zh
              ? "显示键盘"
              : "Show keyboard"
        }
        onPointerDown={(e) => {
          held.current = focused;
          e.preventDefault();
        }}
        onClick={() => {
          if (held.current || focused) term?.blur();
          else term?.focus();
          held.current = false;
        }}
      >
        <Keyboard />
      </Button>
    </div>
  );
}
