import { useState } from "react";
import type { FieldValue, Fields, Page, Row, Rule } from "../../shared/api";

function Records({
  rule,
  rows,
  update,
  zh,
}: {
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
          <div key={i} className="record">
            {[...(rule.columns ?? []), ...(rule.private ?? [])].map((key) => {
              const secret = rule.private?.includes(key);
              const value = row[key];
              return (
                <label className="field" key={key}>
                  <span>{key}</span>
                  {rule.lists?.includes(key) ? (
                    <textarea
                      rows={3}
                      value={Array.isArray(value) ? value.join("\n") : ""}
                      onChange={(e) => set(key, e.target.value.split("\n"))}
                    />
                  ) : (
                    <input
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
                </label>
              );
            })}
            <button
              onClick={() => update(rows.filter((_, index) => index !== i))}
            >
              {zh ? "移除" : "Remove"}
            </button>
          </div>
        );
      })}
      <button onClick={() => update([...rows, {}])}>
        {zh ? "添加记录" : "Add record"}
      </button>
    </>
  );
}

export function ConfigurationFields({
  page,
  changes,
  disabled,
  change,
  zh,
}: {
  page: Page;
  changes: Fields;
  disabled: boolean;
  change: (set: string, key: string, v?: FieldValue) => void;
  zh: boolean;
}) {
  const [search, filter] = useState("");
  const [selected, select] = useState("");
  const groups = Array.from(
    new Set([...Object.keys(page.values), ...Object.keys(page.secrets ?? {})]),
  ).sort();
  const needle = search.trim().toLowerCase();
  const sets = groups
    .filter((group) => !selected || group === selected)
    .map((group) => {
      const names = Array.from(
        new Set([
          ...Object.keys(page.values[group] ?? {}),
          ...Object.keys(page.secrets?.[group] ?? {}),
        ]),
      );
      return {
        group,
        names: names.filter((k) =>
          (group + "." + k).toLowerCase().includes(needle),
        ),
      };
    })
    .filter((entry) => entry.names.length);
  return (
    <>
      {groups.length > 1 && (
        <div className="config-tools">
          <select
            aria-label={zh ? "配置集" : "Group"}
            value={selected}
            onChange={(e) => {
              select(e.target.value);
              filter("");
            }}
          >
            <option value="">{zh ? "全部配置集" : "All groups"}</option>
            {groups.map((group) => (
              <option key={group}>{group}</option>
            ))}
          </select>
          <input
            type="search"
            placeholder={zh ? "搜索配置集或字段" : "Find group or field"}
            value={search}
            onChange={(e) => filter(e.target.value)}
          />
          <span>
            {sets.length} / {groups.length} {zh ? "配置集" : "groups"}
          </span>
          <span>
            {zh
              ? "密钥只写，留空保留原值"
              : "Secrets are write-only. Leave blank to keep."}
          </span>
        </div>
      )}
      {!sets.length && groups.length > 0 && (
        <p>{zh ? "没有匹配的配置" : "No matching fields"}</p>
      )}
      {sets.map(({ group, names }) => (
        <article key={group} className="card">
          <h2>{group}</h2>
          <fieldset disabled={disabled}>
            {names.map((name) => {
              const rule = page.rules?.[group]?.fields[name];
              const secret = page.secrets?.[group]?.[name];
              const initial = page.values[group]?.[name];
              const draft = changes[group]?.[name];
              const value = draft === undefined ? initial : draft;
              const set = (v?: FieldValue) => change(group, name, v);
              const kind = rule?.kind ?? typeof initial;
              const id = group + "." + name;
              const policy = rule?.mode;
              const caption = zh
                ? (
                    {
                      hot: "热更新",
                      restart: "重启生效",
                      coordinated: "协调切换",
                    } as Record<string, string>
                  )[policy ?? ""]
                : policy;
              const label = (
                <span>
                  {name}
                  {caption && <small>{caption}</small>}
                </span>
              );
              const input =
                kind === "boolean" && !rule?.nullable ? (
                  <input
                    aria-label={name}
                    type="checkbox"
                    checked={value === true}
                    onChange={(e) => set(e.target.checked)}
                  />
                ) : kind === "boolean" || !!rule?.choices?.length ? (
                  <select
                    aria-label={name}
                    value={String(value ?? "")}
                    onChange={(e) =>
                      set(
                        e.target.value === ""
                          ? null
                          : kind === "boolean"
                            ? e.target.value === "true"
                            : e.target.value,
                      )
                    }
                  >
                    {rule?.nullable && <option value="">—</option>}
                    {(kind === "boolean"
                      ? ["true", "false"]
                      : (rule?.choices ?? [])
                    ).map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : kind === "array" ? (
                  <textarea
                    aria-label={name}
                    rows={4}
                    value={Array.isArray(value) ? value.join("\n") : ""}
                    onChange={(e) =>
                      set(e.target.value ? e.target.value.split("\n") : [])
                    }
                  />
                ) : (
                  <input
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
                <div key={id} data-field={id}>
                  {secret?.rows ? (
                    <>
                      <div className="field">{label}</div>
                      <Records
                        rule={rule!}
                        rows={(draft as Row[] | undefined) ?? secret.rows}
                        update={set}
                        zh={zh}
                      />
                    </>
                  ) : (
                    <label className="field">
                      {label}
                      {input}
                    </label>
                  )}
                  {(secret?.destination ||
                    draft !== undefined ||
                    rule?.nullable) && (
                    <div className="field-info">
                      {secret?.destination && <code>{secret.destination}</code>}
                      {rule?.nullable && (
                        <button
                          onClick={() => set(null)}
                          disabled={value === null}
                        >
                          {zh ? "设为空值" : "Set null"}
                        </button>
                      )}
                      {draft !== undefined && (
                        <button onClick={() => set(undefined)}>
                          {draft === null ? "null · " : ""}
                          {zh ? "撤销修改" : "Undo"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </fieldset>
        </article>
      ))}
    </>
  );
}
