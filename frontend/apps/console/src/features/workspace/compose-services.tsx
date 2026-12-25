import { useState } from "react";
import { Document, isMap, isScalar, parseDocument } from "yaml";
import { Plus, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/shared/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

export function ComposeServices({
  text,
  zh,
  disabled,
  edit,
}: {
  text: string;
  zh: boolean;
  disabled: boolean;
  edit: (text: string) => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [draft, setDraft] = useState<{
    name: string;
    image: string;
    remove?: boolean;
  }>();
  const [open, setOpen] = useState(false);
  // Parse only on demand. Keep advanced definitions and overrides in CodeMirror.
  if (!open && !draft)
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {t("管理服务", "Manage services")}
      </Button>
    );
  const doc = text.trim()
    ? parseDocument(text)
    : new Document({ services: {} });
  const services = doc.get("services");
  const valid = !doc.errors.length && isMap(services);
  const items = valid
    ? services.items.flatMap(({ key, value }) => {
        if (!isScalar(key) || typeof key.value !== "string" || !isMap(value))
          return [];
        const image = value.get("image");
        return typeof image === "string" ? [{ name: key.value, image }] : [];
      })
    : [];
  const adding = !draft?.name;
  const title = adding
    ? t("添加服务", "Add service")
    : draft?.remove
      ? t("删除服务", "Remove service")
      : t("编辑服务", "Edit service");
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" disabled={disabled}>
            {t("管理服务", "Manage services")}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="grid max-h-[55dvh] w-80 max-w-[90vw] gap-2 overflow-auto"
        >
          {valid ? (
            <>
              <Button
                size="sm"
                onClick={() => {
                  setOpen(false);
                  setDraft({ name: "", image: "" });
                }}
              >
                <Plus />
                {t("添加服务", "Add service")}
              </Button>
              {items.map((item) => (
                <div key={item.name} className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("编辑服务 ", "Edit service ") + item.name}
                    onClick={() => {
                      setOpen(false);
                      setDraft(item);
                    }}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("删除服务 ", "Remove service ") + item.name}
                    onClick={() => {
                      setOpen(false);
                      setDraft({ ...item, remove: true });
                    }}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
              <p className="text-sm text-muted-foreground">
                {t(
                  "其他参数和覆盖文件请在下方编辑器修改。",
                  "Edit advanced settings and overrides in the editor.",
                )}
              </p>
            </>
          ) : (
            t(
              "请先修正 YAML 和 services 节点。",
              "Check YAML and the services mapping.",
            )
          )}
        </PopoverContent>
      </Popover>
      {draft && valid && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) setDraft(undefined);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {t(
                  "仅修改当前文件草稿。校验差异并确认部署后生效。",
                  "Changes apply to this draft only. Preview and deploy to apply.",
                )}
              </DialogDescription>
            </DialogHeader>
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const name = String(data.get("name"));
                const image = String(data.get("image")).trim();
                if (adding && services.has(name)) {
                  const input = e.currentTarget.elements.namedItem(
                    "name",
                  ) as HTMLInputElement;
                  input.setCustomValidity(
                    t("服务已存在", "Service already exists"),
                  );
                  input.reportValidity();
                  return;
                }
                if (draft.remove) services.delete(name);
                else if (adding)
                  doc.setIn(["services", name], doc.createNode({ image }));
                else doc.setIn(["services", name, "image"], image);
                edit(doc.toString({ lineWidth: 0 }));
                setDraft(undefined);
              }}
            >
              <Field>
                <FieldLabel htmlFor="service-name">
                  {t("服务名称", "Service name")}
                </FieldLabel>
                <Input
                  id="service-name"
                  name="name"
                  readOnly={!adding}
                  defaultValue={draft.name}
                  required
                  maxLength={128}
                  pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]*"
                  onInput={(e) => e.currentTarget.setCustomValidity("")}
                />
              </Field>
              {!draft.remove && (
                <Field>
                  <FieldLabel htmlFor="service-image">
                    {t("镜像", "Image")}
                  </FieldLabel>
                  <Input
                    id="service-image"
                    name="image"
                    defaultValue={draft.image}
                    required
                    pattern="\S+"
                  />
                </Field>
              )}
              <DialogFooter>
                <Button
                  type="submit"
                  disabled={disabled}
                  variant={draft.remove ? "destructive" : "default"}
                >
                  {t("应用到草稿", "Apply to draft")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
