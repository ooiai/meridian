import { ScopeSummary } from "./scope-picker";
import { useRef, useState, type FormEvent } from "react";
import { Download, ArrowRight, FileUp } from "lucide-react";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import {
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/shared/ui/dialog";
import {
  Field,
  FieldLabel,
  FieldDescription,
  FieldGroup,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { CodeEditor } from "@/shared/code-editor";
import type { Page, Target, StructureChange } from "@/shared/api";
import {
  type Format,
  type DocumentEdit,
  encode,
  decode,
  importEdit,
  download,
} from "./document";
import { FieldEditor, type FieldTool, fieldEdit } from "./field-editor";

export type Tool = FieldTool | { kind: "import" | "export" | "source" };
const errors: Record<string, [string, string]> = {
  size: ["文件上限 1 MiB。", "Maximum file size is 1 MiB."],
  protected: [
    "文件包含只读或私密字段，请移除这些字段。",
    "Remove private and read-only fields.",
  ],
  unknown: [
    "存在未定义字段，请先添加字段或启用自动识别。",
    "Unknown field. Define it first or enable detection.",
  ],
  type: [
    "请检查字段值。自动识别仅支持字符串、整数和布尔值。",
    "Check values. Detection supports strings, integers and booleans only.",
  ],
  name: [
    "请检查名称。配置集以小写字母开头，只允许小写字母、数字和短横线。",
    "Use lowercase group names starting with a letter, digits and hyphens.",
  ],
  duplicate: ["该字段已存在。", "Field already exists."],
  invalid: [
    "格式无效，请使用配置集和字段两层映射，检查重复键及值类型。",
    "Use a mapping of groups to fields. Check duplicate keys and types.",
  ],
};
function InlineActions({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">
      {children}
    </div>
  );
}
export function ConfigEditor({
  page: initial,
  target,
  tool,
  admin,
  zh,
  busy,
  reviewing,
  submit,
  close,
  message,
  inline,
}: {
  page: Page;
  target: Target;
  tool: Tool;
  admin: boolean;
  zh: boolean;
  busy: boolean;
  message: string;
  reviewing: boolean;
  inline?: { dirty: () => void; readOnly: boolean };
  submit: (edit: DocumentEdit, reason: string, original: Page) => void;
  close: () => void;
}) {
  const [page] = useState(initial);
  const exporting = tool.kind === "export" || inline?.readOnly;
  const editing = tool.kind === "field";
  const [format, setFormat] = useState<Format>("json");
  const [text, setText] = useState(() =>
    tool.kind === "import" ? "" : encode(page.values, "json"),
  );
  const [strategy, setStrategy] = useState<"merge" | "replace">(
    tool.kind === "source" ? "replace" : "merge",
  );
  const [detect, setDetect] = useState(admin);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  function fail(e: unknown) {
    const key = e instanceof Error ? e.message : "invalid";
    setError(
      (Object.hasOwn(errors, key) ? errors[key] : errors.invalid)[zh ? 0 : 1],
    );
  }
  function changeFormat(next: Format) {
    try {
      if (text.trim()) setText(encode(decode(text, format), next));
      setFormat(next);
      setError("");
    } catch (e) {
      fail(e);
    }
  }
  async function load(file: File) {
    setReading(true);
    setFileName(file.name);
    setError("");
    try {
      const ext = file.name.split(".").pop()?.toLowerCase() as Format;
      if (!["json", "yaml", "yml"].includes(ext)) throw Error("invalid");
      if (file.size > 1048576) throw Error("size");
      setText(await file.text());
      setFormat(ext);
    } catch (e) {
      setText("");
      fail(e);
    } finally {
      setReading(false);
    }
  }
  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (exporting) {
      download(
        [
          target.project,
          target.environment,
          target.application,
          target.cluster,
        ].join("-"),
        text,
        format,
      );
      close();
      return;
    }
    try {
      const data = new FormData(event.currentTarget);
      const reason = String(data.get("reason")).trim();
      const edit = editing
        ? fieldEdit(page, tool, data)
        : importEdit(text, format, strategy, page.rules!, detect);
      setError("");
      submit(edit, reason, page);
    } catch (e) {
      fail(e);
    }
  }
  const Footer = inline ? InlineActions : DialogFooter;
  const title = editing
    ? tool.name
      ? `${tool.group}.${tool.name}`
      : tool.group === "+"
        ? zh
          ? "新增配置集"
          : "Add group"
        : zh
          ? "新增字段"
          : "Add field"
    : exporting
      ? zh
        ? "导出配置"
        : "Export configuration"
      : tool.kind === "import"
        ? zh
          ? "导入配置"
          : "Import configuration"
        : zh
          ? "编辑配置文本"
          : "Edit document";
  return (
    <>
      {!reviewing && !inline && (
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            <ScopeSummary target={target} zh={zh} />
          </DialogDescription>
        </DialogHeader>
      )}
      <form
        className="flex min-w-0 flex-col gap-5"
        onSubmit={prepare}
        onChange={inline && !exporting ? inline.dirty : undefined}
      >
        <FieldGroup className="min-w-0 gap-4">
          {editing ? (
            <FieldEditor page={page} tool={tool} zh={zh} />
          ) : (
            <>
              {tool.kind === "import" && (
                <Field
                  className="gap-2"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (!reading && e.dataTransfer.files[0])
                      void load(e.dataTransfer.files[0]);
                  }}
                >
                  <FieldLabel htmlFor="document-file">
                    {zh ? "选择或拖入配置文件" : "Choose or drop a file"}
                  </FieldLabel>
                  <Input
                    type="file"
                    id="document-file"
                    ref={fileInput}
                    hidden
                    accept=".json,.yaml,.yml"
                    disabled={reading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void load(f);
                    }}
                  />
                  <div className="flex min-w-0 items-center gap-3">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={reading}
                      aria-describedby="document-file-name"
                      onClick={() => fileInput.current?.click()}
                    >
                      <FileUp data-icon="inline-start" />
                      {zh ? "选择文件" : "Choose file"}
                    </Button>
                    <FieldDescription
                      id="document-file-name"
                      className="truncate"
                      aria-live="polite"
                      title={fileName || undefined}
                    >
                      {fileName || (zh ? "未选择文件" : "No file selected")}
                    </FieldDescription>
                  </div>
                </Field>
              )}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                {" "}
                <Tabs
                  className="shrink-0"
                  value={format}
                  onValueChange={(v) => changeFormat(v as Format)}
                >
                  <TabsList className="w-full">
                    {["json", "yaml", "yml"].map((v) => (
                      <TabsTrigger key={v} value={v} disabled={reading}>
                        {v.toUpperCase()}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                <FieldDescription>
                  {zh
                    ? "仅处理当前可见的普通配置值。密钥和私密列不会导出，请勿在文件中填写凭据。"
                    : "Only visible non-secret values are included. Keep credentials out of files."}
                </FieldDescription>
              </div>
              <CodeEditor
                zh={zh}
                name={zh ? "配置文本" : "Document"}
                format={format}
                text={text}
                readOnly={exporting || reading}
                onChange={(value) => {
                  setText(value);
                  setError("");
                  inline?.dirty();
                }}
                hint={
                  format === "json"
                    ? '{"runtime":{"timeout":30}}'
                    : "runtime:\n  timeout: 30"
                }
              />
              {!exporting && (
                <>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                    <Tabs
                      className="shrink-0"
                      value={strategy}
                      onValueChange={(v) =>
                        setStrategy(v as "merge" | "replace")
                      }
                    >
                      <TabsList className="w-full">
                        <TabsTrigger value="merge">
                          {zh ? "合并配置" : "Merge"}
                        </TabsTrigger>
                        <TabsTrigger value="replace">
                          {zh ? "完整替换" : "Replace"}
                        </TabsTrigger>
                      </TabsList>
                    </Tabs>
                    <FieldDescription>
                      {strategy === "merge"
                        ? zh
                          ? "仅更新已提供的字段，保留其他值。"
                          : "Keep unspecified values."
                        : zh
                          ? "移除未提供的可选值，缺少必填值将阻止发布。受保护字段保留。"
                          : "Omitted optional values are removed. Required values must be supplied. Private fields are preserved."}
                    </FieldDescription>
                  </div>
                  {admin && (
                    <FieldLabel>
                      <Checkbox
                        checked={detect}
                        onCheckedChange={(v) => setDetect(v === true)}
                      />
                      {zh
                        ? "识别新增字段（默认可选、热更新）"
                        : "Detect new optional fields (hot update)"}
                    </FieldLabel>
                  )}
                </>
              )}
            </>
          )}
          {!exporting && (
            <Field>
              <FieldLabel htmlFor="document-reason">
                {zh ? "变更原因" : "Change reason"}
              </FieldLabel>
              <Input
                id="document-reason"
                name="reason"
                maxLength={240}
                required
                pattern=".*\S.*"
              />
            </Field>
          )}
        </FieldGroup>
        {(error || message) && (
          <Alert variant="destructive">
            <AlertDescription>{error || message}</AlertDescription>
          </Alert>
        )}
        <Footer>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={close}
          >
            {inline
              ? zh
                ? "返回表单"
                : "Back to form"
              : zh
                ? "取消"
                : "Cancel"}
          </Button>
          <Button
            type="submit"
            disabled={busy || reading || (!editing && !text.trim())}
          >
            {exporting ? (
              <>
                <Download data-icon="inline-start" />
                {zh ? "下载文件" : "Download"}
              </>
            ) : (
              <>
                {zh ? "预览变更" : "Preview changes"}
                <ArrowRight data-icon="inline-end" />
              </>
            )}
          </Button>
        </Footer>
      </form>
    </>
  );
}

export function StructureSummary({
  changes,
  zh,
}: {
  changes?: StructureChange[];
  zh: boolean;
}) {
  if (!changes?.length) return null;
  const risky = changes.some(
    ({ before, after }) =>
      after === null ||
      (before &&
        typeof before === "object" &&
        typeof after === "object" &&
        before.kind !== after.kind),
  );
  function describe(rule: StructureChange["before"]) {
    if (rule === null) return "—";
    if (typeof rule === "boolean")
      return rule
        ? zh
          ? "必选配置集"
          : "Required group"
        : zh
          ? "可选配置集"
          : "Optional group";
    return [
      rule.kind,
      rule.mode,
      rule.optional ? (zh ? "可选" : "optional") : zh ? "必填" : "required",
      rule.nullable ? (zh ? "允许空值" : "nullable") : "",
      rule.min != null ? "min " + rule.min : "",
      rule.max != null ? "max " + rule.max : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return (
    <Alert>
      <AlertDescription className="grid min-w-0 gap-2 wrap-anywhere">
        <strong>
          {zh ? "字段变更" : "Field changes"} · {changes.length}
        </strong>
        {risky && (
          <p className="text-destructive">
            {zh
              ? "删除字段或修改类型可能导致应用拒绝更新。请核对依赖该字段的应用，发布后检查运行实例。"
              : "Removing a field or changing its type may cause an application to reject the update. Verify instance status after publishing."}
          </p>
        )}
        {changes.map((c) => (
          <div key={c.path}>
            <strong>
              {c.before === null
                ? zh
                  ? "新增"
                  : "Add"
                : c.after === null
                  ? zh
                    ? "删除"
                    : "Delete"
                  : zh
                    ? "修改"
                    : "Edit"}{" "}
              · {c.path}
            </strong>
            <p>
              {describe(c.before)} → {describe(c.after)}
            </p>
          </div>
        ))}
      </AlertDescription>
    </Alert>
  );
}
