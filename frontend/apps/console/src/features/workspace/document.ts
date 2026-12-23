import { isMap, parseDocument, stringify } from "yaml";
import type { Fields, Rules, Rule } from "@/shared/api";

export type Format = "json" | "yaml" | "yml";
export type DocumentEdit = {
  document: Fields;
  strategy: "merge" | "replace";
  structure?: { rules: Rules; added_paths?: string[] };
};
export function encode(values: Fields, format: Format) {
  return format === "json"
    ? JSON.stringify(values, null, 2)
    : stringify(values, { lineWidth: 0 });
}

function parse(text: string, format: Format) {
  if (new TextEncoder().encode(text).length > 1048576) throw Error("size");
  if (format === "json") JSON.parse(text);
  const doc = parseDocument(text, {
    schema: format === "json" ? "json" : "core",
    stringKeys: true,
  });
  if (doc.errors.length || doc.warnings.length) throw Error("invalid");
  const data = doc.toJS({ maxAliasCount: 0 });
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("invalid");
  for (const [group, fields] of Object.entries(data)) {
    if (
      !/^[a-z][a-z0-9-]{0,62}$/.test(group) ||
      !fields ||
      typeof fields !== "object" ||
      Array.isArray(fields)
    )
      throw Error("invalid");
    for (const [key, value] of Object.entries(fields)) {
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(key) ||
        key === "__proto__" ||
        (typeof value === "number" && !Number.isSafeInteger(value))
      )
        throw Error("invalid");
    }
  }
  return { document: data as Fields, doc };
}

export function decode(text: string, format: Format): Fields {
  return parse(text, format).document;
}

export function inferredRule(value: unknown): Rule {
  const kind = typeof value === "number" ? "integer" : typeof value;
  if (!["string", "boolean", "integer"].includes(kind)) throw Error("type");
  return {
    kind,
    mode: "hot",
    editable: true,
    optional: true,
    nullable: false,
  };
}

export function importEdit(
  text: string,
  format: Format,
  strategy: DocumentEdit["strategy"],
  schema: Rules,
  detect: boolean,
): DocumentEdit {
  const { document, doc } = parse(text, format);
  const rules = structuredClone(schema);
  const added: string[] = [];
  for (const [group, values] of Object.entries(document)) {
    if (!Object.hasOwn(rules, group)) {
      rules[group] = { required: true, fields: {} };
      added.push(group);
    }
    const fields = rules[group].fields;
    // Object.keys enumerates integer-like field names in numeric order.
    const entries = doc.get(group, true);
    if (!isMap(entries)) throw Error("invalid");
    for (const entry of entries.items) {
      const key = String(entry.key);
      if (!Object.hasOwn(fields, key)) {
        if (!detect) throw Error("unknown");
        fields[key] = inferredRule(values[key]);
        added.push(group + "." + key);
      } else if (!fields[key].editable && fields[key].access !== "managed")
        throw Error("protected");
    }
  }
  return {
    document,
    strategy,
    ...(added.length ? { structure: { rules, added_paths: added } } : {}),
  };
}

export function download(
  name: string,
  text: string,
  format: Format | "secret",
) {
  const url = URL.createObjectURL(
    new Blob([text], {
      type:
        format === "secret"
          ? "application/octet-stream"
          : format === "json"
            ? "application/json"
            : "application/yaml",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name + "." + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
