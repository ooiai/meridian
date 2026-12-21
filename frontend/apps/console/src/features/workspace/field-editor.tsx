import { useState } from "react";
import { Field, FieldLabel, FieldDescription } from "@/shared/ui/field";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import type { Fields, Page, Rule } from "@/shared/api";
import type { DocumentEdit } from "./document";

export type FieldTool = { kind: "field"; group?: string; name?: string };

export function fieldEdit(
  page: Pick<Page, "rules" | "values">,
  tool: FieldTool,
  data: FormData,
): DocumentEdit {
  const group = String(data.get("group"));
  const action = data.get("action");
  const rules = structuredClone(page.rules!);
  const document: Fields = {};
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(group)) throw Error("name");
  if (!Object.hasOwn(rules, group))
    rules[group] = { required: true, fields: {} };
  const fields = rules[group].fields;
  if (action === "remove") {
    const values = structuredClone(page.values);
    delete values[group][tool.name!];
    return { document: values, strategy: "replace" };
  }
  if (action === "group") delete rules[group];
  else if (action === "delete") {
    delete fields[tool.name!];
    if (!Object.keys(fields).length) delete rules[group];
  } else {
    const name = String(data.get("name")).trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(name) || name === "__proto__")
      throw Error("name");
    if (name !== tool.name && Object.hasOwn(fields, name))
      throw Error("duplicate");
    const old = tool.name ? fields[tool.name] : undefined;
    const kind = String(data.get("kind"));
    const rule: Rule = {
      ...old,
      kind,
      editable: true,
      optional: data.has("optional"),
      nullable: data.has("nullable"),
      mode: String(data.get("mode")),
    };
    if (old && old.kind !== kind) {
      delete rule.format;
      delete rule.choices;
    }
    for (const key of ["min", "max"] as const) {
      if (data.get(key)) {
        const n = Number(data.get(key));
        if (!Number.isSafeInteger(n)) throw Error("type");
        rule[key] = n;
      } else delete rule[key];
    }
    if (tool.name) delete fields[tool.name];
    fields[name] = rule;
    const raw = String(data.get("initial") ?? "");
    if ((!data.has("absent") && data.has("initial")) || data.has("null")) {
      if (
        !data.has("null") &&
        kind === "integer" &&
        (!raw || !Number.isSafeInteger(Number(raw)))
      )
        throw Error("type");
      document[group] = {
        [name]: data.has("null")
          ? null
          : kind === "boolean"
            ? raw === "true"
            : kind === "integer"
              ? Number(raw)
              : raw,
      };
    }
    const unchanged =
      old &&
      name === tool.name &&
      old.kind === kind &&
      old.mode === rule.mode &&
      old.optional === rule.optional &&
      old.nullable === rule.nullable &&
      (old.min ?? undefined) === rule.min &&
      (old.max ?? undefined) === rule.max;
    if (unchanged) return { document, strategy: "merge" };
  }
  return { document, strategy: "merge", structure: { rules } };
}

