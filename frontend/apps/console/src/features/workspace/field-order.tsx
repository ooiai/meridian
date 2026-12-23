import { useState } from "react";
import { ArrowDown, ArrowUp, Folder, ListOrdered } from "lucide-react";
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
import { VerificationCancelled } from "./password-dialog";

type Group = { group: string; names: string[] };
export type Reorder = (expected: string[], order: string[]) => Promise<void>;

export function FieldOrder({
  groups,
  paths,
  save,
  zh,
}: {
  groups: Group[];
  paths: string[];
  save: Reorder;
  zh: boolean;
}) {
  const [draft, setDraft] = useState<{ groups: Group[]; original: string[] }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const title = zh ? "调整顺序" : "Reorder";
  function controls(rows: Group[], i: number, j?: number) {
    const { group, names } = rows[i];
    const path = j === undefined ? group : group + "." + names[j];
    const index = j ?? i;
    const length = j === undefined ? rows.length : names.length;
    if (length < 2) return null;
    function move(to: number) {
      const next = rows.slice();
      if (j === undefined) {
        [next[i], next[to]] = [next[to], next[i]];
      } else {
        const fields = names.slice();
        [fields[j], fields[to]] = [fields[to], fields[j]];
        next[i] = { group, names: fields };
      }
      setDraft((prev) => prev && { ...prev, groups: next });
    }
    return (
      <div className="ml-auto flex gap-1">
        <Button
          variant="ghost"
          size="icon"
          aria-label={(zh ? "上移 " : "Move up ") + path}
          disabled={saving || index === 0}
          onClick={() => move(index - 1)}
        >
          <ArrowUp />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={(zh ? "下移 " : "Move down ") + path}
          disabled={saving || index === length - 1}
          onClick={() => move(index + 1)}
        >
          <ArrowDown />
        </Button>
      </div>
    );
  }
  const changed = draft && draft.groups.some((row, i) => row !== groups[i]);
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
        setError("");
        setDraft(open ? { groups, original: paths } : undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <ListOrdered />
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {zh
              ? "保存后，当前集群的所有成员都将看到新顺序。配置值和发布版本保持不变。"
              : "Shared with all cluster members. Values and release version stay unchanged."}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[52dvh] min-w-0 space-y-3 overflow-y-auto">
          {draft?.groups.map(({ group, names }, i) => (
            <div key={group} className="divide-y rounded-lg border">
              <div className="flex items-center gap-2 rounded-t-lg bg-muted px-3 py-1 font-semibold">
                <Folder className="size-4 shrink-0" />
                <code className="wrap-anywhere">{group}</code>
                {controls(draft.groups, i)}
              </div>
              {names.map((name, j) => (
                <div
                  key={name}
                  className="flex items-center gap-2 py-1 pr-3 pl-9"
                >
                  <code className="wrap-anywhere">{name}</code>
                  {controls(draft.groups, i, j)}
                </div>
              ))}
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
          <Button disabled={saving || !changed} onClick={submit}>
            {zh ? "保存顺序" : "Save order"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
