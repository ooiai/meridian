import { ComposeDirectory, type DirectoryRequest } from "./compose-directory";
import { useState } from "react";
import { parseDocument } from "yaml";
import { FolderPlus } from "lucide-react";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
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
  Select,
  SelectTrigger,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectValue,
} from "@/shared/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";

type File = { name: string; text: string };
type Mount = {
  service: string;
  index: number;
  source: string;
  target: string;
  ro: boolean;
  create: boolean;
  named: boolean;
};
type Volume =
  | string
  | {
      type: string;
      source: string;
      target: string;
      read_only?: boolean;
      bind?: { create_host_path?: boolean };
    };

function model(file: File) {
  const doc = parseDocument(file.text);
  if (doc.errors.length) throw Error();
  const data = doc.toJS({ maxAliasCount: 32 });
  const services = Object.keys(data.services);
  const rows = services.flatMap(
    (service) =>
      (data.services[service]?.volumes ?? []).map(
        (v: Volume, index: number): Mount => {
          if (typeof v === "string") {
            const [source, target, mode] = v.split(":");
            return {
              service,
              index,
              source,
              target,
              ro: mode === "ro",
              named: !source.startsWith(".") && !source.startsWith("/"),
              create: false,
            };
          }
          return {
            service,
            index,
            source: v.source,
            target: v.target,
            ro: !!v.read_only,
            create: !!v.bind?.create_host_path,
            named: v.type === "volume",
          };
        },
      ) as Mount[],
  );
  return { doc, services, rows, volumes: Object.keys(data.volumes ?? {}) };
}

export function mountLines(files: File[]) {
  try {
    return files.flatMap((file) =>
      model(file).rows.map((m) =>
        [
          file.name,
          m.service,
          m.named ? "volume" : "bind",
          m.source,
          "→",
          m.target,
          m.ro ? "ro" : "rw",
          m.create ? "(create_host_path)" : "",
        ]
          .join(" ")
          .trim(),
      ),
    );
  } catch {
    return [];
  }
}

