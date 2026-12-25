import { useRef, useState } from "react";
import { LockKeyhole, Plus } from "lucide-react";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from "@/shared/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";

export type Changes = Record<string, string | null>;
type Props = {
  zh: boolean;
  publicKey?: string;
  names: string[];
  changes: Changes;
  disabled: boolean;
  onChange: (changes: Changes) => void;
};

export function ComposeSecrets({
  zh,
  publicKey,
  names,
  changes,
  disabled,
  onChange,
}: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  function show(key: string) {
    setEditing(key);
    setName(key);
    setError("");
  }
  async function save() {
    const field = input.current;
    if (!field || !publicKey) return;
    if (
      !/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(name) ||
      /^(COMPOSE|DOCKER)_/.test(name) ||
      (!editing && keys.includes(name))
    ) {
      setError(
        t("请输入可用且不重复的变量名。", "Enter a valid, unique name."),
      );
      return;
    }
    if (
      !field.value ||
      /[\r\n\0`]|\\$/.test(field.value) ||
      new TextEncoder().encode(field.value).length > 8192
    ) {
      setError(
        t(
          "请填写单行值，不能包含反引号或以反斜杠结尾。",
          "Use a single line without backticks or a trailing backslash.",
        ),
      );
      return;
    }
    setBusy(true);
    try {
      const { default: sodium } = await import("libsodium-wrappers");
      await sodium.ready;
      if (input.current !== field) return;
      const ciphertext = sodium.crypto_box_seal(
        JSON.stringify([name, field.value]),
        sodium.from_hex(publicKey),
      );
      field.value = "";
      onChange({ ...changes, [name]: sodium.to_hex(ciphertext) });
      setEditing(undefined);
    } catch {
      setError(t("加密失败，请重试。", "Could not encrypt the value."));
    } finally {
      setBusy(false);
    }
  }
  const keys = Array.from(new Set([...names, ...Object.keys(changes)])).sort();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {t(
            "仅显示变量名。新值加密后暂存，部署时写入 .env。",
            "Only names are shown. Encrypted changes are applied to .env on deployment.",
          )}
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || !publicKey}
          onClick={() => show("")}
        >
          <Plus data-icon="inline-start" />
          {t("新增敏感变量", "Add secret")}
        </Button>
      </div>
      {!publicKey && (
        <Alert>
          <AlertDescription>
            {t(
              "请更新 Agent，并重新接管项目以启用敏感变量管理。",
              "Update the agent and re-import to manage secrets.",
            )}
          </AlertDescription>
        </Alert>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            {[
              t("变量名", "Name"),
              t("值", "Value"),
              t("变更", "Change"),
              t("操作", "Actions"),
            ].map((label) => (
              <TableHead key={label}>{label}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {!keys.length && (
            <TableRow>
              <TableCell colSpan={4}>
                {t("暂无敏感变量", "No secrets")}
              </TableCell>
            </TableRow>
          )}
          {keys.map((key) => {
            const pending = Object.hasOwn(changes, key);
            const deleted = changes[key] === null;
            return (
              <TableRow key={key}>
                <TableCell className="font-mono">{key}</TableCell>
                <TableCell>••••••••</TableCell>
                <TableCell>
                  <Badge variant={deleted ? "destructive" : "secondary"}>
                    {!pending
                      ? t("保留", "Keep")
                      : deleted
                        ? t("删除", "Remove")
                        : names.includes(key)
                          ? t("更新", "Update")
                          : t("新增", "Add")}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex gap-2">
                    {!deleted && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => show(key)}
                      >
                        {t("更新", "Update")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => {
                        const next = { ...changes };
                        if (pending) delete next[key];
                        else next[key] = null;
                        onChange(next);
                      }}
                    >
                      {pending ? t("撤销", "Undo") : t("删除", "Delete")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <Dialog
        open={editing !== undefined}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("更新敏感变量", "Update secret")
                : t("新增敏感变量", "Add secret")}
            </DialogTitle>
            <DialogDescription>
              {t(
                "原值不会回显。填写普通变量的同名新值，可将其转为敏感变量。",
                "Values cannot be read back. Use an existing public name to replace it with a secret.",
              )}
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="compose-key">
                {t("变量名", "Name")}
              </FieldLabel>
              <Input
                id="compose-key"
                value={name}
                readOnly={!!editing || busy}
                onChange={(e) => setName(e.target.value)}
                autoComplete="off"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="compose-value">
                {t("新值", "New value")}
              </FieldLabel>
              <Input
                id="compose-value"
                ref={input}
                type="password"
                readOnly={busy}
                autoComplete="new-password"
              />
            </Field>
          </FieldGroup>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(undefined)}>
              {t("取消", "Cancel")}
            </Button>
            <Button disabled={busy || disabled} onClick={() => void save()}>
              <LockKeyhole data-icon="inline-start" />
              {t("加密暂存", "Encrypt & stage")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
