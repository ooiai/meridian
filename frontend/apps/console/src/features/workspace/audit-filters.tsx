import { useState } from "react";
import { format, parse, isValid } from "date-fns";
import { zhCN } from "date-fns/locale/zh-CN";
import { Calendar } from "@/shared/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupButton,
} from "@/shared/ui/input-group";
import { CalendarDays, ListFilter } from "lucide-react";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/shared/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectGroup,
  SelectContent,
  SelectTrigger,
  SelectItem,
  SelectValue,
} from "@/shared/ui/select";
import { recordLabel } from "./records";

const actions = [
  "schedule",
  "resource",
  "incident",
  "auto-renew",
  "renewal-policy",
  "issue-enrollment",
  "revoke-enrollment",
  "enroll",
  "create",
  "publish",
  "activate",
  "cancel",
  "schema",
  "grant",
  "batch-grant",
  "freeze",
  "unfreeze",
  "issue",
  "request-rotation",
  "cancel-rotation",
  "save-channel",
  "delete-channel",
  "test-channel",
  "save-rule",
  "delete-rule",
  "rotate",
  "revoke",
  "inventory",
];
export type Filters = {
  actor?: string;
  action?: string;
  keyword?: string;
  start?: number;
  end?: number;
};
const pattern = "yyyy-MM-dd HH:mm";
function dateValue(text: string) {
  const date = parse(text, pattern, new Date());
  return isValid(date) && date.getTime() >= 0 && format(date, pattern) === text
    ? date
    : undefined;
}
function DateTime({
  name,
  initial,
  zh,
  invalid,
  clear,
}: {
  name: "start" | "end";
  initial?: number;
  zh: boolean;
  invalid: boolean;
  clear: () => void;
}) {
  const [text, setText] = useState(
    initial == null ? "" : format(initial, pattern),
  );
  const [open, toggle] = useState(false);
  const date = dateValue(text);
  const title =
    name === "start" ? (zh ? "开始时间" : "Start") : zh ? "结束时间" : "End";
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={name}>{title}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id={name}
          name={name}
          aria-invalid={invalid}
          value={text}
          placeholder={zh ? "年-月-日 时:分" : pattern}
          onChange={(e) => {
            setText(e.target.value);
            clear();
          }}
        />
        <InputGroupAddon align="inline-end">
          <Popover open={open} onOpenChange={toggle}>
            <PopoverTrigger asChild>
              <InputGroupButton
                size="icon-xs"
                aria-label={title + (zh ? "日历" : " calendar")}
              >
                <CalendarDays />
              </InputGroupButton>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0">
              <Calendar
                mode="single"
                locale={zh ? zhCN : undefined}
                defaultMonth={date}
                selected={date}
                onSelect={(day) => {
                  if (day) {
                    setText(
                      format(day, "yyyy-MM-dd") +
                        " " +
                        (date ? format(date, "HH:mm") : "00:00"),
                    );
                    clear();
                    toggle(false);
                  }
                }}
              />
            </PopoverContent>
          </Popover>
        </InputGroupAddon>
      </InputGroup>
    </Field>
  );
}
export function AuditFilters({
  zh,
  value,
  apply,
}: {
  zh: boolean;
  value: Filters;
  apply: (next: Filters) => void;
}) {
  const [open, toggle] = useState(false);
  const [error, fail] = useState("");
  const t = (cn: string, en: string) => (zh ? cn : en);
  const count = Object.values(value).filter(Boolean).length;
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        fail("");
        toggle(v);
      }}
    >
      <DialogTrigger asChild>
        <Button size="lg" variant="outline">
          <ListFilter data-icon="inline-start" />
          {t("高级筛选", "Filters")}
          {count ? " · " + count : ""}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("筛选审计日志", "Filter audit log")}</DialogTitle>
          <DialogDescription>
            {t(
              "查询当前集群全部记录。按本地时间筛选，包含开始时间，不包含结束时间。",
              "Search all records in this cluster. Local time, inclusive start and exclusive end.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const get = (key: string) => String(data.get(key) ?? "").trim();
            const start = dateValue(get("start"))?.getTime();
            const end = dateValue(get("end"))?.getTime();
            if (
              (get("start") && start == null) ||
              (get("end") && end == null)
            ) {
              fail(
                t(
                  "请按 YYYY-MM-DD HH:mm 格式输入有效时间。",
                  "Use a valid YYYY-MM-DD HH:mm date and time.",
                ),
              );
              return;
            }
            if (start != null && end != null && start >= end) {
              fail(t("结束时间须晚于开始时间。", "End must be after start."));
              return;
            }
            apply({
              start,
              end,
              actor: get("actor") || undefined,
              action:
                get("action") === "all"
                  ? undefined
                  : get("action") || undefined,
              keyword: get("keyword") || undefined,
            });
            toggle(false);
          }}
        >
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="audit-action">
                {t("操作类型", "Action")}
              </FieldLabel>
              <Select name="action" defaultValue={value.action ?? "all"}>
                <SelectTrigger id="audit-action" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">
                      {t("全部操作", "All actions")}
                    </SelectItem>
                    {actions.map((k) => (
                      <SelectItem key={k} value={k}>
                        {recordLabel(k, zh)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="audit-actor">
                {t("操作人", "Operator")}
              </FieldLabel>
              <Input
                id="audit-actor"
                name="actor"
                defaultValue={value.actor}
                placeholder={t("账号或数字 ID", "Login or numeric ID")}
                maxLength={63}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="audit-keyword">
                {t("详情关键词", "Details contain")}
              </FieldLabel>
              <Input
                id="audit-keyword"
                name="keyword"
                defaultValue={value.keyword}
                maxLength={128}
                placeholder={t(
                  "字段路径、实例标识、凭据 ID",
                  "Field path, instance or key ID",
                )}
              />
            </Field>
            <FieldGroup className="grid gap-3 sm:grid-cols-2">
              {(["start", "end"] as const).map((key) => (
                <DateTime
                  key={key}
                  name={key}
                  initial={value[key]}
                  zh={zh}
                  invalid={!!error}
                  clear={() => fail("")}
                />
              ))}
            </FieldGroup>
          </FieldGroup>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                apply({});
                toggle(false);
              }}
            >
              {t("清空筛选", "Clear filters")}
            </Button>
            <Button type="submit">{t("应用筛选", "Apply filters")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
