import { useIsMobile } from "@/shared/hooks/use-mobile";
import {
  type LucideIcon,
  Eye,
  EyeOff,
  ChevronDown,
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
  InputGroupButton,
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

function SecretInput({
  id,
  draft,
  configured,
  read,
  change,
  zh,
}: {
  id: string;
  draft?: string | null;
  configured: boolean;
  read: () => Promise<string | null>;
  change: (value: string) => void;
  zh: boolean;
}) {
  // Keep the original out of the draft. Hiding discards the fetched value.
  const [shown, show] = useState<string>();
  const [pending, loading] = useState(false);
  const [failed, fail] = useState(false);
  const visible = shown !== undefined;
  const action = visible
    ? zh
      ? "隐藏密码"
      : "Hide password"
    : zh
      ? "显示密码"
      : "Show password";
  async function toggle() {
    if (visible) return show(undefined);
    fail(false);
    if (draft !== undefined || !configured) return show("");
    loading(true);
    try {
      show((await read()) ?? "");
    } catch {
      fail(true);
    } finally {
      loading(false);
    }
  }
  return (
    <InputGroup>
      <InputGroupInput
        id={id}
        type={visible ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        readOnly={pending}
        placeholder={
          configured && draft !== null
            ? !visible
              ? "••••••••"
              : zh
                ? "留空保留原值"
                : "Blank keeps the original"
            : zh
              ? "未设置"
              : "Not set"
        }
        value={draft === undefined ? (shown ?? "") : (draft ?? "")}
        onChange={(e) => {
          if (visible) show("");
          change(e.target.value);
        }}
      />
      <InputGroupAddon align="inline-end">
        {failed && <span role="alert">{zh ? "读取失败" : "Read failed"}</span>}
        <InputGroupButton
          size="icon-sm"
          aria-controls={id}
          aria-label={action}
          title={action}
          disabled={pending}
          onClick={toggle}
        >
          {visible ? <EyeOff /> : <Eye />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

function Records({
  id,
  rule,
  rows,
  original,
  reveal,
  update,
  zh,
}: {
  id: string;
  rule: Rule;
  rows: Row[];
  original: Row[];
  reveal?: (identity: string, column: string) => Promise<string | null>;
  update: (v: Row[]) => void;
  zh: boolean;
}) {
  return (
    <>
      {rows.map((row, i) => {
        const identity = rule.identity && row[rule.identity];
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
                  ) : secret && reveal ? (
                    <SecretInput
                      key={String(identity)}
                      id={column}
                      draft={typeof value === "string" ? value : undefined}
                      configured={
                        typeof identity === "string" &&
                        original.some((r) => r[rule.identity!] === identity)
                      }
                      read={() => reveal(String(identity), key)}
                      change={(v) => set(key, v)}
                      zh={zh}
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

export function useConfigurationGroups(page?: Page) {
  return useMemo(() => {
    if (!page) return [];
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
}

export function ConfigurationFields({
  page,
  reveal,
  changes,
  definitions,
  disabled,
  change,
  zh,
}: {
  page: Page;
  reveal?: (
    group: string,
    key: string,
    identity?: string,
    column?: string,
  ) => Promise<string | null>;
  changes: Fields;
  definitions: ReturnType<typeof useConfigurationGroups>;
  disabled: boolean;
  change: (set: string, key: string, v?: FieldValue) => void;
  zh: boolean;
}) {
  const [search, filter] = useState("");
  const [selected, select] = useState("");
  const mobile = useIsMobile();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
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
        <FieldDescription className="flex items-center gap-1.5">
          <LockKeyhole aria-hidden size={14} />
          {zh
            ? "密钥留空保留原值，有眼睛图标的可点击查看"
            : "Leave secrets blank to keep them. Click the eye where available to view."}
        </FieldDescription>
      </FieldGroup>
      {!sets.length && (
        <Empty>
          <EmptyTitle>
            {zh ? "没有匹配的配置" : "No matching fields"}
          </EmptyTitle>
        </Empty>
      )}
      {sets.map(({ group, names }, index) => {
        const filtered = !!needle || !!selected;
        const open = filtered || (expanded[group] ?? (!mobile || index === 0));
        const heading = (
          <>
            <Folder aria-hidden size={17} />
            <code className="min-w-0 wrap-anywhere">{group}</code>
            <Badge variant="outline">{names.length}</Badge>
          </>
        );
        return (
          <Card key={group} className="config-set">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                {filtered ? (
                  heading
                ) : (
                  <Button
                    variant="ghost"
                    className="h-auto w-full justify-start whitespace-normal text-left"
                    aria-expanded={open}
                    onClick={() => setExpanded({ ...expanded, [group]: !open })}
                  >
                    {heading}
                    <ChevronDown
                      aria-hidden
                      className={open ? "ml-auto rotate-180" : "ml-auto"}
                    />
                  </Button>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent hidden={!open}>
              <FieldSet disabled={disabled}>
                <FieldGroup>
                  {names.map((name) => {
                    const rule = page.rules?.[group]?.fields[name];
                    const plain = page.form_values?.[group]?.[name];
                    const secret =
                      plain === undefined
                        ? page.secrets?.[group]?.[name]
                        : undefined;
                    const initial = plain ?? page.values[group]?.[name];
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
                            set(
                              e.target.value ? e.target.value.split("\n") : [],
                            )
                          }
                        />
                      ) : secret && rule?.revealable && reveal ? (
                        <SecretInput
                          key={page.current}
                          id={id}
                          configured={secret.configured}
                          draft={draft as string | null | undefined}
                          read={() => reveal(group, name)}
                          change={(v) => set(v || undefined)}
                          zh={zh}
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
                              key={page.current}
                              id={id}
                              rule={rule!}
                              original={secret.rows}
                              reveal={
                                rule?.revealable && reveal
                                  ? (identity, column) =>
                                      reveal(group, name, identity, column)
                                  : undefined
                              }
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
        );
      })}
    </>
  );
}