type Props = {
  zh: boolean;
  file: File;
  directory: DirectoryRequest;
  disabled: boolean;
  onChange: (file: File) => void;
};
export function ComposeMounts({
  zh,
  file,
  directory,
  disabled,
  onChange,
}: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const [edit, set] = useState<Mount>();
  const [error, setError] = useState("");
  let parsed: ReturnType<typeof model>;
  try {
    parsed = model(file);
  } catch {
    return (
      <Alert>
        <AlertDescription>
          {file.name} · {t("请先修正 YAML。", "Check YAML syntax first.")}
        </AlertDescription>
      </Alert>
    );
  }
  const { doc, services, rows, volumes } = parsed;
  const locked = disabled;
  function change(m: Mount, remove = false) {
    try {
      const path = ["services", m.service, "volumes"];
      if (remove) {
        if (rows.filter((r) => r.service === m.service).length === 1)
          doc.deleteIn(path);
        else doc.deleteIn([...path, m.index]);
      } else {
        if (
          !m.source ||
          !m.target.startsWith("/") ||
          /[$:\n]/.test(m.source + m.target) ||
          (m.named
            ? !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(m.source)
            : !m.source.startsWith("./") && !m.source.startsWith("/")) ||
          rows.some(
            (r) =>
              r.service === m.service &&
              r.target === m.target &&
              r.index !== m.index,
          )
        ) {
          setError(
            t(
              "检查来源和容器绝对路径，挂载目标不可重复。",
              "Check source and unique absolute target.",
            ),
          );
          return;
        }
        const entry = {
          type: m.named ? "volume" : "bind",
          source: m.source,
          target: m.target,
          read_only: m.ro,
          ...(!m.named ? { bind: { create_host_path: m.create } } : {}),
        };
        if (m.named && !volumes.includes(m.source))
          doc.setIn(["volumes", m.source], null);
        if (m.index >= 0) doc.setIn([...path, m.index], doc.createNode(entry));
        else if (doc.getIn(path)) doc.addIn(path, doc.createNode(entry));
        else doc.setIn(path, doc.createNode([entry]));
      }
      const text = doc.toString({ lineWidth: 0 });
      const markers = (s: string) =>
        s
          .split("\n")
          .filter((line) => line.trim() === "# [Meridian: protected]").length;
      if (markers(file.text) !== markers(text)) {
        setError(
          t(
            "无法保留受保护的行，已取消这次修改。",
            "Cannot preserve protected lines. Change cancelled.",
          ),
        );
        return;
      }
      onChange({ ...file, text });
      set(undefined);
      setError("");
    } catch {
      setError(t("此挂载需要在 YAML 中编辑。", "Edit this mount in YAML."));
    }
  }
  const options = edit?.named ? volumes : [];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-sm">{file.name}</span>
        <Button
          size="sm"
          variant="outline"
          disabled={locked || !services.length}
          onClick={() => {
            setError("");
            set({
              service: services[0],
              index: -1,
              source: "",
              target: "",
              ro: true,
              named: false,
              create: false,
            });
          }}
        >
          <FolderPlus data-icon="inline-start" />
          {t("新增挂载", "Add mount")}
        </Button>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            {[
              t("服务", "Service"),
              t("来源", "Source"),
              t("容器路径", "Container path"),
              t("权限", "Access"),
              t("操作", "Actions"),
            ].map((k) => (
              <TableHead key={k}>{k}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {!rows.length && (
            <TableRow>
              <TableCell colSpan={5}>{t("暂无挂载", "No mounts")}</TableCell>
            </TableRow>
          )}
          {rows.map((m) => (
            <TableRow key={m.service + ":" + m.index}>
              <TableCell>{m.service}</TableCell>
              <TableCell>
                {m.named ? t("卷", "Volume") : t("目录", "Directory")} ·{" "}
                {m.source}
              </TableCell>
              <TableCell>{m.target}</TableCell>
              <TableCell>
                {m.ro ? t("只读", "Read only") : t("读写", "Read/write")}
              </TableCell>
              <TableCell>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    onClick={() => {
                      setError("");
                      set(m);
                    }}
                  >
                    {t("编辑", "Edit")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    onClick={() => change(m, true)}
                  >
                    {t("移除", "Remove")}
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {error && !edit && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {edit && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) {
              set(undefined);
              setError("");
            }
          }}
        >
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                {edit.index < 0
                  ? t("新增挂载", "Add mount")
                  : t("编辑挂载", "Edit mount")}
              </DialogTitle>
              <DialogDescription>
                {t(
                  "可浏览服务器，或输入绝对路径和项目相对路径。更换来源不会搬迁数据，可能让应用看到空目录。",
                  "Browse the server or enter an absolute or project-relative path. Switching sources does not copy data and may expose an empty directory.",
                )}
              </DialogDescription>
            </DialogHeader>
            <FieldGroup>
              <Field>
                <FieldLabel>{t("服务", "Service")}</FieldLabel>
                <Select
                  disabled={edit.index >= 0}
                  value={edit.service}
                  onValueChange={(service) => set({ ...edit, service })}
                >
                  <SelectTrigger aria-label={t("服务", "Service")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {services.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel>{t("挂载类型", "Type")}</FieldLabel>
                <Select
                  value={edit.named ? "volume" : "bind"}
                  onValueChange={(type) =>
                    set({
                      ...edit,
                      named: type === "volume",
                      source: "",
                      create: false,
                    })
                  }
                >
                  <SelectTrigger aria-label={t("挂载类型", "Type")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="bind">
                        {t("主机目录", "Bind directory")}
                      </SelectItem>
                      <SelectItem value="volume">
                        {t("命名卷", "Named volume")}
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="mount-source">
                    {edit.named
                      ? t("卷名", "Volume name")
                      : t("主机目录", "Host directory")}
                  </FieldLabel>
                  {!edit.named && (
                    <ComposeDirectory
                      zh={zh}
                      source={edit.source}
                      request={directory}
                      disabled={locked}
                      select={(source) =>
                        set({ ...edit, source, create: false })
                      }
                    />
                  )}
                </div>
                {options.length > 0 && (
                  <Select
                    value=""
                    onValueChange={(source) =>
                      set({ ...edit, source, create: false })
                    }
                  >
                    <SelectTrigger
                      aria-label={t("选择现有来源", "Choose existing source")}
                    >
                      <SelectValue
                        placeholder={t(
                          "选择现有来源",
                          "Choose existing source",
                        )}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {options.map((s) => (
                          <SelectItem value={s} key={s}>
                            {s}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
                <Input
                  id="mount-source"
                  value={edit.source}
                  placeholder={edit.named ? "data" : "/data/postgres"}
                  onChange={(e) => set({ ...edit, source: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="mount-target">
                  {t("容器路径", "Container path")}
                </FieldLabel>
                <Input
                  id="mount-target"
                  value={edit.target}
                  placeholder="/data"
                  onChange={(e) => set({ ...edit, target: e.target.value })}
                />
              </Field>
              {!edit.named && (
                <Field orientation="horizontal">
                  <Checkbox
                    id="mount-create"
                    checked={edit.create}
                    onCheckedChange={(v) =>
                      set({ ...edit, create: v === true })
                    }
                  />
                  <FieldLabel htmlFor="mount-create">
                    {t(
                      "部署时创建缺失的末级目录",
                      "Create missing leaf directory on deployment",
                    )}
                  </FieldLabel>
                </Field>
              )}
              <Field orientation="horizontal">
                <Checkbox
                  id="mount-ro"
                  checked={edit.ro}
                  onCheckedChange={(v) => set({ ...edit, ro: v === true })}
                />
                <FieldLabel htmlFor="mount-ro">
                  {t("只读挂载", "Read-only mount")}
                </FieldLabel>
              </Field>
            </FieldGroup>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  set(undefined);
                  setError("");
                }}
              >
                {t("取消", "Cancel")}
              </Button>
              <Button disabled={locked} onClick={() => change(edit)}>
                {t("保存挂载", "Save mount")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
