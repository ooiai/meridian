import { useEffect, useState } from "react";
import { cn } from "cn";
import { Box, ChevronsUpDown } from "lucide-react";
import type { Target } from "@/shared/api";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/shared/ui/command";
import { Label } from "@/shared/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { labels } from "./messages";

function scopeKey(item: Target) {
  return item.scope.cluster + "/" + item.epoch;
}

type Scope = Pick<
  Target,
  "project" | "environment" | "application" | "cluster" | "production"
>;

export function scopePath(item: Scope) {
  return [item.project, item.environment, item.application, item.cluster].join(
    " / ",
  );
}

function scopeName(item: Target, production: string) {
  return scopePath(item) + (item.production ? " · " + production : "");
}

function Environment({
  item,
  production,
}: {
  item: Scope;
  production: string;
}) {
  const dev = /^(dev|development)$/i.test(item.environment);
  const test = /^(test|testing|qa|staging)$/i.test(item.environment);
  return (
    <Badge
      variant={item.production ? "destructive" : dev ? "secondary" : "outline"}
      className={!item.production && test ? "scope-test" : undefined}
    >
      <span>
        {item.production && production + " · "}
        {item.environment}
      </span>
    </Badge>
  );
}

const scopeFrame = {
  variant: "outline",
  size: "lg",
  className:
    "scope-frame min-w-0 shrink gap-2 pr-2 text-foreground transition-colors",
} as const;

type ScopeProps = { target: Scope; zh: boolean };

function ScopeContent({ target, zh }: ScopeProps) {
  return (
    <>
      <Box aria-hidden className="size-4 shrink-0" />
      <span className="scope-summary">
        <span>{target.project}</span>
        <Environment
          item={target}
          production={labels[zh ? "zh" : "en"].production}
        />
        <span className="text-muted-foreground">
          {target.application} / {target.cluster}
        </span>
      </span>
    </>
  );
}

export function ScopeSummary(props: ScopeProps) {
  return (
    <span
      className={cn(
        buttonVariants(scopeFrame),
        "scope-details pointer-events-none max-w-full align-middle",
      )}
    >
      <ScopeContent {...props} />
    </span>
  );
}

export function scopeMessage(target: Scope, zh: boolean, message: string) {
  return (
    <span className="flex flex-col items-start gap-2">
      <ScopeSummary target={target} zh={zh} />
      <span>{message}</span>
    </span>
  );
}

export function ScopePicker({
  items,
  target,
  lang,
  onSelect,
}: {
  items: Target[];
  target?: Target;
  lang: keyof typeof labels;
  onSelect: (id: string) => void;
}) {
  const t = labels[lang];
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  // Track accepted navigation only. Resolve names and access from the live session.
  useEffect(() => {
    if (!target) {
      setOpen(false);
      setHistory([]);
      return;
    }
    const current = scopeKey(target);
    const allowed = new Set(items.map(scopeKey));
    setHistory((previous) =>
      [
        current,
        ...previous.filter((id) => id !== current && allowed.has(id)),
      ].slice(0, 3),
    );
  }, [target, items]);

  const recent = history
    .map((id) => items.find((item) => scopeKey(item) === id))
    .filter((item) => item !== undefined);
  const others = items.filter((item) => !recent.includes(item));

  function option(item: Target) {
    const id = item.scope.cluster;
    const active = id === target?.scope.cluster;
    const name = scopeName(item, t.production);
    return (
      <CommandItem
        key={id}
        value={id}
        keywords={[name]}
        aria-label={name}
        aria-current={active}
        data-checked={active}
        data-cluster={id}
        className="scope-option cursor-pointer gap-3 py-2"
        onSelect={() => {
          setOpen(false);
          if (!active) onSelect(id);
        }}
      >
        <Box aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
          <span className="font-medium">{item.project}</span>
          <span className="text-xs text-muted-foreground">
            {item.application} / {item.cluster}
          </span>
        </span>
        <Environment item={item} production={t.production} />
      </CommandItem>
    );
  }

  return (
    <div className="scope-picker">
      <Label htmlFor="scope" className="max-lg:sr-only">
        {t.scope}
      </Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id="scope"
            {...scopeFrame}
            role="combobox"
            aria-expanded={open}
            aria-label={t.scope}
            aria-description={target && scopeName(target, t.production)}
            disabled={!items.length}
          >
            {target ? (
              <ScopeContent target={target} zh={lang === "zh"} />
            ) : items.length ? (
              lang === "zh" ? (
                "请选择集群"
              ) : (
                "Select a cluster"
              )
            ) : (
              t.unassigned
            )}
            <ChevronsUpDown data-icon="inline-end" className="ml-auto" />
          </Button>
        </PopoverTrigger>
        {open && (
          <PopoverContent
            align="end"
            collisionPadding={12}
            aria-label={t.scope}
            className="w-[26rem] max-w-(--radix-popover-content-available-width) p-0"
          >
            <Command
              label={t.scopeSearch}
              filter={(_, query, keywords) => {
                const name = keywords?.[0]?.toLowerCase() ?? "";
                return query
                  .toLowerCase()
                  .trim()
                  .split(/\s+/)
                  .every((word) => name.includes(word))
                  ? 1
                  : 0;
              }}
            >
              <CommandInput placeholder={t.scopeSearch} />
              <CommandList className="max-h-[min(22rem,calc(var(--radix-popover-content-available-height)-3rem))] overscroll-contain">
                <CommandEmpty>{t.noMatch}</CommandEmpty>
                <CommandGroup heading={t.recent}>
                  {recent.map(option)}
                </CommandGroup>
                {others.length > 0 && (
                  <>
                    <CommandSeparator />
                    <CommandGroup heading={t.otherClusters}>
                      {others.map(option)}
                    </CommandGroup>
                  </>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        )}
      </Popover>
    </div>
  );
}