function Choice({
  name,
  title,
  options,
  value,
  onChange,
}: {
  name: string;
  title: string;
  options: string[][];
  value: string;
  onChange?: (v: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={"edit-" + name}>{title}</FieldLabel>
      <Select name={name} defaultValue={value} onValueChange={onChange}>
        <SelectTrigger id={"edit-" + name} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map(([code, label]) => (
              <SelectItem key={code} value={code}>
                {label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

export function FieldEditor({
  page,
  tool,
  zh,
  definitionOnly = false,
}: {
  definitionOnly?: boolean;
  page: Pick<Page, "rules" | "values">;
  tool: FieldTool;
  zh: boolean;
}) {
  const groups = Object.keys(page.rules!);
  const [group, setGroup] = useState(tool.group ?? groups[0] ?? "+");
  const [action, setAction] = useState("edit");
  const previous = tool.name ? page.rules![group].fields[tool.name] : undefined;
  const value = tool.name ? page.values[group]?.[tool.name] : undefined;
  const [kind, setKind] = useState(previous?.kind ?? "string");
  const [optional, setOptional] = useState(previous?.optional ?? false);
  const [nullable, setNullable] = useState(previous?.nullable ?? false);
  const [empty, setEmpty] = useState(value === null);
  const [absent, setAbsent] = useState(false);
  const canDrop =
    group !== "+" &&
    Object.values(page.rules![group].fields).every((f) => f.editable);
  return (
    <>
      {tool.name && (
        <Choice
          name="action"
          title={zh ? "操作" : "Action"}
          value="edit"
          onChange={setAction}
          options={[
            ["edit", zh ? "编辑字段" : "Edit field"],
            ...(previous?.optional && value !== undefined
              ? [["remove", zh ? "移除值，保留字段定义" : "Remove value only"]]
              : []),
            ["delete", zh ? "删除字段定义及值" : "Delete field and value"],
            ...(canDrop
              ? [["group", zh ? "删除整个配置集" : "Delete entire group"]]
              : []),
          ]}
        />
      )}
      {group === "+" ? (
        <Field>
          <FieldLabel htmlFor="new-group">
            {zh ? "新配置集名称" : "New group name"}
          </FieldLabel>
          <Input
            required
            id="new-group"
            name="group"
            placeholder="runtime"
            maxLength={63}
          />
        </Field>
      ) : tool.name ? (
        <Input type="hidden" name="group" value={group} />
      ) : (
        <Choice
          name="group"
          title={zh ? "配置集" : "Group"}
          value={group}
          onChange={setGroup}
          options={[
            ...groups.map((g) => [g, g]),
            ["+", zh ? "＋ 新增配置集" : "＋ New group"],
          ]}
        />
      )}
      {action !== "edit" ? (
        <FieldDescription className="text-destructive">
          {action === "remove"
            ? zh
              ? "移除该可选值，不改变配置结构。"
              : "Remove this optional value only."
            : action === "group" ||
                Object.keys(page.rules![group].fields).length === 1
              ? zh
                ? `将删除配置集 ${group} 及其全部字段和值。`
                : `Delete group ${group} and all its fields and values.`
              : zh
                ? "将删除此字段定义及其值。"
                : "Delete the field definition and its value."}
        </FieldDescription>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="field-name">
                {zh ? "字段名称" : "Field name"}
              </FieldLabel>
              <Input
                id="field-name"
                name="name"
                defaultValue={tool.name}
                required
                maxLength={128}
                placeholder="timeout"
              />
            </Field>
            <Choice
              name="kind"
              title={zh ? "字段类型" : "Type"}
              value={kind}
              onChange={setKind}
              options={[
                ["string", zh ? "字符串" : "String"],
                ["integer", zh ? "整数" : "Integer"],
                ["boolean", zh ? "布尔值" : "Boolean"],
              ]}
            />
            <Choice
              name="mode"
              title={zh ? "生效方式" : "Apply mode"}
              value={previous?.mode ?? "hot"}
              options={[
                ["hot", zh ? "热更新" : "Hot"],
                ["restart", zh ? "重启生效" : "Restart"],
                ["coordinated", zh ? "协调切换" : "Coordinated"],
              ]}
            />
            {!definitionOnly &&
              !((nullable && empty) || (optional && absent)) &&
              (kind === "boolean" ? (
                <Choice
                  name="initial"
                  title={zh ? "字段值" : "Value"}
                  options={[
                    ["true", "true"],
                    ["false", "false"],
                  ]}
                  value={String(value === true)}
                />
              ) : (
                <Field>
                  <FieldLabel htmlFor="initial">
                    {zh ? "字段值" : "Value"}
                  </FieldLabel>
                  <Input
                    id="initial"
                    name="initial"
                    key={kind}
                    type={kind === "integer" ? "number" : "text"}
                    required={kind === "integer"}
                    defaultValue={String(value ?? "")}
                  />
                </Field>
              ))}
            {kind !== "boolean" &&
              (["min", "max"] as const).map((key, i) => (
                <Field key={key}>
                  <FieldLabel htmlFor={"edit-" + key}>
                    {zh
                      ? (kind === "string"
                          ? ["最少字节", "最多字节"]
                          : ["最小值", "最大值"])[i]
                      : key}
                  </FieldLabel>
                  <Input
                    id={"edit-" + key}
                    type="number"
                    name={key}
                    key={kind}
                    defaultValue={
                      kind === previous?.kind ? (previous[key] ?? "") : ""
                    }
                  />
                </Field>
              ))}
          </div>
          <div className="flex flex-wrap gap-4">
            <FieldLabel>
              <Checkbox
                name="optional"
                checked={optional}
                onCheckedChange={(v) => setOptional(v === true)}
              />
              {zh ? "可选字段" : "Optional"}
            </FieldLabel>
            <FieldLabel>
              <Checkbox
                name="nullable"
                checked={nullable}
                onCheckedChange={(v) => setNullable(v === true)}
              />
              {zh ? "允许空值" : "Nullable"}
            </FieldLabel>
            {!definitionOnly && nullable && (
              <FieldLabel>
                <Checkbox
                  name="null"
                  checked={empty}
                  onCheckedChange={(v) => setEmpty(v === true)}
                />
                {zh ? "设为 null" : "Set null"}
              </FieldLabel>
            )}
            {!definitionOnly && optional && value === undefined && (
              <FieldLabel>
                <Checkbox
                  name="absent"
                  checked={absent}
                  onCheckedChange={(v) => setAbsent(v === true)}
                />
                {zh ? "暂不赋值" : "Omit value"}
              </FieldLabel>
            )}
          </div>
        </>
      )}
    </>
  );
}
