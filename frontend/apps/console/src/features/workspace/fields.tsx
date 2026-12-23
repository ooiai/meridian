import {
  type LucideIcon,
  Folder,
  LockKeyhole,
  Network,
  RefreshCw,
  Search,
  Zap,
} from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/shared/ui/input-group";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Checkbox } from "@/shared/ui/checkbox";
import { Empty, EmptyTitle } from "@/shared/ui/empty";
import {
  Field,
  FieldGroup,
  FieldDescription,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Textarea } from "@/shared/ui/textarea";
import { FieldOrder, type Reorder } from "./field-order";
import { labels } from "./messages";
import { useMemo, useState } from "react";
import type { FieldValue, Fields, Page, Row, Rule } from "../../shared/api";

const policies: Record<string, { icon: LucideIcon; zh: string }> = {
  hot: { icon: Zap, zh: "热更新" },
  restart: { icon: RefreshCw, zh: "重启生效" },
  coordinated: { icon: Network, zh: "协调切换" },
};

export function policyName(mode: string) {
  return policies[mode]?.zh ?? mode;
}

export function PolicyBadge({ mode, zh }: { mode?: string; zh: boolean }) {
  if (!mode) return null;
  const policy = policies[mode];
  if (!policy) return <Badge variant="outline">{mode}</Badge>;
  const Icon = policy.icon;
  return (
    <Badge variant="secondary" data-mode={mode}>
      <Icon data-icon="inline-start" />
      {zh ? policyName(mode) : mode}
    </Badge>
  );
}

function Records({
  id,
  rule,
  rows,
  update,
  zh,
}: {
  id: string;
  rule: Rule;
  rows: Row[];
  update: (v: Row[]) => void;
  zh: boolean;
}) {
  return (
    <>
      {rows.map((row, i) => {
        function set(key: string, value: string | string[]) {
          const next = { ...row, [key]: value };
          if (value === "" && rule.private?.includes(key)) delete next[key];
          update(rows.map((r, index) => (index === i ? next : r)));
        }
        return (
          <FieldGroup key={i} className="rounded-lg bg-muted p-4">
            {[...(rule.columns ?? []), ...(rule.private ?? [])].map((key) => {
              const secret = rule.private?.includes(key);
              const value = row[key];
              const column = id + "." + i + "." + key;
              return (
                <Field orientation="responsive" key={key}>
                  <FieldLabel htmlFor={column}>{key}</FieldLabel>
                  {rule.lists?.includes(key) ? (
                    <Textarea
                      id={column}
                      rows={3}
                      value={Array.isArray(value) ? value.join("\n") : ""}
                      onChange={(e) => set(key, e.target.value.split("\n"))}
                    />
                  ) : (
                    <Input
                      id={column}
                      type={secret ? "password" : "text"}
                      autoComplete="off"
                      placeholder={
                        secret
                          ? zh
                            ? "留空保留同一标识的密钥"
                            : "Blank keeps secret for same ID"
                          : ""
                      }
                      value={String(value ?? "")}
                      onChange={(e) => set(key, e.target.value)}
                    />
                  )}
                </Field>
              );
            })}
            <Button
              variant="destructive"
              size="sm"
              className="self-end"
              onClick={() => update(rows.filter((_, index) => index !== i))}
            >
              {zh ? "移除" : "Remove"}
            </Button>
          </FieldGroup>
        );
      })}
      <Button
        variant="outline"
        className="self-start"
        onClick={() => update([...rows, {}])}
      >
        {zh ? "添加记录" : "Add record"}
      </Button>
    </>
  );
}

