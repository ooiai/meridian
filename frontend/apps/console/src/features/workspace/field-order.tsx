import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, GripVertical, ListOrdered } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/shared/ui/dialog";
import { GroupDisclosure, GroupToggle } from "./group-disclosure";
import { VerificationCancelled } from "./password-dialog";

type Group = { group: string; names: string[] };
type Position = { parent?: number; index: number };

function move<T>(items: T[], from: number, to: number) {
  const next = items.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function targetAt(
  { clientX, clientY }: { clientX: number; clientY: number },
  parent?: number,
) {
  const el = document.elementFromPoint(clientX, clientY);
  const group =
    el?.closest<HTMLElement>("[data-order-group]")?.dataset.orderGroup;
  if (group === undefined) return;
  if (parent === undefined) return Number(group);
  if (parent !== Number(group)) return;
  const field =
    el?.closest<HTMLElement>("[data-order-field]")?.dataset.orderField;
  if (field !== undefined) return Number(field);
}

export function FieldOrder({
  groups,
  paths,
  save,
  disabled,
  zh,
}: {
  groups: Group[];
  paths: string[];
  save: (expected: string[], order: string[]) => Promise<void>;
  disabled: boolean;
  zh: boolean;
}) {
  const [draft, setDraft] = useState<{ groups: Group[]; original: string[] }>();
  const [opened, setOpened] = useState(new Set<string>());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState<Position>();
  const [over, setOver] = useState<number>();
  const list = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ clientX: number; clientY: number } | null>(null);
  const title = zh ? "调整顺序" : "Reorder";

  // Keep scrolling long lists even while the pointer rests at the edge.
  useEffect(() => {
    const container = list.current;
    if (!drag || !container) return;
    let frame: number;
    function scroll() {
      const point = pointer.current;
      if (point && container) {
        const { top, bottom } = container.getBoundingClientRect();
        const y = point.clientY;
        if (y < top + 32 || y > bottom - 32) {
          container.scrollTop += y < top + 32 ? -8 : 8;
          setOver(targetAt(point, drag?.parent));
        }
      }
      frame = requestAnimationFrame(scroll);
    }
    frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [drag]);

  function reorder({ parent, index }: Position, to: number) {
    if (!draft || index === to) return;
    const rows = draft.groups;
    if (parent === undefined) {
      setDraft({ ...draft, groups: move(rows, index, to) });
    } else {
      const next = rows.slice();
      const row = rows[parent];
      next[parent] = { ...row, names: move(row.names, index, to) };
      setDraft({ ...draft, groups: next });
    }
  }

  function marker(index: number, parent?: number) {
    if (!drag || drag.parent !== parent) return "";
    if (drag.index === index) return "opacity-50";
    if (index !== over) return "";
    return (
      "after:pointer-events-none after:absolute after:inset-x-0 after:h-0.5 after:bg-primary " +
      (index < drag.index ? "after:top-0" : "after:bottom-0")
    );
  }

  function row({ group, names }: Group, i: number, j?: number) {
    const path = j === undefined ? group : group + "." + names[j];
    const index = j ?? i;
    const parent = j === undefined ? undefined : i;
    const length = j === undefined ? groups.length : names.length;
    const movable = length > 1;
    const position = { parent, index };
    return (
      <div
        key={path}
        data-order-field={j}
        className={
          j === undefined
            ? "order-group flex items-center pr-1"
            : "relative flex items-center gap-2 py-1 pr-1 pl-8 " + marker(j, i)
        }
      >
        <span
          title={movable ? (zh ? "拖动 " : "Drag ") + path : undefined}
          className={
            "flex min-w-0 select-none items-center gap-2 " +
            (j === undefined && movable
              ? "size-9 shrink-0 touch-none justify-center "
              : "") +
            (movable && !saving ? "cursor-grab active:cursor-grabbing" : "")
          }
          onPointerDown={(e) => {
            if (!movable || saving || drag || !e.isPrimary || e.button !== 0)
              return;
            e.currentTarget.setPointerCapture(e.pointerId);
            pointer.current = null;
            setDrag(position);
            setOver(index);
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            pointer.current = { clientX: e.clientX, clientY: e.clientY };
            setOver(targetAt(e, parent));
          }}
          onPointerUp={(e) => {
            if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId))
              return;
            const to = targetAt(e, parent);
            setDrag(undefined);
            if (to !== undefined) reorder(position, to);
          }}
          onLostPointerCapture={() => setDrag(undefined)}
        >
          {movable && (
            <GripVertical className="size-5 shrink-0 touch-none text-muted-foreground" />
          )}
          {j !== undefined && <code className="wrap-anywhere">{names[j]}</code>}
        </span>
        {j === undefined && (
          <GroupToggle
            zh={zh}
            group={group}
            count={names.length}
            controls={"order-fields-" + group}
            opened={opened}
            setOpened={setOpened}
            disabled={saving || !!drag}
          />
        )}
        {movable && (
          <div className="ml-auto flex gap-1">
            <Button
              variant="ghost"
              size="icon"
              aria-label={(zh ? "上移 " : "Move up ") + path}
              disabled={saving || !!drag || index === 0}
              onClick={() => reorder(position, index - 1)}
            >
              <ArrowUp />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={(zh ? "下移 " : "Move down ") + path}
              disabled={saving || !!drag || index === length - 1}
              onClick={() => reorder(position, index + 1)}
            >
              <ArrowDown />
            </Button>
          </div>
        )}
      </div>
    );
  }
  const changed =
    draft &&
    draft.groups.some(
      ({ group, names }, i) =>
        group !== groups[i]?.group ||
        names.some((name, j) => name !== groups[i].names[j]),
    );
  async function submit() {
    if (!draft) return;
    setSaving(true);
    try {
      const order = draft.groups.flatMap(({ group, names }) => [
        group,
        ...names.map((name) => group + "." + name),
      ]);
      // Keep paths without a form control (e.g. secrets before first release).
      await save(draft.original, [...new Set([...order, ...draft.original])]);
      setDraft(undefined);
    } catch (e) {
      if (e instanceof VerificationCancelled) return;
      setError(
        e instanceof Error && e.message === "409"
          ? zh
            ? "顺序或字段已变化，请关闭并刷新后重试。"
            : "Order or fields changed. Close and refresh."
          : zh
            ? "保存失败，请刷新后重试。"
            : "Save failed. Refresh and retry.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open={!!draft}
      onOpenChange={(open) => {
        if (saving) return;
        setDrag(undefined);
        setError("");
        setOpened(new Set());
        setDraft(open ? { groups, original: paths } : undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="outline"
          disabled={disabled}
          className="disabled:pointer-events-auto disabled:cursor-not-allowed"
          title={
            disabled
              ? zh
                ? "请先完成或撤销当前修改"
                : "Finish or discard current edits first"
              : undefined
          }
        >
          <ListOrdered />
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="sm:max-w-xl"
        showCloseButton={!saving}
        onEscapeKeyDown={(e) => {
          if (drag) {
            e.preventDefault();
            setDrag(undefined);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {zh
              ? "拖动左侧把手调整配置集顺序，展开后可在组内调整字段。保存后对当前集群所有成员生效。"
              : "Drag groups or expand a group to reorder its fields. Saving applies to all cluster members."}
          </DialogDescription>
        </DialogHeader>
        <GroupDisclosure
          zh={zh}
          all={new Set((draft?.groups ?? groups).map(({ group }) => group))}
          opened={opened}
          setOpened={setOpened}
          disabled={saving || !!drag}
        />
        <div
          ref={list}
          className="max-h-[52dvh] min-h-0 min-w-0 divide-y overflow-y-auto overscroll-contain rounded-lg border"
        >
          {draft?.groups.map((item, i) => (
            <div
              key={item.group}
              data-order-group={i}
              className={"relative " + marker(i)}
            >
              {row(item, i)}
              <div
                id={"order-fields-" + item.group}
                hidden={!opened.has(item.group)}
                className="divide-y border-t"
              >
                {opened.has(item.group) &&
                  item.names.map((_, j) => row(item, i, j))}
              </div>
            </div>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => setDraft(undefined)}
          >
            {zh ? "取消" : "Cancel"}
          </Button>
          <Button disabled={saving || !!drag || !changed} onClick={submit}>
            {zh ? "保存顺序" : "Save order"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