export function ConfigurationFields({
  page,
  changes,
  reorder,
  disabled,
  change,
  zh,
}: {
  page: Page;
  changes: Fields;
  reorder?: Reorder;
  disabled: boolean;
  change: (set: string, key: string, v?: FieldValue) => void;
  zh: boolean;
}) {
  const [search, filter] = useState("");
  const [selected, select] = useState("");
  const definitions = useMemo(() => {
    const ranks = new Map(page.field_order?.map((path, i) => [path, i]));
    const rank = (path: string) => ranks.get(path) ?? ranks.size;
    const groups = Object.keys({
      ...page.values,
      ...page.secrets,
      ...page.rules,
    }).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    return groups
      .map((group) => {
        const names = Array.from(
          new Set([
            ...Object.keys(page.values[group] ?? {}),
            ...Object.keys(page.secrets?.[group] ?? {}),
            ...Object.entries(page.rules?.[group]?.fields ?? {})
              .filter(([, f]) => f.editable || f.access === "managed")
              .map(([key]) => key),
          ]),
        );
        return {
          group,
          names: names.sort(
            (a, b) => rank(group + "." + a) - rank(group + "." + b),
          ),
        };
      })
      .filter((entry) => entry.names.length);
  }, [page]);
  const needle = search.trim().toLowerCase();
  const sets = definitions
    .filter(({ group }) => !selected || group === selected)
    .map(({ group, names }) => ({
      group,
      names: names.filter((key) =>
        (group + "." + key).toLowerCase().includes(needle),
      ),
    }))
    .filter((entry) => entry.names.length);
  if (!definitions.length)
    return (
      <Empty>
        <EmptyTitle>{labels[zh ? "zh" : "en"].noFields}</EmptyTitle>
      </Empty>
    );
  return (
    <>
      <FieldGroup className="config-tools">
        {definitions.length > 1 && (
          <Select
            value={selected || "*"}
            onValueChange={(value) => {
              select(value === "*" ? "" : value);
              filter("");
            }}
          >
            <SelectTrigger
              aria-label={zh ? "配置集" : "Group"}
              className="max-w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              <SelectGroup>
                <SelectItem value="*">
                  {zh ? "全部配置集" : "All groups"}
                </SelectItem>
                {definitions.map(({ group }) => (
                  <SelectItem key={group} value={group}>
                    {group}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
        <InputGroup>
          <InputGroupInput
            type="search"
            aria-label={zh ? "搜索配置集或字段" : "Find group or field"}
            placeholder={zh ? "搜索配置集或字段" : "Find group or field"}
            value={search}
            onChange={(e) => filter(e.target.value)}
          />
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
        </InputGroup>
        {definitions.length > 1 && (
          <Badge variant="outline">
            {sets.length} / {definitions.length} {zh ? "配置集" : "groups"}
          </Badge>
        )}
        {reorder &&
          page.field_order &&
          (definitions.length > 1 || definitions[0].names.length > 1) && (
            <FieldOrder
              groups={definitions}
              paths={page.field_order}
              save={reorder}
              zh={zh}
            />
          )}
        <FieldDescription className="flex items-center gap-1.5">
          <LockKeyhole aria-hidden size={14} />
          {zh
            ? "密钥只写，留空保留原值"
            : "Secrets are write-only. Leave blank to keep."}
        </FieldDescription>
      </FieldGroup>
      {!sets.length && (
        <Empty>
          <EmptyTitle>
            {zh ? "没有匹配的配置" : "No matching fields"}
          </EmptyTitle>
        </Empty>
      )}
      {sets.map(({ group, names }) => (
        <Card key={group} className="config-set">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Folder aria-hidden size={17} />
              <code className="wrap-anywhere">{group}</code>
              <Badge variant="outline">{names.length}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <FieldSet disabled={disabled}>
              <FieldGroup>
                {names.map((name) => {
                  const rule = page.rules?.[group]?.fields[name];
                  const secret = page.secrets?.[group]?.[name];
                  const initial = page.values[group]?.[name];
                  const draft = changes[group]?.[name];
                  const value = draft === undefined ? initial : draft;
                  const set = (v?: FieldValue) => change(group, name, v);
                  const kind = rule?.kind ?? typeof initial;
                  const id = group + "." + name;
                  const label = (
                    <>
                      <code className="wrap-anywhere">{name}</code>
                      <PolicyBadge mode={rule?.mode} zh={zh} />
                      {value === undefined && !secret && (
                        <Badge variant="outline">
                          {rule?.optional
                            ? zh
                              ? "未赋值"
                              : "Unset"
                            : zh
                              ? "必填"
                              : "Required"}
                        </Badge>
                      )}
                    </>
                  );
                  const input =
                    kind === "boolean" &&
                    !rule?.nullable &&
                    initial !== undefined ? (
                      <Checkbox
                        className="mr-3"
                        id={id}
                        aria-label={name}
                        disabled={disabled}
                        checked={value === true}
                        onCheckedChange={(checked) => set(checked === true)}
                      />
                    ) : kind === "boolean" || !!rule?.choices?.length ? (
                      <Select
                        disabled={disabled}
                        value={
                          value === undefined
                            ? ""
                            : value === null
                              ? "null"
                              : "value:" + value
                        }
                        onValueChange={(option) => {
                          if (option === "null") return set(null);
                          const next = option.slice("value:".length);
                          set(
                            kind === "boolean"
                              ? next === "true"
                              : kind === "integer"
                                ? Number(next)
                                : next,
                          );
                        }}
                      >
                        <SelectTrigger id={id} aria-label={name}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper" align="start">
                          <SelectGroup>
                            {rule?.nullable && (
                              <SelectItem value="null">—</SelectItem>
                            )}
                            {(kind === "boolean"
                              ? ["true", "false"]
                              : (rule?.choices ?? [])
                            ).map((option) => (
                              <SelectItem
                                key={option}
                                value={"value:" + option}
                              >
                                {option}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    ) : kind === "array" ? (
                      <Textarea
                        id={id}
                        aria-label={name}
                        rows={4}
                        value={Array.isArray(value) ? value.join("\n") : ""}
                        onChange={(e) =>
                          set(e.target.value ? e.target.value.split("\n") : [])
                        }
                      />
                    ) : (
                      <Input
                        id={id}
                        aria-label={name}
                        type={
                          secret
                            ? "password"
                            : kind === "integer" || kind === "number"
                              ? "number"
                              : "text"
                        }
                        autoComplete="off"
                        placeholder={
                          secret
                            ? secret.configured
                              ? zh
                                ? "已设置，输入新值替换"
                                : "Configured · replace"
                              : zh
                                ? "未设置"
                                : "Not set"
                            : undefined
                        }
                        min={rule?.min ?? undefined}
                        max={rule?.max ?? undefined}
                        value={String(value ?? "")}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (secret && !v) set(undefined);
                          else if (kind === "integer" || kind === "number")
                            set(v === "" ? null : Number(v));
                          else set(v);
                        }}
                      />
                    );
                  return (
                    <div
                      key={id}
                      data-field={id}
                      data-edited={draft !== undefined}
                    >
                      {secret?.rows ? (
                        <FieldSet>
                          <FieldLegend>{label}</FieldLegend>
                          <Records
                            id={id}
                            rule={rule!}
                            rows={(draft as Row[] | undefined) ?? secret.rows}
                            update={set}
                            zh={zh}
                          />
                        </FieldSet>
                      ) : (
                        <Field
                          orientation={
                            kind === "boolean" &&
                            !rule?.nullable &&
                            initial !== undefined
                              ? "horizontal"
                              : "responsive"
                          }
                          data-disabled={disabled}
                        >
                          <FieldLabel htmlFor={id} className="flex-wrap">
                            {label}
                          </FieldLabel>
                          {input}
                        </Field>
                      )}
                      {(secret?.destination ||
                        draft !== undefined ||
                        rule?.nullable) && (
                        <div className="field-info">
                          {secret?.destination && (
                            <FieldDescription>
                              <code>{secret.destination}</code>
                            </FieldDescription>
                          )}
                          {rule?.nullable && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => set(null)}
                              disabled={value === null}
                            >
                              {zh ? "设为空值" : "Set null"}
                            </Button>
                          )}
                          {draft !== undefined && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => set(undefined)}
                            >
                              {draft === null ? "null · " : ""}
                              {zh ? "撤销修改" : "Undo"}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </FieldGroup>
            </FieldSet>
          </CardContent>
        </Card>
      ))}
    </>
  );
}
